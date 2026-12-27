// ============================================================
// 阅读器主面板 — 内部顶栏 / 正文滚动区 / 底部朗读与设置控制
// ============================================================
import { Fragment, useRef, useEffect, useCallback, useState, useMemo } from "react";
import { useNovelStore } from "../stores/novelStore";
import { useUIStore } from "../stores/uiStore";
import { useCharacterStore } from "../stores/characterStore";
import { useProofreadStore } from "../stores/proofreadStore";
import { useTtsStore } from "../stores/ttsStore";
import { useConfigStore } from "../stores/configStore";
import { useReadingProgressStore } from "../stores/readingProgressStore";
import { getNonEmptyParagraphs, isDefaultChapterTitle, getChapterDisplayTitle, buildParagraphIndexMap, buildOriginalToFilteredMap } from "../utils/chapterSplit";
import { getGenderName } from "../utils/characterRoles";
import { MIMO_VOICE_OPTIONS } from "../utils/ttsVoice";
import { useTTS } from "../hooks/useTTS";
import { useSearch } from "../hooks/useSearch";
import { useReadingProgress } from "../hooks/useReadingProgress";
import { useChapterTitleSuggestion } from "../hooks/useChapterTitleSuggestion";
import { AIContinuation } from "./AIContinuation";
import { generateChapterBridge, buildRequestConfig } from "../utils/aiClient";
import type { BridgeParams } from "../utils/aiClient";
import { useAIConfigStore } from "../stores/aiConfigStore";
import { EmptyState } from "./EmptyState";
import { CharacterAvatar } from "./CharacterAvatar";
import { Icons } from "./Icons";
import { Button, IconButton } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { Select } from "./ui/select";
import { Input } from "./ui/input";
import { Field } from "./ui/field";
import { Switch } from "./ui/switch";
import { Slider } from "./ui/slider";
import { Progress } from "./ui/progress";
import { Popover } from "./ui/popover";
import { Spinner } from "./ui/spinner";
import { PeakHourBanner } from "./PeakHourBanner";
import { logger } from "../utils/logger";
import { registerBackHandler } from "../utils/mobileBack";
import { AutoResizeTextarea } from "./AutoResizeTextarea";
import type { ReadingBackground } from "../types";

// ============================================================
// 阅读主题配色数据（用户可选的阅读面配色，属于内容数据，不走 UI 令牌）
// ============================================================
interface ReadingThemePreset {
	value: Exclude<ReadingBackground, "custom" | "image">;
	label: string;
	/** 阅读面背景色 */
	color: string;
	/** 该背景下的文字色 */
	textColor: string;
}

const READING_THEME_PRESETS: ReadingThemePreset[] = [
	{ value: "auto", label: "跟随主题", color: "var(--reading-bg)", textColor: "var(--reading-text)" },
	{ value: "white", label: "白底", color: "var(--reading-white-bg)", textColor: "var(--reading-white-text)" },
	{ value: "cream", label: "护眼", color: "var(--reading-cream-bg)", textColor: "var(--reading-cream-text)" },
	{ value: "sepia", label: "棕黄", color: "var(--reading-sepia-bg)", textColor: "var(--reading-sepia-text)" },
	{ value: "mint", label: "薄荷", color: "var(--reading-mint-bg)", textColor: "var(--reading-mint-text)" },
	{ value: "sky", label: "淡蓝", color: "var(--reading-sky-bg)", textColor: "var(--reading-sky-text)" },
	{ value: "lavender", label: "薰衣草", color: "var(--reading-lavender-bg)", textColor: "var(--reading-lavender-text)" },
	{ value: "peach", label: "桃色", color: "var(--reading-peach-bg)", textColor: "var(--reading-peach-text)" },
	{ value: "sage", label: "鼠尾草", color: "var(--reading-sage-bg)", textColor: "var(--reading-sage-text)" },
	{ value: "slate", label: "石板", color: "var(--reading-slate-bg)", textColor: "var(--reading-slate-text)" },
	{ value: "dark", label: "深色", color: "var(--reading-dark-bg)", textColor: "var(--reading-dark-text)" },
];

/** 阅读区默认文字色（白底 / 护眼 / 棕黄 / 图片背景沿用） */
const READING_TEXT_COLOR_DEFAULT = "var(--reading-default-text)";

/** 使用预设文字色的背景；其余背景保持默认深灰，与原逻辑一致 */
const READING_TEXT_PRESET_VALUES = new Set<string>([
	"auto",
	"dark",
	"mint",
	"sky",
	"lavender",
	"peach",
	"sage",
	"slate",
]);

/** value → 预设背景色（custom / image 不在表内） */
const READING_BACKGROUND_COLORS: Record<string, string> = Object.fromEntries(
	READING_THEME_PRESETS.map((preset) => [preset.value, preset.color]),
);

/** 按 value 查找阅读主题预设 */
function getReadingPreset(value: string): ReadingThemePreset | undefined {
	return READING_THEME_PRESETS.find((preset) => preset.value === value);
}

/** 秒数格式化为 mm:ss */
function formatClock(totalSeconds: number): string {
	const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, "0");
	const seconds = Math.floor(totalSeconds % 60).toString().padStart(2, "0");
	return `${minutes}:${seconds}`;
}

