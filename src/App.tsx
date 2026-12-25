// ============================================================
// 主布局 - Apple Liquid Glass Design
// ============================================================
import { useState, useEffect, useCallback, useRef, lazy, Suspense } from "react";
import { NovelList } from "./components/NovelList";
import { ChapterNav } from "./components/ChapterNav";
import { ReaderPanel } from "./components/ReaderPanel";
import { ProofreadPanel } from "./components/ProofreadPanel";
import { ScriptPanel } from "./components/ScriptPanel";
import { GlobalSearch } from "./components/GlobalSearch";
import { ToastContainer } from "./components/Toast";
import { CJKVariantsModal } from "./components/CJKVariantsModal";
import { useNovelStore, hydrateScriptResults } from "./stores/novelStore";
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
import { useCharacterStore, restoreCharacterStoreBackup } from "./stores/characterStore";
import { isDiskPersistenceEnabled } from "./utils/diskPersistence";
import { hasNovelScopedStateOnDisk } from "./utils/novelScopedPersistence";
import { restoreAllStoresFromDisk } from "./utils/storeDiskRegistry";
import type { CharacterInfo, NovelEvent } from "./types";
import { getRoleName, RELATION_TYPE_OPTIONS } from "./utils/characterRoles";
import { useMobile } from "./hooks/useMobile";
import { ConfirmModal } from "./components/config/ConfirmModal";
import { ModelLoadPromptModal } from "./components/ModelLoadPromptModal";
import { useModelLoadPromptStore } from "./stores/modelLoadPromptStore";
import { cancelModelLoad } from "./utils/modelLoadGate";
import { FirstRunGuideModal } from "./components/FirstRunGuideModal";
import { Button } from "./components/Button";
import { DropdownMenu, TooltipProvider } from "./components/ui";
import { getCurrentVersion } from "./utils/version";
import { isSecureStorageEncrypted } from "./utils/secureStorage";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { getBuildTarget } from "./lib/backend/runtime";
import { runBackHandlers, setFallbackBackHandler } from "./utils/mobileBack";
import { openExternalLink } from "./utils/openExternalLink";

const ConfigModal = lazy(() => import("./components/ConfigModal").then(m => ({ default: m.ConfigModal })));
type ConfigTab = import("./components/ConfigModal").ConfigTab;
const CharacterSettings = lazy(() => import("./components/CharacterSettings").then(m => ({ default: m.CharacterSettings })));
const RoleplayModal = lazy(() => import("./components/RoleplayModal").then(m => ({ default: m.RoleplayModal })));
const AudiobookPanel = lazy(() => import("./components/AudiobookPanel").then(m => ({ default: m.AudiobookPanel })));
const HomePage = lazy(() => import("./components/HomePage").then(m => ({ default: m.HomePage })));
const ServerFilePickerModal = lazy(() => import("./components/ServerFilePickerModal").then(m => ({ default: m.ServerFilePickerModal })));

type RightTab = "proofread" | "task";
type MobileTab = "novels" | "chapters" | "reader" | "task" | "more" | "settings" | "roleplay" | "audiobook";

