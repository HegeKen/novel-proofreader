// ============================================================
// 主布局 - Apple Liquid Glass Design
// ============================================================
import { useState, useEffect, useCallback, lazy, Suspense } from "react";
import { NovelList } from "./components/NovelList";
import { ChapterNav } from "./components/ChapterNav";
import { ReaderPanel } from "./components/ReaderPanel";
import { ProofreadPanel } from "./components/ProofreadPanel";
import { ScriptPanel } from "./components/ScriptPanel";
import { GlobalSearch } from "./components/GlobalSearch";
import { ToastContainer } from "./components/Toast";
import { CJKVariantsModal } from "./components/CJKVariantsModal";
import { useNovelStore } from "./stores/novelStore";
import { useUIStore } from "./stores/uiStore";
import { useAppMetaStore } from "./stores/appMetaStore";
import { useReadingProgressStore } from "./stores/readingProgressStore";
import { useLocalModelStore } from "./stores/localModelStore";
import { useAIConfigStore } from "./stores/aiConfigStore";
import { useProofreadMetaStore } from "./stores/proofreadMetaStore";
import { splitChapters, chaptersNeedResplit, getChapterDisplayTitle } from "./utils/chapterSplit";
import { decodeTextBuffer } from "./utils/decodeText";
import { prepareNovelText } from "./utils/language";
import { exportToFile, exportBinaryToFile, loadNovelsFromStorage, loadNovelContent, saveNovelToStorage, ensureTxtFilename, exportAllData } from "./utils/fileExport";
import { parseEpub, buildEpub } from "./utils/epub";
import { loadNovelText, saveNovelText, getNovelStorageKey, listNovelKeys } from "./utils/novelStorage";
import { formatDateTime } from "./utils/formatters";
import { parseURLParams, updateURLParams } from "./utils/urlParams";
import { generateId } from "./utils/id";
import { Icons } from "./components/Icons";
import { logger } from "./utils/logger";
import { audioCache } from "./utils/ttsService";
import { useConfigStore } from "./stores/configStore";
import { useCharacterStore } from "./stores/characterStore";
import type { CharacterInfo, NovelEvent } from "./types";
import { getRoleName, RELATION_TYPE_OPTIONS } from "./utils/characterRoles";
import { useMobile } from "./hooks/useMobile";
import { ConfirmModal } from "./components/config/ConfirmModal";
import { FirstRunGuideModal } from "./components/FirstRunGuideModal";
import { Button } from "./components/Button";
import { getCurrentVersion } from "./utils/version";
import { isSecureStorageEncrypted } from "./utils/secureStorage";
import { ErrorBoundary } from "./components/ErrorBoundary";

const ConfigModal = lazy(() => import("./components/ConfigModal").then(m => ({ default: m.ConfigModal })));
type ConfigTab = import("./components/ConfigModal").ConfigTab;
const CharacterSettings = lazy(() => import("./components/CharacterSettings").then(m => ({ default: m.CharacterSettings })));
const RoleplayModal = lazy(() => import("./components/RoleplayModal").then(m => ({ default: m.RoleplayModal })));
const HomePage = lazy(() => import("./components/HomePage").then(m => ({ default: m.HomePage })));
const ServerFilePickerModal = lazy(() => import("./components/ServerFilePickerModal").then(m => ({ default: m.ServerFilePickerModal })));

type RightTab = "proofread" | "task";
type MobileTab = "novels" | "chapters" | "reader" | "task" | "settings" | "roleplay";

const VISITED_KEY = "proofreader_has_visited";

function hasVisited(): boolean {
	try {
		return localStorage.getItem(VISITED_KEY) === "true";
	} catch {
		return false;
	}
}

function markAsVisited(): void {
	try {
		localStorage.setItem(VISITED_KEY, "true");
	} catch {
		logger.warn('App - Failed to save visited state to localStorage');
	}
}

