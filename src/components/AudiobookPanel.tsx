// ============================================================
// 有声书章节配音编排面板 — 角色匹配 / 逐段生成 / 环境音混音导出
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useNovelStore } from "../stores/novelStore";
import { useCharacterStore } from "../stores/characterStore";
import { useConfigStore } from "../stores/configStore";
import { useAIConfigStore } from "../stores/aiConfigStore";
import { useUIStore } from "../stores/uiStore";
import { useAudiobookStore } from "../stores/audiobookStore";
import { useWordReplacementStore } from "../stores/wordReplacementStore";
import { useMobile } from "../hooks/useMobile";
import { useTaskElapsed } from "../hooks/useElapsedTime";
import { Icons } from "./Icons";
import { Button } from "./Button";
import { Button as UiButton, Dialog, IconButton, Input, Select, Slider } from "./ui";
import { AudioPlayer } from "./AudioPlayer";
import { AudiobookDraftModal } from "./AudiobookDraftModal";
import { TaskFloatingWindow } from "./TaskFloatingWindow";
import { AudiobookAmbienceModal } from "./AudiobookAmbienceModal";
import { AudiobookAmbienceCandidates } from "./AudiobookAmbienceCandidates";
import { SfxLibraryBar } from "./SfxLibraryBar";
import { SfxSourcePanel } from "./SfxSourcePanel";
import { VoiceReferenceAudio } from "./VoiceReferenceAudio";
import { getChapterDisplayTitle, getNonEmptyParagraphs } from "../utils/chapterSplit";
import {
	AUDIOBOOK_AMBIENCE_CANDIDATE_SYSTEM_PROMPT,
	AUDIOBOOK_AMBIENCE_SYSTEM_PROMPT,
	AUDIOBOOK_EMOTION_FILL_SYSTEM_PROMPT,
	AUDIOBOOK_SEGMENT_ENHANCE_SYSTEM_PROMPT,
	buildAudiobookAmbienceCandidateUserPrompt,
	buildAudiobookAmbienceUserPrompt,
	buildAudiobookEmotionFillUserPrompt,
	buildAudiobookSegmentUserPrompt,
	detectProvider,
	parseAudiobookAmbienceCandidateResult,
	parseAudiobookAmbienceResult,
	parseAudiobookEmotionFillResult,
	parseBatchParagraphEmotionResult,
	sendChatCompletion,
	type ChatMessage,
	type ParagraphEmotionResult,
} from "../utils/aiClient";
import { generateId } from "../utils/id";
import { AUDIOBOOK_EMOTIONS, TONE_LABELS } from "../utils/emotionLexicon";
import { registerBackHandler } from "../utils/mobileBack";
import { exportBinaryToFile } from "../utils/fileExport";
import { exportAudiobookProject } from "../utils/audiobookProjectExport";
import { logger, clipForLog } from "../utils/logger";
import { playAudio, synthesizeSpeechWithVoice } from "../utils/ttsService";
import {
	AMBIENCE_POSITION_LABELS,
	AMBIENCE_POSITION_OPTIONS,
	AUDIOBOOK_TITLE_EXTRA_GAP_SECONDS,
	NARRATOR_NAME,
	SPEED_OPTIONS,
	applyDialectLabel,
	applyEmotionTag,
	assessAudiobookSegmentDuration,
	assessParagraphSfxOverflow,
	audiobookAudioKey,
	audiobookProjectKey,
	buildAudiobookSegments,
	buildSceneAssignments,
	buildSegmentsFromAnalysisDetailed,
	canonicalSpeaker,
	chunkParagraphsForAI,
	estimateChapterSeconds,
	findChapterTitleParagraphIndex,
	findNarratorCharacter,
	formatClock,
	getAudioDuration,
	hasSpeakableContent,
	isAbortError,
	renderAudiobookMix,
	resolveTrackTrimRange,
	resolveSceneTracks,
	resolveSegmentVoice,
	sanitizeTrackTrim,
	sceneParagraphRanges,
	shiftAnalysisIndexes,
	type AmbiencePosition,
	type AmbienceTrack,
	type AudiobookAmbienceCandidate,
	type AudiobookDurationAssessment,
	type AudiobookMixResult,
	type AudiobookProject,
	type AudiobookScene,
	type AudiobookSegment,
	type AudiobookSfxCandidate,
	type ParagraphSfxOverflowAssessment,
	type SegmentVoicePlan,
} from "../utils/audiobook";
import {
	deleteSegmentAudio,
	deleteSegmentAudioBatch,
	loadSegmentAudio,
	saveSegmentAudio,
} from "../utils/audiobookAudioStore";
import { saveAudiobookDraft, type AudiobookDraft } from "../utils/audiobookDraftStore";
import { findWordReplacementMatches } from "../utils/textReplace";
import {
	loadRemoteSfxSamples,
	getRemoteSfxDuration,
	MIN_SFX_DURATION,
	loadSfxCategory,
	loadSfxIndex,
	resolveSfxDownload,
	searchSfx,
	useSfxDownloadVersion,
	isSfxLibraryMissing,
	type SfxCategoryMeta,
	type SfxSound,
} from "../utils/sfxLibrary";
import { SFX_SOURCES, type SfxSourceId } from "../utils/sfxSources";

type Step = 1 | 2 | 3;

interface Props {
	novelId: string;
	novelName: string;
	onClose: () => void;
	/** 作为移动端页面级 tab 内联渲染（无遮罩浮层） */
	inline?: boolean;
}

// 面板内可最小化的长耗时 AI 分析任务
type AudiobookAnalyzeTask = "segment" | "ambience" | "candidates";