/** 真实页面级 tab（含更多 / 配音 / 角色扮演，均进入返回历史） */
const REAL_MOBILE_TABS: MobileTab[] = ["novels", "chapters", "reader", "task", "more", "settings", "roleplay", "audiobook"];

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
	// 小说设置关闭后若仍有最小化长任务，保活组件以保留悬浮窗与任务进度
	const [settingsHasMinimizedTask, setSettingsHasMinimizedTask] = useState(false);
	const [settingsKeepAliveId, setSettingsKeepAliveId] = useState<string | null>(null);
	const handleSettingsBackgroundTaskChange = useCallback((hasMinimizedTask: boolean, novelId: string) => {
		setSettingsHasMinimizedTask(hasMinimizedTask);
		setSettingsKeepAliveId(hasMinimizedTask ? novelId : null);
	}, []);
	const settingsHostNovelId = showCharacterSettings ?? (settingsHasMinimizedTask ? settingsKeepAliveId : null);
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
	const [showAudiobook, setShowAudiobook] = useState(false);
	const [rightTab, setRightTab] = useState<RightTab>("proofread");
	const [mobileTab, setMobileTab] = useState<MobileTab>("novels");
	const { isMobile, isTablet } = useMobile();

	// ── 移动端返回键导航 ──
	const mobileTabRef = useRef<MobileTab>("novels");
	/** 页面级 tab 历史，用于逐级返回 */
	const mobileTabHistoryRef = useRef<MobileTab[]>([]);
	/** 上次按返回键的时间，用于双击退出 */
	const lastBackAtRef = useRef(0);

	useEffect(() => {
		mobileTabRef.current = mobileTab;
	}, [mobileTab]);

	// 原生端启动时从 Documents 各分类文件恢复 Store；网页端恢复 localStorage/IndexedDB 备份
	useEffect(() => {
		void (async () => {
			if (!isDiskPersistenceEnabled()) {
				await restoreCharacterStoreBackup();
				return;
			}
			// 首次启用磁盘存储时，若磁盘与本地缓存均无角色数据，则尝试迁移旧版 IndexedDB 配额备份
			const hasCharacterDisk = await hasNovelScopedStateOnDisk("novel-proofreader-characters");
			let hasCharacterLocal = false;
			try {
				hasCharacterLocal = !!localStorage.getItem("novel-proofreader-characters");
			} catch {
				// 忽略本地缓存读取失败
			}
			await restoreAllStoresFromDisk();
			if (!hasCharacterDisk && !hasCharacterLocal) {
				await restoreCharacterStoreBackup();
			}
		})();
	}, []);

	const switchMobileTab = useCallback((tab: MobileTab, recordHistory = true) => {
		const current = mobileTabRef.current;
		if (tab === current) return;
		if (recordHistory && REAL_MOBILE_TABS.includes(current)) {
			mobileTabHistoryRef.current.push(current);
			if (mobileTabHistoryRef.current.length > 20) mobileTabHistoryRef.current.shift();
		}
		mobileTabRef.current = tab;
		setMobileTab(tab);
	}, []);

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
				getCurrentWindow().setTitle(title).catch(() => { /* 窗口已关闭等场景忽略 */ });
			})
			.catch(() => { /* 非 Tauri 环境忽略 */ });
		return () => { cancelled = true; };
	}, []);

	// 从文件系统/IndexedDB 恢复小说全文（因为 fullText 未持久化到 localStorage）
	const restoreFullTextFromStorage = useCallback(async () => {
		const state = useNovelStore.getState();
		const currentNovelId = state.currentNovelId;
		if (state.novels.length === 0) return;

		// 恢复当前小说的剧本结果（存于 IndexedDB，localStorage 只放元数据）
		if (currentNovelId) void hydrateScriptResults(currentNovelId);

		// 原生端从磁盘读取小说文件列表（Web 端不走磁盘，直接走 IndexedDB 恢复）
		const storedFiles = isDiskPersistenceEnabled() ? ((await loadNovelsFromStorage()) ?? []) : [];

		let updated = false;
		const updatedNovels = await Promise.all(state.novels.map(async (novel) => {
			if (novel.fullText) return novel; // 已有全文，跳过
			const fileName = ensureTxtFilename(novel.name);
			// 优先从 Tauri FS 加载（仅 Tauri 且存在该小说对应文件时）
			let content: string | null = null;
			if (storedFiles.some((file) => file.fileName === fileName && (file.novelId === null || file.novelId === novel.id))) {
				content = await loadNovelContent(novel.id, fileName);
			}
			// 如果 Tauri FS 没有（或 Web 端），从 IndexedDB 加载（原生端已落盘，不再读写 IndexedDB）
			if (!content && !isDiskPersistenceEnabled()) {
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
			// 原生端从磁盘、网页端从 IndexedDB 收集小说列表
			Promise.all([
				loadNovelsFromStorage(),
				isDiskPersistenceEnabled() ? Promise.resolve<string[]>([]) : listNovelKeys(),
			]).then(async ([storedFiles, idbKeys]) => {
				// 小说名 → novelId（优先使用磁盘目录中的 id，旧版扁平文件为 null 时再生成）
				const nameToId = new Map<string, string | null>();
				for (const file of storedFiles ?? []) {
					if (!file.fileName.toLowerCase().endsWith(".txt")) continue;
					const name = file.fileName.replace(/\.txt$/i, "");
					if (!nameToId.has(name) || file.novelId) nameToId.set(name, file.novelId);
				}
				for (const key of idbKeys) {
					// key 格式为 novel:名字
					if (key.startsWith("novel:")) {
						const name = key.slice("novel:".length);
						if (!nameToId.has(name)) nameToId.set(name, null);
					}
				}

				if (nameToId.size > 0) {
					const loadedNovels: typeof novels = [];
					for (const [name, existingId] of nameToId) {
						const novelId = existingId ?? generateId("novel");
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
					// 优先从 Tauri FS 加载，Web 端回退到 IndexedDB
					let content = await loadNovelContent(novel.id, fileName);
					if (!content && !isDiskPersistenceEnabled()) {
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
			} else {
				// URL 未指定章节时恢复该小说的阅读进度，无进度则回到第一章
				const progress = useReadingProgressStore.getState().getReadingProgress(novel.id);
				logger.info('[App]', `trySelect: 未指定章节，恢复章节 ${progress ? progress.currentChapterIndex : 0}`);
				setCurrentChapterIndex(progress ? progress.currentChapterIndex : 0);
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
			mobileTabHistoryRef.current = [];
			switchMobileTab("novels", false);
		}
	}, [setShowHome, isMobile, switchMobileTab]);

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
		try {
			const result = await exportBinaryToFile(data, `${novel.name}.epub`, "EPUB Files", "epub");
			if (result === "success") {
				useUIStore.getState().showToast("EPUB 已导出", "success");
			} else if (result === "fallback") {
				useUIStore.getState().showToast("EPUB 已下载！", "success");
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.errorGeneric('[App]', 'EPUB 导出失败:', error);
			useUIStore.getState().showToast(`EPUB 导出失败：${message}`, "error");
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
			await saveNovelToStorage(novel.id, ensureTxtFilename(novel.name), novel.fullText);
			// 网页端同步到 IndexedDB（原生端已直接落盘，不再写 IndexedDB）
			if (!isDiskPersistenceEnabled()) {
				await saveNovelText(getNovelStorageKey(novel.name), novel.fullText);
			}
		}
		const now = new Date();
		const timeStr = now.toLocaleTimeString("zh-CN", {
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
		logger.file("缓存已保存！", `保存时间：${timeStr}`);
		useUIStore.getState().showToast(`缓存已保存（${timeStr}）`, "success");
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

	/** 关闭配音 / 角色 tab 时逐级返回上一个页面级 tab */
	const closePanelTab = useCallback(() => {
		const previous = mobileTabHistoryRef.current.pop();
		switchMobileTab(previous ?? "reader", false);
	}, [switchMobileTab]);

	const closeAudiobook = useCallback(() => {
		if (isMobile) closePanelTab();
		else setShowAudiobook(false);
	}, [isMobile, closePanelTab]);

	const closeRoleplay = useCallback(() => {
		if (isMobile) closePanelTab();
		else setShowRoleplay(false);
	}, [isMobile, closePanelTab]);

	const handleMobileTabChange = (tab: MobileTab) => {
		switchMobileTab(tab);
		if (tab === "task") {
			setRightTab(tab);
		}
	};

	// 角色扮演 / 剧本改编属于「更多」下的页面级入口，底部「更多」保持高亮
	const moreTabActive = mobileTab === "more" || mobileTab === "roleplay" || mobileTab === "task";

	// 返回键兜底：依次关闭弹窗浮层 → 退出阅读模式 → 回退 tab
	const handleAppBack = useCallback((): boolean => {
		// 内置模型加载确认弹窗置顶，返回键等价于取消任务
		if (useModelLoadPromptStore.getState().open) {
			cancelModelLoad();
			return true;
		}
		if (confirmModal.show) {
			if (confirmModal.onCancel) confirmModal.onCancel();
			else setConfirmModal((prev) => ({ ...prev, show: false }));
			return true;
		}
		if (configOpen) {
			setConfigOpen(false);
			return true;
		}
		if (showLocalGuide) {
			handleCloseLocalGuide();
			return true;
		}
		if (showCJKVariantModal) {
			setShowCJKVariantModal(false);
			return true;
		}
		if (showCharacterSettings) {
			setShowCharacterSettings(null);
			return true;
		}
		if (!isMobile && showAudiobook) {
			closeAudiobook();
			return true;
		}
		if (!isMobile && showRoleplay) {
			closeRoleplay();
			return true;
		}
		if (showMobileHeaderMenu) {
			setShowMobileHeaderMenu(false);
			return true;
		}
		if (readingMode) {
			setReadingMode(false);
			return true;
		}
		const previous = mobileTabHistoryRef.current.pop();
		if (previous) {
			switchMobileTab(previous, false);
			return true;
		}
		return false;
	}, [
		confirmModal,
		configOpen,
		showLocalGuide,
		handleCloseLocalGuide,
		showCJKVariantModal,
		showCharacterSettings,
		setShowCharacterSettings,
		isMobile,
		showAudiobook,
		closeAudiobook,
		showRoleplay,
		closeRoleplay,
		showMobileHeaderMenu,
		readingMode,
		setReadingMode,
		switchMobileTab,
	]);

	useEffect(() => {
		setFallbackBackHandler(handleAppBack);
		return () => setFallbackBackHandler(null);
	}, [handleAppBack]);

	// 移动端外链统一交给系统浏览器：避免 target="_blank" 在应用 WebView 内导航后无法返回
	useEffect(() => {
		if (getBuildTarget() !== "android") return;
		const handleExternalLinkClick = (event: MouseEvent) => {
			if (event.defaultPrevented) return;
			const target = event.target;
			if (!(target instanceof Element)) return;
			const anchor = target.closest("a[href]");
			if (!(anchor instanceof HTMLAnchorElement)) return;
			if (!/^https?:\/\//i.test(anchor.getAttribute("href") ?? "")) return;
			event.preventDefault();
			void openExternalLink(anchor.href);
		};
		document.addEventListener("click", handleExternalLinkClick, true);
		return () => document.removeEventListener("click", handleExternalLinkClick, true);
	}, []);

	// Android 返回键：注册后接管系统默认行为，连续两次返回退出 App
	useEffect(() => {
		if (getBuildTarget() !== "android") return;
		let unregister: (() => Promise<void>) | null = null;
		let disposed = false;
		void import("@tauri-apps/api/app")
			.then(async ({ onBackButtonPress, exit }) => {
				const handle = await onBackButtonPress(() => {
					if (runBackHandlers()) {
						lastBackAtRef.current = 0;
						return;
					}
					const now = Date.now();
					if (now - lastBackAtRef.current < 2000) {
						lastBackAtRef.current = 0;
						void exit(0);
						return;
					}
					lastBackAtRef.current = now;
					useUIStore.getState().showToast("再按一次返回退出应用", "info");
				});
				if (disposed) {
					void handle.unregister();
					return;
				}
				unregister = () => handle.unregister();
			})
			.catch((error: unknown) => {
				logger.errorGeneric("[Back]", "注册返回键监听失败:", error);
			});
		return () => {
			disposed = true;
			if (unregister) void unregister();
		};
	}, []);

	return (
		<TooltipProvider>
			<div className={`shell${__PROOFREADER_WEB__ ? " shell--web" : ""}`}>
				{showHome ? (
					<Suspense fallback={null}>
						<ErrorBoundary>
							<HomePage onStart={handleStartApp} />
						</ErrorBoundary>
					</Suspense>
				) : (
					<>
						<header className="shell-header">
							<a href="/" onClick={handleTitleClick} className="shell-brand">
								<img src="/icons/icon.png" alt="" />
								<span className="shell-brand-name">AI排版校对助手</span>
							</a>
							<div className="shell-spacer" />
							<div className="shell-actions">
								{!isMobile && (
									<Button
										variant="ghost"
										size="sm"
										onClick={handleImport}
										icon={<Icons.import size={15} />}
									>
										导入
									</Button>
								)}
								{currentNovelId && !isMobile && !isTablet && (
									<>
										<div className="shell-actions-divider" />
										<Button
											variant="ghost"
											size="sm"
											onClick={handleExportAsNew}
											icon={<Icons.save size={15} />}
										>
											导出修改版
										</Button>
										<Button
											variant="ghost"
											size="sm"
											onClick={handleExportEpub}
											title="导出为 EPUB 电子书"
											icon={<Icons.book size={15} />}
										>
											导出 EPUB
										</Button>
										<Button
											variant="ghost"
											size="sm"
											onClick={handleSaveToOriginal}
											icon={<Icons.fileOutput size={15} />}
										>
											存回原文件
										</Button>
										<Button
											variant="ghost"
											size="sm"
											onClick={handleSaveCache}
											title="手动保存当前进度到缓存"
											icon={<Icons.cache size={15} />}
										>
											保存缓存
											{lastCacheSaveTime && (
												<span className="shell-cache-time">
													{new Date(lastCacheSaveTime).toLocaleTimeString("zh-CN", {
														hour: "2-digit",
														minute: "2-digit",
													})}
												</span>
											)}
										</Button>
										{!isMobile && (
											<>
												<Button
													variant="ghost"
													size="sm"
													onClick={() => setShowAudiobook(true)}
													title="有声书配音编排"
													icon={<Icons.bookAudio size={15} />}
												>
													有声书
												</Button>
												<Button
													variant="ghost"
													size="sm"
													onClick={() => setShowRoleplay(true)}
													title="角色扮演"
													icon={<Icons.messageSquare size={15} />}
												>
													角色扮演
												</Button>
											</>
										)}
									</>
								)}
							</div>
							<div className="shell-tools">
								{!isMobile && <GlobalSearch />}
								{isMobile && (
									<Button
										variant="ghost"
										size="sm"
										onClick={handleSaveCache}
										title="手动保存当前进度到缓存"
										aria-label="保存缓存"
										icon={<Icons.cache size={16} />}
									/>
								)}
								<Button
									variant="ghost"
									size="sm"
									onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
									title={theme === "dark" ? "切换到亮色模式" : "切换到深色模式"}
									aria-label={theme === "dark" ? "切换到亮色模式" : "切换到深色模式"}
									icon={theme === "dark" ? <Icons.sun size={16} /> : <Icons.moon size={16} />}
								>
									{!isMobile && (theme === "dark" ? "亮色" : "深色")}
								</Button>
								<Button
									variant="ghost"
									size="sm"
									onClick={() => openConfig()}
									aria-label="设置"
									title="设置"
									icon={<Icons.settings size={16} />}
								>
									{!isMobile && "设置"}
								</Button>
								{isTablet && currentNovelId && (
									<DropdownMenu
										open={showMobileHeaderMenu}
										onOpenChange={setShowMobileHeaderMenu}
										align="end"
										items={[
											{
												label: "导出整本小说",
												icon: <Icons.download size={15} />,
												onSelect: () => handleExportNovel(),
											},
											{
												label: "导出修改版本",
												icon: <Icons.save size={15} />,
												onSelect: () => handleExportAsNew(),
											},
											{
												label: "导出 EPUB",
												icon: <Icons.book size={15} />,
												onSelect: () => handleExportEpub(),
											},
											{
												label: "保存到原文件",
												icon: <Icons.fileOutput size={15} />,
												onSelect: () => handleSaveToOriginal(),
											},
											{
												label: "保存缓存",
												icon: <Icons.cache size={15} />,
												onSelect: () => handleSaveCache(),
											},
											{
												label: "导出全部数据",
												icon: <Icons.downloadCloud size={15} />,
												onSelect: () => handleExportAllData(),
												separatorBefore: true,
											},
											{
												label: "有声书配音",
												icon: <Icons.bookAudio size={15} />,
												onSelect: () => isMobile ? handleMobileTabChange("audiobook") : setShowAudiobook(true),
												separatorBefore: true,
											},
											{
												label: "角色扮演",
												icon: <Icons.messageSquare size={15} />,
												onSelect: () => isMobile ? handleMobileTabChange("roleplay") : setShowRoleplay(true),
											},
										]}
										trigger={
											<button type="button" className="ui-icon-btn ui-icon-btn--sm" aria-label="更多操作">
												<Icons.moreHorizontal size={16} />
											</button>
										}
									/>
								)}
							</div>
						</header>

						<div className={`shell-body${!isMobile && readingMode ? " is-reading" : ""}`}>
							<aside
								className={`shell-side shell-side--novels${isMobile && mobileTab === "novels" ? " is-active" : ""}`}
							>
								<NovelList onNovelSelect={() => isMobile && switchMobileTab("chapters")} />
							</aside>

							<aside
								className={`shell-side shell-side--chapters${isMobile && mobileTab === "chapters" ? " is-active" : ""}`}
							>
								<ChapterNav
									onChapterSelect={() => isMobile && switchMobileTab("reader")}
									onOpenCJKVariantScan={() => setShowCJKVariantModal(true)}
								/>
							</aside>

							<main className={`shell-main${isMobile && mobileTab === "reader" ? " is-active" : ""}`}>
								{isMobile && mobileTab === "reader" ? (
									<div className="mobile-workspace">
										<div className="mobile-workspace-reader">
											<ReaderPanel
												showReadingModeToggle={true}
												isMobile={isMobile}
												onOpenEmotionSettings={() => openConfig("emotion")}
											/>
										</div>
										{!readingMode && (
											<div className="mobile-workspace-proof">
												<ProofreadPanel />
											</div>
										)}
									</div>
								) : (
									<ReaderPanel
										showReadingModeToggle={true}
										isMobile={isMobile}
										onOpenEmotionSettings={() => openConfig("emotion")}
									/>
								)}
							</main>

							<aside
								className={`shell-aside${isMobile && mobileTab === "task" ? " is-active" : ""}`}
							>
								{isMobile && mobileTab === "task" ? (
									<ScriptPanel />
								) : (
									<>
										<div className="shell-aside-tabs" role="tablist">
											<button
												className={`shell-aside-tab${rightTab === "proofread" ? " is-active" : ""}`}
												onClick={() => setRightTab("proofread")}
												role="tab"
												aria-selected={rightTab === "proofread"}
											>
												<Icons.search size={15} />
												校对检测
											</button>
											<button
												className={`shell-aside-tab${rightTab === "task" ? " is-active" : ""}`}
												onClick={() => setRightTab("task")}
												role="tab"
												aria-selected={rightTab === "task"}
											>
												<Icons.script size={15} />
												剧本改编
											</button>
										</div>
										<div className="shell-aside-content">
											{rightTab === "proofread" ? <ProofreadPanel /> : <ScriptPanel />}
										</div>
									</>
								)}
							</aside>

							{/* 移动端：配音 / 角色作为真实页面级 tab，仅激活时挂载 */}
							{isMobile && currentNovelId && mobileTab === "audiobook" && (
								<div className="shell-embed is-active">
									<Suspense fallback={null}>
										<ErrorBoundary name="配音面板" fallbackLabel="配音面板">
											<AudiobookPanel
												novelId={currentNovelId}
												novelName={novels.find((n) => n.id === currentNovelId)?.name ?? ""}
												onClose={closeAudiobook}
												inline
											/>
										</ErrorBoundary>
									</Suspense>
								</div>
							)}
							{isMobile && currentNovelId && mobileTab === "roleplay" && (
								<div className="shell-embed is-active">
									<Suspense fallback={null}>
										<ErrorBoundary name="角色扮演" fallbackLabel="角色扮演">
											<RoleplayModal
												novelId={currentNovelId}
												novelName={novels.find((n) => n.id === currentNovelId)?.name ?? ""}
												show
												isMobile={isMobile}
												onClose={closeRoleplay}
												inline
											/>
										</ErrorBoundary>
									</Suspense>
								</div>
							)}
						{isMobile && mobileTab === "more" && (
							<div className="shell-embed is-active mobile-more">
								<h1 className="mobile-more-title">更多</h1>
								<div className="mobile-more-group">
									<button type="button" className="mobile-more-item" onClick={() => void handleImport()}>
										<Icons.import size={18} />
										<span className="mobile-more-item-label">导入小说</span>
										<Icons.chevronRight size={16} />
									</button>
									<button
										type="button"
										className="mobile-more-item"
										onClick={() => handleMobileTabChange("task")}
									>
										<Icons.script size={18} />
										<span className="mobile-more-item-label">剧本改编</span>
										<Icons.chevronRight size={16} />
									</button>
								</div>
							{currentNovelId && (
								<div className="mobile-more-group">
									<button type="button" className="mobile-more-item" onClick={() => handleMobileTabChange("audiobook")}>
										<Icons.bookAudio size={18} />
										<span className="mobile-more-item-label">有声书配音</span>
										<Icons.chevronRight size={16} />
									</button>
									<button type="button" className="mobile-more-item" onClick={() => handleMobileTabChange("roleplay")}>
										<Icons.messageSquare size={18} />
										<span className="mobile-more-item-label">角色扮演</span>
										<Icons.chevronRight size={16} />
									</button>
								</div>
							)}
							{currentNovelId && (
								<div className="mobile-more-group">
									<button type="button" className="mobile-more-item" onClick={() => void handleExportAsNew()}>
										<Icons.save size={18} />
										<span className="mobile-more-item-label">导出修改版</span>
										<Icons.chevronRight size={16} />
									</button>
									<button type="button" className="mobile-more-item" onClick={() => void handleExportEpub()}>
										<Icons.book size={18} />
										<span className="mobile-more-item-label">导出 EPUB</span>
										<Icons.chevronRight size={16} />
									</button>
									<button type="button" className="mobile-more-item" onClick={() => void handleSaveToOriginal()}>
										<Icons.fileOutput size={18} />
										<span className="mobile-more-item-label">保存到原文件</span>
										<Icons.chevronRight size={16} />
									</button>
									<button type="button" className="mobile-more-item" onClick={() => void handleSaveCache()}>
										<Icons.cache size={18} />
										<span className="mobile-more-item-label">保存缓存</span>
										<Icons.chevronRight size={16} />
									</button>
									<button type="button" className="mobile-more-item" onClick={() => void handleExportAllData()}>
										<Icons.downloadCloud size={18} />
										<span className="mobile-more-item-label">导出全部数据</span>
										<Icons.chevronRight size={16} />
									</button>
								</div>
							)}
							<div className="mobile-more-group">
								<button type="button" className="mobile-more-item" onClick={() => openConfig()}>
									<Icons.settings size={18} />
									<span className="mobile-more-item-label">设置</span>
									<Icons.chevronRight size={16} />
								</button>
							</div>
							</div>
						)}
						</div>

						{isMobile && !(readingMode && mobileTab === "reader") && (
							<nav className="shell-mobile-nav" role="tablist">
								<button
									className={`shell-mobile-tab${mobileTab === "novels" ? " is-active" : ""}`}
									onClick={() => handleMobileTabChange("novels")}
									role="tab"
									aria-selected={mobileTab === "novels"}
									aria-label="小说列表"
								>
									<Icons.library size={18} />
									<span>小说</span>
								</button>
								<button
									className={`shell-mobile-tab${mobileTab === "chapters" ? " is-active" : ""}`}
									onClick={() => handleMobileTabChange("chapters")}
									role="tab"
									aria-selected={mobileTab === "chapters"}
									aria-label="章节导航"
								>
									<Icons.list size={18} />
									<span>章节</span>
								</button>
								<button
									className={`shell-mobile-tab${mobileTab === "reader" ? " is-active" : ""}`}
									onClick={() => handleMobileTabChange("reader")}
									role="tab"
									aria-selected={mobileTab === "reader"}
									aria-label="阅读校对"
								>
									<Icons.book size={18} />
									<span>阅读</span>
								</button>
								<button
									className={`shell-mobile-tab${mobileTab === "audiobook" ? " is-active" : ""}`}
									onClick={() => currentNovelId && handleMobileTabChange("audiobook")}
									role="tab"
									aria-selected={mobileTab === "audiobook"}
									aria-label="有声书配音"
								>
									<Icons.headphones size={18} />
									<span>配音</span>
								</button>
								<button
									className={`shell-mobile-tab${moreTabActive ? " is-active" : ""}`}
									onClick={() => handleMobileTabChange("more")}
									role="tab"
									aria-selected={moreTabActive}
									aria-label="更多"
								>
									<Icons.moreHorizontal size={18} />
									<span>更多</span>
								</button>
							</nav>
						)}
					</>
				)}

				<Suspense fallback={null}>
					{/* key 随开关变化重挂载，崩溃后重新打开可自愈；fallback=null 避免弹窗崩溃导致整页白屏 */}
					<ErrorBoundary key={String(configOpen)} name="设置弹窗" fallbackLabel="设置">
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
				{settingsHostNovelId && (
					<Suspense fallback={null}>
						<ErrorBoundary name="角色信息" fallbackLabel="角色信息">
							<CharacterSettings
								novelId={settingsHostNovelId}
								novelName={novels.find((n) => n.id === settingsHostNovelId)?.name || ""}
								visible={!!showCharacterSettings}
								onReopen={() => setShowCharacterSettings(settingsHostNovelId)}
								onBackgroundTaskChange={handleSettingsBackgroundTaskChange}
								onClose={() => setShowCharacterSettings(null)}
							/>
						</ErrorBoundary>
					</Suspense>
				)}
				{!isMobile && currentNovelId && showAudiobook && (
					<Suspense fallback={null}>
						<ErrorBoundary name="配音面板" fallbackLabel="配音面板">
							<AudiobookPanel
								novelId={currentNovelId}
								novelName={novels.find((n) => n.id === currentNovelId)?.name ?? ""}
								onClose={closeAudiobook}
							/>
						</ErrorBoundary>
					</Suspense>
				)}
				{!isMobile && currentNovelId && showRoleplay && (
					<Suspense fallback={null}>
						<ErrorBoundary name="角色扮演" fallbackLabel="角色扮演">
							<RoleplayModal
								novelId={currentNovelId}
								novelName={novels.find((n) => n.id === currentNovelId)?.name ?? ""}
								show={showRoleplay}
								isMobile={isMobile}
								onClose={closeRoleplay}
							/>
						</ErrorBoundary>
					</Suspense>
				)}
				<Suspense fallback={null}>
					<ServerFilePickerModal />
				</Suspense>
				<ModelLoadPromptModal />
				<ToastContainer messages={toastMessages} onClose={hideToast} />
				<ConfirmModal
					show={confirmModal.show}
					title={confirmModal.title}
					message={confirmModal.message}
					danger={confirmModal.danger}
					confirmText={confirmModal.confirmText}
					cancelText={confirmModal.cancelText}
					onConfirm={() => {
						confirmModal.onConfirm();
						setConfirmModal((prev) => ({ ...prev, show: false }));
					}}
					onCancel={() => {
						if (confirmModal.onCancel) confirmModal.onCancel();
						else setConfirmModal((prev) => ({ ...prev, show: false }));
					}}
				/>
			</div>
		</TooltipProvider>
	);
}
