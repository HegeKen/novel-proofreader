// ============================================================
// 最左侧小说列表
// ============================================================
import { useNovelStore } from "../stores/novelStore";
import { useUIStore } from "../stores/uiStore";
import { useReadingProgressStore } from "../stores/readingProgressStore";
import { useState, useRef } from "react";
import {
	saveNovelToStorage,
	deleteNovelFromStorage,
	loadNovelContent,
	exportToFile,
	exportBinaryToFile,
} from "../utils/fileExport";
import { createCharacterTemplate } from "../utils/characterConfigStorage";
import { loadNovelText, saveNovelText, deleteNovelText, getNovelStorageKey } from "../utils/novelStorage";
import { isDiskPersistenceEnabled } from "../utils/diskPersistence";
import { splitChapters, getChapterDisplayTitle } from "../utils/chapterSplit";
import { decodeTextBuffer } from "../utils/decodeText";
import { prepareNovelText } from "../utils/language";
import { parseEpub, buildEpub } from "../utils/epub";
import { logger } from "../utils/logger";
import { formatTextSize, formatFileSize, formatDateTime } from "../utils/formatters";
import { EmptyState } from "./EmptyState";
import { Icons } from "./Icons";import { ConfirmModal } from "./config/ConfirmModal";
import { requestServerSelection } from "../stores/filePickerStore";
import { readServerFile } from "../lib/backend/serverFiles";
import { IconButton, Button } from "./ui/button";
import { Tooltip } from "./ui/tooltip";
import { Dialog } from "./ui/dialog";
import { DropdownMenu, type MenuItem } from "./ui/menu";
import { useCharacterStore } from "../stores/characterStore";
import { getRoleName, RELATION_TYPE_OPTIONS } from "../utils/characterRoles";
import { computeChapterDiff, createNovelUpdateMark, findChaptersByTitles } from "../utils/novelUpdate";
import type { Novel, Chapter, CharacterInfo, NovelEvent } from "../types";

interface UpdatePreview {
	novel: Novel;
	newFullText: string;
	newChapters: Chapter[];
	diff: ReturnType<typeof computeChapterDiff>;
}

/** 单本小说导入体积上限（超大文件同步解析会长时间阻塞界面） */
const MAX_IMPORT_BYTES = 200 * 1024 * 1024;

/** 生成不重名的书名：重名时追加序号，避免同名导入覆盖已有小说正文 */
function uniqueNovelName(baseName: string): string {
	const existing = new Set(useNovelStore.getState().novels.map((n) => n.name));
	if (!existing.has(baseName)) return baseName;
	for (let i = 2; i < 1000; i++) {
		const candidate = `${baseName} (${i})`;
		if (!existing.has(candidate)) return candidate;
	}
	return `${baseName} (${Date.now()})`;
}

