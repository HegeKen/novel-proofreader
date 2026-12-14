// ============================================================
// 最左侧小说列表
// ============================================================
import { useNovelStore } from "../stores/novelStore";
import { useUIStore } from "../stores/uiStore";
import { useReadingProgressStore } from "../stores/readingProgressStore";
import { useState, useRef, useCallback, useEffect } from "react";
import { saveNovelToStorage, deleteNovelFromStorage, loadNovelContent } from "../utils/fileExport";
import { createCharacterTemplate } from "../utils/characterConfigStorage";
import { loadNovelText, saveNovelText, deleteNovelText, getNovelStorageKey } from "../utils/novelStorage";
import { splitChapters } from "../utils/chapterSplit";
import { decodeTextBuffer } from "../utils/decodeText";
import { prepareNovelText } from "../utils/language";
import { parseEpub } from "../utils/epub";
import { logger } from "../utils/logger";
import { formatTextSize, formatDateTime } from "../utils/formatters";
import { EmptyState } from "./EmptyState";
import { Icons } from "./Icons";import { ConfirmModal } from "./config/ConfirmModal";
import { requestServerSelection } from "../stores/filePickerStore";
import { readServerFile } from "../lib/backend/serverFiles";
import { IconButton } from "./ui/button";
import { Tooltip } from "./ui/tooltip";
import type { Novel } from "../types";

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
	const [contextMenu, setContextMenu] = useState<{
		x: number;
		y: number;
		novel: Novel;
	} | null>(null);
	const longPressTriggered = useRef(false);

	const [confirmModal, setConfirmModal] = useState<{
		show: boolean;
		message: string;
		onConfirm: () => void;
	}>({ show: false, message: "", onConfirm: () => {} });
	const importNovelData = async (fileName: string, buffer: ArrayBuffer, isEpub: boolean) => {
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
				return;
			}
		} else {
			text = decodeTextBuffer(buffer);
			novelName = fileName.replace(/\.txt$/i, "");
		}
		// 统一换行符、检测语言，并对英文 txt 清理缩进符/重排软换行
		const prepared = prepareNovelText(text, { reflow: !isEpub });
		text = prepared.text;
		const novel: Novel = {
			id: `novel-${Date.now()}`,
			name: novelName,
			fullText: text,
			language: prepared.language,
			importedAt: Date.now(),
			chapters: [], // 添加空的章节数组以满足类型定义
		};
		addNovel(novel);

		// 保存小说到 storage
		await saveNovelToStorage(`${novel.name}.txt`, text);

		// 同步到 IndexedDB（Web 端全文持久化依赖 IndexedDB，Tauri 端作为防丢失兜底）
		await saveNovelText(getNovelStorageKey(novel.name), text);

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
			let content = await loadNovelContent(fileName);
			// 如果 Tauri FS 没有，从 IndexedDB 加载
			if (!content) {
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
		if (progress) {
			setCurrentChapterIndex(progress.currentChapterIndex);
		}

		if (onNovelSelect) {
			onNovelSelect();
		}
	};

	const handleRemove = async (e: React.MouseEvent, id: string) => {
		e.stopPropagation();
		const novel = novels.find((n) => n.id === id);
		setConfirmModal({
			show: true,
			message: "删除小说前请确认：校对后的小说是否已导出保存？\n\n点击「确定」删除，点击「取消」保留。",
			onConfirm: async () => {
				if (novel) {
					await deleteNovelFromStorage(`${novel.name}.txt`);
					await deleteNovelText(getNovelStorageKey(novel.name));
				}
				removeNovel(id);
				setConfirmModal((prev) => ({ ...prev, show: false }));
			},
		});
	};

	const handleCloseContextMenu = useCallback(() => {
		setContextMenu(null);
	}, []);

	useEffect(() => {
		if (contextMenu) {
			document.addEventListener("click", handleCloseContextMenu);
			return () => document.removeEventListener("click", handleCloseContextMenu);
		}
	}, [contextMenu, handleCloseContextMenu]);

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
						>
							<div className="novel-card-main">
								<div className="novel-card-name" title={novel.name}>
									{novel.name}
								</div>
								<div className="novel-card-meta">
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
								<IconButton
									size="sm"
									label="删除"
									onClick={(e) => handleRemove(e, novel.id)}
								>
									<Icons.close size={14} />
								</IconButton>
							</div>
						</div>
					))
				)}
			</div>

			<ConfirmModal
				show={confirmModal.show}
				title="删除小说"
				message={confirmModal.message}
				danger
				confirmText="确定"
				cancelText="取消"
				onConfirm={confirmModal.onConfirm}
				onCancel={() => setConfirmModal((prev) => ({ ...prev, show: false }))}
			/>
		</div>
	);
}