function sanitizeFileName(value: string): string {
	return value.replace(/[\\/:*?"<>|]/g, "_").trim() || "有声书章节";
}

function isTtsReady(provider: string, apiKey: string): boolean {
	return provider !== "cloud" || Boolean(apiKey.trim());
}

/** 连续遇到限流（429 Too many requests）达到该次数后自动暂停批量生成 */
const MAX_CONSECUTIVE_RATE_LIMIT = 5;

/** 判断 TTS 错误是否为服务端限流 */
function isRateLimitError(message: string): boolean {
	return /\b429\b/.test(message) || /too many requests/i.test(message) || /limitation/i.test(message);
}

/** 剩余时长简写：不足 1 分钟显示秒，否则显示分钟 */
function formatRemainingShort(seconds: number): string {
	if (seconds < 60) return `${Math.max(10, Math.round(seconds / 10) * 10)}秒`;
	return `${Math.max(1, Math.round(seconds / 60))}分`;
}

/** 段落原文展示：纯文本展示；首尾成对引号仅用于标识对白，展示时削减 */
function SegmentText({ text }: { text: string }) {
	const trimmed = text.trim();
	const quotePairs: Array<[string, string]> = [
		["“", "”"],
		["「", "」"],
		["『", "』"],
		["‘", "’"],
		['"', '"'],
		["'", "'"],
	];
	let displayText = trimmed;
	for (const [open, close] of quotePairs) {
		if (trimmed.length > open.length + close.length && trimmed.startsWith(open) && trimmed.endsWith(close)) {
			displayText = trimmed.slice(open.length, trimmed.length - close.length).trim();
			break;
		}
	}
	return <div className="audiobook-segment-text-plain">{displayText}</div>;
}

/** 返回顶部按钮：独立监听滚动并自行更新状态，避免滚动时重渲染整个编排面板 */
function BackToTopButton({ scrollContainerRef }: { scrollContainerRef: RefObject<HTMLDivElement | null> }) {
	const [visible, setVisible] = useState(false);
	const visibleRef = useRef(false);

	useEffect(() => {
		const el = scrollContainerRef.current;
		if (!el) return;
		let frame = 0;
		const update = () => {
			frame = 0;
			const next = el.scrollTop > 240;
			if (next === visibleRef.current) return;
			visibleRef.current = next;
			setVisible(next);
		};
		const onScroll = () => {
			if (frame) return;
			frame = window.requestAnimationFrame(update);
		};
		el.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			el.removeEventListener("scroll", onScroll);
			if (frame) window.cancelAnimationFrame(frame);
		};
	}, [scrollContainerRef]);

	if (!visible) return null;
	return (
		<IconButton
			label="返回顶部"
			className="audiobook-back-top"
			onClick={() => scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
		>
			<Icons.chevronUp size={20} />
		</IconButton>
	);
}

/** 场景覆盖段落的展示文案，如「段落 3-5、8」 */
function formatSceneRanges(ranges: Array<{ start: number; end: number }>): string {
	if (ranges.length === 0) return "未指派段落";
	return ranges
		.map(({ start, end }) => (start === end ? `段落 ${start + 1}` : `段落 ${start + 1}-${end + 1}`))
		.join("、");
}

/** 时间轴时间戳：分:秒（保留一位小数），用于音轨开始 / 结束时间展示 */
function formatTrackTime(seconds: number): string {
	const safe = Math.max(0, Math.round(seconds * 10) / 10);
	const minutes = Math.floor(safe / 60);
	const remainder = safe - minutes * 60;
	return `${String(minutes).padStart(2, "0")}:${remainder.toFixed(1).padStart(4, "0")}`;
}

/** 按音轨裁剪区间截取试听采样（秒换算为帧） */
function sliceTrackSamples(
	samples: Float32Array,
	sampleRate: number,
	track: Pick<AmbienceTrack, "trimStart" | "trimEnd">,
): Float32Array {
	if (samples.length === 0) return samples;
	const { start, end } = resolveTrackTrimRange(samples.length / sampleRate, track.trimStart, track.trimEnd);
	const startIndex = Math.min(samples.length - 1, Math.max(0, Math.round(start * sampleRate)));
	const endIndex = Math.min(samples.length, Math.max(startIndex + 1, Math.round(end * sampleRate)));
	return samples.slice(startIndex, endIndex);
}

/** 音效素材裁剪滑块：从合并音效素材中截取需要播放的片段 */
function TrackTimeRangeFields({
	duration,
	url,
	trimStart,
	trimEnd,
	onChange,
	onReset,
	onDurationMeasured,
}: {
	/** 素材原始总时长（秒，来自元数据，可能不准确） */
	duration: number;
	/** 素材地址，用于解码取得真实时长作为滑块尺度 */
	url?: string;
	trimStart?: number;
	trimEnd?: number;
	onChange: (start: number, end: number) => void;
	onReset: () => void;
	onDurationMeasured?: (duration: number) => void;
}) {
	// 测量结果与素材地址绑定，地址变化时自动失效回退到元数据
	const [measured, setMeasured] = useState<{ url: string; value: number } | null>(null);
	const onMeasuredRef = useRef(onDurationMeasured);
	useEffect(() => {
		onMeasuredRef.current = onDurationMeasured;
	});
	useEffect(() => {
		if (!url) return;
		let cancelled = false;
		getRemoteSfxDuration(url)
			.then((value) => {
				if (cancelled || !Number.isFinite(value) || value <= 0.2) return;
				setMeasured({ url, value });
				onMeasuredRef.current?.(value);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [url]);

	// 以解码得到的真实时长为准，元数据仅作加载前的兜底
	const measuredDuration = measured && measured.url === url ? measured.value : null;
	const scaleDuration = measuredDuration ?? duration;
	if (!Number.isFinite(scaleDuration) || scaleDuration <= 0.2) return null;
	/** 滑块最小粒度与最短区间（秒） */
	const minSpan = Math.min(0.2, scaleDuration);
	const max = Math.max(minSpan, Math.round(scaleDuration * 10) / 10);
	const sanitized = sanitizeTrackTrim(scaleDuration, trimStart, trimEnd);
	const { start, end } = resolveTrackTrimRange(scaleDuration, sanitized.trimStart, sanitized.trimEnd);
	const overridden = sanitized.trimStart !== undefined || sanitized.trimEnd !== undefined;
	return (
		<div className="audiobook-track-time-range">
			<label className="audiobook-field">
				<span>开始</span>
				<Slider
					min={0}
					max={max}
					step={0.1}
					value={[start]}
					onValueChange={([value]) => onChange(Math.min(value, Math.max(0, end - minSpan)), end)}
					aria-label="音效素材开始时间"
				/>
				<em>{formatTrackTime(start)}</em>
			</label>
			<label className="audiobook-field">
				<span>结束</span>
				<Slider
					min={0}
					max={max}
					step={0.1}
					value={[end]}
					onValueChange={([value]) => onChange(start, Math.min(max, Math.max(start + minSpan, value)))}
					aria-label="音效素材结束时间"
				/>
				<em>{formatTrackTime(end)}</em>
			</label>
			{overridden && (
				<UiButton variant="ghost" className="audiobook-link-btn" onClick={onReset}>
					<Icons.refreshCw size={13} />
					恢复默认
				</UiButton>
			)}
		</div>
	);
}

/** 「全部」分类标识：选中后聚合所有分类音效，支持跨分类搜索 */
const ALL_SFX_CATEGORY_ID = "__all__";

export function AudiobookPanel({ novelId, novelName, onClose, inline = false }: Props) {
	const { isMobile } = useMobile();
	useSfxDownloadVersion();
	const chapters = useNovelStore((s) => s.chapters);
	const currentChapterIndex = useNovelStore((s) => s.currentChapterIndex);
	const novelCharactersMap = useCharacterStore((s) => s.novelCharacters);
	const ttsConfig = useConfigStore((s) => s.ttsConfig);
	const aiConfig = useAIConfigStore((s) => s.aiConfig);
	const wordReplacementEnabled = useWordReplacementStore((s) => s.enabled);
	const wordReplacements = useWordReplacementStore((s) => s.replacements);

	const projects = useAudiobookStore((s) => s.projects);
	const setProject = useAudiobookStore((s) => s.setProject);
	const updateProject = useAudiobookStore((s) => s.updateProject);
	const updateSegment = useAudiobookStore((s) => s.updateSegment);
	const setSegments = useAudiobookStore((s) => s.setSegments);
	const setAmbience = useAudiobookStore((s) => s.setAmbience);
	const draftAutoSaveEnabled = useAudiobookStore((s) => s.draftAutoSaveEnabled);
	const draftAutoSaveIntervalSec = useAudiobookStore((s) => s.draftAutoSaveIntervalSec);

	const [chapterIndex, setChapterIndex] = useState(currentChapterIndex);
	const [step, setStep] = useState<Step>(1);
	const [customSpeakerFor, setCustomSpeakerFor] = useState<string | null>(null);
	const [customSpeakerValue, setCustomSpeakerValue] = useState("");
	/** 正在新建场景的段落下标；-1 表示在场景面板中新建 */
	const [sceneEditorFor, setSceneEditorFor] = useState<number | null>(null);
	const [sceneNameValue, setSceneNameValue] = useState("");
	/** 素材库当前添加目标场景；为空时添加为整章音轨 */
	const [sceneTargetId, setSceneTargetId] = useState<string | null>(null);
	const [draftModalOpen, setDraftModalOpen] = useState(false);
	/** 正在编辑的环境音音轨 id */
	const [ambienceEditorId, setAmbienceEditorId] = useState<string | null>(null);
	const [lastSavedAt, setLastSavedAt] = useState(0);
	/** 角色筛选：只显示该角色的段落，null 表示显示全部 */
	const [speakerFilter, setSpeakerFilter] = useState<string | null>(null);
	/** 正在插入环境音的段落序号，null 表示未打开插入弹窗 */
	const [ambienceInsertFor, setAmbienceInsertFor] = useState<number | null>(null);
	/** 文本与角色页正在替换的音效候选（片段 id + 候选序号） */
	const [sfxCandidateEditor, setSfxCandidateEditor] = useState<{
		segmentId: string;
		candidateIndex: number;
	} | null>(null);
	/** 音效与导出页各区块折叠状态，缺省为展开 */
	const [collapsedSfxSections, setCollapsedSfxSections] = useState<Record<string, boolean>>({});
	const toggleSfxSection = useCallback((id: string) => {
		setCollapsedSfxSections((prev) => ({ ...prev, [id]: !prev[id] }));
	}, []);
	const expandSfxSection = useCallback((id: string) => {
		setCollapsedSfxSections((prev) => (prev[id] ? { ...prev, [id]: false } : prev));
	}, []);

	/** 当前章节的草稿保存状态：最近保存时间 / 自动草稿 id */
	const draftStateRef = useRef({
		key: "",
		savedAt: 0,
		autoId: null as string | null,
		autoCreatedAt: 0,
	});
	const autoSaveErrorNotifiedRef = useRef(false);

	const key = audiobookProjectKey(novelId, chapterIndex);
	const project = projects[key];
	const chapter = chapters[chapterIndex];
	/** 非空段落原文：paragraphIndex 与这里的下标一一对应 */
	const paragraphs = useMemo(
		() => (chapter ? getNonEmptyParagraphs(chapter.content) : []),
		[chapter],
	);
	const characters = useMemo(
		() => novelCharactersMap[novelId] ?? [],
		[novelCharactersMap, novelId],
	);
	/** 角色信息中配置的旁白角色名，用于首次进入时自动带入旁白指定 */
	const configuredNarratorName = useMemo(
		() => findNarratorCharacter(characters)?.name ?? "",
		[characters],
	);

	// 纯标点片段（省略号、破折号等）不展示也不参与配音
	const segments = useMemo(
		() => (project?.segments ?? []).filter((segment) => hasSpeakableContent(segment.text)),
		[project?.segments],
	);
	const ambience = useMemo(() => project?.ambience ?? [], [project?.ambience]);
	/** 场景（二级状态）：章节 → 场景 → 段落 */
	const scenes = useMemo(() => project?.scenes ?? [], [project?.scenes]);
	const paragraphScenes = useMemo(() => project?.paragraphScenes ?? {}, [project?.paragraphScenes]);
	/** 整章 / 段落级音轨（场景音轨在场景面板中单独展示） */
	const globalAmbience = useMemo(
		() => ambience.filter((track) => !track.sceneId),
		[ambience],
	);
	/** 当前正在编辑的环境音音轨 */
	const editingAmbienceTrack = useMemo(
		() => ambience.find((track) => track.id === ambienceEditorId) ?? null,
		[ambience, ambienceEditorId],
	);
	/** 文本与角色页当前正在替换的音效候选及其所属片段 */
	const editingSfxCandidate = useMemo(() => {
		if (!sfxCandidateEditor) return null;
		const segment = segments.find((item) => item.id === sfxCandidateEditor.segmentId);
		const candidate = segment?.sfxCandidates?.[sfxCandidateEditor.candidateIndex];
		if (!segment || !candidate) return null;
		return { segment, candidate };
	}, [sfxCandidateEditor, segments]);
	/** 当前候选已加入音轨时对应的音轨（用于试听当前音效与原地替换） */
	const editingSfxCandidateTrack = useMemo(() => {
		if (!editingSfxCandidate || !project) return null;
		const { segment, candidate } = editingSfxCandidate;
		if (!candidate.remote) return null;
		const position = candidate.position ?? "during";
		return project.ambience.find((track) =>
			track.remote?.id === candidate.remote?.id
			&& track.paragraphIndex === segment.paragraphIndex
			&& (track.position ?? "chapter") === position
		) ?? null;
	}, [editingSfxCandidate, project]);
	const sceneOptions = useMemo(
		() => [
			{ value: "", label: "未归入场景" },
			...scenes.map((scene) => ({ value: scene.id, label: scene.name })),
			{ value: "__new__", label: "＋ 新建场景…" },
		],
		[scenes],
	);
	/** 旁白指定角色（空字符串表示使用默认旁白音色） */
	const narratorCharacter = project?.narratorCharacter ?? "";
	const gapMs = project?.gapMs ?? 300;
	/** 章节标题所在段落序号：标题朗读结束后使用更长停顿 */
	const titleParagraphIndex = useMemo(
		() => findChapterTitleParagraphIndex(
			paragraphs,
			project?.chapterTitle || getChapterDisplayTitle(chapter, chapterIndex),
		),
		[paragraphs, project?.chapterTitle, chapter, chapterIndex],
	);
	/** 段落中音效超出配音时长的评估结果（键为音轨 id），用于在音效与导出页高亮提示 */
	const sfxOverflowById = useMemo(() => {
		const map = new Map<string, ParagraphSfxOverflowAssessment>();
		for (const track of globalAmbience) {
			const result = assessParagraphSfxOverflow(track, segments, gapMs);
			if (result?.overflow) map.set(track.id, result);
		}
		return map;
	}, [globalAmbience, segments, gapMs]);

	// ── 音频缓存与播放状态 ──
	const audioCacheRef = useRef<Map<string, ArrayBuffer>>(new Map());
	const playAbortRef = useRef<AbortController | null>(null);
	const genAbortRef = useRef<AbortController | null>(null);
	/** 批量生成的目标片段字数，用于估算剩余时长 */
	const [genBatch, setGenBatch] = useState<{ ids: Set<string>; totalChars: number } | null>(null);
	/** 批量生成已用秒数：每完成一段刷新一次 */
	const [genElapsedSec, setGenElapsedSec] = useState(0);
	const [playingSegmentId, setPlayingSegmentId] = useState<string | null>(null);
	const [generating, setGenerating] = useState(false);
	const [generateLabel, setGenerateLabel] = useState("");
	// ── 生成进度悬浮球 / 失败段落定位 ──
	/** 失败段落定位游标：每次点击悬浮球后移到下一段 */
	const failedCursorRef = useRef(0);
	/** 时长异常段落定位游标：每次点击后移到下一段 */
	const anomalyCursorRef = useRef(0);
	/** 最近一次定位的时长异常段落 id，用于短暂高亮 */
	const [locatedSegmentId, setLocatedSegmentId] = useState<string | null>(null);
	const [analyzingEmotion, setAnalyzingEmotion] = useState(false);
	/** AI 智能切分方式选择弹窗（取消 / 整章分析 / 开始切分） */
	const [aiSegmentConfirmOpen, setAiSegmentConfirmOpen] = useState(false);
	/** 正在重新分析单个段落的段落序号 */
	const [reanalyzingParagraph, setReanalyzingParagraph] = useState<number | null>(null);
	/** 是否正在补充缺失的情绪/语调标注（用于区分按钮文案） */
	const [fillingEmotion, setFillingEmotion] = useState(false);
	const [emotionLabel, setEmotionLabel] = useState("");
	const emotionAbortRef = useRef<AbortController | null>(null);
	const [analyzingAmbience, setAnalyzingAmbience] = useState(false);
	const [ambienceLabel, setAmbienceLabel] = useState("");
	const ambienceAbortRef = useRef<AbortController | null>(null);
	/** 分段生成页的「环境音添加」：AI 分析候选区域 */
	const [analyzingCandidates, setAnalyzingCandidates] = useState(false);
	const [candidateLabel, setCandidateLabel] = useState("");
	const candidateAbortRef = useRef<AbortController | null>(null);

	// 最小化到悬浮窗状态（整章分析等长耗时 AI 分析任务）
	const [panelMinimized, setPanelMinimized] = useState(false);
	const [minimizedAnalyzeTask, setMinimizedAnalyzeTask] = useState<{
		task: AudiobookAnalyzeTask;
		title: string;
	} | null>(null);
	// 各分析任务耗时（进行中动态更新，结束后保留最终值）
	const { lastElapsed: analyzingEmotionElapsed } = useTaskElapsed(analyzingEmotion);
	const { lastElapsed: analyzingAmbienceElapsed } = useTaskElapsed(analyzingAmbience);
	const { lastElapsed: analyzingCandidatesElapsed } = useTaskElapsed(analyzingCandidates);
	const activeAnalyzeTask: AudiobookAnalyzeTask | null = analyzingEmotion
		? "segment"
		: analyzingAmbience
			? "ambience"
			: analyzingCandidates
				? "candidates"
				: null;
	const activeAnalyzeTitle = analyzingEmotion
		? fillingEmotion
			? "补充情绪语调"
			: "AI 智能切分"
		: analyzingAmbience
			? "AI 分析环境音"
			: "环境音添加";

	const handleMinimizePanel = useCallback(() => {
		if (!activeAnalyzeTask) return;
		setMinimizedAnalyzeTask({ task: activeAnalyzeTask, title: activeAnalyzeTitle });
		setPanelMinimized(true);
	}, [activeAnalyzeTask, activeAnalyzeTitle]);

	const handleRestorePanel = useCallback(() => {
		setPanelMinimized(false);
		setMinimizedAnalyzeTask(null);
	}, []);

	const [previewingPreset, setPreviewingPreset] = useState<string | null>(null);
	const audioContextRef = useRef<AudioContext | null>(null);
	const previewRef = useRef<{ source: AudioBufferSourceNode; gain: GainNode } | null>(null);

	/** 内容滚动容器与「返回顶部」按钮显隐 */
	const bodyRef = useRef<HTMLDivElement>(null);


	// ── 音效素材来源（sounddino / Freesound / 外链站点 / 本地导入）──
	const [sfxSource, setSfxSource] = useState<SfxSourceId>("sounddino");
	// ── sounddino 音效库 ──
	const [sfxIndex, setSfxIndex] = useState<SfxCategoryMeta[]>([]);
	const [sfxCategoryId, setSfxCategoryId] = useState("");
	const [sfxItems, setSfxItems] = useState<SfxSound[]>([]);
	const [sfxLoading, setSfxLoading] = useState(false);
	const [sfxQuery, setSfxQuery] = useState("");
	const [sfxLimit, setSfxLimit] = useState(60);
	/** 音效库版本号：获取 / 更新完成后自增，触发分类目录重新加载 */
	const [sfxLibraryVersion, setSfxLibraryVersion] = useState(0);

	useEffect(() => {
		let cancelled = false;
		loadSfxIndex()
			.then((list) => {
				if (cancelled) return;
				setSfxIndex(list);
				setSfxCategoryId((current) =>
					current && list.some((item) => item.id === current) ? current : list[0]?.id ?? "",
				);
				if (list.length > 0) setSfxLoading(true);
			})
			.catch((error) => {
				// 音效库尚未获取属于正常初始状态，不作为错误上报
				if (isSfxLibraryMissing(error)) return;
				logger.errorGeneric("[Audiobook]", "音效分类加载失败:", error);
			});
		return () => {
			cancelled = true;
		};
	}, [sfxLibraryVersion]);

	const filteredSfx = useMemo(() => {
		const query = sfxQuery.trim();
		if (!query) return sfxItems;
		return sfxItems.filter((item) => item.name.includes(query));
	}, [sfxItems, sfxQuery]);

	const activeSfxCategory = sfxIndex.find((item) => item.id === sfxCategoryId);
	/** 全部分类音效总数 */
	const sfxTotalCount = useMemo(
		() => sfxIndex.reduce((sum, item) => sum + item.count, 0),
		[sfxIndex],
	);

	const selectSfxCategory = useCallback((id: string) => {
		setSfxCategoryId(id);
		setSfxQuery("");
		setSfxLimit(60);
		setSfxLoading(true);
	}, []);

	// Android 返回键：优先关闭草稿箱，其次回退编排步骤，步骤 1 时交给 App 关闭面板
	useEffect(() => {
		return registerBackHandler(() => {
			if (aiSegmentConfirmOpen) {
				setAiSegmentConfirmOpen(false);
				return true;
			}
			if (draftModalOpen) {
				setDraftModalOpen(false);
				return true;
			}
			if (ambienceEditorId) {
				setAmbienceEditorId(null);
				return true;
			}
			if (step === 1) return false;
			setStep(step === 3 ? 2 : 1);
			return true;
		});
	}, [step, draftModalOpen, ambienceEditorId, aiSegmentConfirmOpen]);

	const [mixResult, setMixResult] = useState<AudiobookMixResult | null>(null);
	const [mixUrl, setMixUrl] = useState<string | null>(null);
	const mixUrlRef = useRef<string | null>(null);
	const [rendering, setRendering] = useState(false);
	const [renderProgress, setRenderProgress] = useState(0);
	const [renderLabel, setRenderLabel] = useState("");
	const [exportingProject, setExportingProject] = useState(false);
	const [projectExportLabel, setProjectExportLabel] = useState("");

	const showToast = useCallback(
		(message: string, type: "success" | "error" | "warning" | "info" = "info") => {
			useUIStore.getState().showToast(message, type);
		},
		[],
	);

	useEffect(() => {
		if (!sfxCategoryId) return;
		let cancelled = false;
		if (sfxCategoryId === ALL_SFX_CATEGORY_ID) {
			if (sfxIndex.length === 0) {
				Promise.resolve().then(() => {
					if (cancelled) return;
					setSfxItems([]);
					setSfxLoading(false);
				});
				return () => {
					cancelled = true;
				};
			}
			// 全部：并发加载所有分类，支持跨分类搜索
			Promise.allSettled(sfxIndex.map((meta) => loadSfxCategory(meta.file)))
				.then((results) => {
					if (cancelled) return;
					const items: SfxSound[] = [];
					let failed = 0;
					for (const result of results) {
						if (result.status === "fulfilled") items.push(...result.value);
						else failed += 1;
					}
					setSfxItems(items);
					if (failed === results.length) {
						logger.errorGeneric("[Audiobook]", "音效列表加载失败:", results[0]?.status === "rejected" ? results[0].reason : "未知错误");
						showToast("音效列表加载失败，请检查网络", "error");
					} else if (failed > 0) {
						logger.warn?.("[Audiobook]", `部分音效分类加载失败（${failed}/${results.length}）`);
					}
				})
				.finally(() => {
					if (!cancelled) setSfxLoading(false);
				});
			return () => {
				cancelled = true;
			};
		}
		const meta = sfxIndex.find((item) => item.id === sfxCategoryId);
		if (!meta) return;
		loadSfxCategory(meta.file)
			.then((items) => {
				if (!cancelled) setSfxItems(items);
			})
			.catch((error) => {
				if (cancelled) return;
				logger.errorGeneric("[Audiobook]", "音效列表加载失败:", error);
				showToast("音效列表加载失败，请检查网络", "error");
			})
			.finally(() => {
				if (!cancelled) setSfxLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [sfxCategoryId, sfxIndex, showToast]);

	const clearMix = useCallback(() => {
		if (mixUrlRef.current) {
			URL.revokeObjectURL(mixUrlRef.current);
			mixUrlRef.current = null;
		}
		setMixUrl(null);
		setMixResult(null);
	}, []);

	const stopPlayback = useCallback(() => {
		playAbortRef.current?.abort();
		playAbortRef.current = null;
		setPlayingSegmentId(null);
	}, []);

	const stopPreview = useCallback(() => {
		try {
			previewRef.current?.source.stop();
		} catch {
			// 已停止时忽略
		}
		previewRef.current = null;
		setPreviewingPreset(null);
	}, []);

	// ── 草稿保存与恢复 ──
	const saveDraftSnapshot = useCallback(
		async (mode: "manual" | "auto"): Promise<boolean> => {
			const current = useAudiobookStore.getState().projects[key];
			if (!current) return false;
			const state = draftStateRef.current;
			const reuseAuto = mode === "auto" && Boolean(state.autoId);
			const id = reuseAuto ? (state.autoId as string) : generateId("draft");
			const createdAt = reuseAuto ? state.autoCreatedAt : Date.now();
			const saved = await saveAudiobookDraft({
				id,
				novelId,
				chapterIndex: current.chapterIndex,
				chapterTitle: current.chapterTitle,
				mode,
				step,
				createdAt,
				project: current,
			});
			if (!saved) return false;
			draftStateRef.current = {
				key,
				savedAt: saved.updatedAt,
				autoId: mode === "auto" ? saved.id : state.autoId,
				autoCreatedAt: mode === "auto" ? saved.createdAt : state.autoCreatedAt,
			};
			setLastSavedAt(saved.updatedAt);
			return true;
		},
		[key, novelId, step],
	);

	const handleSaveDraft = useCallback(async () => {
		if (!project) {
			showToast("当前没有可保存的编排内容", "warning");
			return;
		}
		const ok = await saveDraftSnapshot("manual");
		showToast(
			ok ? "草稿已保存，可在「草稿箱」中随时恢复" : "草稿保存失败，请检查本地存储空间",
			ok ? "success" : "error",
		);
	}, [project, saveDraftSnapshot, showToast]);

	const handleLoadDraft = useCallback(
		(draft: AudiobookDraft) => {
			if (draft.project.novelId !== novelId) {
				showToast("草稿与当前小说不匹配，无法载入", "error");
				return;
			}
			if (!chapters[draft.chapterIndex]) {
				showToast("草稿对应的章节已不存在，无法载入", "error");
				return;
			}
			stopPlayback();
			stopPreview();
			clearMix();
			genAbortRef.current?.abort();
			emotionAbortRef.current?.abort();
			ambienceAbortRef.current?.abort();
			audioCacheRef.current.clear();
			setCustomSpeakerFor(null);
			setCustomSpeakerValue("");
			setSceneEditorFor(null);
			setSceneNameValue("");
			setSceneTargetId(null);
			setAmbienceEditorId(null);
			const targetKey = audiobookProjectKey(novelId, draft.chapterIndex);
			draftStateRef.current = {
				key: targetKey,
				savedAt: draft.updatedAt,
				autoId: draft.mode === "auto" ? draft.id : null,
				autoCreatedAt: draft.createdAt,
			};
			setLastSavedAt(draft.updatedAt);
			setProject(targetKey, draft.project);
			setStep(draft.step);
			if (draft.chapterIndex !== chapterIndex) {
				setChapterIndex(draft.chapterIndex);
			}
			setDraftModalOpen(false);
			showToast(
				`已载入草稿「${draft.chapterTitle}」，共 ${draft.segmentCount} 个片段`,
				"success",
			);
		},
		[
			novelId, chapters, chapterIndex, stopPlayback, stopPreview, clearMix,
			setProject, showToast,
		],
	);

	// 切换章节时重置草稿保存状态（载入草稿时会先写入目标章节的状态，避免被误重置）
	useEffect(() => {
		if (draftStateRef.current.key !== key) {
			draftStateRef.current = { key, savedAt: 0, autoId: null, autoCreatedAt: 0 };
			autoSaveErrorNotifiedRef.current = false;
			setLastSavedAt(0);
		}
	}, [key]);

	// 定时自动保存：仅在内容有变更时写入，同一章节复用同一条自动草稿
	useEffect(() => {
		if (!draftAutoSaveEnabled) return;
		const intervalMs = Math.max(30, draftAutoSaveIntervalSec) * 1000;
		const timer = window.setInterval(() => {
			const current = useAudiobookStore.getState().projects[key];
			if (!current) return;
			if (current.updatedAt <= draftStateRef.current.savedAt) return;
			void saveDraftSnapshot("auto").then((ok) => {
				if (ok) {
					autoSaveErrorNotifiedRef.current = false;
					return;
				}
				if (!autoSaveErrorNotifiedRef.current) {
					autoSaveErrorNotifiedRef.current = true;
					showToast("草稿自动保存失败，请检查本地存储空间", "error");
				}
			});
		}, intervalMs);
		return () => window.clearInterval(timer);
	}, [draftAutoSaveEnabled, draftAutoSaveIntervalSec, key, saveDraftSnapshot, showToast]);


	// 初始化项目：首次进入章节时自动提取文本并匹配角色
	useEffect(() => {
		if (project || !chapter) return;
		const nextSegments = buildAudiobookSegments(chapter.content, characters);
		setProject(key, {
			novelId,
			chapterIndex,
			chapterTitle: getChapterDisplayTitle(chapter, chapterIndex),
			segments: nextSegments,
			ambience: [],
			gapMs: 300,
			confirmed: false,
			narratorCharacter: configuredNarratorName || undefined,
			updatedAt: Date.now(),
		});
	}, [project, chapter, chapterIndex, characters, configuredNarratorName, key, novelId, setProject]);

	// 小说角色中配置了旁白时，自动带入旁白指定；用户手动选择过（含默认音色）后不再覆盖
	useEffect(() => {
		if (!project || !configuredNarratorName) return;
		if (project.narratorCharacter !== undefined) return;
		updateProject(key, { narratorCharacter: configuredNarratorName });
	}, [project, configuredNarratorName, key, updateProject]);

	// 卸载清理（章节切换的清理在 chapterChanged 中处理）
	useEffect(() => {
		const audioCache = audioCacheRef.current;
		return () => {
			audioCache.clear();
			stopPlayback();
			stopPreview();
			clearMix();
			void audioContextRef.current?.close();
			emotionAbortRef.current?.abort();
			ambienceAbortRef.current?.abort();
		};
	}, [stopPlayback, stopPreview, clearMix]);

	const voicePlans = useMemo(() => {
		const map = new Map<string, SegmentVoicePlan>();
		for (const segment of segments) {
			if (!map.has(segment.speaker)) {
				map.set(
					segment.speaker,
					resolveSegmentVoice(segment.speaker, characters, ttsConfig, narratorCharacter),
				);
			}
		}
		return map;
	}, [segments, characters, ttsConfig, narratorCharacter]);

	/** 仅在使用预设音色时展示音色提示；音色设计 / 音色复刻不展示 */
	const showVoiceHint = useMemo(() => {
		if (ttsConfig.provider === "cloud") {
			return (ttsConfig.cloudVoiceMode ?? "preset") === "preset";
		}
		if (ttsConfig.provider === "local") {
			return ttsConfig.localEngine !== "qwen3-voicedesign";
		}
		return true;
	}, [ttsConfig.provider, ttsConfig.cloudVoiceMode, ttsConfig.localEngine]);

	const speakerOptions = useMemo(() => {
		const names = new Set<string>([NARRATOR_NAME, ...characters.map((c) => c.name)]);
		for (const segment of segments) names.add(segment.speaker);
		return [
			...Array.from(names).map((name) => ({ value: name, label: name })),
			{ value: "__custom__", label: "＋ 自定义角色…" },
		];
	}, [characters, segments]);

	/** 旁白指定选项：默认旁白 + 全部角色 */
	const narratorOptions = useMemo(
		() => [
			{ value: "", label: "默认旁白音色" },
			...characters.map((c) => ({ value: c.name, label: c.name })),
		],
		[characters],
	);

	// 情绪 / 语调选项：内置列表 + 当前片段已使用的自定义值，避免 AI 返回词条无法显示
	const emotionOptions = useMemo(() => {
		const values = new Set<string>(AUDIOBOOK_EMOTIONS);
		for (const segment of segments) {
			if (segment.emotion) values.add(segment.emotion);
		}
		return [...values].map((value) => ({ value, label: value }));
	}, [segments]);

	const toneOptions = useMemo(() => {
		const values = new Set<string>(TONE_LABELS);
		for (const segment of segments) {
			if (segment.tone) values.add(segment.tone);
		}
		return [...values].map((value) => ({ value, label: value }));
	}, [segments]);

	const moodCount = useMemo(
		() => segments.filter((s) => s.emotion).length,
		[segments],
	);

	/** 缺少情绪或语调标注的片段数量 */
	const missingMoodCount = useMemo(
		() => segments.filter((s) => !s.emotion || !s.tone).length,
		[segments],
	);

	const doneCount = useMemo(
		() => segments.filter((s) => s.status === "done").length,
		[segments],
	);
	const failedSegments = useMemo(
		() => segments.filter((s) => s.status === "error"),
		[segments],
	);
	/** 生成进度：已完成 + 已失败的段落均视为已处理 */
	const progressPct = segments.length
		? Math.round(((doneCount + failedSegments.length) / segments.length) * 100)
		: 0;

	/** 预计剩余秒数：每完成一段重新计算一次，用 已用时间 ÷（已处理原文字数 / 本次目标原文字数）推算总耗时，再减去已用时间 */
	const remainingSeconds = useMemo(() => {
		if (!generating || !genBatch || genBatch.totalChars <= 0 || genElapsedSec < 5) return null;
		const processedChars = segments.reduce(
			(sum, segment) =>
				genBatch.ids.has(segment.id) && (segment.status === "done" || segment.status === "error")
					? sum + segment.text.length
					: sum,
			0,
		);
		const ratio = processedChars / genBatch.totalChars;
		if (ratio <= 0) return null;
		return Math.max(0, (genElapsedSec * (1 - ratio)) / ratio);
	}, [generating, genBatch, genElapsedSec, segments]);

	/** 失败数量变化时，定位游标重置到第一个失败段落 */
	useEffect(() => {
		failedCursorRef.current = 0;
	}, [failedSegments.length]);

	/** 滚动到指定段落 */
	const focusSegmentRow = useCallback((segmentId: string) => {
		const node = document.getElementById(`audiobook-segment-${segmentId}`);
		if (!node) return;
		node.scrollIntoView({ behavior: "smooth", block: "center" });
	}, []);

	/** 悬浮球点击：生成中定位当前段落，结束后依次定位失败段落 */
	const handleFloatBallClick = useCallback(() => {
		if (generating) {
			if (step !== 2) return;
			const current = segments.find((s) => s.status === "generating");
			if (current) focusSegmentRow(current.id);
			return;
		}
		if (failedSegments.length === 0) return;
		const target = failedSegments[failedCursorRef.current % failedSegments.length];
		failedCursorRef.current = (failedCursorRef.current + 1) % failedSegments.length;
		if (step !== 2) {
			setStep(2);
			window.setTimeout(() => focusSegmentRow(target.id), 120);
			return;
		}
		focusSegmentRow(target.id);
	}, [generating, step, segments, failedSegments, focusSegmentRow]);

	const estimatedSeconds = useMemo(
		() => estimateChapterSeconds(segments, gapMs, { titleParagraphIndex }),
		[segments, gapMs, titleParagraphIndex],
	);
	/** 每段时长评估：按文本字数预估并对比实际生成时长，识别异常偏短/偏长 */
	const durationAssessments = useMemo(() => {
		const map = new Map<string, AudiobookDurationAssessment>();
		for (const segment of segments) {
			map.set(segment.id, assessAudiobookSegmentDuration(segment));
		}
		return map;
	}, [segments]);
	/** 时长异常段落列表（保持当前段落顺序） */
	const durationAnomalySegments = useMemo(
		() => segments.filter((segment) => durationAssessments.get(segment.id)?.anomaly),
		[segments, durationAssessments],
	);
	/** 异常数量变化时，定位游标重置到第一个异常段落 */
	useEffect(() => {
		anomalyCursorRef.current = 0;
	}, [durationAnomalySegments.length]);
	/** 定位高亮短暂展示后自动清除 */
	useEffect(() => {
		if (!locatedSegmentId) return;
		const timer = window.setTimeout(() => setLocatedSegmentId(null), 2000);
		return () => window.clearTimeout(timer);
	}, [locatedSegmentId]);
	/** 依次定位时长异常段落，并短暂高亮当前定位行 */
	const handleLocateDurationAnomaly = useCallback(() => {
		if (durationAnomalySegments.length === 0) return;
		const target = durationAnomalySegments[anomalyCursorRef.current % durationAnomalySegments.length];
		anomalyCursorRef.current = (anomalyCursorRef.current + 1) % durationAnomalySegments.length;
		focusSegmentRow(target.id);
		setLocatedSegmentId(target.id);
	}, [durationAnomalySegments, focusSegmentRow]);
	const speakerStats = useMemo(() => {
		const genderByName = new Map(characters.map((character) => [character.name, character.gender] as const));
		const stats = new Map<
			string,
			{ count: number; seconds: number; gender: "male" | "female" | "other" }
		>();
		for (const segment of segments) {
			const entry = stats.get(segment.speaker) ?? {
				count: 0,
				seconds: 0,
				gender: genderByName.get(segment.speaker) ?? "other",
			};
			entry.count += 1;
			entry.seconds += segment.duration ?? 0;
			stats.set(segment.speaker, entry);
		}
		return [...stats.entries()].sort((a, b) => b[1].count - a[1].count);
	}, [segments, characters]);

	/** 角色筛选后仍存在时才生效：重新识别角色后原筛选角色可能已消失，自动回退为显示全部 */
	const activeSpeakerFilter =
		speakerFilter && speakerStats.some(([name]) => name === speakerFilter) ? speakerFilter : null;

	/** 当前筛选角色（用于试听 Base 参考音频） */
	const filteredCharacter = activeSpeakerFilter
		? characters.find((character) => character.name === activeSpeakerFilter) ?? null
		: null;

	const paragraphGroups = useMemo(() => {
		const groups = new Map<number, AudiobookSegment[]>();
		for (const segment of segments) {
			const list = groups.get(segment.paragraphIndex) ?? [];
			list.push(segment);
			groups.set(segment.paragraphIndex, list);
		}
		return [...groups.entries()].sort((a, b) => a[0] - b[0]);
	}, [segments]);

	/** 角色筛选生效时：只保留该角色的段落（段落内也只保留该角色的片段） */
	const visibleParagraphGroups = useMemo(() => {
		if (!activeSpeakerFilter) return paragraphGroups;
		return paragraphGroups
			.map(
				([index, list]) =>
					[index, list.filter((segment) => segment.speaker === activeSpeakerFilter)] as const,
			)
			.filter(([, list]) => list.length > 0);
	}, [paragraphGroups, activeSpeakerFilter]);

	const paragraphOptions = useMemo(
		() => paragraphGroups.map(([index]) => ({ value: String(index), label: `段落 ${index + 1}` })),
		[paragraphGroups],
	);

	/** 每个段落的首个片段 id，用于只在该段第一行展示环境音标记 */
	const firstSegmentOfParagraph = useMemo(() => {
		const map = new Map<number, string>();
		for (const segment of segments) {
			if (!map.has(segment.paragraphIndex)) map.set(segment.paragraphIndex, segment.id);
		}
		return map;
	}, [segments]);

	/** 段落 -> 环境音标记（仅在段落内展示一次） */
	const ambienceMarksByParagraph = useMemo(() => {
		const map = new Map<number, Array<{ id: string; label: string; note?: string }>>();
		for (const track of ambience) {
			const position = track.position ?? "chapter";
			if (position === "chapter" || typeof track.paragraphIndex !== "number") continue;
			const preset = track.remote;
			const list = map.get(track.paragraphIndex) ?? [];
			list.push({
				id: track.id,
				label: `${preset?.name ?? track.presetId ?? "未匹配音效"} · ${AMBIENCE_POSITION_LABELS[position]}`,
				note: track.note,
			});
			map.set(track.paragraphIndex, list);
		}
		return map;
	}, [ambience]);

	/** 环境音候选区域：按段落分组，内嵌在对应段落下方 */
	const ambienceCandidates = useMemo(
		() => project?.ambienceCandidates ?? [],
		[project?.ambienceCandidates],
	);
	const candidatesByParagraph = useMemo(() => {
		const map = new Map<number, AudiobookAmbienceCandidate[]>();
		for (const candidate of ambienceCandidates) {
			const list = map.get(candidate.paragraphIndex) ?? [];
			list.push(candidate);
			map.set(candidate.paragraphIndex, list);
		}
		return map;
	}, [ambienceCandidates]);

	const chapterOptions = useMemo(
		() => chapters.map((item, index) => ({
			value: String(index),
			label: getChapterDisplayTitle(item, index),
		})),
		[chapters],
	);

	// ── 中间音频读取 ──
	const getAudio = useCallback(
		async (segment: AudiobookSegment): Promise<ArrayBuffer | null> => {
			const cached = audioCacheRef.current.get(segment.id);
			if (cached) return cached;
			const record = await loadSegmentAudio(audiobookAudioKey(key, segment.id));
			if (!record) return null;
			audioCacheRef.current.set(segment.id, record.data);
			return record.data;
		},
		[key],
	);

	const invalidateSegment = useCallback(
		(segmentId: string) => {
			audioCacheRef.current.delete(segmentId);
			void deleteSegmentAudio(audiobookAudioKey(key, segmentId));
			clearMix();
		},
		[key, clearMix],
	);

	const handleSpeakerChange = useCallback(
		(segment: AudiobookSegment, speaker: string) => {
			if (speaker === "__custom__") {
				setCustomSpeakerFor(segment.id);
				setCustomSpeakerValue(segment.speaker);
				return;
			}
			if (speaker === segment.speaker) return;
			updateSegment(key, segment.id, {
				speaker,
				status: "pending",
				duration: undefined,
				error: undefined,
			});
			updateProject(key, { confirmed: false });
			invalidateSegment(segment.id);
		},
		[key, updateSegment, updateProject, invalidateSegment],
	);

	const commitCustomSpeaker = useCallback(
		(segment: AudiobookSegment) => {
			const value = customSpeakerValue.trim();
			setCustomSpeakerFor(null);
			setCustomSpeakerValue("");
			if (!value || value === segment.speaker) return;
			updateSegment(key, segment.id, {
				speaker: value,
				status: "pending",
				duration: undefined,
				error: undefined,
			});
			updateProject(key, { confirmed: false });
			invalidateSegment(segment.id);
		},
		[key, customSpeakerValue, updateSegment, updateProject, invalidateSegment],
	);

	/** 指定旁白角色：把旁白片段交给该角色音色生成，并重置已生成的旁白音频 */
	const handleNarratorChange = useCallback(
		(value: string) => {
			if (generating) return;
			const next = value.trim();
			const prev = project?.narratorCharacter ?? "";
			if (prev === next && project?.narratorCharacter !== undefined) return;
			const narrationIds = segments
				.filter((segment) => segment.speaker === NARRATOR_NAME)
				.map((segment) => segment.id);
			if ((project?.narratorCharacter || undefined) !== (next || undefined) && narrationIds.length > 0) {
				stopPlayback();
				const idSet = new Set(narrationIds);
				for (const id of narrationIds) audioCacheRef.current.delete(id);
				void deleteSegmentAudioBatch(narrationIds.map((id) => audiobookAudioKey(key, id)));
				setSegments(
					key,
					segments.map((segment) =>
						idSet.has(segment.id)
							? { ...segment, status: "pending" as const, duration: undefined, error: undefined }
							: segment,
					),
				);
				clearMix();
			}
			updateProject(key, { narratorCharacter: next, confirmed: false });
		},
		[
			generating, project?.narratorCharacter, segments, key,
			stopPlayback, setSegments, clearMix, updateProject,
		],
	);

	const handleMoodChange = useCallback(
		(segment: AudiobookSegment, patch: { emotion?: string; tone?: string; speed?: number }) => {
			if (
				patch.emotion === segment.emotion
				&& patch.tone === segment.tone
				&& patch.speed === segment.speed
			) {
				return;
			}
			updateSegment(key, segment.id, {
				...patch,
				emotionSource: patch.emotion || patch.tone ? "manual" : segment.emotionSource,
				status: "pending",
				duration: undefined,
				error: undefined,
			});
			updateProject(key, { confirmed: false });
			invalidateSegment(segment.id);
		},
		[key, updateSegment, updateProject, invalidateSegment],
	);

	/** 切换单段某个敏感词是否跳过替换：重置该段已生成音频，确保重新请求 TTS 时按新策略朗读 */
	const handleToggleSkippedWordReplacement = useCallback(
		(segment: AudiobookSegment, word: string) => {
			const current = segment.skippedWordReplacementWords ?? [];
			const next = current.includes(word)
				? current.filter((item) => item !== word)
				: [...current, word];
			updateSegment(key, segment.id, {
				skippedWordReplacementWords: next,
				status: "pending",
				duration: undefined,
				error: undefined,
			});
			updateProject(key, { confirmed: false });
			invalidateSegment(segment.id);
		},
		[key, updateSegment, updateProject, invalidateSegment],
	);

	const handleReanalyze = useCallback(() => {
		if (!chapter) return;
		if (!window.confirm("将重新识别全部段落角色，当前手动修改会丢失，是否继续？")) return;
		void deleteSegmentAudioBatch(segments.map((s) => audiobookAudioKey(key, s.id)));
		audioCacheRef.current.clear();
		clearMix();
		const nextSegments = buildAudiobookSegments(chapter.content, characters);
		setSegments(key, nextSegments);
		updateProject(key, { confirmed: false });
		showToast("已重新识别段落与角色", "success");
	}, [chapter, segments, key, characters, setSegments, updateProject, clearMix, showToast]);

	// ── AI 智能切分（按段落内容拆多人对话，并标注情绪；用户可再手动更正） ──
	const handleAiSegment = useCallback(() => {
		if (!chapter || analyzingEmotion) return;
		if (segments.length === 0) {
			showToast("本章节没有可分析的文本", "warning");
			return;
		}
		const provider = detectProvider(aiConfig.baseURL);
		const effectiveKey = aiConfig.apiKey
			|| useAIConfigStore.getState().getApiKeyForProvider(provider);
		if (!effectiveKey && provider !== "ollama" && provider !== "lmstudio" && provider !== "vllm") {
			showToast("请先在设置中配置 AI 模型，用于智能切分段落", "warning");
			return;
		}
		setAiSegmentConfirmOpen(true);
	}, [chapter, segments, analyzingEmotion, aiConfig, showToast]);

	/** 执行 AI 智能切分；wholeChapter 为 true 时不切片，整章一次性分析并匹配 */
	const runAiSegment = useCallback(async (wholeChapter: boolean) => {
		if (!chapter || analyzingEmotion) return;
		const provider = detectProvider(aiConfig.baseURL);
		const effectiveKey = aiConfig.apiKey
			|| useAIConfigStore.getState().getApiKeyForProvider(provider);
		const controller = new AbortController();
		emotionAbortRef.current = controller;
		setAnalyzingEmotion(true);
		setEmotionLabel("正在准备章节目录…");
		let lastResponse = "";
		try {
			const paragraphs = getNonEmptyParagraphs(chapter.content);
			const configuredCharacters = characters.map((c) => ({
				name: c.name,
				aliases: c.aliases ?? [],
				voice: c.voice,
				role: c.role,
				relationTerms: c.relationTerms ?? [],
				dialect: c.dialect,
			}));
			// 音效库未获取时降级为无分类目录，仍可完成切分与情绪标注
			const sfxCategories = await loadSfxIndex().catch(() => []);
			// 长章节默认按字数 / 段数分批切片请求；整章分析不切片，一次性发送全部段落
			const batches = wholeChapter
				? [{ start: 0, end: paragraphs.length }]
				: chunkParagraphsForAI(paragraphs);
			const parsed = new Map<number, ParagraphEmotionResult>();
			// 后续批次沿用前面批次识别出的角色，保证跨批次的说话人一致
			const knownCharacters = [...configuredCharacters];
			let contextNote = "";
			for (let i = 0; i < batches.length; i += 1) {
				if (controller.signal.aborted) return;
				const { start, end } = batches[i];
				setEmotionLabel(
					wholeChapter
						? "大模型正在整章分析并匹配音效…"
						: batches.length > 1
							? `大模型正在按内容切分第 ${i + 1}/${batches.length} 批段落（${start + 1}-${end}）…`
							: "大模型正在按内容切分对话并匹配音效…",
				);
				const messages: ChatMessage[] = [
					{ role: "system", content: AUDIOBOOK_SEGMENT_ENHANCE_SYSTEM_PROMPT },
					{
						role: "user",
						content: buildAudiobookSegmentUserPrompt(
							paragraphs.slice(start, end),
							start,
							knownCharacters,
							{
								emotions: AUDIOBOOK_EMOTIONS,
								sfxCategories,
								...(contextNote ? { contextNote } : {}),
							},
						),
					},
				];
				const response = await sendChatCompletion(
					messages,
					{ ...aiConfig, apiKey: effectiveKey },
					controller.signal,
				);
				lastResponse = response;
				if (controller.signal.aborted) return;
				const batchParsed = parseBatchParagraphEmotionResult(response);
				if (!batchParsed) {
					logger.warn("[Audiobook]", `第 ${i + 1} 批段落切分结果无法解析，已跳过`, "AI回复:", clipForLog(response));
					continue;
				}
				const shifted = shiftAnalysisIndexes(batchParsed, start, end - start);
				if (shifted.size === 0) continue;
				for (const [index, value] of shifted) parsed.set(index, value);
				// 收集本批识别出的新角色，供后续批次判断使用
				for (const value of shifted.values()) {
					for (const segment of value.segments ?? []) {
						const rawSpeaker = (segment.speaker ?? "").trim();
						if (!rawSpeaker || rawSpeaker === NARRATOR_NAME) continue;
						const canonical = canonicalSpeaker(rawSpeaker, characters);
						if (knownCharacters.some((c) => c.name === canonical)) continue;
						knownCharacters.push({
							name: canonical,
							aliases: [],
							voice: undefined,
							role: undefined,
							relationTerms: [],
							dialect: undefined,
						});
					}
				}
				contextNote = [
					`上一批已识别角色：${[...new Set(knownCharacters.map((c) => c.name))].join("、")}`,
					`上一批最后一段原文：${paragraphs[end - 1].slice(-120)}`,
				].join("\n");
			}
			if (parsed.size === 0) {
				logger.errorGeneric("[Audiobook]", "AI 切分结果无法解析", "AI回复:", clipForLog(lastResponse));
				showToast("AI 切分结果无法解析，请重试", "error");
				return;
			}
			const fallback = buildAudiobookSegments(chapter.content, characters);
			const rebuild = buildSegmentsFromAnalysisDetailed(parsed, fallback, characters);
			const rebuilt = rebuild.segments;
			if (rebuilt.length === 0) {
				showToast("AI 未返回可用的切分结果，请重试", "warning");
				return;
			}
			const aiParagraphs = [...parsed.values()].filter((item) => item.segments?.length > 0).length;
			// 按 AI 场景识别结果生成场景映射（同名场景复用已有 id）
			const sceneAssignment = buildSceneAssignments(
				[...parsed.entries()].map(([index, item]) => ({
					index,
					scene: item.scene,
					sceneNote: item.sceneNote,
				})),
				scenes,
				() => generateId("scene"),
			);
			// 用 sounddino 全量目录把每个音效候选解析为真实音效
			setEmotionLabel("正在 sounddino 音效库中检索匹配音效…");
			let matchedSfx = 0;
			await Promise.all(rebuilt.map(async (segment) => {
				if (!segment.sfxCandidates?.length) return;
				await Promise.all(segment.sfxCandidates.map(async (candidate) => {
					try {
						const sound = await searchSfx(candidate.query, {
							categoryId: candidate.category || undefined,
						});
						if (!sound) return;
						candidate.remote = {
							id: sound.id,
							name: sound.name,
							url: sound.url,
							duration: sound.duration,
						};
						matchedSfx += 1;
					} catch (error) {
						// 检索失败仅保留检索词，可稍后手动添加
						logger.warn("[Audiobook]", "音效检索失败，已保留检索词:", candidate.query, error);
					}
				}));
			}));
			stopPlayback();
			await deleteSegmentAudioBatch(segments.map((s) => audiobookAudioKey(key, s.id)));
			audioCacheRef.current.clear();
			clearMix();
			setSegments(key, rebuilt);
			updateProject(key, {
				confirmed: false,
				...(sceneAssignment
					? {
						scenes: sceneAssignment.scenes,
						paragraphScenes: sceneAssignment.paragraphScenes,
					}
					: {}),
			});
			const sceneCount = sceneAssignment
				? new Set(Object.values(sceneAssignment.paragraphScenes)).size
				: 0;
			showToast(
				`${wholeChapter ? "AI 已整章分析并切分" : "AI 已按内容切分"} ${rebuilt.length} 段（覆盖 ${aiParagraphs}/${paragraphs.length} 个段落），并标注情绪、匹配 ${matchedSfx} 条真实音效${sceneCount > 0 ? `、识别 ${sceneCount} 个场景` : ""}${rebuild.restoredParagraphs > 0 ? `；${rebuild.restoredParagraphs} 个段落文本不完整，已回退本地切分` : ""}，可继续手动更正`,
				"success",
			);
		} catch (error) {
			if (isAbortError(error)) return;
			logger.errorGeneric("[Audiobook]", "AI 智能切分失败:", error, "AI回复:", clipForLog(lastResponse));
			showToast("AI 智能切分失败，请检查模型配置后重试", "error");
		} finally {
			if (emotionAbortRef.current === controller) emotionAbortRef.current = null;
			setAnalyzingEmotion(false);
			setEmotionLabel("");
		}
	}, [
		chapter, segments, aiConfig, characters, key, analyzingEmotion, scenes,
		setSegments, updateProject, clearMix, stopPlayback, showToast,
	]);

	// ── 单段落重新分析：按说话人重新拆分该段落 ──
	const handleReanalyzeParagraph = useCallback(async (paragraphIndex: number) => {
		if (!chapter || analyzingEmotion || generating || reanalyzingParagraph !== null) return;
		const paragraphs = getNonEmptyParagraphs(chapter.content);
		const paragraphText = paragraphs[paragraphIndex];
		if (!paragraphText) {
			showToast("未找到该段落文本", "warning");
			return;
		}
		const provider = detectProvider(aiConfig.baseURL);
		const effectiveKey = aiConfig.apiKey
			|| useAIConfigStore.getState().getApiKeyForProvider(provider);
		if (!effectiveKey && provider !== "ollama" && provider !== "lmstudio" && provider !== "vllm") {
			showToast("请先在设置中配置 AI 模型，用于段落重新分析", "warning");
			return;
		}
		if (!window.confirm(`将使用大模型重新分析段落 ${paragraphIndex + 1}，并按说话人重新拆分文本；该段落现有的情绪、音效与已生成音频会重置，是否继续？`)) {
			return;
		}

		const controller = new AbortController();
		emotionAbortRef.current = controller;
		setReanalyzingParagraph(paragraphIndex);
		let lastResponse = "";
		try {
			const configuredCharacters = characters.map((c) => ({
				name: c.name,
				aliases: c.aliases ?? [],
				voice: c.voice,
				role: c.role,
				relationTerms: c.relationTerms ?? [],
				dialect: c.dialect,
			}));
			const sfxCategories = await loadSfxIndex().catch(() => []);
			// 携带相邻段落作为上下文，帮助模型区分跨段说话人
			const contextParts: string[] = [];
			if (paragraphIndex > 0) {
				contextParts.push(`上一段原文：${paragraphs[paragraphIndex - 1].slice(-120)}`);
			}
			if (paragraphIndex + 1 < paragraphs.length) {
				contextParts.push(`下一段原文：${paragraphs[paragraphIndex + 1].slice(0, 120)}`);
			}
			const contextNote = contextParts.join("\n");
			const messages: ChatMessage[] = [
				{ role: "system", content: AUDIOBOOK_SEGMENT_ENHANCE_SYSTEM_PROMPT },
				{
					role: "user",
					content: buildAudiobookSegmentUserPrompt(
						[paragraphText],
						paragraphIndex,
						configuredCharacters,
						{
							emotions: AUDIOBOOK_EMOTIONS,
							sfxCategories,
							...(contextNote ? { contextNote } : {}),
						},
					),
				},
			];
			const response = await sendChatCompletion(
				messages,
				{ ...aiConfig, apiKey: effectiveKey },
				controller.signal,
			);
			lastResponse = response;
			if (controller.signal.aborted) return;
			const batchParsed = parseBatchParagraphEmotionResult(response);
			if (!batchParsed) {
				logger.warn("[Audiobook]", "段落重新分析结果无法解析", "AI回复:", clipForLog(response));
				showToast("AI 段落分析结果无法解析，已保留原片段", "warning");
				return;
			}
			const parsed = shiftAnalysisIndexes(batchParsed, paragraphIndex, 1);
			const result = parsed.get(paragraphIndex);
			if (!result || !result.segments || result.segments.length === 0) {
				logger.warn("[Audiobook]", "段落重新分析未返回该段落的切分结果", "AI回复:", clipForLog(response));
				showToast("AI 未返回该段落的切分结果，已保留原片段", "warning");
				return;
			}
			// 以原文生成兜底切分，保证文本保真校验以段落原文为基准
			const fallback = buildAudiobookSegments(paragraphText, characters).map((segment) => ({
				...segment,
				paragraphIndex,
			}));
			const rebuild = buildSegmentsFromAnalysisDetailed(parsed, fallback, characters);
			if (rebuild.restoredParagraphs > 0 || rebuild.segments.length === 0) {
				logger.warn("[Audiobook]", "段落重新分析结果与原文文本不一致", "AI回复:", clipForLog(lastResponse));
				showToast("AI 切分结果与原文文本不一致，已保留原片段，请重试", "warning");
				return;
			}
			const rebuilt = rebuild.segments;
			// 在 sounddino 音效库中解析新的音效候选
			await Promise.all(rebuilt.map(async (segment) => {
				if (!segment.sfxCandidates?.length) return;
				await Promise.all(segment.sfxCandidates.map(async (candidate) => {
					try {
						const sound = await searchSfx(candidate.query, {
							categoryId: candidate.category || undefined,
						});
						if (!sound) return;
						candidate.remote = {
							id: sound.id,
							name: sound.name,
							url: sound.url,
							duration: sound.duration,
						};
					} catch (error) {
						// 检索失败仅保留检索词，可稍后手动替换
						logger.warn("[Audiobook]", "音效检索失败，已保留检索词:", candidate.query, error);
					}
				}));
			}));
			const sourceSegments = project?.segments ?? segments;
			const oldParagraphSegments = sourceSegments.filter((s) => s.paragraphIndex === paragraphIndex);
			const nextSegments = [
				...sourceSegments.filter((s) => s.paragraphIndex < paragraphIndex),
				...rebuilt,
				...sourceSegments.filter((s) => s.paragraphIndex > paragraphIndex),
			].map((segment, index) => ({ ...segment, order: index }));
			const sceneAssignment = buildSceneAssignments(
				[{ index: paragraphIndex, scene: result.scene, sceneNote: result.sceneNote }],
				scenes,
				() => generateId("scene"),
			);
			stopPlayback();
			const affectedIds = new Set([
				...oldParagraphSegments.map((s) => s.id),
				...rebuilt.map((s) => s.id),
			]);
			await deleteSegmentAudioBatch([...affectedIds].map((id) => audiobookAudioKey(key, id)));
			for (const id of affectedIds) audioCacheRef.current.delete(id);
			clearMix();
			setSegments(key, nextSegments);
			updateProject(key, {
				confirmed: false,
				...(sceneAssignment
					? {
						scenes: sceneAssignment.scenes,
						paragraphScenes: { ...paragraphScenes, ...sceneAssignment.paragraphScenes },
					}
					: {}),
			});
			const speakerCount = new Set(rebuilt.map((s) => s.speaker)).size;
			showToast(
				`段落 ${paragraphIndex + 1} 已重新分析为 ${rebuilt.length} 个片段（${speakerCount} 个说话人），相关音频已重置`,
				"success",
			);
		} catch (error) {
			if (isAbortError(error)) return;
			logger.errorGeneric("[Audiobook]", "段落重新分析失败:", error, "AI回复:", clipForLog(lastResponse));
			showToast("段落重新分析失败，请检查模型配置后重试", "error");
		} finally {
			if (emotionAbortRef.current === controller) emotionAbortRef.current = null;
			setReanalyzingParagraph(null);
		}
	}, [
		chapter, analyzingEmotion, generating, reanalyzingParagraph, aiConfig, characters,
		key, project, segments, scenes, paragraphScenes, setSegments, updateProject,
		clearMix, stopPlayback, showToast,
	]);

	// ── 补充识别情绪与语调（仅补缺失标注，不改动文本与角色） ──
	const handleFillEmotion = useCallback(async () => {
		if (!chapter || analyzingEmotion || generating) return;
		const missing = segments.filter((s) => !s.emotion || !s.tone);
		if (missing.length === 0) {
			showToast("所有片段都已有情绪和语调标注", "success");
			return;
		}
		const provider = detectProvider(aiConfig.baseURL);
		const effectiveKey = aiConfig.apiKey
			|| useAIConfigStore.getState().getApiKeyForProvider(provider);
		if (!effectiveKey && provider !== "ollama" && provider !== "lmstudio" && provider !== "vllm") {
			showToast("请先在设置中配置 AI 模型，用于补充情绪标注", "warning");
			return;
		}

		const controller = new AbortController();
		emotionAbortRef.current = controller;
		setAnalyzingEmotion(true);
		setFillingEmotion(true);
		setEmotionLabel(`正在为 ${missing.length} 个片段补充情绪与语调…`);
		let lastResponse = "";
		try {
			const indexById = new Map(missing.map((segment, index) => [segment.id, index]));
			const messages: ChatMessage[] = [
				{ role: "system", content: AUDIOBOOK_EMOTION_FILL_SYSTEM_PROMPT },
				{
					role: "user",
					content: buildAudiobookEmotionFillUserPrompt(
						missing.map((segment, index) => ({
							index,
							speaker: segment.speaker,
							type: segment.type,
							text: segment.text,
						})),
						AUDIOBOOK_EMOTIONS,
						TONE_LABELS,
					),
				},
			];
			const response = await sendChatCompletion(
				messages,
				{ ...aiConfig, apiKey: effectiveKey },
				controller.signal,
			);
			lastResponse = response;
			if (controller.signal.aborted) return;
			const parsed = parseAudiobookEmotionFillResult(response);
			if (parsed.size === 0) {
				logger.warn("[Audiobook]", "补充情绪语调结果无法解析", "AI回复:", clipForLog(response));
				showToast("AI 未返回可用的情绪标注，请重试", "warning");
				return;
			}

			const emotionSet = new Set(AUDIOBOOK_EMOTIONS);
			const toneSet = new Set(TONE_LABELS);
			const changedIds: string[] = [];
			const nextSegments = segments.map((segment) => {
				const index = indexById.get(segment.id);
				if (index === undefined) return segment;
				const item = parsed.get(index);
				if (!item) return segment;
				const emotion = item.emotion && emotionSet.has(item.emotion)
					? item.emotion
					: segment.emotion;
				const tone = item.tone && toneSet.has(item.tone) ? item.tone : segment.tone;
				const speed = item.speed !== undefined
					? Math.min(10, Math.max(1, Math.round(item.speed)))
					: segment.speed;
				if (emotion === segment.emotion && tone === segment.tone && speed === segment.speed) {
					return segment;
				}
				changedIds.push(segment.id);
				return {
					...segment,
					emotion,
					tone,
					speed,
					emotionSource: "ai" as const,
					status: "pending" as const,
					duration: undefined,
					error: undefined,
				};
			});
			if (changedIds.length === 0) {
				showToast("AI 返回的标注与现有标注一致，无需更新", "info");
				return;
			}
			stopPlayback();
			setSegments(key, nextSegments);
			updateProject(key, { confirmed: false });
			for (const id of changedIds) audioCacheRef.current.delete(id);
			await deleteSegmentAudioBatch(changedIds.map((id) => audiobookAudioKey(key, id)));
			clearMix();
			showToast(`已补充 ${changedIds.length} 个片段的情绪与语调，相关音频已重置`, "success");
		} catch (error) {
			if (isAbortError(error)) return;
			logger.errorGeneric("[Audiobook]", "补充情绪语调失败:", error, "AI回复:", clipForLog(lastResponse));
			showToast("补充情绪语调失败，请检查模型配置后重试", "error");
		} finally {
			if (emotionAbortRef.current === controller) emotionAbortRef.current = null;
			setAnalyzingEmotion(false);
			setFillingEmotion(false);
			setEmotionLabel("");
		}
	}, [
		chapter, analyzingEmotion, generating, segments, aiConfig, key,
		setSegments, updateProject, clearMix, stopPlayback, showToast,
	]);

	// ── 试听 ──
	const playSegment = useCallback(
		async (segment: AudiobookSegment) => {
			stopPlayback();
			const controller = new AbortController();
			playAbortRef.current = controller;
			const buffer = await getAudio(segment);
			if (!buffer) {
				showToast("该段音频尚未生成，请先生成本段", "warning");
				return;
			}
			setPlayingSegmentId(segment.id);
			try {
				await playAudio(buffer, controller.signal);
			} catch (error) {
				if (!isAbortError(error)) {
					logger.errorGeneric("[Audiobook]", "段落试听失败:", error);
				}
			} finally {
				if (playAbortRef.current === controller) {
					playAbortRef.current = null;
					setPlayingSegmentId(null);
				}
			}
		},
		[getAudio, stopPlayback, showToast],
	);

	const playChapter = useCallback(async () => {
		stopPlayback();
		const controller = new AbortController();
		playAbortRef.current = controller;
		const ready = segments.filter((s) => s.status === "done");
		if (ready.length === 0) {
			showToast("还没有已生成的段落", "warning");
			return;
		}
		for (const segment of ready) {
			if (controller.signal.aborted) break;
			const buffer = await getAudio(segment);
			if (!buffer) continue;
			setPlayingSegmentId(segment.id);
			try {
				await playAudio(buffer, controller.signal);
			} catch (error) {
				if (!isAbortError(error)) {
					logger.warn("[Audiobook]", "音频播放失败:", error);
				}
				break;
			}
		}
		if (playAbortRef.current === controller) {
			playAbortRef.current = null;
			setPlayingSegmentId(null);
		}
	}, [segments, getAudio, stopPlayback, showToast]);

	// ── 逐段生成 ──
	const generateOne = useCallback(
		async (segment: AudiobookSegment, signal: AbortSignal): Promise<boolean> => {
			// 空文本或纯标点片段不发起 TTS 请求，避免无意义调用与模型朗读符号
			if (!hasSpeakableContent(segment.text)) {
				updateSegment(key, segment.id, { status: "pending", error: undefined });
				return false;
			}
			const plan = resolveSegmentVoice(
				segment.speaker,
				characters,
				ttsConfig,
				narratorCharacter,
			);
			updateSegment(key, segment.id, { status: "generating", error: undefined });
			try {
				const text = applyDialectLabel(
					applyEmotionTag(segment.text, segment.emotion, segment.tone),
					plan.dialect,
				);
				const buffer = await synthesizeSpeechWithVoice(
					text,
					plan.config,
					plan.voice,
					plan.voiceDesignPrompt,
					segment.speed,
					signal,
					undefined,
					segment.skippedWordReplacementWords,
				);
				if (signal.aborted) {
					updateSegment(key, segment.id, { status: "pending" });
					return false;
				}
				const duration = await getAudioDuration(buffer);
				await saveSegmentAudio(audiobookAudioKey(key, segment.id), buffer, duration);
				audioCacheRef.current.set(segment.id, buffer);
				updateSegment(key, segment.id, {
					status: "done",
					duration,
					error: undefined,
				});
				return true;
			} catch (error) {
				if (isAbortError(error)) {
					updateSegment(key, segment.id, { status: "pending" });
					return false;
				}
				const message = error instanceof Error ? error.message : String(error);
				logger.errorGeneric("[Audiobook]", "段落配音生成失败:", error);
				updateSegment(key, segment.id, { status: "error", error: message });
				showToast(`「${segment.text.slice(0, 12)}…」生成失败：${message}`, "error");
				return false;
			}
		},
		[key, characters, ttsConfig, narratorCharacter, updateSegment, showToast],
	);

	/** 按顺序逐段生成，连续限流达到阈值时自动暂停 */
	const runGeneration = useCallback(async (targets: AudiobookSegment[]) => {
		const controller = new AbortController();
		genAbortRef.current = controller;
		const startedAt = Date.now();
		setGenElapsedSec(0);
		setGenBatch({
			ids: new Set(targets.map((segment) => segment.id)),
			totalChars: targets.reduce((sum, segment) => sum + segment.text.length, 0),
		});
		setGenerating(true);
		const orderById = new Map(segments.map((segment, index) => [segment.id, index]));
		let finished = 0;
		// 连续限流计数：中间只要有成功或其他错误就清零
		let consecutiveRateLimited = 0;
		let pausedByRateLimit = false;
		for (const segment of targets) {
			if (controller.signal.aborted) break;
			setGenerateLabel(`正在生成第 ${(orderById.get(segment.id) ?? 0) + 1}/${segments.length} 段`);
			await generateOne(segment, controller.signal);
			if (controller.signal.aborted) break;
			// 每完成一段重新计算一次已用时间，用于刷新剩余时长估算
			setGenElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
			const latestError = useAudiobookStore.getState().projects[key]?.segments
				?.find((s) => s.id === segment.id)?.error;
			if (latestError && isRateLimitError(latestError)) {
				consecutiveRateLimited += 1;
				if (consecutiveRateLimited >= MAX_CONSECUTIVE_RATE_LIMIT) {
					pausedByRateLimit = true;
					controller.abort();
					break;
				}
			} else {
				consecutiveRateLimited = 0;
			}
			finished += 1;
			if (finished === targets.length) break;
		}
		setGenerating(false);
		setGenerateLabel("");
		genAbortRef.current = null;
		setGenBatch(null);
		setGenElapsedSec(0);
		if (pausedByRateLimit) {
			showToast(
				`连续 ${MAX_CONSECUTIVE_RATE_LIMIT} 段遇到限流（429 Too many requests），已暂停生成，请稍后再继续`,
				"warning",
			);
		} else if (!controller.signal.aborted) {
			const latest = useAudiobookStore.getState().projects[key]?.segments ?? segments;
			const failed = latest.filter((s) => s.status === "error").length;
			if (failed > 0) {
				showToast(`章节生成结束，${failed} 段失败，点击右下角悬浮球可定位`, "warning");
			} else {
				showToast("章节逐段生成完成，可以连贯试听", "success");
			}
			clearMix();
		}
	}, [segments, key, generateOne, showToast, clearMix]);

	const handleGenerateAll = useCallback(async () => {
		if (generating) return;
		if (!project) return;
		// 语音朗读不再依赖已废弃的 enabled 开关，按当前引擎判断是否可用
		if (!isTtsReady(ttsConfig.provider, ttsConfig.apiKey)) {
			showToast("请先在 设置 → 语音朗读 中配置 TTS API Key", "warning");
			return;
		}
		if (!project.confirmed) {
			showToast("请先确认角色与文本方案", "warning");
			return;
		}
		const targets = segments.filter((s) => s.status !== "done");
		if (targets.length === 0) {
			showToast("所有段落均已生成", "info");
			return;
		}
		await runGeneration(targets);
	}, [generating, project, ttsConfig, segments, runGeneration, showToast]);

	/** 全部重新配音：清空本章节音频后对所有片段重新生成 */
	const handleRegenerateAll = useCallback(async () => {
		if (generating) return;
		if (!project) return;
		if (!isTtsReady(ttsConfig.provider, ttsConfig.apiKey)) {
			showToast("请先在 设置 → 语音朗读 中配置 TTS API Key", "warning");
			return;
		}
		if (segments.length === 0) return;
		if (!window.confirm("将清空本章节全部已生成音频，并对所有片段重新配音，是否继续？")) return;
		stopPlayback();
		await deleteSegmentAudioBatch(segments.map((s) => audiobookAudioKey(key, s.id)));
		audioCacheRef.current.clear();
		clearMix();
		const reset = segments.map((s) => ({
			...s,
			status: "pending" as const,
			duration: undefined,
			error: undefined,
		}));
		setSegments(key, reset);
		showToast("已清空音频，开始全部重新配音", "info");
		await runGeneration(reset);
	}, [
		generating, project, ttsConfig, segments, key, stopPlayback,
		setSegments, clearMix, showToast, runGeneration,
	]);

	const handleCancelGenerate = useCallback(() => {
		genAbortRef.current?.abort();
		setGenerating(false);
		setGenerateLabel("");
		showToast("已停止生成", "info");
	}, [showToast]);

	const handleRegenerate = useCallback(
		async (segment: AudiobookSegment) => {
			if (generating) return;
			const controller = new AbortController();
			genAbortRef.current = controller;
			setGenerating(true);
			setGenerateLabel(`正在重新生成：${segment.text.slice(0, 16)}`);
			await generateOne(segment, controller.signal);
			setGenerating(false);
			setGenerateLabel("");
			genAbortRef.current = null;
			clearMix();
		},
		[generating, generateOne, clearMix],
	);

	const handleClearAudio = useCallback(() => {
		if (!window.confirm("将清空本章节已生成的全部音频，是否继续？")) return;
		void deleteSegmentAudioBatch(segments.map((s) => audiobookAudioKey(key, s.id)));
		audioCacheRef.current.clear();
		setSegments(
			key,
			segments.map((s) => ({
				...s,
				status: "pending",
				duration: undefined,
				error: undefined,
			})),
		);
		clearMix();
		showToast("已清空本章节音频", "info");
	}, [segments, key, setSegments, clearMix, showToast]);

	// ── 环境音 ──
	// 应用 AI 匹配的段落音效：按建议位置生成音轨，再次点击可移除
	const applySfxCandidate = useCallback(
		(segment: AudiobookSegment, candidate: AudiobookSfxCandidate) => {
			if (!project) return;
			const position = candidate.position ?? "during";
			const remote = candidate.remote;
			if (!remote) {
				const candidateIndex = segment.sfxCandidates?.indexOf(candidate) ?? -1;
				if (candidateIndex >= 0) {
					setSfxCandidateEditor({ segmentId: segment.id, candidateIndex });
				}
				return;
			}
			const existing = project.ambience.find((track) =>
				track.remote?.id === remote.id
				&& track.paragraphIndex === segment.paragraphIndex
				&& (track.position ?? "chapter") === position
			);
			if (existing) {
				setAmbience(key, project.ambience.filter((track) => track.id !== existing.id));
				clearMix();
				showToast("已移除该段落音效", "info");
				return;
			}
			setAmbience(key, [
				...project.ambience,
				{
					id: generateId("ambience"),
					presetId: `sd-${remote.id}`,
					volume: 0.22,
					fadeIn: position === "before" ? 0.4 : 1.5,
					fadeOut: position === "after" ? 0.4 : 2,
					position,
					paragraphIndex: segment.paragraphIndex,
					paragraphSpan: 1,
					duration: candidate.duration,
					remote,
					note: candidate.reason ? `AI 匹配：${candidate.reason}` : "AI 段落音效匹配",
					source: "ai",
				},
			]);
			clearMix();
			showToast(`已加入音效「${remote.name}」`, "success");
		},
		[project, key, setAmbience, clearMix, showToast],
	);

	/** 为指定段落插入一条手动环境音（段中位置） */
	const insertParagraphAmbience = useCallback(
		(paragraphIndex: number, sound: SfxSound) => {
			if (!project) return;
			setAmbience(key, [
				...project.ambience,
				{
					id: generateId("ambience"),
					presetId: `sd-${sound.id}`,
					volume: 0.22,
					fadeIn: 1.2,
					fadeOut: 1.8,
					position: "during",
					paragraphIndex,
					paragraphSpan: 1,
					duration: sound.duration,
					remote: sound,
					note: "手动插入",
					source: "manual",
				},
			]);
			clearMix();
			setAmbienceInsertFor(null);
			showToast(`已在段落 ${paragraphIndex + 1} 插入「${sound.name}」`, "success");
		},
		[project, key, setAmbience, clearMix, showToast],
	);

	const updateAmbienceTrack = useCallback(
		(trackId: string, patch: Partial<AudiobookProject["ambience"][number]>) => {
			if (!project) return;
			setAmbience(
				key,
				project.ambience.map((track) =>
					track.id === trackId ? { ...track, ...patch } : track,
				),
			);
			clearMix();
		},
		[project, key, setAmbience, clearMix],
	);

	/** 解码得到真实音频时长后回写修复持久化的 remote.duration（异步，须取最新 store 状态避免覆盖并发修改） */
	const repairTrackDuration = useCallback(
		(trackId: string, actual: number) => {
			const latest = useAudiobookStore.getState().projects[key];
			const current = latest?.ambience.find((track) => track.id === trackId);
			if (!current?.remote?.url) return;
			if (Math.abs((current.remote.duration ?? 0) - actual) <= 0.2) return;
			setAmbience(
				key,
				latest.ambience.map((track) =>
					track.id === trackId && track.remote
						? { ...track, remote: { ...track.remote, duration: actual } }
						: track,
				),
			);
			clearMix();
		},
		[key, setAmbience, clearMix],
	);

	const removeAmbience = useCallback(
		(trackId: string) => {
			if (!project) return;
			if (previewingPreset === `track:${trackId}`) stopPreview();
			setAmbience(key, project.ambience.filter((track) => track.id !== trackId));
			clearMix();
		},
		[project, key, setAmbience, clearMix, previewingPreset, stopPreview],
	);

	const addRemoteAmbience = useCallback(
		(sound: SfxSound, categoryName: string, sceneId?: string) => {
			if (!project) return;
			// 不足 1 秒的音频循环填充时会高频重复，直接拒绝加入音轨
			if (sound.duration > 0 && sound.duration < MIN_SFX_DURATION) {
				showToast(`音频不足 ${MIN_SFX_DURATION} 秒，无法加入音轨`, "warning");
				return;
			}
			const targetScene = sceneId
				? (project.scenes ?? []).find((scene) => scene.id === sceneId)
				: undefined;
			if (project.ambience.some((track) =>
				track.remote?.id === sound.id && (track.sceneId ?? "") === (sceneId ?? "")
			)) {
				showToast(`「${sound.name}」已在${targetScene ? `场景「${targetScene.name}」` : "音效轨"}中`, "info");
				return;
			}
			setAmbience(key, [
				...project.ambience,
				{
					id: generateId("ambience"),
					presetId: `sd-${sound.id}`,
					volume: 0.22,
					fadeIn: 2,
					fadeOut: 3,
					...(sceneId ? { sceneId, position: "during" as AmbiencePosition } : {}),
					remote: {
						id: sound.id,
						name: sound.name,
						url: sound.url,
						duration: sound.duration,
					},
					source: "manual",
				},
			]);
			clearMix();
			showToast(
				targetScene
					? `已为场景「${targetScene.name}」加入背景音「${sound.name}」`
					: `已加入音效「${sound.name}」（${categoryName}）`,
				"success",
			);
		},
		[project, key, setAmbience, clearMix, showToast],
	);

	// ── 场景（二级状态）──
	const updateScene = useCallback(
		(sceneId: string, patch: Partial<AudiobookScene>) => {
			if (!project) return;
			updateProject(key, {
				scenes: (project.scenes ?? []).map((scene) =>
					scene.id === sceneId ? { ...scene, ...patch } : scene,
				),
			});
		},
		[project, key, updateProject],
	);

	/** 把某个段落归入场景；传空字符串表示取消归属 */
	const assignParagraphScene = useCallback(
		(paragraphIndex: number, sceneId: string) => {
			if (!project) return;
			const next = { ...(project.paragraphScenes ?? {}) };
			if (sceneId) next[paragraphIndex] = sceneId;
			else delete next[paragraphIndex];
			updateProject(key, { paragraphScenes: next });
			clearMix();
		},
		[project, key, updateProject, clearMix],
	);

	/** 新建场景并可同时指派当前段落（paragraphIndex 为 -1 时不指派） */
	const commitNewScene = useCallback(
		(paragraphIndex: number) => {
			if (!project) return;
			const name = sceneNameValue.trim();
			if (!name) {
				showToast("请输入场景名称", "warning");
				return;
			}
			const existing = (project.scenes ?? []).find((scene) => scene.name === name);
			const scene: AudiobookScene = existing ?? {
				id: generateId("scene"),
				name,
			};
			const nextScenes = existing ? (project.scenes ?? []) : [...(project.scenes ?? []), scene];
			const nextParagraphScenes = { ...(project.paragraphScenes ?? {}) };
			if (paragraphIndex >= 0) nextParagraphScenes[paragraphIndex] = scene.id;
			updateProject(key, { scenes: nextScenes, paragraphScenes: nextParagraphScenes });
			setSceneEditorFor(null);
			setSceneNameValue("");
			clearMix();
			showToast(`已创建场景「${scene.name}」`, "success");
		},
		[project, key, sceneNameValue, updateProject, clearMix, showToast],
	);

	const handleParagraphSceneChange = useCallback(
		(paragraphIndex: number, value: string) => {
			if (value === "__new__") {
				setSceneEditorFor(paragraphIndex);
				setSceneNameValue("");
				return;
			}
			setSceneEditorFor(null);
			setSceneNameValue("");
			assignParagraphScene(paragraphIndex, value);
		},
		[assignParagraphScene],
	);

	const removeScene = useCallback(
		(sceneId: string) => {
			if (!project) return;
			const scene = (project.scenes ?? []).find((item) => item.id === sceneId);
			if (!window.confirm(`删除场景「${scene?.name ?? ""}」及其背景音配置？`)) return;
			const nextParagraphScenes = Object.fromEntries(
				Object.entries(project.paragraphScenes ?? {}).filter(([, id]) => id !== sceneId),
			);
			updateProject(key, {
				scenes: (project.scenes ?? []).filter((item) => item.id !== sceneId),
				paragraphScenes: nextParagraphScenes,
				ambience: project.ambience.filter((track) => track.sceneId !== sceneId),
			});
			if (sceneTargetId === sceneId) setSceneTargetId(null);
			clearMix();
			showToast(`已删除场景「${scene?.name ?? ""}」`, "info");
		},
		[project, key, updateProject, clearMix, showToast, sceneTargetId],
	);

	const startPreview = useCallback(
		async (token: string, loadSamples: (sampleRate: number) => Promise<Float32Array>) => {
			if (previewingPreset === token) {
				stopPreview();
				return;
			}
			stopPreview();
			try {
				const ctx = audioContextRef.current ?? new AudioContext();
				audioContextRef.current = ctx;
				await ctx.resume();
				const samples = await loadSamples(ctx.sampleRate);
				const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
				buffer.getChannelData(0).set(samples);
				const source = ctx.createBufferSource();
				source.buffer = buffer;
				// 试听只播放一遍，播完自动复位试听按钮状态（手动停止时 ref 已清空，直接跳过）
				source.onended = () => {
					if (previewRef.current?.source !== source) return;
					previewRef.current = null;
					setPreviewingPreset(null);
				};
				const gain = ctx.createGain();
				gain.gain.value = 0.35;
				source.connect(gain);
				gain.connect(ctx.destination);
				source.start();
				previewRef.current = { source, gain };
				setPreviewingPreset(token);
			} catch (error) {
				logger.errorGeneric("[Audiobook]", "音效试听失败:", error);
				showToast(error instanceof Error && error.message ? error.message : "音效试听失败", "error");
			}
		},
		[previewingPreset, stopPreview, showToast],
	);

	const toggleSfxPreview = useCallback(
		async (sound: SfxSound) => {
			await startPreview(`sfx:${sound.id}`, (sampleRate) =>
				loadRemoteSfxSamples(sound.url, sampleRate, 10, false),
			);
		},
		[startPreview],
	);

	// 试听已加入队列的音轨：按裁剪区间截取播放
	const toggleTrackPreview = useCallback(
		async (track: AmbienceTrack) => {
			const url = track.remote?.url;
			if (!url) {
				showToast("该音轨没有可试听的音效", "warning");
				return;
			}
			// 需加载到裁剪终点，避免素材超过 10 秒时选区被截断
			const { end } = resolveTrackTrimRange(track.remote?.duration ?? 0, track.trimStart, track.trimEnd);
			const targetSeconds = Math.max(10, end);
			await startPreview(`track:${track.id}`, async (sampleRate) => {
				const samples = await loadRemoteSfxSamples(url, sampleRate, targetSeconds, false);
				return sliceTrackSamples(samples, sampleRate, track);
			});
		},
		[startPreview, showToast],
	);

	// ── 环境音编辑弹窗：采用 / 替换 / 删除 ──
	const closeAmbienceEditor = useCallback(() => {
		stopPreview();
		setAmbienceEditorId(null);
	}, [stopPreview]);

	const adoptAmbienceTrack = useCallback(() => {
		showToast("已采用当前音效", "success");
		closeAmbienceEditor();
	}, [showToast, closeAmbienceEditor]);

	const replaceAmbienceTrack = useCallback(
		(sound: SfxSound) => {
			if (!editingAmbienceTrack) return;
			updateAmbienceTrack(editingAmbienceTrack.id, {
				presetId: `sd-${sound.id}`,
				remote: {
					id: sound.id,
					name: sound.name,
					url: sound.url,
					duration: sound.duration,
				},
				source: "manual",
			});
			closeAmbienceEditor();
			showToast(`已替换为「${sound.name}」`, "success");
		},
		[editingAmbienceTrack, updateAmbienceTrack, closeAmbienceEditor, showToast],
	);

	const deleteEditingAmbience = useCallback(() => {
		if (!editingAmbienceTrack) return;
		removeAmbience(editingAmbienceTrack.id);
		closeAmbienceEditor();
		showToast("已删除该环境音", "success");
	}, [editingAmbienceTrack, removeAmbience, closeAmbienceEditor, showToast]);

	// ── 文本与角色页：音效候选替换（支持试听） ──
	const closeSfxCandidateEditor = useCallback(() => {
		stopPreview();
		setSfxCandidateEditor(null);
	}, [stopPreview]);

	const replaceSfxCandidate = useCallback(
		(sound: SfxSound) => {
			if (!project || !editingSfxCandidate || !sfxCandidateEditor) return;
			const { segment, candidate } = editingSfxCandidate;
			const position = candidate.position ?? "during";
			const remote = {
				id: sound.id,
				name: sound.name,
				url: sound.url,
				duration: sound.duration,
			};
			// 同步候选的匹配结果，保证音效标签展示实际选用的音效
			if (segment.sfxCandidates) {
				updateSegment(key, segment.id, {
					sfxCandidates: segment.sfxCandidates.map((item, index) =>
						index === sfxCandidateEditor.candidateIndex ? { ...item, remote } : item,
					),
				});
			}
			if (editingSfxCandidateTrack) {
				updateAmbienceTrack(editingSfxCandidateTrack.id, {
					presetId: `sd-${sound.id}`,
					remote,
					source: "manual",
				});
			} else {
				setAmbience(key, [
					...project.ambience,
					{
						id: generateId("ambience"),
						presetId: `sd-${sound.id}`,
						volume: 0.22,
						fadeIn: position === "before" ? 0.4 : 1.5,
						fadeOut: position === "after" ? 0.4 : 2,
						position,
						paragraphIndex: segment.paragraphIndex,
						paragraphSpan: 1,
						duration: candidate.duration ?? sound.duration,
						remote,
						note: candidate.reason ? `AI 匹配：${candidate.reason}` : "AI 段落音效匹配",
						source: "ai",
					},
				]);
				clearMix();
			}
			closeSfxCandidateEditor();
			showToast(`已替换为「${sound.name}」`, "success");
		},
		[
			project, editingSfxCandidate, editingSfxCandidateTrack, sfxCandidateEditor,
			key, updateSegment, updateAmbienceTrack, setAmbience, clearMix,
			closeSfxCandidateEditor, showToast,
		],
	);

	/** 采用候选当前匹配的音效（未加入时生成音轨，已加入时仅确认关闭） */
	const adoptSfxCandidate = useCallback(() => {
		if (!editingSfxCandidate) return;
		const { segment, candidate } = editingSfxCandidate;
		if (!editingSfxCandidateTrack) {
			if (!candidate.remote) return;
			applySfxCandidate(segment, candidate);
		} else {
			showToast("已采用当前音效", "success");
		}
		closeSfxCandidateEditor();
	}, [
		editingSfxCandidate, editingSfxCandidateTrack, applySfxCandidate,
		closeSfxCandidateEditor, showToast,
	]);

	/** 移除候选已加入的音轨 */
	const deleteSfxCandidateTrack = useCallback(() => {
		if (!editingSfxCandidateTrack) return;
		removeAmbience(editingSfxCandidateTrack.id);
		closeSfxCandidateEditor();
		showToast("已移除该段落音效", "success");
	}, [editingSfxCandidateTrack, removeAmbience, closeSfxCandidateEditor, showToast]);

	// ── AI 判断环境音插入位置 ──
	const handleAiAmbience = useCallback(async () => {
		if (!chapter || !project || analyzingAmbience) return;
		if (segments.length === 0) {
			showToast("本章节没有可分析的文本", "warning");
			return;
		}
		const provider = detectProvider(aiConfig.baseURL);
		const effectiveKey = aiConfig.apiKey
			|| useAIConfigStore.getState().getApiKeyForProvider(provider);
		if (!effectiveKey && provider !== "ollama" && provider !== "lmstudio" && provider !== "vllm") {
			showToast("请先在设置中配置 AI 模型，用于分析环境音", "warning");
			return;
		}

		const controller = new AbortController();
		ambienceAbortRef.current = controller;
		setAnalyzingAmbience(true);
		setAmbienceLabel("正在阅读章节并判断环境音…");
		let lastResponse = "";
		try {
			const paragraphs = getNonEmptyParagraphs(chapter.content);
			// 音效库未获取时降级为无分类目录，AI 仍可给出检索词，仅跳过真实音效匹配
			const sfxCategories = await loadSfxIndex().catch(() => []);
			const messages: ChatMessage[] = [
				{ role: "system", content: AUDIOBOOK_AMBIENCE_SYSTEM_PROMPT },
				{
					role: "user",
					content: buildAudiobookAmbienceUserPrompt(paragraphs, sfxCategories),
				},
			];
			const response = await sendChatCompletion(
				messages,
				{ ...aiConfig, apiKey: effectiveKey },
				controller.signal,
			);
			lastResponse = response;
			if (controller.signal.aborted) return;
			const advices = parseAudiobookAmbienceResult(
				response,
				sfxCategories.map((category) => category.id),
				paragraphs.length,
			);
			if (!advices) {
				logger.warn("[Audiobook]", "AI 环境音分析结果无法解析", "AI回复:", clipForLog(response));
				showToast("AI 未识别到需要插入的环境音，可手动添加", "info");
				return;
			}

			// 把「分类 + 检索词」解析为 sounddino 真实音效，未命中的建议直接跳过
			setAmbienceLabel("正在 sounddino 音效库中检索匹配音效…");
			const additions: AmbienceTrack[] = [];
			let unmatched = 0;
			for (const item of advices) {
				let sound: SfxSound | null = null;
				try {
					sound = await searchSfx(item.query, {
						categoryId: item.category || undefined,
						minDuration: item.position === "chapter" ? 5 : 0,
					});
				} catch {
					sound = null;
				}
				if (!sound) {
					unmatched += 1;
					continue;
				}
				const duplicated = project.ambience.some((track) =>
					track.remote?.id === sound.id
					&& (track.position ?? "chapter") === item.position
					&& (track.paragraphIndex ?? -1) === (item.paragraphIndex ?? -1)
				) || additions.some((track) => track.remote?.id === sound.id);
				if (duplicated) continue;
				additions.push({
					id: generateId("ambience"),
					presetId: `sd-${sound.id}`,
					volume: item.volume,
					fadeIn: item.position === "before" || item.position === "after" ? 1.2 : 2,
					fadeOut: item.position === "before" || item.position === "after" ? 1.8 : 3,
					position: item.position,
					paragraphIndex: item.paragraphIndex,
					paragraphSpan: item.paragraphSpan,
					duration: item.duration,
					remote: {
						id: sound.id,
						name: sound.name,
						url: sound.url,
						duration: sound.duration,
					},
					note: item.reason,
					source: "ai",
				});
			}
			if (additions.length === 0) {
				showToast(
					unmatched > 0
						? "AI 给出的检索词未匹配到音效，可在音效库中手动选择"
						: "AI 建议的环境音已全部在音轨中",
					"info",
				);
				return;
			}
			setAmbience(key, [...project.ambience, ...additions]);
			clearMix();
			showToast(
				`AI 已插入 ${additions.length} 条真实音效${unmatched > 0 ? `，${unmatched} 条未匹配已跳过` : ""}，可调整位置与音量`,
				"success",
			);
		} catch (error) {
			if (isAbortError(error)) return;
			logger.errorGeneric("[Audiobook]", "AI 环境音分析失败:", error, "AI回复:", clipForLog(lastResponse));
			showToast("AI 环境音分析失败，请检查模型配置后重试", "error");
		} finally {
			if (ambienceAbortRef.current === controller) ambienceAbortRef.current = null;
			setAnalyzingAmbience(false);
			setAmbienceLabel("");
		}
	}, [
		chapter, project, analyzingAmbience, segments.length, aiConfig, key,
		setAmbience, clearMix, showToast,
	]);

	// ── 分段生成页：AI 分析环境音候选区域（内嵌在段落下方）──
	const handleAiAmbienceCandidates = useCallback(async () => {
		if (!chapter || !project || analyzingCandidates) return;
		if (segments.length === 0) {
			showToast("本章节没有可分析的分段", "warning");
			return;
		}
		const provider = detectProvider(aiConfig.baseURL);
		const effectiveKey = aiConfig.apiKey
			|| useAIConfigStore.getState().getApiKeyForProvider(provider);
		if (!effectiveKey && provider !== "ollama" && provider !== "lmstudio" && provider !== "vllm") {
			showToast("请先在设置中配置 AI 模型，用于分析环境音", "warning");
			return;
		}

		const controller = new AbortController();
		candidateAbortRef.current = controller;
		setAnalyzingCandidates(true);
		setCandidateLabel("正在分析配音方案，寻找合适的环境音位置…");
		let lastResponse = "";
		try {
			const paragraphs = getNonEmptyParagraphs(chapter.content);
			// 每个段落取首个已标注情绪的片段，作为该段落的情感参考
			const inputs = paragraphs.map((text, index) => {
				const first = segments.find((item) => item.paragraphIndex === index);
				return {
					index,
					emotion: first?.emotion,
					tone: first?.tone,
					text: text.slice(0, 240),
				};
			});
			const messages: ChatMessage[] = [
				{ role: "system", content: AUDIOBOOK_AMBIENCE_CANDIDATE_SYSTEM_PROMPT },
				{
					role: "user",
					content: buildAudiobookAmbienceCandidateUserPrompt(
						inputs,
						AUDIOBOOK_EMOTIONS,
						// 现有配音方案中已配置的环境音，避免重复推荐
						(project.ambience ?? []).map((track) => {
							const where = track.position && track.position !== "chapter"
								&& typeof track.paragraphIndex === "number"
								? `段落 ${track.paragraphIndex}`
								: "整章铺底";
							return `- ${where}：${track.remote?.name ?? AMBIENCE_POSITION_LABELS[track.position ?? "chapter"]}`;
						}),
					),
				},
			];
			const response = await sendChatCompletion(
				messages,
				{ ...aiConfig, apiKey: effectiveKey },
				controller.signal,
			);
			lastResponse = response;
			if (controller.signal.aborted) return;
			const advices = parseAudiobookAmbienceCandidateResult(
				response,
				AUDIOBOOK_EMOTIONS,
				paragraphs.length,
			);
			if (!advices) {
				logger.warn("[Audiobook]", "AI 环境音候选分析结果无法解析", "AI回复:", clipForLog(response));
				showToast("AI 没有找到需要插入环境音的段落", "info");
				return;
			}

			const existing = project.ambienceCandidates ?? [];
			const additions: AudiobookAmbienceCandidate[] = [];
			for (const advice of advices) {
				const duplicated = [...existing, ...additions].some((item) =>
					item.paragraphIndex === advice.paragraph
					&& item.emotion === advice.emotion
					&& item.query === advice.query
				);
				if (duplicated) continue;
				additions.push({
					id: generateId("ambience-region"),
					paragraphIndex: advice.paragraph,
					emotion: advice.emotion,
					query: advice.query,
					reason: advice.reason,
				});
			}
			if (additions.length === 0) {
				showToast("AI 建议的候选区域已存在", "info");
				return;
			}
			updateProject(key, { ambienceCandidates: [...existing, ...additions] });
			showToast(`已添加 ${additions.length} 个环境音候选区域，可在段落下方搜索并试听`, "success");
		} catch (error) {
			if (isAbortError(error)) return;
			logger.errorGeneric("[Audiobook]", "AI 环境音候选分析失败:", error, "AI回复:", clipForLog(lastResponse));
			showToast("AI 环境音分析失败，请检查模型配置后重试", "error");
		} finally {
			if (candidateAbortRef.current === controller) candidateAbortRef.current = null;
			setAnalyzingCandidates(false);
			setCandidateLabel("");
		}
	}, [
		chapter, project, analyzingCandidates, segments, aiConfig, key,
		updateProject, showToast,
	]);

	/** 确认候选区域：把试听后选中的音效作为该段落的环境音轨加入 */
	const addCandidateAmbience = useCallback(
		(candidate: AudiobookAmbienceCandidate, sound: SfxSound) => {
			if (!project) return;
			const remote = {
				id: sound.id,
				name: sound.name,
				url: sound.url,
				duration: sound.duration,
			};
			const track: AmbienceTrack = {
				id: generateId("ambience"),
				presetId: `sd-${sound.id}`,
				volume: 0.22,
				fadeIn: 1.5,
				fadeOut: 2,
				position: "during",
				paragraphIndex: candidate.paragraphIndex,
				paragraphSpan: 1,
				remote,
				note: candidate.reason ? `AI 候选：${candidate.reason}` : "AI 环境音候选",
				source: "ai",
			};
			updateProject(key, {
				ambience: [...project.ambience, track],
				ambienceCandidates: (project.ambienceCandidates ?? []).map((item) =>
					item.id === candidate.id ? { ...item, remote } : item,
				),
			});
			clearMix();
			showToast(`已加入音效「${sound.name}」`, "success");
		},
		[project, key, updateProject, clearMix, showToast],
	);

	/** 删除候选区域（不影响已加入的音轨） */
	const removeAmbienceCandidate = useCallback(
		(candidate: AudiobookAmbienceCandidate) => {
			if (!project) return;
			updateProject(key, {
				ambienceCandidates: (project.ambienceCandidates ?? []).filter(
					(item) => item.id !== candidate.id,
				),
			});
		},
		[project, key, updateProject],
	);

	/** 撤销候选区域已添加的音效 */
	const removeCandidateTrack = useCallback(
		(candidate: AudiobookAmbienceCandidate) => {
			if (!project) return;
			const remoteId = candidate.remote?.id;
			updateProject(key, {
				ambience: remoteId
					? project.ambience.filter((track) =>
						!(track.remote?.id === remoteId
							&& track.paragraphIndex === candidate.paragraphIndex)
					)
					: project.ambience,
				ambienceCandidates: (project.ambienceCandidates ?? []).map((item) => {
					if (item.id !== candidate.id) return item;
					const next: AudiobookAmbienceCandidate = { ...item };
					delete next.remote;
					return next;
				}),
			});
			clearMix();
			showToast("已移除该环境音", "info");
		},
		[project, key, updateProject, clearMix, showToast],
	);

	// ── 混音与导出 ──
	const renderMix = useCallback(async (): Promise<AudiobookMixResult | null> => {
		if (segments.length === 0) {
			showToast("请先提取章节文本", "warning");
			return null;
		}
		const missing = segments.filter((s) => s.status !== "done");
		if (missing.length > 0) {
			showToast(`还有 ${missing.length} 段未生成，请先完成逐段生成`, "warning");
			setStep(2);
			return null;
		}
		setRendering(true);
		setRenderProgress(0);
		setRenderLabel("准备合成");
		try {
			const buffers: ArrayBuffer[] = [];
			for (let i = 0; i < segments.length; i += 1) {
				setRenderLabel(`读取第 ${i + 1}/${segments.length} 段音频`);
				const buffer = await getAudio(segments[i]);
				if (!buffer) {
					showToast(`第 ${i + 1} 段音频缺失，请重新生成`, "error");
					return null;
				}
				buffers.push(buffer);
			}
			const result = await renderAudiobookMix({
				segmentBuffers: buffers,
				segmentParagraphs: segments.map((segment) => segment.paragraphIndex),
				// 同一角色连续朗读用更短停顿，换角色时保留完整停顿
				segmentSpeakers: segments.map((segment) => segment.speaker),
				titleParagraphIndex,
				gapMs,
				// 场景音轨按段落映射展开为普通 during 音轨
				ambience: resolveSceneTracks(ambience, paragraphScenes),
				onProgress: (ratio, label) => {
					setRenderProgress(ratio);
					setRenderLabel(label);
				},
			});
			setMixResult(result);
			if (mixUrlRef.current) URL.revokeObjectURL(mixUrlRef.current);
			const url = URL.createObjectURL(new Blob([result.buffer], { type: "audio/wav" }));
			mixUrlRef.current = url;
			setMixUrl(url);
			showToast(`合成完成，时长 ${formatClock(result.duration)}`, "success");
			return result;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.errorGeneric("[Audiobook]", "章节混音失败:", error);
			showToast(`合成失败：${message}`, "error");
			return null;
		} finally {
			setRendering(false);
			setRenderLabel("");
		}
	}, [segments, getAudio, gapMs, titleParagraphIndex, ambience, paragraphScenes, showToast]);

	const handleExport = useCallback(async () => {
		const result = mixResult ?? (await renderMix());
		if (!result) return;
		const fileName = `${sanitizeFileName(`${novelName}_${project?.chapterTitle ?? "章节"}_有声书`)}.wav`;
		try {
			const status = await exportBinaryToFile(
				new Uint8Array(result.buffer),
				fileName,
				"WAV 音频",
				"wav",
			);
			if (status === false) return;
			showToast("有声书章节已导出", "success");
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.errorGeneric("[Audiobook]", "导出章节音频失败:", error);
			showToast(`导出失败：${message}`, "error");
		}
	}, [mixResult, renderMix, novelName, project?.chapterTitle, showToast]);

	// 导出 PR / 达芬奇多轨工程（不依赖混音结果，配音与环境音分轨保留）
	const chapterTitle = project?.chapterTitle ?? "章节";
	const handleExportProject = useCallback(async () => {
		if (segments.length === 0) {
			showToast("请先提取章节文本", "warning");
			return;
		}
		const missing = segments.filter((s) => s.status !== "done");
		if (missing.length > 0) {
			showToast(`还有 ${missing.length} 段未生成，请先完成逐段生成`, "warning");
			setStep(2);
			return;
		}
		setExportingProject(true);
		setProjectExportLabel("准备导出");
		try {
			const result = await exportAudiobookProject({
				projectName: `${novelName}_${chapterTitle}`,
				segments,
				ambience: resolveSceneTracks(ambience, paragraphScenes),
				gapMs,
				titleParagraphIndex,
				getAudio,
				onProgress: setProjectExportLabel,
			});
			if (result.status === "cancelled") return;
			const skippedNote = result.skippedAmbience > 0
				? `（${result.skippedAmbience} 条音效下载失败已跳过）`
				: "";
			if (result.status === "success") {
				showToast(`工程 ZIP 已导出：解压后在 PR / 达芬奇中导入 XML，媒体离线时重新链接 media 目录${skippedNote}`, "success");
			} else {
				showToast(`工程 ZIP 已下载：解压后导入 XML，媒体离线时重新链接 media 目录${skippedNote}`, "success");
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.errorGeneric("[Audiobook]", "导出剪辑工程失败:", error);
			showToast(`导出工程失败：${message}`, "error");
		} finally {
			setExportingProject(false);
			setProjectExportLabel("");
		}
	}, [segments, novelName, chapterTitle, ambience, paragraphScenes, gapMs, titleParagraphIndex, getAudio, showToast]);

	const handleConfirm = useCallback(() => {
		if (segments.length === 0) {
			showToast("本章节没有可配音的文本", "warning");
			return;
		}
		updateProject(key, { confirmed: true });
		setStep(2);
	}, [segments.length, updateProject, key, showToast]);

	const handleClose = useCallback(() => {
		stopPlayback();
		stopPreview();
		onClose();
	}, [stopPlayback, stopPreview, onClose]);

	/** 旁白指定控件：在「文本与角色」和「分段生成」两处复用 */
	const narratorSelect = (
		<div className="audiobook-narrator-assign" title="指定旁白使用哪个角色的音色生成">
			<span className="audiobook-mood-label">旁白指定</span>
			<Select
				value={narratorCharacter}
				onChange={handleNarratorChange}
				options={narratorOptions}
				disabled={generating || characters.length === 0}
				className="audiobook-narrator-select"
			/>
		</div>
	);

	const chapterChanged = (value: string) => {
		const next = Number(value);
		if (next === chapterIndex) return;
		stopPlayback();
		stopPreview();
		clearMix();
		genAbortRef.current?.abort();
		emotionAbortRef.current?.abort();
		audioCacheRef.current.clear();
		setCustomSpeakerFor(null);
		setCustomSpeakerValue("");
		setSceneEditorFor(null);
		setSceneNameValue("");
		setSceneTargetId(null);
		setAmbienceEditorId(null);
		setAmbienceInsertFor(null);
		setStep(1);
		setChapterIndex(next);
	};

	if (!chapter) {
		return (
			<Dialog
				open
				onClose={handleClose}
				title="有声书配音编排"
				icon={<Icons.bookAudio size={20} />}
				size="md"
				closeOnOverlayClick={false}
				inline={inline}
			>
				<div className="audiobook-empty">当前小说暂无可配音章节，请先在章节列表中导入或切分章节</div>
			</Dialog>
		);
	}

	return (
		<>
		<Dialog
			open={!panelMinimized}
			onClose={handleClose}
			title="有声书配音编排"
			hideHeader
			size="xl"
			className={`audiobook-panel${isMobile ? " is-mobile" : ""}`}
			bodyClassName="audiobook-shell"
			overlayClassName="audiobook-overlay"
			closeOnOverlayClick={false}
			inline={inline}
		>
			<div className="audiobook-header">
				<div className="audiobook-title">
					<span className="audiobook-title-icon"><Icons.bookAudio size={20} /></span>
					<div>
						<h2>有声书配音编排</h2>
						<p>{novelName}</p>
					</div>
				</div>
				<div className="audiobook-header-actions">
					<div className="audiobook-draft-toolbar">
						<Button
							variant="secondary"
							size="sm"
							icon={<Icons.save size={16} />}
							className="audiobook-draft-btn"
							onClick={() => void handleSaveDraft()}
							title="将当前编排进度保存为草稿"
						>
							保存草稿
						</Button>
						<Button
							variant="secondary"
							size="sm"
							icon={<Icons.history size={16} />}
							className="audiobook-draft-btn"
							onClick={() => setDraftModalOpen(true)}
							title="打开草稿箱"
						>
							草稿箱
						</Button>
					</div>
					<div className="audiobook-chapter-select">
						<Select
							value={String(chapterIndex)}
							onChange={chapterChanged}
							options={chapterOptions}
						/>
					</div>
					{!isMobile && !inline && activeAnalyzeTask && (
						<IconButton
							label="最小化到悬浮窗"
							className="audiobook-minimize-btn"
							onClick={handleMinimizePanel}
						>
							<Icons.minus size={20} />
						</IconButton>
					)}
					{!isMobile && (
						<IconButton
							label="关闭"
							className="audiobook-close-btn"
							onClick={handleClose}
						>
							<Icons.close size={20} />
						</IconButton>
					)}
				</div>
			</div>

			<div className="audiobook-steps" role="tablist">
				{([
					{ value: 1, label: "文本与角色", icon: <Icons.users size={16} /> },
					{ value: 2, label: "分段生成", icon: <Icons.audioLines size={16} /> },
					{ value: 3, label: "音效与导出", icon: <Icons.music size={16} /> },
				] as const).map((item) => (
					<UiButton
						key={item.value}
						variant="ghost"
						className={`audiobook-step${step === item.value ? " active" : ""}`}
						onClick={() => setStep(item.value)}
						role="tab"
						aria-selected={step === item.value}
					>
						{item.icon}
						<span>{item.label}</span>
						{item.value === 2 && doneCount > 0 && (
							<em className="audiobook-step-badge">{doneCount}/{segments.length}</em>
						)}
					</UiButton>
				))}
			</div>

			<div className="audiobook-body" ref={bodyRef}>
					{step === 1 && (
						<div className="audiobook-stage">
							<div className="audiobook-toolbar">
								<div className="audiobook-meta">
									<span className="audiobook-chip">
										<Icons.fileText size={14} />
										{paragraphGroups.length} 个段落 · {segments.length} 个配音片段
									</span>
									<span className="audiobook-chip">
										<Icons.clock size={14} />
										预计 {formatClock(estimatedSeconds)}
									</span>
									<span className={`audiobook-chip ${moodCount > 0 ? "success" : ""}`}>
										<Icons.sparkles size={14} />
										情绪标注 {moodCount}/{segments.length}
									</span>
									{moodCount === 0 && !analyzingEmotion && (
										<span className="audiobook-chip">
											建议先「AI 智能切分」，按内容拆分多人对话并标注情绪
										</span>
									)}
									{analyzingEmotion && (
										<span className="audiobook-chip warning">
											<Icons.loader2 size={14} className="spin" />
											{emotionLabel || "AI 切分中…"}
										</span>
									)}
									{project?.confirmed && (
										<span className="audiobook-chip success">
											<Icons.checkCircle size={14} />
											方案已确认
										</span>
									)}
									{narratorSelect}
								</div>
								<div className="audiobook-toolbar-actions">
									<Button
										variant="secondary"
										showText
										onClick={handleAiSegment}
										disabled={analyzingEmotion}
										icon={analyzingEmotion
											? <Icons.loader2 size={16} className="spin" />
											: <Icons.sparkles size={16} />}
									>
										{analyzingEmotion && !fillingEmotion ? "切分中…" : "AI 智能切分"}
									</Button>
									{missingMoodCount > 0 && (
										<Button
											variant="secondary"
											showText
											onClick={() => void handleFillEmotion()}
											disabled={analyzingEmotion || generating}
											icon={fillingEmotion
												? <Icons.loader2 size={16} className="spin" />
												: <Icons.audioLines size={16} />}
										>
											{fillingEmotion ? "补充中…" : `补充情绪语调 (${missingMoodCount})`}
										</Button>
									)}
									<Button
										variant="secondary"
										showText
										onClick={handleReanalyze}
										icon={<Icons.users size={16} />}
									>
										重新识别角色
									</Button>
									<Button
										showText
										onClick={handleConfirm}
										icon={<Icons.check size={16} />}
									>
										确认方案，进入生成
									</Button>
								</div>
							</div>

							{speakerStats.length > 0 && (
								<div className="audiobook-speaker-stats">
									{speakerStats.map(([name, stat]) => {
										const active = activeSpeakerFilter === name;
										return (
											<UiButton
												variant="ghost"
												key={name}
												className={`audiobook-speaker-chip${active ? " active" : ""}`}
												data-gender={stat.gender}
												aria-pressed={active}
												title={active ? "取消筛选，显示全部段落" : `只显示「${name}」的段落`}
												onClick={() => setSpeakerFilter(active ? null : name)}
											>
												<strong>{name}</strong>
												<span>{stat.count} 段</span>
											</UiButton>
										);
									})}
									{activeSpeakerFilter && (
										<UiButton
											variant="ghost"
											className="audiobook-speaker-chip audiobook-speaker-chip-reset"
											title="显示全部角色的段落"
											onClick={() => setSpeakerFilter(null)}
										>
											<Icons.x size={12} />
											显示全部
										</UiButton>
									)}
								</div>
							)}

							{activeSpeakerFilter && (
								<div className="audiobook-speaker-base-audio">
									<span className="audiobook-speaker-base-audio-title">
										<Icons.headphones size={13} />
										{activeSpeakerFilter} · Base 音频
									</span>
									{filteredCharacter?.localVoiceRefPath ? (
										<VoiceReferenceAudio
											path={filteredCharacter.localVoiceRefPath}
											characterName={activeSpeakerFilter}
											className="audiobook-speaker-base-audio-player"
										/>
									) : (
										<span className="audiobook-speaker-base-audio-empty">
											{filteredCharacter
												? "该角色尚未保留 Base 参考音频，可在角色设置中生成后试听"
												: "旁白 / 自定义角色使用全局 TTS 音色，没有独立 Base 音频"}
										</span>
									)}
								</div>
							)}

							<div className="audiobook-paragraphs">
								{visibleParagraphGroups.map(([paragraphIndex, list]) => (
									<div className="audiobook-paragraph" key={paragraphIndex}>
										<div className="audiobook-paragraph-head">
											<span className="audiobook-paragraph-index">段落 {paragraphIndex + 1}</span>
											<span className="audiobook-paragraph-count">{list.length} 个片段</span>
											<Button
												variant="ghost"
												size="sm"
												className="audiobook-link-btn audiobook-paragraph-reanalyze"
												title="重新分析该段落并按说话人重新拆分（会重置该段落音频）"
												disabled={analyzingEmotion || generating || reanalyzingParagraph !== null}
												onClick={() => void handleReanalyzeParagraph(paragraphIndex)}
											>
												{reanalyzingParagraph === paragraphIndex
													? <Icons.loader2 size={12} className="spin" />
													: <Icons.refresh size={12} />}
												{reanalyzingParagraph === paragraphIndex ? "分析中" : "重新分析"}
											</Button>
											<div className="audiobook-scene-picker">
												<Icons.mapPin size={12} />
												<Select
													value={paragraphScenes[paragraphIndex] ?? ""}
													onChange={(value) => handleParagraphSceneChange(paragraphIndex, value)}
													options={sceneOptions}
													className="audiobook-scene-select"
												/>
												{sceneEditorFor === paragraphIndex && (
													<Input
														className="audiobook-inline-input"
														autoFocus
														value={sceneNameValue}
														placeholder="场景名，如 咖啡厅"
														onChange={(e) => setSceneNameValue(e.target.value)}
														onBlur={() => {
															if (sceneNameValue.trim()) commitNewScene(paragraphIndex);
															else {
																setSceneEditorFor(null);
																setSceneNameValue("");
															}
														}}
														onKeyDown={(e) => {
															if (e.key === "Enter") commitNewScene(paragraphIndex);
															if (e.key === "Escape") {
																setSceneEditorFor(null);
																setSceneNameValue("");
															}
														}}
													/>
												)}
											</div>
										</div>
										<div className="audiobook-segment-list">
											{list.map((segment) => {
												const plan = voicePlans.get(segment.speaker);
												return (
													<div className="audiobook-segment-row" key={segment.id}>
														<div className="audiobook-segment-controls">
															<span className={`audiobook-type-badge ${segment.type}`}>
																{segment.type === "dialogue" ? "对白" : "旁白"}
															</span>
															<Select
																value={segment.speaker}
																onChange={(value) => handleSpeakerChange(segment, value)}
																options={speakerOptions}
																className="audiobook-speaker-select"
															/>
															{customSpeakerFor === segment.id && (
																<Input
																	className="audiobook-inline-input"
																	autoFocus
																	value={customSpeakerValue}
																	placeholder="输入角色名"
																	onChange={(e) => setCustomSpeakerValue(e.target.value)}
																	onBlur={() => commitCustomSpeaker(segment)}
																	onKeyDown={(e) => {
																		if (e.key === "Enter") commitCustomSpeaker(segment);
																		if (e.key === "Escape") {
																			setCustomSpeakerFor(null);
																			setCustomSpeakerValue("");
																		}
																	}}
																/>
															)}
															{showVoiceHint && (
																<span className="audiobook-voice-hint" title="按角色配置自动选择音色">
																	{plan?.voiceLabel ?? "默认音色"}
																</span>
															)}
														</div>
														<div className="audiobook-segment-mood">
															<span className="audiobook-mood-label">情绪</span>
															<Select
																value={segment.emotion ?? ""}
																placeholder="未标注"
																onChange={(value) => handleMoodChange(segment, { emotion: value })}
																options={emotionOptions}
																className="audiobook-mood-select"
															/>
															<span className="audiobook-mood-label">语调</span>
															<Select
																value={segment.tone ?? ""}
																placeholder="默认"
																onChange={(value) => handleMoodChange(segment, { tone: value })}
																options={toneOptions}
																className="audiobook-mood-select"
															/>
															<span className="audiobook-mood-label">语速</span>
															<Select
																value={String(segment.speed ?? 5)}
																onChange={(value) => handleMoodChange(segment, { speed: Number(value) })}
																options={SPEED_OPTIONS}
																className="audiobook-speed-select"
															/>
															{segment.emotionSource && (
																<span className={`audiobook-mood-source ${segment.emotionSource}`}>
																	{segment.emotionSource === "ai" ? "AI 判断" : "手动"}
																</span>
															)}
															{typeof segment.emotionConfidence === "number" && (
																<span
																	className="audiobook-emotion-confidence"
																	title="AI 情绪判断置信度"
																>
																	置信 {Math.round(segment.emotionConfidence * 100)}%
																</span>
															)}
														</div>
														{segment.sfxCandidates && segment.sfxCandidates.length > 0 && (
															<div className="audiobook-sfx-candidates">
																<span className="audiobook-sfx-label">音效匹配</span>
																{segment.sfxCandidates.map((candidate, candidateIndex) => {
																	const remote = candidate.remote;
																	const position = candidate.position ?? "during";
																	const applied = Boolean(remote) && ambience.some((track) =>
																		track.remote?.id === remote?.id
																		&& track.paragraphIndex === segment.paragraphIndex
																		&& (track.position ?? "chapter") === position
																	);
																	const title = [
																		`检索词：${candidate.query}`,
																		remote ? `音效：${remote.name}` : "未匹配到真实音效",
																		`位置：${AMBIENCE_POSITION_LABELS[position]}`,
																		candidate.duration ? `建议时长：${candidate.duration}s` : "",
																		candidate.reason ? `依据：${candidate.reason}` : "",
																	].filter(Boolean).join(" · ");
																	return (
																		<div
																			className="audiobook-sfx-candidate-row"
																			key={`${candidate.category}:${candidate.query}:${candidateIndex}`}
																		>
																			<UiButton
																				variant="ghost"
																				className={`audiobook-sfx-chip${applied ? " applied" : ""}`}
																				title={`${title} · 点击编辑环境音`}
																				onClick={() => setSfxCandidateEditor({
																					segmentId: segment.id,
																					candidateIndex,
																				})}
																			>
																				<Icons.music size={11} />
																				<span>{remote?.name ?? candidate.query}</span>
																				<span className="audiobook-sfx-id">{candidate.query}</span>
																				<em>{Math.round(candidate.confidence * 100)}%</em>
																				<span className="audiobook-sfx-action">
																					{applied ? "已加入" : remote ? "加入" : "未匹配"}
																				</span>
																			</UiButton>
																			<Button
																				variant="ghost"
																				size="sm"
																				className="audiobook-link-btn audiobook-sfx-replace-btn"
																				title="替换音效（先试听再替换）"
																				onClick={() => setSfxCandidateEditor({
																					segmentId: segment.id,
																					candidateIndex,
																				})}
																			>
																				<Icons.refresh size={12} />
																				替换
																			</Button>
																		</div>
																	);
																})}
															</div>
														)}
														<SegmentText text={segment.text} />
													</div>
												);
											})}
										</div>
									</div>
								))}
							</div>
						</div>
					)}

					{step === 2 && (
						<div className="audiobook-stage">
							<div className="audiobook-toolbar">
								<div className="audiobook-meta">
									<span className="audiobook-chip">
										<Icons.audioLines size={14} />
										已生成 {doneCount}/{segments.length} 段
									</span>
									<span className="audiobook-chip">
										<Icons.clock size={14} />
										预计 {formatClock(estimatedSeconds)}
									</span>
									{durationAnomalySegments.length > 0 && (
										<button
											type="button"
											className="audiobook-chip audiobook-chip-button warning"
											onClick={handleLocateDurationAnomaly}
											title="实际音频时长与按字数预估偏差过大，可能被截断或重复朗读，点击依次定位异常段落"
											aria-label={`时长异常 ${durationAnomalySegments.length} 段，点击定位下一段`}
										>
											<Icons.alertTriangle size={14} />
											时长异常 {durationAnomalySegments.length} 段 · 定位
										</button>
									)}
									{!project?.confirmed && (
										<span className="audiobook-chip warning">
											<Icons.alertCircle size={14} />
											方案未确认
										</span>
									)}
									{narratorSelect}
								</div>
								<div className="audiobook-toolbar-actions">
									{generating ? (
										<Button
											variant="secondary"
											showText
											onClick={handleCancelGenerate}
											icon={<Icons.stopCircle size={16} />}
										>
											停止生成
										</Button>
									) : (
										<>
											<Button
												showText
												onClick={handleGenerateAll}
												disabled={!project?.confirmed}
												icon={<Icons.sparkles size={16} />}
											>
												生成全部段落
											</Button>
											<Button
												variant="secondary"
												showText
												onClick={() => void handleRegenerateAll()}
												disabled={!project?.confirmed || segments.length === 0}
												icon={<Icons.refresh size={16} />}
											>
												全部重新配音
											</Button>
										</>
									)}
									<Button
										variant="secondary"
										showText
										onClick={() => void handleAiAmbienceCandidates()}
										disabled={analyzingCandidates || generating || segments.length === 0}
										icon={analyzingCandidates
											? <Icons.loader2 size={16} className="spin" />
											: <Icons.music size={16} />}
									>
										{analyzingCandidates ? "分析中…" : "环境音添加"}
									</Button>
									<Button
										variant="secondary"
										showText
										onClick={playChapter}
										disabled={doneCount === 0 || generating}
										icon={<Icons.play size={16} />}
									>
										整章连贯试听
									</Button>
									<Button
										variant="secondary"
										showText
										onClick={handleClearAudio}
										disabled={generating || doneCount === 0}
										icon={<Icons.trash2 size={16} />}
									>
										清空音频
									</Button>
								</div>
							</div>

							{analyzingCandidates && (
								<div className="audiobook-progress">
									<div className="audiobook-progress-label">
										<Icons.loader2 size={16} className="spin" />
										{candidateLabel || "正在分析环境音位置…"}
									</div>
								</div>
							)}

							{generating && (
								<div className="audiobook-progress">
									<div className="audiobook-progress-label">
										<Icons.loader2 size={16} className="spin" />
										{generateLabel || "正在生成…"}
									</div>
									<div className="audiobook-progress-bar">
										<span
											style={{ width: `${segments.length ? (doneCount / segments.length) * 100 : 0}%` }}
										/>
									</div>
								</div>
							)}

							<div className="audiobook-generate-list">
								{segments.map((segment, index) => {
									const plan = voicePlans.get(segment.speaker);
									const isPlaying = playingSegmentId === segment.id;
									const topSfx = segment.sfxCandidates?.[0];
									/** 该段落已有的环境音数量；插入按钮只在首段展示，避免重复 */
									const paragraphAmbienceCount =
										ambienceMarksByParagraph.get(segment.paragraphIndex)?.length ?? 0;
									/** 当前段落命中的敏感词替换规则（总开关开启时才生效） */
									const replacementMatches = wordReplacementEnabled
										? findWordReplacementMatches(segment.text, wordReplacements)
										: [];
									const canInsertAmbience =
										paragraphAmbienceCount > 0
										&& firstSegmentOfParagraph.get(segment.paragraphIndex) === segment.id;
									const assessment = durationAssessments.get(segment.id);
									const anomaly = assessment?.anomaly ?? null;
									const textCharCount = segment.text.replace(/\s/g, "").length;
									return (
										<div
											className={`audiobook-generate-row status-${segment.status}${isPlaying || segment.status === "generating" ? " is-active" : ""}${anomaly ? ` has-duration-${anomaly}` : ""}${locatedSegmentId === segment.id ? " is-located" : ""}`}
											id={`audiobook-segment-${segment.id}`}
											key={segment.id}
										>
											<span className="audiobook-generate-index">{index + 1}</span>
											<div className="audiobook-generate-main">
												<div className="audiobook-generate-meta">
													<span className="audiobook-speaker-tag">
														{segment.speaker === NARRATOR_NAME && narratorCharacter
															? `${NARRATOR_NAME} · ${narratorCharacter}`
															: segment.speaker}
													</span>
													{showVoiceHint && (
														<span className="audiobook-voice-hint">{plan?.voiceLabel ?? "默认音色"}</span>
													)}
													{segment.emotion && (
														<span className="audiobook-mood-tag">
															{segment.emotion}
															{segment.tone ? `·${segment.tone}` : ""}
															{segment.speed ? ` · ${segment.speed}档` : ""}
															{typeof segment.emotionConfidence === "number"
																? ` · 置信 ${Math.round(segment.emotionConfidence * 100)}%`
																: ""}
														</span>
													)}
													{topSfx && (
														<button
															type="button"
															className="audiobook-sfx-tag"
															title={`检索词：${topSfx.query}${topSfx.remote ? ` · 音效：${topSfx.remote.name}` : " · 未匹配"} · ${AMBIENCE_POSITION_LABELS[topSfx.position ?? "during"]}${topSfx.reason ? ` · ${topSfx.reason}` : ""} · 点击编辑环境音`}
															onClick={() => setSfxCandidateEditor({
																segmentId: segment.id,
																candidateIndex: 0,
															})}
														>
															<Icons.music size={11} />
															{topSfx.remote?.name ?? topSfx.query}
															<span>{Math.round(topSfx.confidence * 100)}%</span>
														</button>
													)}
													{assessment && (segment.status === "done" && assessment.actualSeconds !== undefined ? (
														anomaly ? (
															<span
																className={`audiobook-duration audiobook-duration-anomaly is-${anomaly}`}
																title={`${anomaly === "short" ? "实际音频明显偏短，可能被截断" : "实际音频明显偏长，可能重复朗读"}：按 ${textCharCount} 字预估约 ${assessment.expectedSeconds.toFixed(1)}s，实际 ${assessment.actualSeconds.toFixed(1)}s（${Math.round((assessment.ratio ?? 0) * 100)}%），建议复听或重新生成本段排查`}
															>
																<Icons.alertTriangle size={12} />
																{anomaly === "short" ? "偏短" : "偏长"} · 实际 {assessment.actualSeconds.toFixed(1)}s / 预计 {assessment.expectedSeconds.toFixed(1)}s
															</span>
														) : (
															<span
																className="audiobook-duration"
																title={`按 ${textCharCount} 字预估约 ${assessment.expectedSeconds.toFixed(1)}s`}
															>
																实际 {assessment.actualSeconds.toFixed(1)}s / 预计 {assessment.expectedSeconds.toFixed(1)}s
															</span>
														)
													) : (
														<span
															className="audiobook-duration"
															title={`按 ${textCharCount} 字估算，实际时长以生成结果为准`}
														>
															预计 {assessment.expectedSeconds.toFixed(1)}s
														</span>
													))}
												</div>
												{firstSegmentOfParagraph.get(segment.paragraphIndex) === segment.id
													&& (ambienceMarksByParagraph.get(segment.paragraphIndex)?.length ?? 0) > 0 && (
													<div className="audiobook-generate-ambience">
														{ambienceMarksByParagraph.get(segment.paragraphIndex)?.map((mark) => (
															<span className="audiobook-ambience-mark" key={mark.id} title={mark.note}>
																<Icons.music size={12} />
																{mark.label}
															</span>
														))}
													</div>
												)}
												<p className="audiobook-generate-text">{segment.text}</p>
												{replacementMatches.length > 0 && (
													<div className="audiobook-sensitive-skip">
														<span className="audiobook-sensitive-skip-label">敏感词</span>
														{replacementMatches.map((match) => {
															const skipped = (segment.skippedWordReplacementWords ?? []).includes(match.original);
															return (
																<button
																	key={match.original}
																	type="button"
																	className={`audiobook-sensitive-skip-chip${skipped ? " is-active" : ""}`}
																	role="checkbox"
																	aria-checked={skipped}
																	aria-label={`跳过替换敏感词「${match.original}」，按原文朗读`}
																	title={skipped
																		? "已跳过替换，本词按原文朗读；点击恢复替换"
																		: `当前替换为「${match.replacement}」；点击跳过替换，按原文朗读`}
																	onClick={() => handleToggleSkippedWordReplacement(segment, match.original)}
																>
																	<span className="audiobook-sensitive-skip-box" aria-hidden="true">
																		{skipped && <Icons.check size={11} />}
																	</span>
																	<span className="audiobook-sensitive-skip-word">{match.original}</span>
																	<span className="audiobook-sensitive-skip-state">
																		{skipped ? "按原文" : `→ ${match.replacement}`}
																	</span>
																</button>
															);
														})}
													</div>
												)}
												{firstSegmentOfParagraph.get(segment.paragraphIndex) === segment.id
													&& (candidatesByParagraph.get(segment.paragraphIndex)?.length ?? 0) > 0 && (
													<AudiobookAmbienceCandidates
														candidates={candidatesByParagraph.get(segment.paragraphIndex) ?? []}
														previewingToken={previewingPreset}
														onPreview={(sound) => void toggleSfxPreview(sound)}
														onAdd={addCandidateAmbience}
														onRemove={removeAmbienceCandidate}
														onRemoveTrack={removeCandidateTrack}
													/>
												)}
												{segment.status === "error" && segment.error && (
													<p className="audiobook-error-text">{segment.error}</p>
												)}
											</div>
											<div className="audiobook-generate-actions">
												<IconButton
													label={isPlaying ? "停止试听" : "试听本段"}
													className="audiobook-icon-btn"
													onClick={() => (isPlaying ? stopPlayback() : void playSegment(segment))}
													disabled={segment.status !== "done"}
												>
													{isPlaying ? <Icons.pause size={16} /> : <Icons.play size={16} />}
												</IconButton>
												{canInsertAmbience && (
													<IconButton
														label="插入环境音"
														title={`为该段落插入环境音（已有 ${paragraphAmbienceCount} 条）`}
														className="audiobook-icon-btn"
														onClick={() => setAmbienceInsertFor(segment.paragraphIndex)}
													>
														<Icons.listMusic size={16} />
													</IconButton>
												)}
												<IconButton
													label="重新生成本段"
													className="audiobook-icon-btn"
													onClick={() => void handleRegenerate(segment)}
													disabled={generating}
												>
													<Icons.refresh size={16} />
												</IconButton>
											</div>
										</div>
									);
								})}
							</div>

							<div className="audiobook-stage-footer">
								<Button
									variant="secondary"
									showText
									onClick={() => setStep(1)}
									icon={<Icons.chevronLeft size={16} />}
								>
									返回调整角色
								</Button>
								<Button
									showText
									onClick={() => setStep(3)}
									disabled={doneCount === 0}
									icon={<Icons.music size={16} />}
								>
									添加音效并合成
								</Button>
							</div>
						</div>
					)}

					{step === 3 && (
						<div className="audiobook-stage">
							<div className="audiobook-toolbar">
								<div className="audiobook-meta">
									<span className="audiobook-chip">
										<Icons.checkCircle size={14} />
										已生成 {doneCount}/{segments.length} 段
									</span>
									<span className="audiobook-chip">
										<Icons.clock size={14} />
										预计 {formatClock(estimatedSeconds)}
									</span>
								</div>
								<div className="audiobook-toolbar-actions">
									<Button
										variant="secondary"
										showText
										onClick={() => void handleAiAmbience()}
										disabled={analyzingAmbience}
										icon={analyzingAmbience
											? <Icons.loader2 size={16} className="spin" />
											: <Icons.sparkles size={16} />}
									>
										{analyzingAmbience ? "分析中…" : "AI 分析环境音"}
									</Button>
									{analyzingAmbience && (
										<span className="audiobook-chip">
											<Icons.loader2 size={14} className="spin" />
											{ambienceLabel || "AI 正在分析环境音…"}
										</span>
									)}
									<Button
										showText
										onClick={() => void renderMix()}
										disabled={rendering}
										icon={<Icons.combine size={16} />}
									>
										{rendering ? "合成中…" : "合成章节音频"}
									</Button>
								</div>
							</div>

							{rendering && (
								<div className="audiobook-progress">
									<div className="audiobook-progress-label">
										<Icons.loader2 size={16} className="spin" />
										{renderLabel || "正在合成…"}
									</div>
									<div className="audiobook-progress-bar">
										<span style={{ width: `${renderProgress * 100}%` }} />
									</div>
								</div>
							)}

								{/* 场景背景音：同一场景内的段落共享背景音配置 */}
								<section className="audiobook-section">
									<div className="audiobook-section-head">
										<button
											type="button"
											className="audiobook-section-title audiobook-collapse-toggle"
											aria-expanded={!collapsedSfxSections.scenes}
											aria-controls="audiobook-scenes-body"
											onClick={() => toggleSfxSection("scenes")}
										>
											<Icons.chevronRight
												size={16}
												className={`audiobook-collapse-arrow${collapsedSfxSections.scenes ? "" : " open"}`}
											/>
											<Icons.mapPin size={16} />
											场景背景音
										</button>
										{!collapsedSfxSections.scenes && (
											<UiButton
												variant="ghost"
												className="audiobook-link-btn audiobook-scene-add"
												onClick={() => {
													setSceneEditorFor(-1);
													setSceneNameValue("");
												}}
											>
												<Icons.plus size={14} />
												新建场景
											</UiButton>
										)}
									</div>
									{!collapsedSfxSections.scenes && (
										<div className="audiobook-collapse-body" id="audiobook-scenes-body">
											<p className="audiobook-section-desc">
												在步骤 1 的段落上标注场景后，同一场景内的段落会共享这里的背景音
											</p>
									{sceneEditorFor === -1 && (
										<Input
											className="audiobook-inline-input audiobook-scene-new-input"
											autoFocus
											value={sceneNameValue}
											placeholder="场景名，如 咖啡厅"
											onChange={(e) => setSceneNameValue(e.target.value)}
											onBlur={() => {
												if (sceneNameValue.trim()) commitNewScene(-1);
												else {
													setSceneEditorFor(null);
													setSceneNameValue("");
												}
											}}
											onKeyDown={(e) => {
												if (e.key === "Enter") commitNewScene(-1);
												if (e.key === "Escape") {
													setSceneEditorFor(null);
													setSceneNameValue("");
												}
											}}
										/>
									)}
									{scenes.length === 0 ? (
										<p className="audiobook-section-desc">
											还没有场景，可在步骤 1 给段落选择「＋ 新建场景」
										</p>
									) : (
										<div className="audiobook-scene-list">
											{scenes.map((scene) => {
												const ranges = sceneParagraphRanges(scene.id, paragraphScenes);
												const sceneTracks = ambience.filter(
													(track) => track.sceneId === scene.id,
												);
												const active = sceneTargetId === scene.id;
												return (
													<div
														className={`audiobook-scene-card ${active ? "active" : ""}`}
														key={scene.id}
													>
														<div className="audiobook-scene-card-head">
															<Input
																className="audiobook-scene-name"
																value={scene.name}
																aria-label="场景名称"
																onChange={(e) => updateScene(scene.id, { name: e.target.value })}
															/>
															<span className="audiobook-scene-range">
																{formatSceneRanges(ranges)}
															</span>
															<div className="audiobook-scene-card-actions">
																<UiButton
																	variant="ghost"
																	className={`audiobook-link-btn${active ? " active" : ""}`}
																	onClick={() => {
																	setSceneTargetId(active ? null : scene.id);
																	if (!active) expandSfxSection("sfx");
																}}
																>
																	<Icons.plus size={14} />
																	{active ? "取消添加" : "添加背景音"}
																</UiButton>
																<IconButton
																	label="删除场景"
																	className="audiobook-icon-btn"
																	onClick={() => removeScene(scene.id)}
																>
																	<Icons.trash2 size={14} />
																</IconButton>
															</div>
														</div>
														<Input
															className="audiobook-scene-note"
															value={scene.note ?? ""}
															placeholder="场景备注（可选），如 午后、人声低语"
															onChange={(e) => updateScene(scene.id, { note: e.target.value })}
														/>
														{sceneTracks.length === 0 ? (
															<p className="audiobook-scene-empty">尚未配置背景音</p>
														) : (
															<div className="audiobook-scene-tracks">
																{sceneTracks.map((track) => {
																	const token = `track:${track.id}`;
																	const previewing = previewingPreset === token;
																	return (
																		<div className="audiobook-scene-track" key={track.id}>
																			<IconButton
																				label={previewing ? "停止试听" : "试听音效"}
																				className="audiobook-icon-btn"
																				onClick={() => void toggleTrackPreview(track)}
																				disabled={!track.remote?.url}
																			>
																				{previewing
																					? <Icons.pause size={14} />
																					: <Icons.play size={14} />}
																			</IconButton>
																			<span
																				className="audiobook-scene-track-name"
																				title="点击编辑环境音"
																				onClick={() => setAmbienceEditorId(track.id)}
																			>
																				{track.remote?.name ?? "未匹配音效"}
																			</span>
																			<label className="audiobook-track-slider">
																				<span>音量</span>
																				<Slider
																					min={0}
																					max={1}
																					step={0.01}
																					value={[track.volume]}
																					onValueChange={([value]) => updateAmbienceTrack(track.id, {
																						volume: value,
																					})}
																					aria-label="背景音音量"
																				/>
																				<em>{Math.round(track.volume * 100)}%</em>
																			</label>
																			<TrackTimeRangeFields
																				duration={track.remote?.duration ?? 0}
																				url={track.remote?.url}
																				trimStart={track.trimStart}
																				trimEnd={track.trimEnd}
																				onChange={(start, end) => updateAmbienceTrack(track.id, {
																					trimStart: start,
																					trimEnd: end,
																				})}
																				onReset={() => updateAmbienceTrack(track.id, {
																					trimStart: undefined,
																					trimEnd: undefined,
																				})}
																				onDurationMeasured={(actual) => repairTrackDuration(track.id, actual)}
																			/>
																			<IconButton
																				label="移除背景音"
																				className="audiobook-icon-btn"
																				onClick={() => removeAmbience(track.id)}
																			>
																				<Icons.trash2 size={14} />
																			</IconButton>
																		</div>
																	);
																})}
															</div>
														)}
													</div>
												);
											})}
										</div>
									)}
										</div>
									)}
								</section>

								<section className="audiobook-section">
									<div className="audiobook-section-head">
										<button
											type="button"
											className="audiobook-section-title audiobook-collapse-toggle"
											aria-expanded={!collapsedSfxSections.sfx}
											aria-controls="audiobook-sfx-body"
											onClick={() => toggleSfxSection("sfx")}
										>
											<Icons.chevronRight
												size={16}
												className={`audiobook-collapse-arrow${collapsedSfxSections.sfx ? "" : " open"}`}
											/>
											<Icons.music size={16} />
											音效素材库
										</button>
									</div>
									{!collapsedSfxSections.sfx && (
										<div className="audiobook-collapse-body" id="audiobook-sfx-body">
									<p className="audiobook-section-desc">
									支持 sounddino 本地音效库、Freesound 在线检索、淘声网 / 爱给网外链搜索与本地音频导入，试听后加入音轨
									</p>
									<div className="audiobook-sfx-sources" role="tablist" aria-label="音效来源">
										{SFX_SOURCES.map((item) => (
											<UiButton
												variant="ghost"
												key={item.id}
												role="tab"
												aria-selected={item.id === sfxSource}
												className={`audiobook-sfx-source${item.id === sfxSource ? " active" : ""}`}
												title={item.description}
												onClick={() => setSfxSource(item.id)}
											>
												{item.label}
											</UiButton>
										))}
									</div>
									{sceneTargetId && (
										<div className="audiobook-scene-target">
											<Icons.mapPin size={14} />
											<span>
												正在为场景「{scenes.find((scene) => scene.id === sceneTargetId)?.name ?? ""}」添加背景音，从下方素材库选择
											</span>
											<UiButton
												variant="ghost"
												className="audiobook-link-btn"
												onClick={() => setSceneTargetId(null)}
											>
												取消
											</UiButton>
										</div>
									)}
									<div className="audiobook-sfx-library">
										{sfxSource === "sounddino" ? (
											<>
												<SfxLibraryBar onChange={() => setSfxLibraryVersion((version) => version + 1)} />
												<div className="audiobook-sfx-categories">
													{sfxIndex.length > 0 && (
														<UiButton
															variant="ghost"
															key={ALL_SFX_CATEGORY_ID}
															className={`audiobook-sfx-category${sfxCategoryId === ALL_SFX_CATEGORY_ID ? " active" : ""}`}
															onClick={() => selectSfxCategory(ALL_SFX_CATEGORY_ID)}
														>
															全部
															<em>{sfxTotalCount}</em>
														</UiButton>
													)}
													{sfxIndex.map((category) => (
														<UiButton
															variant="ghost"
															key={category.id}
															className={`audiobook-sfx-category${category.id === sfxCategoryId ? " active" : ""}`}
															onClick={() => selectSfxCategory(category.id)}
														>
															{category.name}
															<em>{category.count}</em>
														</UiButton>
													))}
												</div>
												<Input
													className="audiobook-sfx-search"
													value={sfxQuery}
													disabled={sfxIndex.length === 0}
													onChange={(event) => {
														setSfxQuery(event.target.value);
														setSfxLimit(60);
													}}
													placeholder={sfxIndex.length === 0
														? "获取音效库后可搜索音效…"
														: sfxCategoryId === ALL_SFX_CATEGORY_ID
															? "在所有分类中搜索音效…"
															: activeSfxCategory
																? `在「${activeSfxCategory.name}」中搜索音效…`
																: "搜索音效…"}
												/>
												{sfxLoading ? (
													<div className="audiobook-sfx-empty">
														<Icons.loader2 size={16} className="spin" />
														正在加载{sfxCategoryId === ALL_SFX_CATEGORY_ID ? "全部" : ` ${activeSfxCategory?.name ?? ""} `}音效…
													</div>
												) : filteredSfx.length === 0 ? (
													<div className="audiobook-sfx-empty">
														{sfxIndex.length === 0
															? "获取音效库后即可浏览、试听并添加 sounddino 音效"
															: sfxQuery
																? "没有匹配的音效"
																: sfxCategoryId === ALL_SFX_CATEGORY_ID
																	? "音效库暂无音效"
																	: "该分类暂无音效"}
													</div>
												) : (
													<>
														<div className="audiobook-sfx-count">
															共 {filteredSfx.length} 条音效
															{sfxQuery ? `（匹配「${sfxQuery.trim()}」）` : ""}
														</div>
														<div className="audiobook-sfx-list">
															{filteredSfx.slice(0, sfxLimit).map((sound) => {
																const track = ambience.find((t) =>
																	t.remote?.id === sound.id
																	&& (sceneTargetId ? t.sceneId === sceneTargetId : !t.sceneId)
																);
																const token = `sfx:${sound.id}`;
																const previewing = previewingPreset === token;
																const download = resolveSfxDownload(sound);
																return (
																	<div className={`audiobook-sfx-item ${track ? "added" : ""}`} key={sound.id}>
																		<div className="audiobook-sfx-item-main">
																			<strong title={sound.name}>{sound.name}</strong>
																			<span>
																				{formatClock(sound.duration)}
																				{sound.bitrate > 0 ? ` · ${sound.bitrate} kb/s` : ""}
																				<span className="audiobook-sfx-downloads">
																					下载 {sound.downloads}
																				</span>
																				{download.downloaded && (
																					<em
																						className="audiobook-sfx-badge audiobook-sfx-downloaded"
																						title={
																							download.storagePath
																								? `已下载到本地：${download.storagePath}`
																								: "已下载到本地"
																						}
																					>
																						<Icons.check size={11} />
																						已下载
																					</em>
																				)}
																			</span>
																		</div>
																		<div className="audiobook-sfx-item-actions">
																			<UiButton
																				variant="ghost"
																				className="audiobook-link-btn"
																				onClick={() => void toggleSfxPreview(sound)}
																			>
																				{previewing ? <Icons.pause size={14} /> : <Icons.play size={14} />}
																				{previewing ? "停止" : "试听"}
																			</UiButton>
																			<UiButton
																				variant="ghost"
																				className="audiobook-link-btn"
																				onClick={() => (track
																					? removeAmbience(track.id)
																					: addRemoteAmbience(
																						sound,
																						activeSfxCategory?.name ?? "音效库",
																						sceneTargetId ?? undefined,
																					))}
																			>
																				{track ? <Icons.minus size={14} /> : <Icons.plus size={14} />}
																				{track ? "移除" : sceneTargetId ? "加入场景" : "添加"}
																			</UiButton>
																		</div>
																	</div>
																);
															})}
														</div>
														{filteredSfx.length > sfxLimit && (
															<UiButton
																variant="secondary"
																className="audiobook-sfx-more"
																onClick={() => setSfxLimit((limit) => limit + 60)}
															>
																加载更多（剩余 {filteredSfx.length - sfxLimit} 条）
															</UiButton>
														)}
													</>
												)}
											</>
										) : (
											<SfxSourcePanel
												source={sfxSource}
												previewingToken={previewingPreset}
												addLabel={sceneTargetId ? "加入场景" : "添加"}
												onPreview={(sound) => void toggleSfxPreview(sound)}
												onAdd={(sound) => {
													const existing = ambience.find((track) =>
														track.remote?.id === sound.id
														&& (sceneTargetId ? track.sceneId === sceneTargetId : !track.sceneId)
													);
													if (existing) removeAmbience(existing.id);
													else {
														addRemoteAmbience(
															sound,
															SFX_SOURCES.find((item) => item.id === sfxSource)?.label ?? "音效",
															sceneTargetId ?? undefined,
														);
													}
												}}
												isAdded={(sound) => Boolean(ambience.find((track) =>
													track.remote?.id === sound.id
													&& (sceneTargetId ? track.sceneId === sceneTargetId : !track.sceneId)
												))}
												onSwitchSource={setSfxSource}
											/>
										)}
									</div>
										</div>
									)}
							</section>

							<section className="audiobook-section">
								<div className="audiobook-section-head">
									<button
										type="button"
										className="audiobook-section-title audiobook-collapse-toggle"
										aria-expanded={!collapsedSfxSections.tracks}
										aria-controls="audiobook-tracks-body"
										onClick={() => toggleSfxSection("tracks")}
									>
										<Icons.chevronRight
											size={16}
											className={`audiobook-collapse-arrow${collapsedSfxSections.tracks ? "" : " open"}`}
										/>
										<Icons.audioLines size={16} />
										已添加音轨
									</button>
									{sfxOverflowById.size > 0 && (
										<span className="audiobook-chip warning">
											<Icons.alertTriangle size={14} />
											{sfxOverflowById.size} 条音效超出配音
										</span>
									)}
								</div>
								{!collapsedSfxSections.tracks && (
									<div className="audiobook-collapse-body" id="audiobook-tracks-body">
								{globalAmbience.length === 0 ? (
									<p className="audiobook-section-desc">暂无整章 / 段落级音轨，可智能匹配或从素材库手动添加</p>
								) : (
									<div className="audiobook-tracks">
										{globalAmbience.map((track) => {
											const position = track.position ?? "chapter";
											const sfxOverflow = sfxOverflowById.get(track.id);
											return (
												<div
													className={`audiobook-track${sfxOverflow ? " has-sfx-overflow" : ""}`}
													key={track.id}
												>
													<div className="audiobook-track-head">
														<span
															className="audiobook-track-title"
															title="点击编辑环境音"
															onClick={() => setAmbienceEditorId(track.id)}
														>
															<strong>{track.remote?.name ?? track.presetId ?? "未匹配音效"}</strong>
															<em className={`audiobook-position-tag pos-${position}`}>
																{AMBIENCE_POSITION_LABELS[position]}
															</em>
														</span>
														<div className="audiobook-track-actions">
															<IconButton
																label={previewingPreset === `track:${track.id}` ? "停止试听" : "试听音效"}
																className="audiobook-icon-btn"
																onClick={() => void toggleTrackPreview(track)}
																disabled={!track.remote?.url}
															>
																{previewingPreset === `track:${track.id}`
																	? <Icons.pause size={14} />
																	: <Icons.play size={14} />}
															</IconButton>
															<IconButton
																label="移除音轨"
																className="audiobook-icon-btn"
																onClick={() => removeAmbience(track.id)}
															>
																<Icons.trash2 size={14} />
															</IconButton>
														</div>
													</div>
													{sfxOverflow && (
															<p className="audiobook-track-note audiobook-track-warning">
																<Icons.alertTriangle size={14} />
																<span>
																	配音约 {sfxOverflow.voiceSeconds.toFixed(1)}s 后结束，音效仍会继续播放约 {sfxOverflow.overflowSeconds.toFixed(1)}s（音效约 {sfxOverflow.sfxSeconds.toFixed(1)}s），建议裁剪素材
																</span>
															</p>
														)}
														<div className="audiobook-track-placement">
														<label className="audiobook-field">
															<span>位置</span>
															<Select
																value={position}
																onChange={(value) => updateAmbienceTrack(track.id, {
																	position: value as AmbiencePosition,
																	paragraphIndex: value === "chapter"
																		? undefined
																		: track.paragraphIndex ?? paragraphGroups[0]?.[0] ?? 0,
																})}
																options={AMBIENCE_POSITION_OPTIONS}
																className="audiobook-position-select"
															/>
														</label>
														{position !== "chapter" && (
															<label className="audiobook-field">
																<span>起始段落</span>
																<Select
																	value={String(track.paragraphIndex ?? paragraphGroups[0]?.[0] ?? 0)}
																	onChange={(value) => updateAmbienceTrack(track.id, {
																		paragraphIndex: Number(value),
																	})}
																	options={paragraphOptions}
																	className="audiobook-paragraph-select"
																/>
															</label>
														)}
														{(position === "before" || position === "after") && (
															<label className="audiobook-field">
																<span>插入(秒)</span>
																<Input
																	type="number"
																	min={1}
																	max={30}
																	step={0.5}
																	value={track.duration ?? Math.max(3, track.fadeIn + track.fadeOut)}
																	onChange={(e) => updateAmbienceTrack(track.id, {
																		duration: Math.min(30, Math.max(1, Number(e.target.value) || 1)),
																	})}
																/>
															</label>
														)}
													</div>
													<TrackTimeRangeFields
														duration={track.remote?.duration ?? 0}
														url={track.remote?.url}
														trimStart={track.trimStart}
														trimEnd={track.trimEnd}
														onChange={(start, end) => updateAmbienceTrack(track.id, {
															trimStart: start,
															trimEnd: end,
														})}
														onReset={() => updateAmbienceTrack(track.id, {
															trimStart: undefined,
															trimEnd: undefined,
														})}
														onDurationMeasured={(actual) => repairTrackDuration(track.id, actual)}
													/>
													{track.note && (
														<p className="audiobook-track-note">
															<Icons.sparkles size={12} />
															{track.note}
														</p>
													)}
													<label className="audiobook-field">
														<span>音量</span>
														<Slider
															min={0}
															max={100}
															step={1}
															value={[Math.round(track.volume * 100)]}
															onValueChange={([value]) => updateAmbienceTrack(track.id, {
																volume: value / 100,
															})}
															aria-label="音轨音量"
														/>
														<em>{Math.round(track.volume * 100)}%</em>
													</label>
													<label className="audiobook-field">
														<span>淡入(秒)</span>
														<Input
															type="number"
															min={0}
															max={30}
															step={0.5}
															value={track.fadeIn}
															onChange={(e) => updateAmbienceTrack(track.id, {
																fadeIn: Math.max(0, Number(e.target.value) || 0),
															})}
														/>
													</label>
													<label className="audiobook-field">
														<span>淡出(秒)</span>
														<Input
															type="number"
															min={0}
															max={30}
															step={0.5}
															value={track.fadeOut}
															onChange={(e) => updateAmbienceTrack(track.id, {
																fadeOut: Math.max(0, Number(e.target.value) || 0),
															})}
														/>
													</label>
												</div>
											);
										})}
									</div>
								)}
									</div>
								)}
							</section>

							<section className="audiobook-section">
								<div className="audiobook-section-head">
									<button
										type="button"
										className="audiobook-section-title audiobook-collapse-toggle"
										aria-expanded={!collapsedSfxSections.mix}
										aria-controls="audiobook-mix-body"
										onClick={() => toggleSfxSection("mix")}
									>
										<Icons.chevronRight
											size={16}
											className={`audiobook-collapse-arrow${collapsedSfxSections.mix ? "" : " open"}`}
										/>
										<Icons.sliders size={16} />
										混音参数
									</button>
								</div>
								{!collapsedSfxSections.mix && (
									<div className="audiobook-collapse-body" id="audiobook-mix-body">
								<label className="audiobook-field audiobook-gap-field">
									<span>段落间隔</span>
									<Slider
										min={0}
										max={1500}
										step={50}
										value={[gapMs]}
										onValueChange={([value]) => {
											updateProject(key, { gapMs: value });
											clearMix();
										}}
										aria-label="段落间隔"
									/>
									<em>{(gapMs / 1000).toFixed(2)}s</em>
								</label>
								<p className="audiobook-section-desc">
									章节标题所在段落朗读结束后，会额外延长 {AUDIOBOOK_TITLE_EXTRA_GAP_SECONDS.toFixed(1)}s 停顿
								</p>
									</div>
								)}
							</section>

							<section className="audiobook-section audiobook-result">
								<h3 className="audiobook-section-title">
									<Icons.headphones size={16} />
									章节成品
								</h3>
								{mixUrl && mixResult ? (
									<div className="audiobook-result-card">
										<div className="audiobook-result-meta">
											<strong>{project?.chapterTitle}</strong>
											<span>时长 {formatClock(mixResult.duration)}</span>
											<span>16-bit PCM · 24kHz · 立体声 WAV</span>
										</div>
										<AudioPlayer src={mixUrl} ariaLabel="章节成品试听" />
										<div className="audiobook-result-actions">
											<Button
												showText
												onClick={() => void handleExport()}
												icon={<Icons.download size={16} />}
											>
												导出章节音频
											</Button>
										</div>
									</div>
								) : (
									<div className="audiobook-result-empty">
										<Icons.headphones size={28} />
										<p>完成逐段生成后，合成并导出整章有声书</p>
										<Button
											showText
											onClick={() => void renderMix()}
											disabled={rendering}
											icon={<Icons.combine size={16} />}
										>
											合成章节音频
										</Button>
									</div>
								)}
								<div className="audiobook-result-card">
									<div className="audiobook-result-meta">
										<strong>后期剪辑工程</strong>
										<span>FCP 7 XML · 旁白 / 对白 / 环境音分轨，保留音量与淡入淡出</span>
										<span>ZIP 内含 XML 与全部媒体，解压后可导入 Premiere Pro、DaVinci Resolve</span>
									</div>
									<div className="audiobook-result-actions">
										<Button
											variant="secondary"
											showText
											onClick={() => void handleExportProject()}
											disabled={exportingProject || rendering}
											icon={<Icons.script size={16} />}
										>
											{exportingProject ? "正在导出工程…" : "导出 PR / 达芬奇工程"}
										</Button>
										{exportingProject && projectExportLabel && (
											<span className="audiobook-footnote">{projectExportLabel}</span>
										)}
									</div>
								</div>
							</section>

							<div className="audiobook-stage-footer">
								<Button
									variant="secondary"
									showText
									onClick={() => setStep(2)}
									icon={<Icons.chevronLeft size={16} />}
								>
									返回生成
								</Button>
								<span className="audiobook-footnote">
									中间音频已临时保存在本地，可随时返回调整
								</span>
							</div>
						</div>
					)}
				</div>
				<div className="audiobook-float-stack">
					<BackToTopButton scrollContainerRef={bodyRef} />
					{(generating || failedSegments.length > 0) && (
							<UiButton
								variant="ghost"
								className={`audiobook-float-ball ${generating ? "is-running" : "has-error"}`}
								onClick={handleFloatBallClick}
								title={
									generating
										? [
												generateLabel || "正在生成…",
												remainingSeconds != null
													? `预计剩余约 ${formatRemainingShort(remainingSeconds)}`
													: null,
												"点击定位当前段落",
											]
												.filter(Boolean)
												.join(" · ")
										: `${failedSegments.length} 段生成失败，点击依次定位`
								}
								aria-label={generating ? "配音生成进度" : `定位失败段落，共 ${failedSegments.length} 段`}
							>
								<svg className="audiobook-float-ring" viewBox="0 0 44 44" aria-hidden="true">
									<circle className="audiobook-float-ring-bg" cx="22" cy="22" r="19" />
									<circle
										className="audiobook-float-ring-value"
										cx="22"
										cy="22"
										r="19"
										strokeDasharray={`${((generating ? progressPct : 100) / 100) * 119.38} 119.38`}
									/>
								</svg>
								<span className="audiobook-float-value">
									{generating ? `${progressPct}%` : failedSegments.length}
								</span>
								<span className="audiobook-float-caption">
									{generating
										? remainingSeconds != null
											? `剩${formatRemainingShort(remainingSeconds)}`
											: "生成中"
										: "失败"}
								</span>
							</UiButton>
						)}
				</div>
				{ambienceInsertFor !== null && (
					<AudiobookAmbienceModal
						key={`insert-${ambienceInsertFor}`}
						open
						mode="insert"
						track={null}
						positionLabel={`段落 ${ambienceInsertFor + 1} · ${AMBIENCE_POSITION_LABELS.during}`}
						paragraphText={paragraphs[ambienceInsertFor]}
						previewingToken={previewingPreset}
						onClose={() => setAmbienceInsertFor(null)}
						onReplace={(sound) => insertParagraphAmbience(ambienceInsertFor, sound)}
						onPreviewSound={(sound) => void toggleSfxPreview(sound)}
					/>
				)}
				{editingSfxCandidate && sfxCandidateEditor && (
					<AudiobookAmbienceModal
						key={`sfx-${sfxCandidateEditor.segmentId}-${sfxCandidateEditor.candidateIndex}`}
						open
						mode="replace"
						track={editingSfxCandidateTrack}
						positionLabel={`段落 ${editingSfxCandidate.segment.paragraphIndex + 1} · ${AMBIENCE_POSITION_LABELS[editingSfxCandidate.candidate.position ?? "during"]}`}
						paragraphText={paragraphs[editingSfxCandidate.segment.paragraphIndex]}
						suggestionName={editingSfxCandidate.candidate.remote?.name}
						suggestionNote={
							editingSfxCandidate.candidate.remote
								? editingSfxCandidate.candidate.reason
									? `AI 匹配：${editingSfxCandidate.candidate.reason}`
									: undefined
								: `未匹配到真实音效，检索词：${editingSfxCandidate.candidate.query}`
						}
						initialQuery={editingSfxCandidate.candidate.query}
						previewingToken={previewingPreset}
						onClose={closeSfxCandidateEditor}
						onAdopt={editingSfxCandidate.candidate.remote ? adoptSfxCandidate : undefined}
						onDelete={editingSfxCandidateTrack ? deleteSfxCandidateTrack : undefined}
						onReplace={replaceSfxCandidate}
						onPreviewTrack={
							editingSfxCandidateTrack
								? () => void toggleTrackPreview(editingSfxCandidateTrack)
								: undefined
						}
						onPreviewSound={(sound) => void toggleSfxPreview(sound)}
					/>
				)}
				{editingAmbienceTrack && (
					<AudiobookAmbienceModal
						key={editingAmbienceTrack.id}
						open
						track={editingAmbienceTrack}
						positionLabel={
							editingAmbienceTrack.sceneId
								? `场景 · ${scenes.find((scene) => scene.id === editingAmbienceTrack.sceneId)?.name ?? "未命名场景"}`
								: AMBIENCE_POSITION_LABELS[editingAmbienceTrack.position ?? "chapter"]
						}
						paragraphText={
							typeof editingAmbienceTrack.paragraphIndex === "number"
								? paragraphs[editingAmbienceTrack.paragraphIndex]
								: undefined
						}
						previewingToken={previewingPreset}
						onClose={closeAmbienceEditor}
						onAdopt={adoptAmbienceTrack}
						onDelete={deleteEditingAmbience}
						onReplace={replaceAmbienceTrack}
						onPreviewTrack={() => void toggleTrackPreview(editingAmbienceTrack)}
						onPreviewSound={(sound) => void toggleSfxPreview(sound)}
					/>
				)}
				<AudiobookDraftModal
					open={draftModalOpen}
					novelId={novelId}
					lastSavedAt={lastSavedAt}
					onClose={() => setDraftModalOpen(false)}
					onLoad={handleLoadDraft}
				/>
		</Dialog>
		<Dialog
			open={aiSegmentConfirmOpen}
			onClose={() => setAiSegmentConfirmOpen(false)}
			title="AI 智能切分"
			size="sm"
			footer={
				<>
					<UiButton variant="secondary" onClick={() => setAiSegmentConfirmOpen(false)}>
						取消
					</UiButton>
					<UiButton
						variant="secondary"
						title="不切片，直接把整章发送给大模型分析并匹配音效"
						onClick={() => {
							setAiSegmentConfirmOpen(false);
							void runAiSegment(true);
						}}
					>
						整章分析
					</UiButton>
					<UiButton
						variant="primary"
						onClick={() => {
							setAiSegmentConfirmOpen(false);
							void runAiSegment(false);
						}}
					>
						开始切分
					</UiButton>
				</>
			}
		>
			<p className="ui-dialog-description">
				将使用大模型按段落内容重新切分全部对话，并标注情绪、匹配音效、识别场景。当前角色 / 情绪 / 文本 / 场景标注会被重新生成。
				<br />
				<br />
				长章节默认按段落分批切片请求；选择「整章分析」可不切片，一次性发送整章内容进行分析匹配（可能受模型上下文长度限制）。
			</p>
		</Dialog>
		{panelMinimized && minimizedAnalyzeTask && (
			<TaskFloatingWindow
				title={minimizedAnalyzeTask.title}
				icon={<Icons.sparkles size={16} />}
				status={activeAnalyzeTask === minimizedAnalyzeTask.task ? "running" : "success"}
				message={
					minimizedAnalyzeTask.task === "segment"
						? (analyzingEmotion ? emotionLabel || "AI 正在分析章节并切分…" : "AI 智能切分已完成")
						: minimizedAnalyzeTask.task === "ambience"
							? (analyzingAmbience ? ambienceLabel || "AI 正在分析环境音…" : "环境音分析已完成")
							: (analyzingCandidates ? candidateLabel || "AI 正在分析环境音位置…" : "环境音候选分析已完成")
				}
				elapsed={
					minimizedAnalyzeTask.task === "segment"
						? analyzingEmotionElapsed
						: minimizedAnalyzeTask.task === "ambience"
							? analyzingAmbienceElapsed
							: analyzingCandidatesElapsed
				}
				onRestore={handleRestorePanel}
			/>
		)}
		</>
	);
}