export function ReaderPanel({
	showReadingModeToggle = false,
	isMobile = false,
	onOpenEmotionSettings,
}: { showReadingModeToggle?: boolean; isMobile?: boolean; onOpenEmotionSettings?: () => void } = {}) {
	const chapters = useNovelStore((s) => s.chapters);
	const currentChapterIndex = useNovelStore((s) => s.currentChapterIndex);
	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const novelCharacters = useCharacterStore((s) => (currentNovelId ? s.novelCharacters[currentNovelId] : undefined));
	const setCurrentChapterIndex = useNovelStore((s) => s.setCurrentChapterIndex);
	const replaceLine = useNovelStore((s) => s.replaceLine);
	const fontSize = useUIStore((s) => s.fontSize);
	const setFontSize = useUIStore((s) => s.setFontSize);
	const readingMode = useUIStore((s) => s.readingMode);
	const setReadingMode = useUIStore((s) => s.setReadingMode);
	const lineSpacing = useUIStore((s) => s.lineSpacing);
	const setLineSpacing = useUIStore((s) => s.setLineSpacing);
	const paragraphIndent = useUIStore((s) => s.paragraphIndent);
	const setParagraphIndent = useUIStore((s) => s.setParagraphIndent);
	const readingBackground = useUIStore((s) => s.readingBackground);
	const setReadingBackground = useUIStore((s) => s.setReadingBackground);
	const customTextColor = useUIStore((s) => s.customTextColor);
	const customBgColor = useUIStore((s) => s.customBgColor);
	const setCustomColors = useUIStore((s) => s.setCustomColors);
	const bgImageUrl = useUIStore((s) => s.bgImageUrl);
	const setBgImageUrl = useUIStore((s) => s.setBgImageUrl);
	const highlightedParagraph = useProofreadStore((s) => s.highlightedParagraph);
	const setHighlightedParagraph = useProofreadStore((s) => s.setHighlightedParagraph);
	const applyAnimation = useProofreadStore((s) => s.applyAnimation);
	const startLine = useProofreadStore((s) => s.startLine);
	const setStartLine = useProofreadStore((s) => s.setStartLine);
	const readingReminderEnabled = useReadingProgressStore((s) => s.readingReminderEnabled);
	const setReadingReminderEnabled = useReadingProgressStore((s) => s.setReadingReminderEnabled);
	const readingReminderMinutes = useReadingProgressStore((s) => s.readingReminderMinutes);
	const setReadingReminderMinutes = useReadingProgressStore((s) => s.setReadingReminderMinutes);
	const ttsConfig = useConfigStore((s) => s.ttsConfig);
	const updateTTSConfig = useConfigStore((s) => s.updateTTSConfig);
	const promptConfig = useConfigStore((s) => s.promptConfig);
	const aiConfig = useAIConfigStore((s) => s.aiConfig);

	const tts = useTTS();
	const readingProgress = useReadingProgress();
	const chapterTitleSuggestion = useChapterTitleSuggestion();

	const setTtsPlaying = useTtsStore((s) => s.setTtsPlaying);
	const setTtsHighlightedPara = useTtsStore((s) => s.setTtsHighlightedPara);

	useEffect(() => {
		setTtsPlaying(tts.ttsPlaying || tts.isStreamTTSPlaying);
	}, [tts.ttsPlaying, tts.isStreamTTSPlaying, setTtsPlaying]);

	useEffect(() => {
		setTtsHighlightedPara(tts.ttsHighlightedPara);
	}, [tts.ttsHighlightedPara, setTtsHighlightedPara]);

	const containerRef = useRef<HTMLDivElement>(null);
	const paragraphRefs = useRef<(HTMLDivElement | null)[]>([]);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const chapterListContentRef = useRef<HTMLDivElement>(null);
	const activeChapterItemRef = useRef<HTMLDivElement>(null);
	const bgImageInputRef = useRef<HTMLInputElement>(null);

	const chapter = chapters[currentChapterIndex];
	const paragraphs = useMemo(() => {
		return chapter ? getNonEmptyParagraphs(chapter.content) : [];
	}, [chapter]);

	const paragraphIndexMap = useMemo(() => {
		return chapter ? buildParagraphIndexMap(chapter.content) : [];
	}, [chapter]);

	const search = useSearch(paragraphs, paragraphIndexMap);

	const originalToFilteredMap = useMemo(() => {
		return chapter ? buildOriginalToFilteredMap(chapter.content) : {};
	}, [chapter]);

	const readingTextColor = useMemo(() => {
		if (!readingMode) return undefined;
		// 自定义配色直接使用用户选择的文字色
		if (readingBackground === "custom") return customTextColor;
		// 预设背景：从阅读主题数据中取文字色
		if (READING_TEXT_PRESET_VALUES.has(readingBackground)) {
			return (
				getReadingPreset(readingBackground)?.textColor ??
				READING_TEXT_COLOR_DEFAULT
			);
		}
		// 白底 / 护眼 / 棕黄 / 图片背景沿用默认深灰
		return READING_TEXT_COLOR_DEFAULT;
	}, [readingMode, readingBackground, customTextColor]);

	useEffect(() => {
		const container = containerRef.current;
		if (container && readingMode) {
			container.style.setProperty('--reader-line-height', `${lineSpacing}px`);
			container.style.setProperty('--reader-font-size', `${fontSize}px`);
			container.style.setProperty('--reader-text-indent', `${paragraphIndent}em`);
			container.style.setProperty('--reader-text-color', readingTextColor || READING_TEXT_COLOR_DEFAULT);
		}
	}, [lineSpacing, fontSize, paragraphIndent, readingTextColor, readingMode]);

	const touchStartY = useRef(0);
	const touchStartX = useRef(0);
	const touchStartScrollTop = useRef(0);
	const isDragging = useRef(false);
	const isScrolling = useRef(false);

	const [editingIndex, setEditingIndex] = useState<number | null>(null);
	const [editValue, setEditValue] = useState("");
	const [showReadingSettings, setShowReadingSettings] = useState(false);
	const [showChapterList, setShowChapterList] = useState(false);
	const [showTTSPanel, setShowTTSPanel] = useState(false);
	const [pageFlipping, setPageFlipping] = useState<'none' | 'next' | 'prev'>('none');
	const [showPageShadow, setShowPageShadow] = useState(false);

	// 章节桥接状态
	const [bridgingIndex, setBridgingIndex] = useState<number | null>(null);
	const [isGeneratingBridge, setIsGeneratingBridge] = useState(false);
	const [bridgeContent, setBridgeContent] = useState("");
	const [showBridgePreview, setShowBridgePreview] = useState(false);

	// Android 返回键：逐层关闭阅读页的浮层面板
	useEffect(() => {
		return registerBackHandler(() => {
			if (showBridgePreview) {
				setShowBridgePreview(false);
				return true;
			}
			if (showTTSPanel) {
				setShowTTSPanel(false);
				return true;
			}
			if (showReadingSettings) {
				setShowReadingSettings(false);
				return true;
			}
			if (showChapterList) {
				setShowChapterList(false);
				return true;
			}
			return false;
		});
	}, [showBridgePreview, showTTSPanel, showReadingSettings, showChapterList]);

	const {
		ttsPlaying, ttsHighlightedPara, isStreamTTSPlaying, enhancedTTSPreparing,
		isStreamTTSWaitingForStart, isBatchTTSWaitingForStart, batchTTSPreparing,
		currentPlayingCharacter, remainingSeconds, streamElapsedSeconds,
		handleTTSToggle, handleTTSPrev, handleTTSNext, handleTTSStop,
		startTTSFromParagraph, handleEnterStreamTTSSelectionMode, handleEnhancedChapterTTS,
		handleEnterBatchTTSSelectionMode, handleBatchEnhancedChapterTTS,
		setIsStreamTTSWaitingForStart, setIsBatchTTSWaitingForStart, setParagraphEmotionCache,
	} = tts;

	// 当前朗读说话人对应的角色（按名字或别名匹配），用于展示生成的头像
	const currentSpeakerCharacter = useMemo(() => {
		if (!currentPlayingCharacter || !novelCharacters?.length) return undefined;
		const lower = currentPlayingCharacter.toLowerCase();
		return novelCharacters.find(
			(c) => c.name.toLowerCase() === lower || c.aliases?.some((alias) => alias.toLowerCase() === lower),
		);
	}, [currentPlayingCharacter, novelCharacters]);

	const {
		showSearch, setShowSearch, searchQuery, setSearchQuery,
		searchResults, currentMatchIndex, performSearch,
		prevMatch, nextMatch, handleSearchResultClick, closeSearch,
	} = search;

	const {
		setCurrentParagraphIndex,
		readingTimeElapsed,
		showReadingReminder, setShowReadingReminder,
		readingProgressPercent, estimatedRemainingMinutes,
		startReadingTimer, stopReadingTimer,
	} = readingProgress;

	const {
		suggestingChapterId: suggestingId, chapterTitleSuggestions,
		handleSuggestChapterTitle, handleApplyChapterTitle,
	} = chapterTitleSuggestion;

	// 当章节列表弹窗打开时，滚动到 active 项并居中
	useEffect(() => {
		if (!showChapterList || !activeChapterItemRef.current || !chapterListContentRef.current) return;
		const timer = setTimeout(() => {
			if (activeChapterItemRef.current && chapterListContentRef.current) {
				const container = chapterListContentRef.current;
				const activeItem = activeChapterItemRef.current;
				const containerRect = container.getBoundingClientRect();
				const itemRect = activeItem.getBoundingClientRect();
				const relativeTop = itemRect.top - containerRect.top;
				const targetScrollTop = container.scrollTop + relativeTop - container.offsetHeight / 2 + itemRect.height / 2;
				container.scrollTo({ top: Math.max(0, targetScrollTop), behavior: 'smooth' });
			}
		}, 50);
		return () => clearTimeout(timer);
	}, [showChapterList]);

	// AI生成章节之间的桥接内容
	const handleGenerateBridge = useCallback(async (prevIndex: number) => {
		if (!currentNovelId || prevIndex < 0 || prevIndex >= chapters.length - 1) return;
		const aiConfig = useAIConfigStore.getState().aiConfig;
		if (!aiConfig.apiKey || !aiConfig.baseURL) {
			useUIStore.getState().showToast("请先在设置中配置AI模型", "warning");
			return;
		}

		const prevChapter = chapters[prevIndex];
		const nextChapter = chapters[prevIndex + 1];
		if (!prevChapter || !nextChapter) return;

		setBridgingIndex(prevIndex);
		setIsGeneratingBridge(true);
		try {
			// 上一章末尾最后10段
			const prevParagraphs = prevChapter.content.split("\n").filter(p => p.trim());
			const prevEnding = prevParagraphs.slice(-10).join("\n");
			// 下一章开头前5段
			const nextParagraphs = nextChapter.content.split("\n").filter(p => p.trim());
			const nextBeginning = nextParagraphs.slice(0, 5).join("\n");

			// 收集角色信息摘要
			const allChars = useCharacterStore.getState().novelCharacters[currentNovelId] ?? [];
			const charsSummary = allChars.map(c => {
				const parts = [c.name, getGenderName(c.gender)];
				if (c.role) parts.push(c.role);
				if (c.personality) parts.push(c.personality);
				return parts.join("，");
			}).join("\n");

			// 世界观
			const wb = useCharacterStore.getState().worldbuilding[currentNovelId];
			const worldbuildingText = wb ? [
				wb.worldType, wb.eraDescription, wb.geography,
				wb.socialStructure, wb.powerSystem, wb.coreSettings,
			].filter(Boolean).join("，") : "";

			const params: BridgeParams = {
				prevTitle: prevChapter.title || `第${prevIndex + 1}章`,
				prevEnding,
				nextTitle: nextChapter.title || `第${prevIndex + 2}章`,
				nextBeginning,
				charactersSummary: charsSummary,
				worldbuilding: worldbuildingText,
			};

			const config = buildRequestConfig(aiConfig);

			const result = await generateChapterBridge(params, config, undefined, promptConfig.bridge);
			setBridgeContent(result);
			setShowBridgePreview(true);
			useUIStore.getState().showToast(`衔接段落生成完成，${result.length} 字符`, "success");
		} catch (err) {
			logger.errorGeneric("[ReaderPanel]", "生成衔接段落失败:", err);
			useUIStore.getState().showToast("生成衔接段落失败: " + (err instanceof Error ? err.message : String(err)), "error");
		} finally {
			setIsGeneratingBridge(false);
		}
	}, [currentNovelId, chapters, promptConfig]);

	// 确认将桥接内容追加到上一章末尾
	const handleApplyBridge = useCallback(() => {
		if (bridgingIndex === null || !bridgeContent) return;
		useNovelStore.getState().appendToChapter(bridgingIndex, bridgeContent);
		setBridgeContent("");
		setShowBridgePreview(false);
		setBridgingIndex(null);
		useUIStore.getState().showToast("衔接内容已追加到章节末尾", "success");
	}, [bridgingIndex, bridgeContent]);

	// 取消桥接
	const handleCancelBridge = useCallback(() => {
		setBridgeContent("");
		setShowBridgePreview(false);
		setBridgingIndex(null);
	}, []);

	/** 进入编辑模式 */
	const startEditing = useCallback((index: number, currentText: string) => {
		setEditingIndex(index);
		setEditValue(currentText);
	}, []);

	/** 保存编辑 */
	const saveEditing = useCallback(() => {
		if (editingIndex === null || !chapter) return;
		const originalIndex = paragraphIndexMap[editingIndex];
		if (editValue !== paragraphs[editingIndex]) {
			replaceLine(chapter.id, originalIndex, editValue);
		}
		setEditingIndex(null);
	}, [
		editingIndex,
		editValue,
		chapter,
		paragraphs,
		replaceLine,
		paragraphIndexMap,
	]);

	/** 取消编辑 */
	const cancelEditing = useCallback(() => {
		setEditingIndex(null);
	}, []);

	const handleLineEditorReady = useCallback((el: HTMLTextAreaElement | null) => {
		textareaRef.current = el;
	}, []);

	// 编辑模式下自动聚焦并把光标移到末尾（高度由 AutoResizeTextarea 负责）
	useEffect(() => {
		if (editingIndex !== null && textareaRef.current) {
			const ta = textareaRef.current;
			ta.focus();
			ta.selectionStart = ta.value.length;
		}
	}, [editingIndex]);

	// 阅读计时器
	useEffect(() => {
		if (readingMode) {
			startReadingTimer(readingReminderEnabled, readingReminderMinutes);
		}

		return () => {
			stopReadingTimer();
		};
	}, [readingMode, readingReminderEnabled, readingReminderMinutes, startReadingTimer, stopReadingTimer]);

	/** 行内编辑内容变化（高度由 AutoResizeTextarea 自动处理） */
	const handleTextareaInput = useCallback(
		(e: React.ChangeEvent<HTMLTextAreaElement>) => {
			setEditValue(e.target.value);
		},
		[],
	);

	/** textarea 键盘事件：Ctrl+Enter 保存，Escape 取消 */
	const handleTextareaKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
			if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
				e.preventDefault();
				saveEditing();
			} else if (e.key === "Escape") {
				e.preventDefault();
				cancelEditing();
			}
		},
		[saveEditing, cancelEditing],
	);

	/** 程序化滚动到指定段落 */
	const scrollToParagraph = useCallback((index: number) => {
		const el = paragraphRefs.current[index];
		const container = containerRef.current;

		if (!el || !container) {
			logger.ui(
				`scrollToParagraph failed: el=${!!el}, container=${!!container}, index=${index}`,
			);
			return;
		}

		logger.proofread(`scrollToParagraph: index=${index}`);

		// 计算元素相对于容器的位置
		const containerRect = container.getBoundingClientRect();
		const elementRect = el.getBoundingClientRect();

		// 计算元素相对于容器顶部的偏移
		const elementOffsetTop = elementRect.top - containerRect.top + container.scrollTop;

		// 计算滚动目标位置，使元素居中
		const scrollTarget = elementOffsetTop - (containerRect.height / 2) + (elementRect.height / 2);

		// 使用平滑滚动
		container.scrollTo({
			top: scrollTarget,
			behavior: "smooth"
		});
	}, []);

	useEffect(() => {
		if (highlightedParagraph !== null) {
			logger.proofread(`highlightedParagraph changed: ${highlightedParagraph}`);
			// 使用 setTimeout 确保 DOM 已经渲染完成
			setTimeout(() => {
				scrollToParagraph(highlightedParagraph);
			}, 50);
		}
	}, [highlightedParagraph, scrollToParagraph, chapter?.content]);

	// TTS 高亮段落变化时自动滚动
	useEffect(() => {
		if (ttsHighlightedPara !== -1) {
			logger.tts(
				`highlighted paragraph changed: ${ttsHighlightedPara}`,
			);
			// 将过滤后的索引转换为原始索引
			const originalIndex = paragraphIndexMap[ttsHighlightedPara];
			logger.tts(
				`highlighted original index: ${originalIndex}`,
			);
			if (originalIndex !== undefined) {
				setTimeout(() => {
					scrollToParagraph(originalIndex);
				}, 50);
			}
		}
	}, [ttsHighlightedPara, scrollToParagraph, paragraphIndexMap]);

	// 当切换章节时，重置高亮段落
	useEffect(() => {
		setHighlightedParagraph(null);
	}, [currentChapterIndex, setHighlightedParagraph]);

	useEffect(() => {
		if (applyAnimation) {
			scrollToParagraph(applyAnimation.paragraphIndex);
		}
	}, [applyAnimation, scrollToParagraph]);

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		container.scrollTop = 0;
		paragraphRefs.current = [];
		// 清除段落情感缓存，避免不同章节之间的缓存混淆
		setParagraphEmotionCache(new Map());
		// 退出段落选择模式，避免跨章节残留
		setIsStreamTTSWaitingForStart(false);
		setIsBatchTTSWaitingForStart(false);
		logger.tts("切换章节，清除段落情感缓存");
	}, [currentChapterIndex, setParagraphEmotionCache, setIsStreamTTSWaitingForStart, setIsBatchTTSWaitingForStart]);

	// 章节内容变更时清理段落 refs（如合并段落等操作）
	useEffect(() => {
		if (!chapter?.content) return;
		paragraphRefs.current = [];
	}, [chapter?.content]);

	// 阅读模式下，监听滚动自动更新阅读进度
	useEffect(() => {
		if (!readingMode) return;

		const container = containerRef.current;
		if (!container) return;

		// 创建 Intersection Observer，检测进入视口的段落
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting) {
						const paragraphEl = entry.target as HTMLElement;
						// 获取段落索引（从元素的 data 属性）
						const originalIndex = parseInt(paragraphEl.getAttribute('data-original-index') || '-1');
						if (originalIndex >= 0) {
							// 找到对应的过滤后索引
							const filteredIndex = paragraphIndexMap.indexOf(originalIndex);
							if (filteredIndex >= 0) {
								setCurrentParagraphIndex(filteredIndex);
							}
						}
					}
				}
			},
			{
				root: container,
				rootMargin: '0px 0px -50% 0px',
				threshold: 0.3,
			}
		);

		// 等待 DOM 更新后再观察段落
		const observerTimer = setTimeout(() => {
			const paragraphEls = container.querySelectorAll('.reader-paragraph');
			paragraphEls.forEach((el) => {
				observer.observe(el);
			});
		}, 100);

		return () => {
			clearTimeout(observerTimer);
			observer.disconnect();
		};
	}, [readingMode, currentChapterIndex, paragraphIndexMap, setCurrentParagraphIndex]);

	// 滑动翻页功能
	const handleTouchStart = useCallback((e: React.TouchEvent) => {
		touchStartY.current = e.touches[0].clientY;
		touchStartX.current = e.touches[0].clientX;
		const container = containerRef.current;
		if (container) {
			touchStartScrollTop.current = container.scrollTop;
		}
		isDragging.current = true;
		isScrolling.current = false;
	}, []);

	// 触发翻页动画
	const triggerPageFlip = useCallback((direction: 'next' | 'prev') => {
		setShowPageShadow(true);
		setPageFlipping(direction);
		setTimeout(() => {
			setPageFlipping('none');
			setShowPageShadow(false);
		}, 400);
	}, []);

	const handleTouchMove = useCallback(
		(e: React.TouchEvent) => {
			if (!isDragging.current) return;

			const container = containerRef.current;
			if (!container) return;

			const currentY = e.touches[0].clientY;
			const currentX = e.touches[0].clientX;
			const deltaY = currentY - touchStartY.current;
			const deltaX = currentX - touchStartX.current;

			// 如果移动超过一定阈值，认为是滚动操作，不是点击
			if (!isScrolling.current && (Math.abs(deltaY) > 10 || Math.abs(deltaX) > 10)) {
				isScrolling.current = true;
			}

			// 检测是否到达顶部或底部
			const isAtTop = touchStartScrollTop.current === 0;
			const isAtBottom =
				container.scrollHeight - container.scrollTop <=
				container.clientHeight + 10;

			// 在顶部下滑（deltaY > 0），进入上一章并定位到底部
			if (isAtTop && deltaY > 50 && currentChapterIndex > 0) {
				isDragging.current = false;
				triggerPageFlip('prev');
				setTimeout(() => {
					setCurrentChapterIndex(currentChapterIndex - 1);
				}, 200);
				setTimeout(() => {
					const newContainer = containerRef.current;
					if (newContainer) {
						newContainer.scrollTop = newContainer.scrollHeight;
					}
				}, 300);
			}
			// 在底部上滑（deltaY < 0），进入下一章并定位到顶部
			else if (
				isAtBottom &&
				deltaY < -50 &&
				currentChapterIndex < chapters.length - 1
			) {
				isDragging.current = false;
				triggerPageFlip('next');
				setTimeout(() => {
					setCurrentChapterIndex(currentChapterIndex + 1);
				}, 200);
			}
		},
		[currentChapterIndex, chapters.length, setCurrentChapterIndex, triggerPageFlip],
	);

	const handleTouchEnd = useCallback(() => {
		isDragging.current = false;
	}, []);

	/** 选择本地图片作为阅读背景 */
	const handleBgImageChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (!file) return;
		const reader = new FileReader();
		reader.onload = (ev) => {
			const url = ev.target?.result as string;
			setBgImageUrl(url);
			setReadingBackground("image");
		};
		reader.readAsDataURL(file);
	}, [setBgImageUrl, setReadingBackground]);

	if (!chapter) {
		return (
			<div className="reader reader--empty">
				<EmptyState icon={<Icons.book size={40} />} message="请导入 TXT 小说文件开始阅读" />
			</div>
		);
	}

	const chapterDisplayTitle = chapter.title || `第 ${currentChapterIndex + 1} 章`;

	return (
		<div className="reader">
			{/* ── 内部顶栏：章节标题 / 进度 / 操作 ────────────────── */}
			<header className="reader-topbar">
				<button
					type="button"
					className="reader-chapter-trigger"
					onClick={() => setShowChapterList(true)}
					aria-expanded={showChapterList}
					title="打开目录"
				>
					<span className="reader-chapter-title truncate">{chapterDisplayTitle}</span>
					<Icons.chevronDown size={14} className="reader-chapter-caret" />
				</button>
				<span className="reader-topbar-meta num">
					{currentChapterIndex + 1}/{chapters.length}
				</span>
				{showReadingModeToggle && (
					<div className="reader-mode-toggle">
						<Icons.book size={14} />
						<span className="reader-mode-label">阅读模式</span>
						<Switch
							checked={readingMode}
							onCheckedChange={setReadingMode}
							aria-label="阅读模式"
						/>
					</div>
				)}
				<div className="reader-topbar-actions">
					<Button
						variant="ghost"
						size="sm"
						onClick={() => setShowSearch(true)}
						aria-label="搜索本章"
					>
						<Icons.search size={15} />
						<span className="reader-btn-label">搜索</span>
					</Button>
				</div>
			</header>
			<Progress value={readingProgressPercent} className="reader-topbar-progress" />

			{/* ── 正文滚动区 ────────────────────────────────────── */}
			<div
				className={`reader-body${readingMode ? " is-reading" : ""}${pageFlipping !== 'none' ? ` is-flipping is-${pageFlipping}` : ''}`}
				ref={containerRef}
				onTouchStart={handleTouchStart}
				onTouchMove={handleTouchMove}
				onTouchEnd={handleTouchEnd}
				style={{
					...(readingMode && {
						backgroundColor:
							readingBackground === "custom"
								? customBgColor
								: READING_BACKGROUND_COLORS[readingBackground],
						backgroundImage:
							readingBackground === "image" ? `url(${bgImageUrl})` : undefined,
						backgroundSize: readingBackground === "image" ? "cover" : undefined,
						backgroundPosition:
							readingBackground === "image" ? "center" : undefined,
					}),
				}}
			>
				{/* 翻页动效（纯色遮罩层，不使用渐变） */}
				{showPageShadow && (
					<div className={`reader-flip is-${pageFlipping === 'next' ? 'next' : 'prev'}`} aria-hidden="true" />
				)}

				{/* 流式AI情感增强 - 等待选择段落提示 */}
				{isStreamTTSWaitingForStart && (
					<div className="reader-hint" role="status">
						<div className="reader-hint-text">
							<Icons.volume size={16} />
							<span>情感朗读模式：请点击想要开始朗读的段落</span>
						</div>
						<IconButton
							size="sm"
							label="取消选择"
							onClick={() => setIsStreamTTSWaitingForStart(false)}
						>
							<Icons.close size={14} />
						</IconButton>
					</div>
				)}
				{/* 整段朗读 - 等待选择起始段落提示 */}
				{isBatchTTSWaitingForStart && (
					<div className="reader-hint" role="status">
						<div className="reader-hint-text">
							<Icons.sparkles size={16} />
							<span>整段朗读模式：请点击起始段落，将从该段至章节结束一次性分析后逐段朗读</span>
						</div>
						<IconButton
							size="sm"
							label="取消选择"
							onClick={() => setIsBatchTTSWaitingForStart(false)}
						>
							<Icons.close size={14} />
						</IconButton>
					</div>
				)}

				{paragraphs.map((para, filteredIndex) => {
					// 获取原始段落索引（与校对区一致）
					const originalIndex = paragraphIndexMap[filteredIndex];

					const isAnimTarget =
						!readingMode &&
						applyAnimation?.chapterId === chapter.id &&
						applyAnimation?.paragraphIndex === originalIndex;
					const animClass = isAnimTarget
						? ` is-anim-${applyAnimation!.phase}`
						: "";
					const isEditing = editingIndex === filteredIndex;

					// 动画目标：提取需要高亮的文本片段（仅在动画目标段落计算，避免每次渲染为所有段落创建闭包）
					const highlightInfo = isAnimTarget ? (() => {
						if (applyAnimation!.startIndex === undefined) {
							return null;
						}

						const isOldPhase =
							applyAnimation!.phase === "highlight-old" ||
							applyAnimation!.phase === "replacing";

						// 旧文本高亮：使用原始索引
						if (isOldPhase) {
							const highlight = para.slice(
								applyAnimation!.startIndex,
								applyAnimation!.endIndex,
							);
							return {
								before: para.slice(0, applyAnimation!.startIndex),
								highlight: highlight,
								after: para.slice(applyAnimation!.endIndex),
								isOld: true,
							};
						}

						// 新文本高亮：使用精确的起始位置和新文本长度
						const newText = applyAnimation!.correctedText;
						if (!newText) {
							logger.warn('ReaderPanel - correctedText is undefined');
							return null;
						}

						// 使用精确的起始位置，避免在多个相同字符中找错位置
						// 替换后新文本的起始位置与原始位置相同
						const startIdx = applyAnimation!.startIndex;
						const endIdx = startIdx + newText.length;

						// 验证位置处的文本是否与新文本匹配
						const actualText = para.slice(startIdx, endIdx);

						if (actualText === newText) {
							// 位置匹配，使用精确位置
							return {
								before: para.slice(0, startIdx),
								highlight: newText,
								after: para.slice(endIdx),
								isOld: false,
							};
						} else {
							// 降级：只在预期位置附近搜索（避免错误地匹配到段落中其他相同的文本）
							let foundIdx = -1;
							// 在预期位置前后各5个字符范围内搜索
							const searchStart = Math.max(0, startIdx - 5);
							const searchEnd = Math.min(para.length, startIdx + newText.length + 5);
							const searchRange = para.slice(searchStart, searchEnd);
							const relativeIdx = searchRange.indexOf(newText);
							if (relativeIdx >= 0) {
								foundIdx = searchStart + relativeIdx;
							}

							if (foundIdx >= 0) {
								return {
									before: para.slice(0, foundIdx),
									highlight: newText,
									after: para.slice(foundIdx + newText.length),
									isOld: false,
								};
							} else {
								logger.warn(`ReaderPanel - 新文本 "${newText}" 未在段落中找到，使用原始索引`);
								return {
									before: para.slice(0, startIdx),
									highlight: para.slice(startIdx, endIdx),
									after: para.slice(endIdx),
									isOld: false,
								};
							}
						}
					})() : null;

					// 检测空段落（连续换行），直接跳过不渲染
					const isEmptyParagraph = para.trim() === "";
					if (isEmptyParagraph) {
						return null;
					}

					const isTTSHighlighted = readingMode && ttsHighlightedPara !== -1 && paragraphIndexMap[ttsHighlightedPara] === originalIndex;
					const isSelectingParagraph =
						(isStreamTTSWaitingForStart || isBatchTTSWaitingForStart) && readingMode;

					return (
						<div
							key={originalIndex}
							data-original-index={originalIndex}
							ref={(el) => {
								paragraphRefs.current[originalIndex] = el;
							}}
							className={`reader-paragraph${readingMode ? " is-reading" : ""}${highlightedParagraph === originalIndex && !readingMode ? " is-highlighted" : ""}${!readingMode && startLine === originalIndex ? " is-start" : ""}${isTTSHighlighted ? " is-tts" : ""}${isEditing ? " is-editing" : ""}${isSelectingParagraph ? " is-clickable" : ""}${animClass}`}
							onClick={() => {
								if (isScrolling.current) return;
								if (!isEditing) {
									if (readingMode) {
										if (isStreamTTSWaitingForStart) {
											const filteredParaIndex = originalToFilteredMap[originalIndex] ?? 0;
											handleEnhancedChapterTTS(filteredParaIndex);
										} else if (isBatchTTSWaitingForStart) {
											const filteredParaIndex = originalToFilteredMap[originalIndex] ?? 0;
											handleBatchEnhancedChapterTTS(filteredParaIndex);
										} else {
											startTTSFromParagraph(originalToFilteredMap[originalIndex] ?? 0);
										}
									} else {
										setHighlightedParagraph(originalIndex);
									}
								}
								readingProgress.handleParagraphClick(filteredIndex);
							}}
							onDoubleClick={() => {
								if (!isEditing && !readingMode) startEditing(filteredIndex, para);
							}}
						>
							{!readingMode && (
								<button
									type="button"
									className={`reader-line-no${startLine === originalIndex ? " is-start" : ""}`}
									onClick={(e) => {
										e.stopPropagation();
										setStartLine(startLine === originalIndex ? null : originalIndex);
									}}
									title={startLine === originalIndex ? "取消起始行" : "设为校对起始行"}
									aria-label={startLine === originalIndex ? "取消起始行" : "设为校对起始行"}
								>
									{originalIndex + 1}
								</button>
							)}
							{isEditing ? (
								<AutoResizeTextarea
									onReady={handleLineEditorReady}
									className="reader-line-editor"
									value={editValue}
									onChange={handleTextareaInput}
									onKeyDown={handleTextareaKeyDown}
									onBlur={saveEditing}
									rows={1}
									maxHeight={320}
								/>
							) : highlightInfo ? (
								<span className="reader-text">
									{highlightInfo.before}
									<span
										className={`reader-mark ${highlightInfo.isOld ? "is-old" : "is-new"}`}
									>
										{highlightInfo.highlight}
									</span>
									{highlightInfo.after}
								</span>
							) : (
								<span className="reader-text">{para}</span>
							)}
						</div>
					);
				})}
			</div>

			{/* 上一章 / 下一章 导航（仅桌面端、非阅读模式） */}
			{!isMobile && !readingMode && chapters.length > 1 && (
				<div className="reader-chapter-nav">
					<Button
						variant="ghost"
						size="sm"
						className="reader-chapter-nav-btn"
						disabled={currentChapterIndex <= 0}
						onClick={() => setCurrentChapterIndex(currentChapterIndex - 1)}
					>
						<Icons.skipBack size={15} />
						<span className="truncate">
							{currentChapterIndex > 0 ? getChapterDisplayTitle(chapters[currentChapterIndex - 1], currentChapterIndex - 1) : "已是第一章"}
						</span>
					</Button>
					<Button
						variant="ghost"
						size="sm"
						className="reader-chapter-nav-btn is-next"
						disabled={currentChapterIndex >= chapters.length - 1}
						onClick={() => setCurrentChapterIndex(currentChapterIndex + 1)}
					>
						<span className="truncate">
							{currentChapterIndex < chapters.length - 1 ? getChapterDisplayTitle(chapters[currentChapterIndex + 1], currentChapterIndex + 1) : "已是最后一章"}
						</span>
						<Icons.skipForward size={15} />
					</Button>
				</div>
			)}

			{/* ── 底部控制条（阅读模式） ─────────────────────────── */}
			{readingMode && (
				<div className="reader-dock">
					<PeakHourBanner baseURL={aiConfig.baseURL} model={aiConfig.model} />

					{/* 朗读播放条 */}
					{(ttsPlaying || isStreamTTSPlaying || enhancedTTSPreparing || batchTTSPreparing) && (
						<div className="reader-playbar">
							<div className="reader-playbar-info">
								{currentPlayingCharacter && (
									<span className="reader-speaker">
										<CharacterAvatar
											character={currentSpeakerCharacter ?? { name: currentPlayingCharacter }}
											className="char-avatar reader-speaker-avatar"
										/>
										<span className="truncate">{currentPlayingCharacter}</span>
									</span>
								)}
								{(isStreamTTSPlaying || (ttsPlaying && remainingSeconds > 0)) && (
									<span className="reader-playbar-time num">
										{(ttsPlaying || isStreamTTSPlaying) && remainingSeconds > 0 && (
											<span className="reader-time" title="剩余时间">
												<Icons.clock size={13} />
												<span>{formatClock(remainingSeconds)}</span>
											</span>
										)}
										{/* 流式/整段朗读为长时间任务，显示已播放时长 */}
										{isStreamTTSPlaying && (
											<span className="reader-time" title="已播放时长">
												<Icons.clock size={13} />
												<span>{formatClock(streamElapsedSeconds)}</span>
											</span>
										)}
									</span>
								)}
							</div>
							<div className="reader-playbar-controls">
								<IconButton label="上一条" onClick={handleTTSPrev}>
									<Icons.skipBack size={16} />
								</IconButton>
								<Button
									variant="primary"
									size="sm"
									className="reader-play-toggle"
									onClick={handleTTSToggle}
									aria-label={ttsPlaying ? "暂停" : "播放"}
								>
									{ttsPlaying ? <Icons.pause size={16} /> : <Icons.play size={16} />}
								</Button>
								<IconButton label="下一条" onClick={handleTTSNext}>
									<Icons.skipForward size={16} />
								</IconButton>
								<IconButton label="停止并退出" onClick={handleTTSStop}>
									<Icons.close size={16} />
								</IconButton>
							</div>
						</div>
					)}

					<div className="reader-dock-actions">
						<Button
							variant={ttsPlaying ? "secondary" : "ghost"}
							size="sm"
							className={`reader-dock-btn${ttsPlaying ? " is-active" : ""}`}
							onClick={handleTTSToggle}
							title="朗读"
						>
							<Icons.bookHeadphones size={15} />
							<span className="reader-btn-label">朗读</span>
						</Button>
						<Button
							variant="ghost"
							size="sm"
							className={`reader-dock-btn${enhancedTTSPreparing ? " is-busy" : ""}${isStreamTTSWaitingForStart ? " is-waiting" : ""}`}
							onClick={handleEnterStreamTTSSelectionMode}
							disabled={enhancedTTSPreparing}
							title={isStreamTTSWaitingForStart ? "取消选择段落" : "情感朗读"}
						>
							{enhancedTTSPreparing ? (
								<>
									<Spinner />
									<span className="reader-btn-label">AI增强中...</span>
								</>
							) : isStreamTTSWaitingForStart ? (
								<>
									<Icons.close size={15} />
									<span className="reader-btn-label">取消选择</span>
								</>
							) : (
								<>
									<Icons.volume size={15} />
									<span className="reader-btn-label">情感朗读</span>
								</>
							)}
						</Button>
						<Button
							variant="ghost"
							size="sm"
							className={`reader-dock-btn${batchTTSPreparing ? " is-busy" : ""}${isBatchTTSWaitingForStart ? " is-waiting" : ""}`}
							onClick={handleEnterBatchTTSSelectionMode}
							disabled={batchTTSPreparing}
							title={isBatchTTSWaitingForStart ? "取消选择段落" : "整段朗读：从所选段落至章节结束，分析角色与情感后逐段朗读"}
						>
							{batchTTSPreparing ? (
								<>
									<Spinner />
									<span className="reader-btn-label">分析中...</span>
								</>
							) : isBatchTTSWaitingForStart ? (
								<>
									<Icons.close size={15} />
									<span className="reader-btn-label">取消选择</span>
								</>
							) : (
								<>
									<Icons.sparkles size={15} />
									<span className="reader-btn-label">整段朗读</span>
								</>
							)}
						</Button>

						{/* 语音设置浮层 */}
						<Popover
							open={showTTSPanel}
							onOpenChange={(open) => {
								setShowTTSPanel(open);
								if (open) setShowReadingSettings(false);
							}}
							side="top"
							align="end"
							className="reader-popover"
							trigger={
								<Button
									variant="ghost"
									size="sm"
									className={`reader-dock-btn${showTTSPanel ? " is-active" : ""}`}
									aria-expanded={showTTSPanel}
									title="语音设置"
								>
									<Icons.bookAudio size={15} />
									<span className="reader-btn-label">语音设置</span>
								</Button>
							}
						>
							<div className="reader-popover-head">
								<Icons.volume size={14} />
								<span>语音朗读</span>
							</div>
							<div className="reader-popover-body">
								<div className="reader-setting">
									<span className="reader-setting-label">音色</span>
									<div className="reader-setting-control is-stack">
										{ttsConfig.provider === "local" ? (
											<span className="reader-setting-hint">
												{ttsConfig.localEngine === "qwen3-voicedesign"
													? "音色由「设置 → TTS → 音色描述」决定"
													: "音色由「设置 → TTS → 参考音频」决定"}
											</span>
										) : ttsConfig.provider === "external" ? (
											<span className="reader-setting-hint">音色由外部 TTS 服务配置决定</span>
										) : (
											<Select
												value={ttsConfig.voice}
												onChange={(value) => updateTTSConfig({ voice: value })}
												options={MIMO_VOICE_OPTIONS}
											/>
										)}
									</div>
								</div>

								<div className="reader-setting">
									<span className="reader-setting-label">
										语速
										<span className="reader-setting-hint">
											{ttsConfig.provider === "local" ? "（5=原速，本地以播放倍率实现）" : "（5=日常对话，3=舒缓，7=激动）"}
										</span>
									</span>
									<div className="reader-setting-control">
										<Slider
											min={1}
											max={10}
											step={1}
											value={[ttsConfig.speed]}
											onValueChange={(value) => updateTTSConfig({ speed: value[0] })}
											aria-label="语速"
										/>
										<span className="reader-setting-value num">{ttsConfig.speed}</span>
									</div>
								</div>

								<div className="reader-setting">
									<span className="reader-setting-label">音量</span>
									<div className="reader-setting-control">
										<Slider
											min={1}
											max={10}
											step={1}
											value={[ttsConfig.volume]}
											onValueChange={(value) => updateTTSConfig({ volume: value[0] })}
											aria-label="音量"
										/>
										<span className="reader-setting-value num">{ttsConfig.volume}</span>
									</div>
								</div>

								<div className="reader-setting">
									<span className="reader-setting-label">情感分析</span>
									<div className="reader-setting-control is-between">
										<span className="reader-setting-hint">
											{ttsConfig.localEmotionEnabled ? "本地离线模型（无需 API Key）" : "AI 大模型"}
										</span>
										<Button
											variant="outline"
											size="sm"
											onClick={() => {
												setShowTTSPanel(false);
												onOpenEmotionSettings?.();
											}}
										>
											配置
										</Button>
									</div>
								</div>

								{ttsConfig.localEmotionEnabled && (
									<>
										<Field
											inline
											label="角色追踪"
											hint="跨段延续对话角色，减少无标记对白误判为旁白"
										>
											<Switch
												aria-label="角色追踪"
												checked={ttsConfig.localSpeakerTrackingEnabled !== false}
												onCheckedChange={(checked) => updateTTSConfig({ localSpeakerTrackingEnabled: checked })}
											/>
										</Field>
										<Field
											inline
											label="滚动预分析"
											hint="首批段落就绪即播放，后续分析随朗读滚动补充"
										>
											<Switch
												aria-label="滚动预分析"
												checked={ttsConfig.localRollingAnalysisEnabled !== false}
												onCheckedChange={(checked) => updateTTSConfig({ localRollingAnalysisEnabled: checked })}
											/>
										</Field>
									</>
								)}
							</div>
						</Popover>

						{/* 阅读设置浮层 */}
						<Popover
							open={showReadingSettings}
							onOpenChange={(open) => {
								setShowReadingSettings(open);
								if (open) setShowTTSPanel(false);
							}}
							side="top"
							align="end"
							className="reader-popover"
							trigger={
								<Button
									variant="ghost"
									size="sm"
									className={`reader-dock-btn${showReadingSettings ? " is-active" : ""}`}
									aria-expanded={showReadingSettings}
									title="阅读设置"
								>
									<Icons.lineStyle size={15} />
									<span className="reader-btn-label">阅读设置</span>
								</Button>
							}
						>
							<div className="reader-popover-head">
								<Icons.book size={14} />
								<span>阅读设置</span>
							</div>
							<div className="reader-popover-body">
								{/* 行间距 */}
								<div className="reader-setting">
									<span className="reader-setting-label">行间距</span>
									<div className="reader-setting-control">
										<Slider
											min={12}
											max={40}
											step={1}
											value={[lineSpacing]}
											onValueChange={(value) => setLineSpacing(value[0])}
											aria-label="行间距"
										/>
										<span className="reader-setting-value num">{lineSpacing}px</span>
									</div>
								</div>

								{/* 字体大小 */}
								<div className="reader-setting">
									<span className="reader-setting-label">字体大小</span>
									<div className="reader-setting-control">
										<Slider
											min={12}
											max={28}
											step={1}
											value={[fontSize]}
											onValueChange={(value) => setFontSize(value[0])}
											aria-label="字体大小"
										/>
										<span className="reader-setting-value num">{fontSize}px</span>
									</div>
								</div>

								{/* 首行缩进 */}
								<div className="reader-setting">
									<span className="reader-setting-label">首行缩进</span>
									<div className="reader-setting-control">
										<Slider
											min={0}
											max={4}
											step={1}
											value={[paragraphIndent]}
											onValueChange={(value) => setParagraphIndent(value[0])}
											aria-label="首行缩进"
										/>
										<span className="reader-setting-value num">{paragraphIndent}字符</span>
									</div>
								</div>

								{/* 阅读背景主题 */}
								<div className="reader-setting">
									<span className="reader-setting-label">阅读背景</span>
									<div className="reader-theme-grid">
										{READING_THEME_PRESETS.map((bg) => (
											<button
												key={bg.value}
												type="button"
												className={`reader-theme-swatch${readingBackground === bg.value ? " is-active" : ""}`}
												style={{ backgroundColor: bg.color, color: bg.textColor }}
												onClick={() => setReadingBackground(bg.value)}
												title={bg.label}
												aria-label={bg.label}
												aria-pressed={readingBackground === bg.value}
											>
												{readingBackground === bg.value && <Icons.check size={11} />}
											</button>
										))}
									</div>
								</div>

								{/* 自定义颜色 */}
								<div className="reader-setting">
									<span className="reader-setting-label">自定义颜色</span>
									<div className="reader-color-row">
										<label className="reader-color-field">
											<span>文字</span>
											<Input
												type="color"
												className="reader-color-input"
												value={customTextColor}
												onChange={(e) => setCustomColors(e.target.value, customBgColor)}
												aria-label="自定义文字颜色"
											/>
										</label>
										<label className="reader-color-field">
											<span>背景</span>
											<Input
												type="color"
												className="reader-color-input"
												value={customBgColor}
												onChange={(e) => setCustomColors(customTextColor, e.target.value)}
												aria-label="自定义背景颜色"
											/>
										</label>
										<button
											type="button"
											className={`reader-theme-swatch reader-theme-swatch--custom${readingBackground === "custom" ? " is-active" : ""}`}
											style={{ backgroundColor: customBgColor, color: customTextColor }}
											onClick={() => setReadingBackground("custom")}
											title="应用自定义颜色"
											aria-label="应用自定义颜色"
											aria-pressed={readingBackground === "custom"}
										>
											Aa
										</button>
									</div>
								</div>

								{/* 图片背景 */}
								<div className="reader-setting">
									<span className="reader-setting-label">图片背景</span>
									<div className="reader-setting-control is-between">
										<input
											ref={bgImageInputRef}
											type="file"
											accept="image/*"
											className="sr-only"
											onChange={handleBgImageChange}
											aria-label="选择背景图片"
										/>
										<Button
											variant="outline"
											size="sm"
											onClick={() => bgImageInputRef.current?.click()}
										>
											<Icons.upload size={14} />
											<span>选择图片</span>
										</Button>
										{readingBackground === "image" && bgImageUrl && (
											<IconButton
												size="sm"
												label="移除背景图片"
												onClick={() => {
													setBgImageUrl("");
													setReadingBackground("cream");
												}}
											>
												<Icons.x size={14} />
											</IconButton>
										)}
									</div>
								</div>

								{/* 阅读时长提醒 */}
								<div className="reader-setting">
									<Field
										inline
										label="阅读提醒"
										hint={readingReminderEnabled ? undefined : "按阅读时长定时提示休息"}
									>
										<Switch
											aria-label="启用阅读提醒"
											checked={readingReminderEnabled}
											onCheckedChange={setReadingReminderEnabled}
										/>
									</Field>
									{readingReminderEnabled && (
										<div className="reader-setting-control is-between">
											<span className="reader-setting-hint">提醒间隔</span>
											<div className="reader-number-field">
												<Input
													inputSize="sm"
													type="number"
													min={5}
													max={120}
													step={5}
													value={readingReminderMinutes}
													onChange={(e) => setReadingReminderMinutes(parseInt(e.target.value) || 30)}
													className="reader-number-input"
													aria-label="提醒间隔（分钟）"
												/>
												<span className="reader-setting-hint">分钟</span>
											</div>
										</div>
									)}
								</div>
							</div>
						</Popover>
					</div>

					{/* 阅读进度 */}
					<div className="reader-dock-progress">
						<div className="reader-dock-progress-info">
							<span>阅读进度</span>
							<span className="num">{readingProgressPercent}%</span>
							<span className="reader-dock-progress-time">
								预计剩余 {estimatedRemainingMinutes > 0 ? `${estimatedRemainingMinutes} 分钟` : "--"}
							</span>
						</div>
						<Progress value={readingProgressPercent} className="reader-dock-progress-bar" />
					</div>
				</div>
			)}

			{/* ── 目录弹窗 ──────────────────────────────────────── */}
			<Dialog
				open={showChapterList}
				onClose={() => setShowChapterList(false)}
				title="目录"
				icon={<Icons.list size={16} />}
				size="md"
				bodyClassName="reader-chapter-dialog-body"
			>
				<div className="reader-chapter-list" ref={chapterListContentRef}>
					{chapters.map((ch, index) => {
						const isActive = index === currentChapterIndex;
						const hasNoTitle = isDefaultChapterTitle(ch.title);
						const isSuggestingLocal = suggestingId === ch.id;
						const showSuggestionsLocal = suggestingId === ch.id && (chapterTitleSuggestions[ch.id]?.length ?? 0) > 0;
						const isBridging = isGeneratingBridge && bridgingIndex === index;

						return (
							<Fragment key={ch.id}>
								<div
									ref={isActive ? activeChapterItemRef : null}
									className={`reader-chapter-item${isActive ? " is-active" : ""}`}
								>
									<button
										type="button"
										className="reader-chapter-pick"
										onClick={() => {
											setCurrentChapterIndex(index);
											setShowChapterList(false);
										}}
										aria-current={isActive || undefined}
									>
										<span className="reader-chapter-index num">{index + 1}</span>
										<span className="reader-chapter-name truncate">
											{ch.title || `第 ${index + 1} 章`}
										</span>
									</button>
									{hasNoTitle && (
										<IconButton
											size="sm"
											label="AI 推荐章节名"
											className="reader-chapter-ai"
											onClick={() => handleSuggestChapterTitle(ch.id, index)}
											disabled={isSuggestingLocal}
										>
											<Icons.sparkle size={13} />
										</IconButton>
									)}
									{/* 章节衔接按钮：跟在章节标题后，靠右显示 */}
									{index < chapters.length - 1 && (
										<Button
											variant="ghost"
											size="sm"
											className="reader-bridge-btn"
											onClick={() => handleGenerateBridge(index)}
											disabled={isBridging}
											title={ch.title ? `生成"${ch.title}"到"${chapters[index + 1]?.title || "第" + (index + 2) + "章"}"之间的衔接段落` : "生成章节衔接段落"}
										>
											{isBridging ? (
												<>
													<Spinner />
													<span>生成中</span>
												</>
											) : (
												<>
													<Icons.combine size={13} />
													<span>衔接</span>
												</>
											)}
										</Button>
									)}
									{/* 最后一章：续写按钮与「衔接」同位置 */}
									{index === chapters.length - 1 && <AIContinuation />}
								</div>
								{showSuggestionsLocal && (
									<div className="reader-suggest">
										<div className="reader-suggest-head">
											<span>AI 推荐章节名</span>
											<IconButton
												size="sm"
												label="关闭推荐"
												onClick={() => chapterTitleSuggestion.handleCloseSuggestions(ch.id)}
											>
												<Icons.close size={12} />
											</IconButton>
										</div>
										{(chapterTitleSuggestions[ch.id] || []).map((title, idx) => (
											<button
												key={idx}
												type="button"
												className="reader-suggest-item"
												onClick={() => handleApplyChapterTitle(ch.id, title)}
											>
												{title}
											</button>
										))}
									</div>
								)}
							</Fragment>
						);
					})}
				</div>
			</Dialog>

			{/* ── 搜索弹窗 ──────────────────────────────────────── */}
			<Dialog
				open={showSearch}
				onClose={closeSearch}
				title="搜索"
				icon={<Icons.search size={16} />}
				size="md"
			>
				<div className="reader-search-bar">
					<Input
						type="text"
						placeholder="输入搜索内容..."
						value={searchQuery}
						onChange={(e) => {
							setSearchQuery(e.target.value);
							performSearch(e.target.value);
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								const idx = nextMatch();
								if (idx !== null) setHighlightedParagraph(idx);
							} else if (e.key === "Escape") {
								closeSearch();
							}
						}}
						autoFocus
						aria-label="搜索内容"
					/>
					{searchQuery && (
						<IconButton
							size="sm"
							label="清空搜索"
							onClick={() => {
								setSearchQuery("");
								performSearch("");
							}}
						>
							<Icons.close size={14} />
						</IconButton>
					)}
					<span className="reader-search-count num">
						{searchResults.length > 0 ? `${currentMatchIndex + 1}/${searchResults.length}` : searchQuery ? "无匹配" : ""}
					</span>
					<IconButton
						size="sm"
						label="上一个"
						disabled={searchResults.length === 0}
						onClick={() => {
							const idx = prevMatch();
							if (idx !== null) setHighlightedParagraph(idx);
						}}
					>
						<Icons.chevronUp size={15} />
					</IconButton>
					<IconButton
						size="sm"
						label="下一个"
						disabled={searchResults.length === 0}
						onClick={() => {
							const idx = nextMatch();
							if (idx !== null) setHighlightedParagraph(idx);
						}}
					>
						<Icons.chevronDown size={15} />
					</IconButton>
				</div>
				<div className="reader-search-results">
					{searchResults.map((result, index) => (
						<button
							key={index}
							type="button"
							className={`reader-search-result${index === currentMatchIndex ? " is-current" : ""}`}
							onClick={() => {
								const idx = handleSearchResultClick(index);
								if (idx !== null) setHighlightedParagraph(idx);
							}}
						>
							{result.text}
						</button>
					))}
				</div>
			</Dialog>

			{/* ── 阅读时长提醒 ──────────────────────────────────── */}
			<Dialog
				open={showReadingReminder}
				onClose={() => setShowReadingReminder(false)}
				title="温馨提醒"
				icon={<Icons.eye size={16} />}
				size="sm"
				footer={
					<>
						<Button
							variant="secondary"
							onClick={() => {
								setShowReadingReminder(false);
								setReadingMode(false);
							}}
						>
							<Icons.close size={15} />
							<span>退出阅读模式</span>
						</Button>
						<Button variant="primary" onClick={() => setShowReadingReminder(false)}>
							<Icons.eye size={15} />
							<span>继续阅读</span>
						</Button>
					</>
				}
			>
				<p className="reader-dialog-text">
					您已阅读 {Math.floor(readingTimeElapsed / 60000)} 分钟，请注意休息，保护眼睛！
				</p>
			</Dialog>

			{/* ── AI 章节衔接预览 ───────────────────────────────── */}
			<Dialog
				open={!!(showBridgePreview && bridgeContent)}
				onClose={handleCancelBridge}
				title="章节衔接预览"
				icon={<Icons.combine size={16} />}
				size="md"
				footer={
					<>
						<Button variant="secondary" onClick={handleCancelBridge}>
							取消
						</Button>
						<Button variant="primary" onClick={handleApplyBridge}>
							<Icons.combine size={15} />
							<span>追加到本章</span>
						</Button>
					</>
				}
			>
				<p className="reader-dialog-text">
					将衔接段落追加到第 {(bridgingIndex ?? 0) + 1} 章末尾
				</p>
				<div className="reader-bridge-text">{bridgeContent}</div>
			</Dialog>
		</div>
	);
}