export default function App() {
	const [showHome, setShowHome] = useState<boolean>(() => {
		const params = new URLSearchParams(window.location.search);
		const homeParam = params.get("home");
		// URL 明确指定时优先：home=true 停首页，home=false 进主界面
		if (homeParam === "true") return true;
		if (homeParam === "false") return false;
		// 否则沿用旧规则：首次访问且未带 bookId → 首页，否则进主界面
		return !hasVisited() && !params.has("bookId");
	});
	const novels = useNovelStore((s) => s.novels);
	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const setChapters = useNovelStore((s) => s.setChapters);
	const theme = useUIStore((s) => s.theme);
	const setTheme = useUIStore((s) => s.setTheme);
	const saveCache = useNovelStore((s) => s.saveCache);
	const lastCacheSaveTime = useNovelStore((s) => s.lastCacheSaveTime);
	const chapters = useNovelStore((s) => s.chapters);
	const currentChapterIndex = useNovelStore((s) => s.currentChapterIndex);
	const setCurrentChapterIndex = useNovelStore((s) => s.setCurrentChapterIndex);
	const readingMode = useUIStore((s) => s.readingMode);
	const setReadingMode = useUIStore((s) => s.setReadingMode);
	const selectNovel = useNovelStore((s) => s.selectNovel);
	const showCharacterSettings = useUIStore((s) => s.showCharacterSettings);
	const setShowCharacterSettings = useUIStore((s) => s.setShowCharacterSettings);
	const toastMessages = useUIStore((s) => s.toastMessages);
	const hideToast = useUIStore((s) => s.hideToast);
	const [configOpen, setConfigOpen] = useState(false);
	const [configTab, setConfigTab] = useState<ConfigTab>("ai");
	const openConfig = useCallback((tab: ConfigTab = "ai") => {
		setConfigTab(tab);
		setConfigOpen(true);
	}, []);
	const [showCJKVariantModal, setShowCJKVariantModal] = useState(false);
	// 移动端 header「更多」菜单开合状态
	const [showMobileHeaderMenu, setShowMobileHeaderMenu] = useState(false);
	const localGuideShown = useLocalModelStore((s) => s.localGuideShown);
	const markLocalGuideShown = useLocalModelStore((s) => s.markLocalGuideShown);
	// 首次启动（已进入主界面且未展示过引导）时弹出 AI 模型来源引导；关闭后置为已展示，故可直接派生
	const showLocalGuide = !showHome && !localGuideShown;
	const [showRoleplay, setShowRoleplay] = useState(false);
	const [rightTab, setRightTab] = useState<RightTab>("proofread");
	const [mobileTab, setMobileTab] = useState<MobileTab>("novels");
	const { isMobile, isTablet } = useMobile();

	const [confirmModal, setConfirmModal] = useState<{
		show: boolean;
		title?: string;
		message: string;
		danger?: boolean;
		confirmText?: string;
		cancelText?: string;
		onConfirm: () => void;
		onCancel?: () => void;
	}>({ show: false, message: "", onConfirm: () => {} });

	const handleStartApp = useCallback(() => {
		markAsVisited();
		setShowHome(false);
	}, []);

	useEffect(() => {
		document.documentElement.setAttribute("data-theme", theme);
	}, [theme]);

	// 同步「首页 / 主界面」到 URL，使整页刷新后能回落原页面
	useEffect(() => {
		updateURLParams({ home: showHome ? "true" : "false" });
	}, [showHome]);

	// 非安全上下文（HTTP + 局域网 IP）下 API Key 只能明文保存，启动时提示一次
	useEffect(() => {
		if (isSecureStorageEncrypted()) return;
		useUIStore.getState().showToast(
			"当前为 HTTP 访问，API Key 等敏感配置将以明文保存在浏览器中；建议改用 HTTPS 或 localhost 访问",
			"warning",
			6000,
		);
	}, []);

	const handleCloseLocalGuide = useCallback(() => {
		markLocalGuideShown();
	}, [markLocalGuideShown]);

	const audioCachePersistent = useConfigStore((s) => s.ttsConfig.audioCachePersistent);
	useEffect(() => {
		audioCache.setPersistent(audioCachePersistent);
	}, [audioCachePersistent]);

	// 根据系统语言自动切换窗口标题（仅桌面端生效；productName 为编译期常量无法切换）
	useEffect(() => {
		if (typeof window === "undefined") return;
		const isTauriEnv = "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
		if (!isTauriEnv) return;
		const lang = (navigator.language || "zh-CN").toLowerCase();
		const title = lang.startsWith("zh")
			? "AI排版校对助手 - 智能小说校对工具"
			: "AI Proofreader - Novel Proofreading Tool";
		let cancelled = false;
		import("@tauri-apps/api/window")
			.then(({ getCurrentWindow }) => {
				if (cancelled) return;
				getCurrentWindow().setTitle(title);
			})
			.catch(() => { /* 非 Tauri 环境忽略 */ });
		return () => { cancelled = true; };
	}, []);

	// 从文件系统/IndexedDB 恢复小说全文（因为 fullText 未持久化到 localStorage）
	const restoreFullTextFromStorage = useCallback(async () => {
		const state = useNovelStore.getState();
		const currentNovelId = state.currentNovelId;
		if (state.novels.length === 0) return;

		// Tauri 环境下尝试获取 FS 文件列表（Web 端为空，直接走 IndexedDB 恢复）
		const isTauriEnv = typeof window !== "undefined" && "__TAURI__" in window;
		const storedFileNames = isTauriEnv ? await loadNovelsFromStorage() : [];

		let updated = false;
		const updatedNovels = await Promise.all(state.novels.map(async (novel) => {
			if (novel.fullText) return novel; // 已有全文，跳过
			const fileName = ensureTxtFilename(novel.name);
			// 优先从 Tauri FS 加载（仅 Tauri 且有该文件时）
			let content: string | null = null;
			if (storedFileNames.includes(fileName)) {
				content = await loadNovelContent(fileName);
			}
			// 如果 Tauri FS 没有（或 Web 端），从 IndexedDB 加载
			if (!content) {
				content = await loadNovelText(getNovelStorageKey(novel.name));
			}
			if (!content) return novel;
			updated = true;
			return { ...novel, fullText: content };
		}));

		if (updated) {
			useNovelStore.setState({ novels: updatedNovels });
		}

		// 恢复当前选中小说的章节。
		// 注意：persist 只保存章节结构、清空 content，所以刷新后 chapters 长度不为 0
		// 却没有任何正文，必须按 fullText 重新分章（见 chaptersNeedResplit）。
		const newState = useNovelStore.getState();
		const selectedNovel = (updated ? updatedNovels : state.novels).find(n => n.id === currentNovelId);
		if (selectedNovel?.fullText && chaptersNeedResplit(newState.chapters)) {
			const chapters = splitChapters(selectedNovel.fullText);
			const progress = useReadingProgressStore.getState().getReadingProgress(selectedNovel.id);
			useNovelStore.setState({ chapters });
			if (progress) {
				const index = Math.min(Math.max(progress.currentChapterIndex, 0), Math.max(chapters.length - 1, 0));
				useNovelStore.setState({ currentChapterIndex: index });
			}
		}
	}, []);

	useEffect(() => {
		if (novels.length === 0) {
			// 同时从 Tauri FS 与 IndexedDB 收集小说列表（Web 端依赖 IndexedDB）
			Promise.all([loadNovelsFromStorage(), listNovelKeys()]).then(async ([storedFileNames, idbKeys]) => {
				const names = new Set<string>();
				for (const f of storedFileNames) {
					if (f.toLowerCase().endsWith(".txt")) names.add(f.replace(/\.txt$/i, ""));
				}
				for (const key of idbKeys) {
					// key 格式为 novel:名字
					if (key.startsWith("novel:")) names.add(key.slice("novel:".length));
				}

				if (names.size > 0) {
					const loadedNovels: typeof novels = [];
					for (const name of names) {
						const novelId = generateId("novel");
						loadedNovels.push({
							id: novelId,
							name,
							fullText: '',
							importedAt: Date.now(),
							chapters: [],
						});
					}
					
					if (loadedNovels.length > 0) {
						useNovelStore.setState({
							novels: loadedNovels,
							currentNovelId: loadedNovels[0].id,
						});
						// 设置后触发全文恢复（从 IndexedDB/FS 加载）
						restoreFullTextFromStorage();
					}
				}
			});
		} else if (novels.some((n) => !n.fullText)) {
			restoreFullTextFromStorage();
		}
	}, [novels, restoreFullTextFromStorage]);

	useEffect(() => {
		const params = parseURLParams();
		const bookId = params.bookId;
		if (bookId === undefined) return;

		const trySelect = () => {
			const novel = novels.find(n => n.bookId === bookId);
			if (!novel) {
				logger.info('[App]', `trySelect: bookId=${bookId}, 未找到小说`);
				return false;
			}

			const state = useNovelStore.getState();
			
			logger.info('[App]', `trySelect: bookId=${bookId}, novel.id=${novel.id}, currentNovelId=${state.currentNovelId}, chapters.length=${state.chapters.length}, currentChapterIndex=${state.currentChapterIndex}`);
			
			// 如果已经是当前选中的小说且章节已加载，不需要重新设置
			if (state.currentNovelId === novel.id && state.chapters.length > 0) {
				logger.info('[App]', `trySelect: 已选中当前小说，检查章节是否变化`);
				if (params.chapter !== undefined && params.chapter >= 0 && params.chapter !== state.currentChapterIndex) {
					logger.info('[App]', `trySelect: 章节变化，从 ${state.currentChapterIndex} 切换到 ${params.chapter}`);
					setCurrentChapterIndex(params.chapter);
				} else {
					logger.info('[App]', `trySelect: 章节未变化，保持当前章节 ${state.currentChapterIndex}`);
				}
				return true;
			}

			logger.info('[App]', `trySelect: 选中新小说 ${novel.id}, bookId=${novel.bookId}`);
			selectNovel(novel.id);
			if (novel.fullText) {
				const chapters = splitChapters(novel.fullText);
				logger.info('[App]', `trySelect: 设置章节，共 ${chapters.length} 章`);
				setChapters(chapters);
			} else {
				(async () => {
					const fileName = ensureTxtFilename(novel.name);
					// 优先从 Tauri FS 加载，回退到 IndexedDB
					let content = await loadNovelContent(fileName);
					if (!content) {
						content = await loadNovelText(getNovelStorageKey(novel.name));
					}
					if (content) {
						useNovelStore.setState((state) => ({
							novels: state.novels.map(n => n.id === novel.id ? { ...n, fullText: content } : n),
						}));
						const chapters = splitChapters(content);
						logger.info('[App]', `trySelect: 设置章节，共 ${chapters.length} 章`);
						setChapters(chapters);
					}
				})();
			}
			if (params.chapter !== undefined && params.chapter >= 0) {
				logger.info('[App]', `trySelect: 设置初始章节 ${params.chapter}`);
				setCurrentChapterIndex(params.chapter);
			}
			if (params.readingMode === "true") {
				setReadingMode(true);
			} else {
				setReadingMode(false);
			}
			// URL 明确要求停在首页时，仅恢复小说/章节状态，不强制进入主界面
			if (params.home !== "true") {
				setShowHome(false);
			}
			return true;
		};

		if (novels.length > 0) {
			trySelect();
		} else {
			const checkInterval = setInterval(() => {
				if (trySelect()) {
					clearInterval(checkInterval);
				}
			}, 100);
			const timeout = setTimeout(() => clearInterval(checkInterval), 5000);
			// effect 重跑或组件卸载时清理定时器，避免残留轮询
			return () => {
				clearInterval(checkInterval);
				clearTimeout(timeout);
			};
		}
	}, [novels, selectNovel, setCurrentChapterIndex, setChapters, setReadingMode, setShowHome]);

	useEffect(() => {
		if (!currentNovelId) return;
		const novel = novels.find((n) => n.id === currentNovelId);
		if (!novel) return;

		updateURLParams({
			bookId: novel.bookId,
			chapter: currentChapterIndex,
			readingMode: readingMode ? "true" : "false",
		});
	}, [currentNovelId, currentChapterIndex, readingMode, novels]);

	const handleTitleClick = useCallback((e: React.MouseEvent) => {
		e.preventDefault();
		setShowHome(true);
		if (isMobile) {
			setMobileTab("novels");
		}
	}, [setShowHome, isMobile, setMobileTab]);

	const handleVolumeKey = useCallback(
		(e: KeyboardEvent) => {
			if (!isMobile) return;

			if (e.code === "VolumeUp") {
				e.preventDefault();
				e.stopPropagation();
				if (currentChapterIndex > 0) {
					setCurrentChapterIndex(currentChapterIndex - 1);
				}
			} else if (e.code === "VolumeDown") {
				e.preventDefault();
				e.stopPropagation();
				if (currentChapterIndex < chapters.length - 1) {
					setCurrentChapterIndex(currentChapterIndex + 1);
				}
			}
		},
		[isMobile, currentChapterIndex, chapters.length, setCurrentChapterIndex],
	);

	useEffect(() => {
		window.addEventListener("keydown", handleVolumeKey);
		return () => window.removeEventListener("keydown", handleVolumeKey);
	}, [handleVolumeKey]);

	const handleImport = async () => {
		const input = document.createElement("input");
		input.type = "file";
		input.accept = ".txt,.epub";
		input.onchange = async (e) => {
			const file = (e.target as HTMLInputElement).files?.[0];
			if (!file) return;

			const buffer = await file.arrayBuffer();
			let text: string;
			const isEpub = file.name.toLowerCase().endsWith(".epub");
			if (isEpub) {
				try {
					text = parseEpub(buffer).text;
				} catch (err) {
					logger.errorGeneric('[App]', 'EPUB 解析失败:', err);
					useUIStore.getState().showToast("EPUB 解析失败，请确认文件有效", "error");
					return;
				}
			} else {
				text = decodeTextBuffer(buffer);
			}
			const prepared = prepareNovelText(text, { reflow: !isEpub });
			const chapters = splitChapters(prepared.text);
			setChapters(chapters);
		};
		input.click();
	};

	const handleExportEpub = async () => {
		const novel = novels.find((n) => n.id === currentNovelId);
		if (!novel) return;
		const chapters = splitChapters(novel.fullText).map((ch, i) => ({
			title: getChapterDisplayTitle(ch, i, novel.language),
			content: ch.content,
		}));
		const epubChapters = chapters.length > 0 ? chapters : [{ title: novel.name, content: novel.fullText }];
		// 构建附录：角色信息 + 大事记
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
		const result = await exportBinaryToFile(data, `${novel.name}.epub`, "EPUB Files", "epub");
		if (result === "success") {
			useUIStore.getState().showToast("EPUB 已导出", "success");
		} else if (result === "fallback") {
			useUIStore.getState().showToast("EPUB 已下载！", "success");
		}
	};

	const handleExportAsNew = async () => {
		const novel = novels.find((n) => n.id === currentNovelId);
		if (!novel) return;
		await exportToFile(novel.fullText, `${novel.name}.txt`);
	};

	const handleSaveToOriginal = async () => {
		const novel = novels.find((n) => n.id === currentNovelId);
		if (!novel) return;
		setConfirmModal({
			show: true,
			title: "覆盖原文件",
			message: `确定要覆盖原文件 "${novel.name}" 吗？此操作不可撤销。`,
			danger: true,
			confirmText: "确定覆盖",
			cancelText: "取消",
			onConfirm: async () => {
				const result = await exportToFile(novel.fullText, `${novel.name}.txt`);
				if (result === "success") {
					useUIStore.getState().showToast("文件已成功保存！", "success");
				} else if (result === "fallback") {
					useUIStore.getState().showToast("文件已下载！请手动覆盖原文件。", "success");
				}
				setConfirmModal(prev => ({ ...prev, show: false }));
			},
		});
	};

	const handleExportNovel = async () => {
		const novel = novels.find((n) => n.id === currentNovelId);
		if (!novel) return;
		await exportToFile(novel.fullText, `${novel.name}_edited.txt`);
	};

	const handleSaveCache = async () => {
		saveCache();
		const novel = novels.find((n) => n.id === currentNovelId);
		if (novel?.fullText) {
			await saveNovelToStorage(ensureTxtFilename(novel.name), novel.fullText);
			// 同步到 IndexedDB（Web 端全文持久化依赖 IndexedDB，Tauri 端作为防丢失兜底）
			await saveNovelText(getNovelStorageKey(novel.name), novel.fullText);
		}
		const now = new Date();
		const timeStr = now.toLocaleTimeString("zh-CN", {
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
		logger.file("缓存已保存！", `保存时间：${timeStr}`);
	};

	const handleExportAllData = async () => {
		const novelState = useNovelStore.getState();
		const aiConfigState = useAIConfigStore.getState();
		const metaState = useAppMetaStore.getState();
		const proofreadMetaState = useProofreadMetaStore.getState();

		const baseExportData = {
			novels: novelState.novels,
			aiConfig: aiConfigState.aiConfig,
			apiUsage: metaState.apiUsage,
			novelCategories: metaState.novelCategories,
			readingProgress: useReadingProgressStore.getState().readingProgress,
			dictionary: proofreadMetaState.dictionary,
			exportTime: formatDateTime(Date.now()),
			version: await getCurrentVersion(),
		};

		setConfirmModal({
			show: true,
			title: "安全提示",
			message: "导出包含 API 密钥后，任何获取该文件的人都能使用你的 API Key。\n\n选择「包含密钥」包含敏感信息，选择「脱敏导出」则自动脱敏（推荐）。",
			danger: true,
			confirmText: "包含密钥",
			cancelText: "脱敏导出（推荐）",
			onConfirm: async () => {
				await exportAllData({
					...baseExportData,
					aiConfig: { ...aiConfigState.aiConfig, apiKey: aiConfigState.aiConfig.apiKey },
				});
				setConfirmModal(prev => ({ ...prev, show: false }));
			},
			onCancel: async () => {
				await exportAllData({
					...baseExportData,
					aiConfig: { ...aiConfigState.aiConfig, apiKey: "[REDACTED]" },
				});
				setConfirmModal(prev => ({ ...prev, show: false }));
			},
		});
	};

	const handleMobileTabChange = (tab: MobileTab) => {
		setMobileTab(tab);
		if (tab === "task") {
			setRightTab(tab);
		}
		// 角色扮演页面保留底部 tab 栏：切到其他 tab 时关闭角色扮演
		setShowRoleplay(false);
	};

	return (
		<div className="app">
			{showHome ? (
				<Suspense fallback={null}>
					<ErrorBoundary>
						<HomePage onStart={handleStartApp} />
					</ErrorBoundary>
				</Suspense>
			) : (
				<>
					<header className="app-header">
				<div className="header-left">
					<h1 className="app-title">
						<a href="/" onClick={handleTitleClick} className="app-title-link">
							<img src="/icons/icon.png" alt="" className="app-icon" />
							AI排版校对助手
						</a>
					</h1>
				</div>
				<div className="header-center">
					<Button onClick={handleImport} aria-label="导入 TXT 或 EPUB 文件" icon={<Icons.import size={16} />}>
							导入文件
						</Button>
						{currentNovelId && !isTablet && (
							<>
								<Button onClick={handleExportAsNew} icon={<Icons.save size={16} />}>
									导出修改版本
								</Button>
								<Button onClick={handleExportEpub} title="导出为 EPUB 电子书" icon={<Icons.book size={16} />}>
									导出 EPUB
								</Button>
								<Button
									onClick={handleSaveToOriginal}
									icon={<Icons.fileOutput size={16} />}
								>
									保存到原文件
								</Button>
								<Button
									onClick={handleSaveCache}
									title="手动保存当前进度到缓存"
									icon={<Icons.cache size={16} />}
								>
									保存缓存
									{lastCacheSaveTime && (
										<span className="cache-time">
											(
											{new Date(lastCacheSaveTime).toLocaleTimeString("zh-CN", {
												hour: "2-digit",
												minute: "2-digit",
											})}
											)
										</span>
									)}
								</Button>
								<Button
									onClick={handleExportAllData}
									title="导出所有设置和校对结果"
									icon={<Icons.downloadCloud size={16} />}
								>
									导出全部数据
								</Button>
								{!isMobile && (
									<button
										className="btn"
										onClick={() => setShowRoleplay(true)}
										title="角色扮演"
									>
										<Icons.messageSquare size={16} />
										角色扮演
									</button>
								)}
							</>
						)}
				</div>
				<div className="header-right">
					{(isMobile || isTablet) && currentNovelId ? (
						<>
							<GlobalSearch />
							<Button
								onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
								title={theme === "dark" ? "切换到亮色模式" : "切换到深色模式"}
								aria-label={theme === "dark" ? "切换到亮色模式" : "切换到深色模式"}
								icon={theme === "dark" ? <Icons.sun size={18} /> : <Icons.moon size={18} />}
							>
								{theme === "dark" ? "切换到亮色" : "切换到深色"}
							</Button>
							<Button onClick={() => openConfig()} aria-label="设置" icon={<Icons.bolt size={18} />}>
								设置
							</Button>
							{/* 更多菜单：收纳低频操作 */}
							<div className="header-more-wrapper">
								<Button
									onClick={() => setShowMobileHeaderMenu((v) => !v)}
									aria-label="更多操作"
									icon={<Icons.moreHorizontal size={18} />}
								/>
								{showMobileHeaderMenu && (
									<>
										<div className="header-menu-backdrop" onClick={() => setShowMobileHeaderMenu(false)} />
										<div className="header-more-menu">
											<button className="header-more-item" onClick={() => { handleExportNovel(); setShowMobileHeaderMenu(false); }}>
												<Icons.download size={16} />
												<span>导出整本小说</span>
											</button>
											<button className="header-more-item" onClick={() => { handleExportAsNew(); setShowMobileHeaderMenu(false); }}>
												<Icons.save size={16} />
												<span>导出修改版本</span>
											</button>
											<button className="header-more-item" onClick={() => { handleExportEpub(); setShowMobileHeaderMenu(false); }}>
												<Icons.book size={16} />
												<span>导出 EPUB</span>
											</button>
											<button className="header-more-item" onClick={() => { handleSaveToOriginal(); setShowMobileHeaderMenu(false); }}>
												<Icons.fileOutput size={16} />
												<span>保存到原文件</span>
											</button>
											<button className="header-more-item" onClick={() => { handleSaveCache(); setShowMobileHeaderMenu(false); }}>
												<Icons.cache size={16} />
												<span>保存缓存</span>
											</button>
											<button className="header-more-item" onClick={() => { handleExportAllData(); setShowMobileHeaderMenu(false); }}>
												<Icons.downloadCloud size={16} />
												<span>导出全部数据</span>
											</button>
											<button className="header-more-item" onClick={() => { setShowRoleplay(true); setShowMobileHeaderMenu(false); }}>
												<Icons.messageSquare size={16} />
												<span>角色扮演</span>
											</button>
										</div>
									</>
								)}
							</div>
						</>
					) : (
						<>
							<Button
								onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
								title={theme === "dark" ? "切换到亮色模式" : "切换到深色模式"}
								aria-label={theme === "dark" ? "切换到亮色模式" : "切换到深色模式"}
								icon={theme === "dark" ? <Icons.sun size={18} /> : <Icons.moon size={18} />}
							>
								{theme === "dark" ? "切换到亮色" : "切换到深色"}
							</Button>
							<GlobalSearch />
							<Button onClick={() => openConfig()} aria-label="设置" icon={<Icons.bolt size={18} />}>
								设置
							</Button>
						</>
					)}
				</div>
			</header>

			<div className={`app-body ${isMobile && readingMode ? "app-body-reading-mode" : ""}`}>
				<aside
					className={`app-novel-list ${isMobile && mobileTab === "novels" ? "mobile-active" : ""} ${!isMobile && readingMode ? "hidden-panel" : ""}`}
				>
					<NovelList
						onNovelSelect={() => isMobile && setMobileTab("chapters")}
					/>
				</aside>

				<aside
					className={`app-sidebar ${isMobile && mobileTab === "chapters" ? "mobile-active" : ""} ${!isMobile && readingMode ? "hidden-panel" : ""}`}
				>
					<ChapterNav
						onChapterSelect={() => isMobile && setMobileTab("reader")}
						onOpenCJKVariantScan={() => setShowCJKVariantModal(true)}
					/>
				</aside>

				<main
					className={`app-main ${rightTab === "task" ? "task-mode" : ""} ${isMobile && mobileTab === "reader" ? "mobile-fullscreen" : isMobile ? "hidden" : ""} ${!isMobile && readingMode ? "" : ""}`}
				>
					{isMobile && mobileTab === "reader" && (
						<div className="mobile-reader-proofread">
							<div className="mobile-reader-section">
								<ReaderPanel showReadingModeToggle={true} isMobile={isMobile} onOpenEmotionSettings={() => openConfig("emotion")} />
							</div>

							{!readingMode && (
								<div className="mobile-proofread-section">
									<div className="right-content">
										<ProofreadPanel />
									</div>
								</div>
							)}
						</div>
					)}
					{!isMobile && <ReaderPanel showReadingModeToggle={true} isMobile={isMobile} onOpenEmotionSettings={() => openConfig("emotion")} />}
				</main>

				<aside
					className={`app-right ${rightTab === "task" ? "task-mode" : ""} ${isMobile && mobileTab === "task" ? "mobile-active" : ""} ${!isMobile && readingMode ? "hidden-panel" : ""}`}
				>
					{isMobile && mobileTab === "task" ? (
						<ScriptPanel />
					) : (
						<>
							<div className="right-tabs">
								<button
									className={`tab-btn ${rightTab === "proofread" ? "active" : ""}`}
									onClick={() => setRightTab("proofread")}
								>
									<Icons.search size={16} />
									校对检测
								</button>
								<button
									className={`tab-btn ${rightTab === "task" ? "active" : ""}`}
									onClick={() => setRightTab("task")}
								>
									<Icons.script size={16} />
									剧本改编
								</button>
							</div>
							<div className="right-content">
								{rightTab === "proofread" ? <ProofreadPanel /> : <ScriptPanel />}
							</div>
						</>
					)}
				</aside>
			</div>

			{isMobile && !(readingMode && mobileTab === "reader") && (
				<>
					<div className="mobile-tab-bar" role="tablist">
						<button
							className={`mobile-tab-btn ${mobileTab === "novels" ? "active" : ""}`}
							onClick={() => handleMobileTabChange("novels")}
							role="tab"
							aria-selected={mobileTab === "novels"}
							aria-label="小说列表"
						>
							<Icons.library size={18} />
							<span>小说</span>
						</button>
						<button
							className={`mobile-tab-btn ${mobileTab === "chapters" ? "active" : ""}`}
							onClick={() => handleMobileTabChange("chapters")}
							role="tab"
							aria-selected={mobileTab === "chapters"}
							aria-label="章节导航"
						>
							<Icons.list size={18} />
							<span>章节</span>
						</button>
						<button
							className={`mobile-tab-btn ${mobileTab === "reader" ? "active" : ""}`}
							onClick={() => handleMobileTabChange("reader")}
							role="tab"
							aria-selected={mobileTab === "reader"}
							aria-label="阅读校对"
						>
							<Icons.book size={18} />
							<span>阅读</span>
						</button>
						<button
							className={`mobile-tab-btn ${mobileTab === "task" ? "active" : ""}`}
							onClick={() => handleMobileTabChange("task")}
							role="tab"
							aria-selected={mobileTab === "task"}
							aria-label="剧本改编"
						>
							<Icons.script size={18} />
							<span>剧本</span>
						</button>
						{currentNovelId && (
							<button
								className={`mobile-tab-btn ${showRoleplay ? "active" : ""}`}
								onClick={() => { setMobileTab("roleplay"); setShowRoleplay(true); }}
								role="tab"
								aria-selected={showRoleplay}
								aria-label="角色扮演"
							>
								<Icons.messageSquare size={18} />
								<span>角色</span>
							</button>
						)}
					</div>
					
				</>
			)}

			<Suspense fallback={null}>
				{/* key 随开关变化重挂载，崩溃后重新打开可自愈；fallback=null 避免弹窗崩溃导致整页白屏 */}
				<ErrorBoundary key={String(configOpen)} fallback={null}>
					<ConfigModal open={configOpen} initialTab={configTab} onClose={() => setConfigOpen(false)} />
				</ErrorBoundary>
			</Suspense>
			<FirstRunGuideModal
				open={showLocalGuide}
				onClose={handleCloseLocalGuide}
				onOpenConfig={() => openConfig("ai")}
			/>
			<CJKVariantsModal
				open={showCJKVariantModal}
				onClose={() => setShowCJKVariantModal(false)}
			/>
			{showCharacterSettings && (
				<Suspense fallback={null}>
					<ErrorBoundary fallback={null}>
						<CharacterSettings
							novelId={showCharacterSettings}
							novelName={novels.find(n => n.id === showCharacterSettings)?.name || ""}
							onClose={() => setShowCharacterSettings(null)}
						/>
					</ErrorBoundary>
				</Suspense>
			)}
			{currentNovelId && showRoleplay && (
				<Suspense fallback={null}>
					<ErrorBoundary fallback={null}>
						<RoleplayModal
							novelId={currentNovelId}
							novelName={novels.find((n) => n.id === currentNovelId)?.name ?? ""}
							show={showRoleplay}
							isMobile={isMobile}
							onClose={() => setShowRoleplay(false)}
						/>
					</ErrorBoundary>
				</Suspense>
			)}
			<Suspense fallback={null}>
				<ServerFilePickerModal />
			</Suspense>
			<ToastContainer
				messages={toastMessages}
				onClose={hideToast}
			/>
			<ConfirmModal
				show={confirmModal.show}
				title={confirmModal.title}
				message={confirmModal.message}
				danger={confirmModal.danger}
				confirmText={confirmModal.confirmText}
				cancelText={confirmModal.cancelText}
				onConfirm={() => {
					confirmModal.onConfirm();
					setConfirmModal(prev => ({ ...prev, show: false }));
				}}
				onCancel={() => {
					if (confirmModal.onCancel) confirmModal.onCancel();
					else setConfirmModal(prev => ({ ...prev, show: false }));
				}}
			/>
		</>
	)}

		</div>
	);
}