export function NovelList({ onNovelSelect }: { onNovelSelect?: () => void } = {}) {
	const novels = useNovelStore((s) => s.novels);
	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const addNovel = useNovelStore((s) => s.addNovel);
	const removeNovel = useNovelStore((s) => s.removeNovel);
	const selectNovel = useNovelStore((s) => s.selectNovel);
	const setChapters = useNovelStore((s) => s.setChapters);
	const refreshNovels = useNovelStore((s) => s.refreshNovels);
	const setShowCharacterSettings = useUIStore((s) => s.setShowCharacterSettings);
	const getReadingProgress = useReadingProgressStore((s) => s.getReadingProgress);
	const setCurrentChapterIndex = useNovelStore((s) => s.setCurrentChapterIndex);
	const replaceNovelContent = useNovelStore((s) => s.replaceNovelContent);
	const updateMarks = useNovelStore((s) => s.novelUpdateMarks);
	const [updatePreview, setUpdatePreview] = useState<UpdatePreview | null>(null);
	const longPressTriggered = useRef(false);

	const [confirmModal, setConfirmModal] = useState<{
		show: boolean;
		title: string;
		message: string;
		confirmText: string;
		danger: boolean;
		onConfirm: () => void;
	}>({ show: false, title: "删除小说", message: "", confirmText: "确定", danger: false, onConfirm: () => {} });
	/** 解析导入的小说文件，返回处理后的正文与语言信息 */
	const parseNovelFile = async (fileName: string, buffer: ArrayBuffer, isEpub: boolean) => {
		let text: string;
		let novelName: string;
		if (isEpub) {
			try {
				const parsed = parseEpub(buffer);
				text = parsed.text;
				novelName = parsed.title || fileName.replace(/\.epub$/i, "");
			} catch (err) {
				logger.errorGeneric("[NovelList]", "EPUB 解析失败:", err);
				useUIStore.getState().showToast("EPUB 解析失败，请确认文件有效", "error");
				return null;
			}
		} else {
			text = decodeTextBuffer(buffer);
			novelName = fileName.replace(/\.txt$/i, "");
		}
		// 统一换行符、检测语言，并对英文 txt 清理缩进符/重排软换行
		const prepared = prepareNovelText(text, { reflow: !isEpub });
		return { text: prepared.text, language: prepared.language, novelName };
	};

	const importNovelData = async (fileName: string, buffer: ArrayBuffer, isEpub: boolean) => {
		const parsed = await parseNovelFile(fileName, buffer, isEpub);
		if (!parsed) return;
		const text = parsed.text;
		// 书名即存储键：重名会覆盖已有小说的正文，这里自动追加序号
		const novelName = uniqueNovelName(parsed.novelName);
		if (novelName !== parsed.novelName) {
			useUIStore.getState().showToast(`已存在同名小说，本次导入保存为「${novelName}」`, "info");
		}
		const novel: Novel = {
			id: `novel-${Date.now()}`,
			name: novelName,
			fullText: text,
			language: parsed.language,
			importedAt: Date.now(),
			chapters: [], // 添加空的章节数组以满足类型定义
		};
		addNovel(novel);

		// 保存小说到 storage（失败必须提示，否则用户会以为已保存）
		const savedToFs = await saveNovelToStorage(novel.id, `${novel.name}.txt`, text);
		if (!savedToFs) {
			useUIStore.getState().showToast(`保存《${novel.name}》失败，请检查磁盘空间或存储权限`, "error");
		}

		// 网页端同步到 IndexedDB（原生端已落盘到磁盘，不再写 IndexedDB）
		if (!isDiskPersistenceEnabled()) {
			const savedToIdb = await saveNovelText(getNovelStorageKey(novel.name), text);
			if (!savedToIdb) {
				useUIStore.getState().showToast(`写入本地数据库《${novel.name}》失败，刷新后可能丢失`, "error");
			}
		}

		// 为新小说创建角色模板文件
		await createCharacterTemplate(novel.name);

		// 解析章节
		const chapters = splitChapters(text);
		setChapters(chapters);
	};

	const handleImport = async () => {
		const input = document.createElement("input");
		input.type = "file";
		input.accept = ".txt,.epub";
		input.onchange = async (e) => {
			const file = (e.target as HTMLInputElement).files?.[0];
			if (!file) return;
			// 超大文件同步解析会长时间冻结界面，先拦截并给出明确提示
			if (file.size > MAX_IMPORT_BYTES) {
				useUIStore.getState().showToast(
					`文件过大（${formatFileSize(file.size)}），单本上限 ${formatFileSize(MAX_IMPORT_BYTES)}`,
					"error",
				);
				return;
			}
			useUIStore.getState().showToast("正在导入，请稍候…", "info");
			const buffer = await file.arrayBuffer();
			await importNovelData(file.name, buffer, file.name.toLowerCase().endsWith(".epub"));
		};
		input.click();
	};

	// Web 版：从服务端挂载目录导入小说
	const handleServerImport = async () => {
		try {
			const selected = await requestServerSelection({
				title: "从服务器目录导入小说",
				filters: [{ name: "小说文件", extensions: ["txt", "epub"] }],
			});
			const path = typeof selected === "string" ? selected : null;
			if (!path) return;
			const buffer = await readServerFile(path);
			if (buffer.byteLength > MAX_IMPORT_BYTES) {
				useUIStore.getState().showToast(
					`文件过大（${formatFileSize(buffer.byteLength)}），单本上限 ${formatFileSize(MAX_IMPORT_BYTES)}`,
					"error",
				);
				return;
			}
			const fileName = path.split(/[\\/]/).pop() || "novel.txt";
			await importNovelData(fileName, buffer, fileName.toLowerCase().endsWith(".epub"));
		} catch (err) {
			logger.errorGeneric("[NovelList] 从服务器目录导入失败:", err);
			useUIStore.getState().showToast(
				err instanceof Error ? err.message : "从服务器目录导入失败",
				"error",
			);
		}
	};

	/** 用新版本文本与旧版比对章节差异，弹出更新确认框 */
	const prepareNovelUpdate = async (novel: Novel, fileName: string, buffer: ArrayBuffer) => {
		const isEpub = fileName.toLowerCase().endsWith(".epub");
		const parsed = await parseNovelFile(fileName, buffer, isEpub);
		if (!parsed) return;

		// 读取旧版本全文（未选中小说的 fullText 未常驻内存，需从存储恢复）
		let oldFullText = novel.fullText;
		if (!oldFullText) {
			const stored = await loadNovelContent(novel.id, `${novel.name}.txt`);
			oldFullText = stored || (isDiskPersistenceEnabled() ? "" : (await loadNovelText(getNovelStorageKey(novel.name))) || "");
		}
		if (!oldFullText) {
			useUIStore.getState().showToast("无法读取旧版本小说内容，无法比对章节变更", "error");
			return;
		}

		const oldChapters = splitChapters(oldFullText);
		const newChapters = splitChapters(parsed.text);
		const diff = computeChapterDiff(oldChapters, newChapters);
		if (diff.added.length === 0 && diff.modified.length === 0 && diff.removed.length === 0) {
			useUIStore.getState().showToast("新版本内容与当前版本一致，无需更新", "info");
			return;
		}
		setUpdatePreview({ novel, newFullText: parsed.text, newChapters, diff });
	};

	const handleUpdateNovel = (novel: Novel) => {
		if (__PROOFREADER_WEB__) {
			void handleServerNovelUpdate(novel);
			return;
		}
		const input = document.createElement("input");
		input.type = "file";
		input.accept = ".txt,.epub";
		input.onchange = async (ev) => {
			const file = (ev.target as HTMLInputElement).files?.[0];
			if (!file) return;
			const buffer = await file.arrayBuffer();
			await prepareNovelUpdate(novel, file.name, buffer);
		};
		input.click();
	};

	// Web 版：从服务端目录选择新版本小说文件
	const handleServerNovelUpdate = async (novel: Novel) => {
		try {
			const selected = await requestServerSelection({
				title: "选择新版小说文件",
				filters: [{ name: "小说文件", extensions: ["txt", "epub"] }],
			});
			const path = typeof selected === "string" ? selected : null;
			if (!path) return;
			const buffer = await readServerFile(path);
			const fileName = path.split(/[\\/]/).pop() || "novel.txt";
			await prepareNovelUpdate(novel, fileName, buffer);
		} catch (err) {
			logger.errorGeneric("[NovelList] 选择新版小说文件失败:", err);
			useUIStore.getState().showToast(
				err instanceof Error ? err.message : "选择新版小说文件失败",
				"error",
			);
		}
	};

	/** 确认更新：原位替换文本并保留已有分析数据，写入待分析标记 */
	const handleConfirmUpdate = () => {
		if (!updatePreview) return;
		const { novel, newFullText, newChapters, diff } = updatePreview;
		const mark = createNovelUpdateMark(diff);
		// 连续更新时保留上次尚未分析的章节（仍存在于新版本中的部分）
		const prevMark = updateMarks[novel.id];
		if (prevMark) {
			const retainedEventTitles = findChaptersByTitles(newChapters, prevMark.pendingEventChapters).map((c) => c.title);
			const retainedCharacterTitles = findChaptersByTitles(newChapters, prevMark.pendingCharacterChapters).map((c) => c.title);
			mark.pendingEventChapters = Array.from(new Set([...retainedEventTitles, ...mark.pendingEventChapters]));
			mark.pendingCharacterChapters = Array.from(new Set([...retainedCharacterTitles, ...mark.pendingCharacterChapters]));
		}
		const isCurrent = currentNovelId === novel.id;
		replaceNovelContent(novel.id, newFullText, newChapters, mark);
		setUpdatePreview(null);
		// 当前小说若章节减少导致阅读进度越界，收敛到最后一章
		if (isCurrent) {
			const progress = getReadingProgress(novel.id);
			if (progress && progress.currentChapterIndex >= newChapters.length) {
				setCurrentChapterIndex(Math.max(0, newChapters.length - 1));
			}
		}
		useUIStore.getState().showToast(
			`已更新《${novel.name}》：新增 ${mark.addedChapterTitles.length} 章、变更 ${mark.modifiedChapterTitles.length} 章，已标记待分析`,
			"success",
		);
	};

	/** 读取小说全文（非当前小说的 fullText 不在内存中，需要从存储恢复） */
	const resolveNovelText = async (novel: Novel): Promise<string | null> => {
		if (novel.fullText) return novel.fullText;
		const stored =
			(await loadNovelContent(novel.id, `${novel.name}.txt`)) ||
			(isDiskPersistenceEnabled() ? "" : (await loadNovelText(getNovelStorageKey(novel.name))));
		if (!stored) {
			useUIStore.getState().showToast("无法读取小说内容，请重新导入", "error");
			return null;
		}
		return stored;
	};

	/** 导出小说为 TXT 文件 */
	const handleExportNovel = async (novel: Novel) => {
		const text = await resolveNovelText(novel);
		if (text === null) return;
		try {
			const result = await exportToFile(text, `${novel.name}.txt`);
			if (result === "success") {
				useUIStore.getState().showToast("文件已导出", "success");
			} else if (result === "fallback") {
				useUIStore.getState().showToast("文件已下载！", "success");
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.errorGeneric("[NovelList]", "导出小说失败:", error);
			useUIStore.getState().showToast(`导出失败：${message}`, "error");
		}
	};

	/** 覆盖原文件：确认后导出 TXT 并由用户选择目标文件 */
	const handleOverwriteNovel = (novel: Novel) => {
		setConfirmModal({
			show: true,
			title: "覆盖原文件",
			message: `确定要覆盖原文件 "${novel.name}" 吗？此操作不可撤销。`,
			confirmText: "确定覆盖",
			danger: true,
			onConfirm: async () => {
				setConfirmModal((prev) => ({ ...prev, show: false }));
				const text = await resolveNovelText(novel);
				if (text === null) return;
				try {
					const result = await exportToFile(text, `${novel.name}.txt`);
					if (result === "success") {
						useUIStore.getState().showToast("文件已成功保存！", "success");
					} else if (result === "fallback") {
						useUIStore.getState().showToast("文件已下载！请手动覆盖原文件。", "success");
					}
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					logger.errorGeneric("[NovelList]", "覆盖原文件失败:", error);
					useUIStore.getState().showToast(`保存失败：${message}`, "error");
				}
			},
		});
	};

	/** 导出小说为 EPUB（含角色、大事记与关系附录） */
	const handleExportEpub = async (novel: Novel) => {
		const text = await resolveNovelText(novel);
		if (text === null) return;
		const chapters = splitChapters(text).map((ch, i) => ({
			title: getChapterDisplayTitle(ch, i, novel.language),
			content: ch.content,
		}));
		const epubChapters = chapters.length > 0 ? chapters : [{ title: novel.name, content: text }];
		const charState = useCharacterStore.getState();
		const rawCharacters = charState.novelCharacters[novel.id] ?? [];
		const rawEvents = charState.novelEvents[novel.id] ?? [];
		const rawRelationships = charState.characterRelationships[novel.id] ?? [];
		const appendix = {
			characters: rawCharacters.map((c: CharacterInfo) => ({
				name: c.name,
				gender: c.gender === "male" ? "男" : c.gender === "female" ? "女" : "其他",
				role: c.role ? getRoleName(c.role) : undefined,
				age: c.age,
				identity: c.identity,
				personality: c.personality,
				appearance: c.appearance,
				background: c.background,
				notes: c.notes,
			})),
			events: rawEvents.map((e: NovelEvent) => ({
				title: e.title,
				description: e.description,
				timeInfo: e.timeInfo,
				chapter: e.chapter,
				volume: e.volume,
			})),
			relationships: rawRelationships.map((r) => {
				const source = rawCharacters.find((c) => c.id === r.sourceId);
				const target = rawCharacters.find((c) => c.id === r.targetId);
				const relationLabels = (r.relationType ?? []).map(
					(type) => RELATION_TYPE_OPTIONS.find((o) => o.value === type)?.label ?? type,
				);
				return {
					sourceName: source?.name ?? "未知角色",
					targetName: target?.name ?? "未知角色",
					relationTypes: r.customRelationType ? [...relationLabels, r.customRelationType] : relationLabels,
					sourceNicknames: r.sourceNickname,
					targetNicknames: r.targetNickname,
				};
			}),
		};

		const data = buildEpub(novel.name, epubChapters, appendix, novel.language);
		try {
			const result = await exportBinaryToFile(data, `${novel.name}.epub`, "EPUB Files", "epub");
			if (result === "success") {
				useUIStore.getState().showToast("EPUB 已导出", "success");
			} else if (result === "fallback") {
				useUIStore.getState().showToast("EPUB 已下载！", "success");
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.errorGeneric("[NovelList]", "EPUB 导出失败:", error);
			useUIStore.getState().showToast(`EPUB 导出失败：${message}`, "error");
		}
	};

	/** 小说管理菜单项 */
	const getManageMenuItems = (novel: Novel): MenuItem[] => [
		{
			label: "导出",
			icon: <Icons.download size={14} />,
			onSelect: () => void handleExportNovel(novel),
		},
		{
			label: "覆盖",
			icon: <Icons.saveOriginal size={14} />,
			onSelect: () => handleOverwriteNovel(novel),
		},
		{
			label: "导出为 EPUB",
			icon: <Icons.book size={14} />,
			onSelect: () => void handleExportEpub(novel),
		},
		{
			label: "更新",
			icon: <Icons.upload size={14} />,
			onSelect: () => handleUpdateNovel(novel),
		},
		{
			label: "删除",
			icon: <Icons.trash2 size={14} />,
			danger: true,
			separatorBefore: true,
			onSelect: () => void handleRemove(novel.id),
		},
	];

	const handleSelect = async (novel: Novel) => {
		if (longPressTriggered.current) {
			longPressTriggered.current = false;
			return;
		}

		let fullText = novel.fullText;
		if (!fullText) {
			// fullText 未持久化到 localStorage，从文件系统或 IndexedDB 恢复
			const fileName = `${novel.name}.txt`;
			// 优先从 Tauri FS 加载
			let content = await loadNovelContent(novel.id, fileName);
			// 如果 Tauri FS 没有，Web 端从 IndexedDB 加载（原生端已落盘）
			if (!content && !isDiskPersistenceEnabled()) {
				content = await loadNovelText(getNovelStorageKey(novel.name));
			}
			if (content) {
				fullText = content;
				// 更新 store 中的 fullText
				useNovelStore.setState((state) => ({
					novels: state.novels.map((n) => (n.id === novel.id ? { ...n, fullText: content } : n)),
				}));
			}
		}

		selectNovel(novel.id);
		const chapters = splitChapters(fullText);
		setChapters(chapters);

		const progress = getReadingProgress(novel.id);
		// 无阅读进度时重置到第一章，避免沿用上一本小说停留在的章节
		setCurrentChapterIndex(progress ? progress.currentChapterIndex : 0);

		if (onNovelSelect) {
			onNovelSelect();
		}
	};

	const handleRemove = async (id: string) => {
		const novel = novels.find((n) => n.id === id);
		setConfirmModal({
			show: true,
			title: "删除小说",
			message: "删除小说前请确认：校对后的小说是否已导出保存？\n\n点击「确定」删除，点击「取消」保留。",
			confirmText: "确定",
			danger: true,
			onConfirm: async () => {
				if (novel) {
					await deleteNovelFromStorage(novel.id, `${novel.name}.txt`);
					if (!isDiskPersistenceEnabled()) {
						await deleteNovelText(getNovelStorageKey(novel.name));
					}
				}
				removeNovel(id);
				setConfirmModal((prev) => ({ ...prev, show: false }));
			},
		});
	};

	return (
		<div className="novel-panel">
			<header className="novel-panel-header">
				<span className="novel-panel-title">
					<Icons.library size={14} />
					小说库
				</span>
				<div className="novel-panel-actions">
					<Tooltip content="导入新小说">
						<IconButton size="sm" label="导入新小说" onClick={handleImport}>
							<Icons.import size={15} />
						</IconButton>
					</Tooltip>
					{__PROOFREADER_WEB__ && (
						<Tooltip content="从服务器目录导入">
							<IconButton size="sm" label="从服务器目录导入" onClick={handleServerImport}>
								<Icons.server size={15} />
							</IconButton>
						</Tooltip>
					)}
					<Tooltip content="刷新列表">
						<IconButton size="sm" label="刷新小说列表" onClick={refreshNovels}>
							<Icons.refresh size={15} />
						</IconButton>
					</Tooltip>
				</div>
			</header>

			<div className="novel-panel-list">
				{novels.length === 0 ? (
					<EmptyState
						icon={<Icons.library size={28} />}
						message="暂无小说"
						hint="点击 + 导入 TXT / EPUB"
					/>
				) : (
					novels.map((novel) => (
						<div
							key={novel.id}
							className={`novel-card${currentNovelId === novel.id ? " is-active" : ""}`}
							onClick={() => handleSelect(novel)}
							role="button"
							tabIndex={0}
							aria-current={currentNovelId === novel.id ? "true" : undefined}
							onKeyDown={(e) => {
								if (e.key === "Enter" || e.key === " ") {
									e.preventDefault();
									handleSelect(novel);
								}
							}}
						>
							{novel.cover && (
								<img className="novel-card-cover" src={novel.cover} alt="" />
							)}
							<div className="novel-card-main">
								<div className="novel-card-title-row">
									<div className="novel-card-name" title={novel.name}>
										{novel.name}
									</div>
									<span
										className={`novel-card-status${novel.status === "completed" ? " is-completed" : ""}`}
									>
										{novel.status === "completed" ? "已完结" : "连载中"}
									</span>
								</div>
								<div className="novel-card-meta">
									{novel.author && (
										<span className="novel-card-meta-item" title={`作者：${novel.author}`}>
											<Icons.user size={11} />
											{novel.author}
										</span>
									)}
									<span className="novel-card-meta-item">
										<Icons.file size={11} />
										{formatTextSize(novel.fullText)}
									</span>
									<span className="novel-card-meta-item">
										<Icons.calendar size={11} />
										{formatDateTime(novel.importedAt)}
									</span>
									{novel.lastCacheSaveTime && (
										<span className="novel-card-meta-item" title="已保存缓存">
											<Icons.cache size={11} />
											{formatDateTime(novel.lastCacheSaveTime)}
										</span>
									)}
									{(() => {
										const mark = updateMarks[novel.id];
										if (!mark) return null;
										const pendingCount = mark.pendingEventChapters.length + mark.pendingCharacterChapters.length;
										if (pendingCount === 0) return null;
										const tips: string[] = [];
										if (mark.pendingEventChapters.length > 0) tips.push(`待分析大事记 ${mark.pendingEventChapters.length} 章`);
										if (mark.pendingCharacterChapters.length > 0) tips.push(`待分析角色 ${mark.pendingCharacterChapters.length} 章`);
										return (
											<span className="novel-card-meta-item novel-card-update-mark" title={tips.join("、")}>
												<Icons.sparkle size={11} />
												待分析
											</span>
										);
									})()}
								</div>
							</div>
							<div className="novel-card-actions">
								<IconButton
									size="sm"
									label="小说设置"
									onClick={(e) => {
										e.stopPropagation();
										e.preventDefault();
										setShowCharacterSettings(novel.id);
									}}
								>
									<Icons.settings size={14} />
								</IconButton>
								<DropdownMenu
									align="end"
									items={getManageMenuItems(novel)}
									trigger={
										<button
											type="button"
											className="ui-icon-btn ui-icon-btn--sm"
											aria-label="小说管理"
											title="小说管理"
											onClick={(e) => e.stopPropagation()}
										>
											<Icons.moreHorizontal size={14} />
										</button>
									}
								/>
							</div>
						</div>
					))
				)}
			</div>

			<ConfirmModal
				show={confirmModal.show}
				title={confirmModal.title}
				message={confirmModal.message}
				danger={confirmModal.danger}
				confirmText={confirmModal.confirmText}
				cancelText="取消"
				onConfirm={confirmModal.onConfirm}
				onCancel={() => setConfirmModal((prev) => ({ ...prev, show: false }))}
			/>

			<Dialog
				open={!!updatePreview}
				onClose={() => setUpdatePreview(null)}
				title="更新小说"
				icon={<Icons.upload size={16} />}
				size="md"
				footer={
					<>
						<Button variant="secondary" onClick={() => setUpdatePreview(null)}>
							取消
						</Button>
						<Button variant="primary" onClick={handleConfirmUpdate}>
							确认更新
						</Button>
					</>
				}
			>
				{updatePreview && (() => {
					const { novel, diff } = updatePreview;
					const prevCount = diff.modified.length + diff.unchanged.length + diff.removed.length;
					const newCount = diff.added.length + diff.modified.length + diff.unchanged.length;
					const renderTitles = (label: string, titles: string[], cls: string) => {
						if (titles.length === 0) return null;
						return (
							<div className={`novel-update-group ${cls}`}>
								<div className="novel-update-group-title">
									{label}（{titles.length} 章）
								</div>
								<ul className="novel-update-group-list">
									{titles.map((title) => (
										<li key={title} title={title}>{title}</li>
									))}
								</ul>
							</div>
						);
					};
					return (
						<div className="novel-update-preview">
							<p className="ui-dialog-description">
								《{novel.name}》将从 {prevCount} 章更新为 {newCount} 章。现有角色、大事记与阅读进度会保留，
								新增与变更章节会被标记为「待分析大事记」与「待分析角色」。
							</p>
							<div className="novel-update-stats">
								<span className="novel-update-stat is-added">新增 {diff.added.length} 章</span>
								<span className="novel-update-stat is-modified">变更 {diff.modified.length} 章</span>
								<span className="novel-update-stat is-removed">移除 {diff.removed.length} 章</span>
							</div>
							{renderTitles("新增章节", diff.added.map((c) => c.title), "is-added")}
							{renderTitles("变更章节", diff.modified.map((c) => c.title), "is-modified")}
							{renderTitles("移除章节", diff.removed.map((c) => c.title), "is-removed")}
						</div>
					);
				})()}
			</Dialog>
		</div>
	);
}
