// ============================================================
// 有声书章节配音编排 — 文本切分 / 角色匹配 / 环境音库 / 混音导出
// ============================================================
import type { CharacterInfo, TTSConfig } from "../types";
import { getNonEmptyParagraphs } from "./chapterSplit";
import {
	LocalSpeakerTracker,
	splitDialogueSegments,
	type EmotionCharacter,
} from "./emotionAnalysis";
import { buildVoiceDesignInstruction, externalVoiceForGender } from "./ttsVoice";
import { loadRemoteSfxSamples } from "./sfxLibrary";

/** 旁白说话人名称 */
export const NARRATOR_NAME = "旁白";

/** 混音输出采样率（24kHz 在保证听感的同时控制长章节的内存占用） */
export const AUDIOBOOK_SAMPLE_RATE = 24000;

export type AudiobookSegmentStatus = "pending" | "generating" | "done" | "error";

/** 情绪标注来源：AI 自动分析 / 用户手动修改 */
export type AudiobookEmotionSource = "ai" | "manual";

/** 段落音效建议插入位置（不含整章铺底） */
export type AudiobookSfxPosition = Exclude<AmbiencePosition, "chapter">;

/** AI 为单个段落匹配的音效候选（来自 sounddino 音效库） */
export interface AudiobookSfxCandidate {
	/** sounddino 分类 id（如 nature / human / cold-weapon），可为空表示全库检索 */
	category: string;
	/** 中文检索词，由本地在全量音效目录中匹配具体音效 */
	query: string;
	/** 匹配置信度 0 - 1 */
	confidence: number;
	/** 建议插入位置 */
	position?: AudiobookSfxPosition;
	/** 建议插入时长（秒） */
	duration?: number;
	/** 匹配依据 */
	reason?: string;
	/** 检索命中的真实音效（本地匹配后填充） */
	remote?: {
		id: string;
		name: string;
		url: string;
		duration: number;
	};
}

/** AI 在分段生成阶段给出的环境音候选区域（内嵌在对应段落下方） */
export interface AudiobookAmbienceCandidate {
	id: string;
	/** 所属段落序号（从 0 开始） */
	paragraphIndex: number;
	/** 情感标签，用于限定音效库检索范围 */
	emotion: string;
	/** 默认检索词 */
	query: string;
	/** AI 判断理由 */
	reason?: string;
	/** 用户确认添加的音效（存在时表示该候选已加入音轨） */
	remote?: {
		id: string;
		name: string;
		url: string;
		duration: number;
	};
}

export interface AudiobookSegment {
	id: string;
	/** 所属段落序号（从 0 开始） */
	paragraphIndex: number;
	/** 段落在章节中的全局顺序 */
	order: number;
	type: "narration" | "dialogue";
	text: string;
	speaker: string;
	status: AudiobookSegmentStatus;
	error?: string;
	/** 已生成音频时长（秒） */
	duration?: number;
	/** 情绪（如：平静、悲伤、愤怒） */
	emotion?: string;
	/** 语调（如：温柔、低沉、急促） */
	tone?: string;
	/** 语速建议 1-10（5 为日常语速） */
	speed?: number;
	/** 情绪来源 */
	emotionSource?: AudiobookEmotionSource;
	/** AI 情绪判断置信度 0 - 1 */
	emotionConfidence?: number;
	/** AI 匹配的段落音效候选（已按置信度降序，最多 3 项） */
	sfxCandidates?: AudiobookSfxCandidate[];
	/** 本段请求 TTS 时跳过替换的敏感词原文列表（命中规则中勾选跳过的词按原文朗读） */
	skippedWordReplacementWords?: string[];
}

/** 环境音插入位置：整章铺底 / 段落开头前 / 段落朗读中 / 段落末尾后 */
export type AmbiencePosition = "chapter" | "before" | "during" | "after";

/** 环境音位置的中文说明 */
export const AMBIENCE_POSITION_LABELS: Record<AmbiencePosition, string> = {
	chapter: "整章铺底",
	before: "段落开头",
	during: "段落中",
	after: "段落末尾",
};

/** 环境音插入位置下拉选项 */
export const AMBIENCE_POSITION_OPTIONS: { value: AmbiencePosition; label: string }[] = (
	["chapter", "before", "during", "after"] as AmbiencePosition[]
).map((position) => ({ value: position, label: AMBIENCE_POSITION_LABELS[position] }));

/** 语速档位 1-10（与配音请求中的 speed 字段一致） */
export const SPEED_OPTIONS = [
	{ value: "1", label: "1 极慢" },
	{ value: "2", label: "2 很慢" },
	{ value: "3", label: "3 舒缓" },
	{ value: "4", label: "4 偏慢" },
	{ value: "5", label: "5 自然" },
	{ value: "6", label: "6 偏快" },
	{ value: "7", label: "7 急促" },
	{ value: "8", label: "8 很快" },
	{ value: "9", label: "9 极快" },
	{ value: "10", label: "10 最快" },
];

export interface AmbienceTrack {
	id: string;
	/** 旧版精选场景 id（已废弃，仅为兼容旧草稿保留；新轨道一律使用 remote） */
	presetId?: string;
	/** 音量 0 - 1 */
	volume: number;
	/** 淡入秒数 */
	fadeIn: number;
	/** 淡出秒数 */
	fadeOut: number;
	/** 来自 sounddino 音效库的真实音效（存在时优先于内置合成音） */
	remote?: {
		id: string;
		name: string;
		url: string;
		duration: number;
	};
	/** 插入位置（缺省视为整章铺底，兼容旧数据） */
	position?: AmbiencePosition;
	/** 锚定段落序号（before / during / after 时有效） */
	paragraphIndex?: number;
	/** 覆盖段落数（默认 1） */
	paragraphSpan?: number;
	/** before / after 独立插入时长（秒），默认取淡入淡出之和 */
	duration?: number;
	/** AI 判断理由 / 提示 */
	note?: string;
	/** 建议来源 */
	source?: "ai" | "manual";
	/** 所属场景 id：存在时作用于该场景覆盖的全部段落（范围由段落场景映射推导） */
	sceneId?: string;
	/** 音效素材裁剪起点（秒，相对素材本身）；缺省从素材开头播放 */
	trimStart?: number;
	/** 音效素材裁剪终点（秒，相对素材本身）；缺省播放到素材结尾 */
	trimEnd?: number;
}

/** 清理裁剪起止值：明显超出素材实际时长的历史/异常数据视为未设置（回退为整段素材） */
export function sanitizeTrackTrim(
	duration: number,
	trimStart?: number,
	trimEnd?: number,
): { trimStart: number | undefined; trimEnd: number | undefined } {
	const total = Math.max(0, Number.isFinite(duration) ? duration : 0);
	const hasStart = typeof trimStart === "number" && Number.isFinite(trimStart);
	const hasEnd = typeof trimEnd === "number" && Number.isFinite(trimEnd);
	const outOfRange =
		total > 0
		&& ((hasStart && (trimStart as number) > total + 0.5) || (hasEnd && (trimEnd as number) > total + 0.5));
	if (outOfRange) return { trimStart: undefined, trimEnd: undefined };
	return {
		trimStart: hasStart ? (trimStart as number) : undefined,
		trimEnd: hasEnd ? (trimEnd as number) : undefined,
	};
}

/** 计算音效素材裁剪区间（秒）：裁剪到素材总时长内并保证最小区间 */
export function resolveTrackTrimRange(
	duration: number,
	trimStart?: number,
	trimEnd?: number,
): { start: number; end: number } {
	const total = Math.max(0, Number.isFinite(duration) ? duration : 0);
	if (total <= 0) return { start: 0, end: 0 };
	const sanitized = sanitizeTrackTrim(total, trimStart, trimEnd);
	const minSpan = Math.min(0.2, total);
	const rawStart = sanitized.trimStart ?? 0;
	const rawEnd = sanitized.trimEnd ?? total;
	const start = Math.min(Math.max(0, rawStart), Math.max(0, total - minSpan));
	const end = Math.min(Math.max(start + minSpan, rawEnd), total);
	return { start, end };
}

/** 场景：把若干段落归入同一叙事场景，统一配置背景音 */
export interface AudiobookScene {
	id: string;
	/** 场景名称，如「咖啡厅」 */
	name: string;
	/** 场景备注，如「午后，人声低语」 */
	note?: string;
}

/** 段落 -> 场景 id 映射（键为段落下标，JSON 中为字符串） */
export type AudiobookParagraphScenes = Record<number, string>;

export interface AudiobookProject {
	novelId: string;
	chapterIndex: number;
	chapterTitle: string;
	segments: AudiobookSegment[];
	ambience: AmbienceTrack[];
	/** AI 分析出的环境音候选区域（段落下方内嵌展示，确认后才加入音轨） */
	ambienceCandidates?: AudiobookAmbienceCandidate[];
	/** 场景列表（二级状态：章节 → 场景 → 段落） */
	scenes?: AudiobookScene[];
	/** 段落所属场景，未标注的段落不参与场景背景音 */
	paragraphScenes?: AudiobookParagraphScenes;
	/** 段落之间的静音间隔（毫秒） */
	gapMs: number;
	/** 用户是否已确认角色与文本方案 */
	confirmed: boolean;
	/** 旁白指定角色名：设置后旁白片段使用该角色的音色 / 音色描述生成 */
	narratorCharacter?: string;
	updatedAt: number;
}

/** 从小说角色中识别旁白角色：角色类型为旁白，或别名 / 称呼含“旁白” */
export function findNarratorCharacter(characters: CharacterInfo[] | undefined): CharacterInfo | undefined {
	if (!characters) return undefined;
	return characters.find((c) =>
		c.role === "narrator" ||
		c.aliases?.some((a) => a.includes("旁白")) ||
		c.relationTerms?.some((r) => r.includes("旁白")),
	);
}

/** 项目存储键 */
export function audiobookProjectKey(novelId: string, chapterIndex: number): string {
	return `${novelId}:${chapterIndex}`;
}

/** 中间音频存储键 */
export function audiobookAudioKey(projectKey: string, segmentId: string): string {
	return `${projectKey}:${segmentId}`;
}

/**
 * 某场景覆盖的连续段落区间。
 * 同一场景的段落不连续时拆成多段，避免背景音跨过中间的其他场景。
 */
export function sceneParagraphRanges(
	sceneId: string,
	paragraphScenes: AudiobookParagraphScenes = {},
): Array<{ start: number; end: number }> {
	const indexes = Object.entries(paragraphScenes)
		.filter(([, id]) => id === sceneId)
		.map(([index]) => Number(index))
		.filter((index) => Number.isFinite(index))
		.sort((a, b) => a - b);
	const ranges: Array<{ start: number; end: number }> = [];
	for (const index of indexes) {
		const last = ranges[ranges.length - 1];
		if (last && index === last.end + 1) last.end = index;
		else ranges.push({ start: index, end: index });
	}
	return ranges;
}

/**
 * 把场景音轨展开为按段落定位的普通音轨，供时间轴混音使用。
 * 非场景音轨原样保留；场景不存在或无对应段落时自动忽略。
 */
export function resolveSceneTracks(
	tracks: AmbienceTrack[],
	paragraphScenes: AudiobookParagraphScenes = {},
): AmbienceTrack[] {
	const rangesCache = new Map<string, Array<{ start: number; end: number }>>();
	const result: AmbienceTrack[] = [];
	for (const track of tracks) {
		if (!track.sceneId) {
			result.push(track);
			continue;
		}
		let ranges = rangesCache.get(track.sceneId);
		if (!ranges) {
			ranges = sceneParagraphRanges(track.sceneId, paragraphScenes);
			rangesCache.set(track.sceneId, ranges);
		}
		ranges.forEach((range, index) => {
			result.push({
				...track,
				id: index === 0 ? track.id : `${track.id}:${index}`,
				position: "during",
				paragraphIndex: range.start,
				paragraphSpan: range.end - range.start + 1,
			});
		});
	}
	return result;
}

/** AI 场景匹配结果 */
export interface SceneAssignmentResult {
	/** 合并后的完整场景列表（保留已有场景） */
	scenes: AudiobookScene[];
	/** 段落 -> 场景 id 映射 */
	paragraphScenes: AudiobookParagraphScenes;
	/** 本次新建的场景数量 */
	created: number;
}

/**
 * 根据 AI 识别出的段落场景名生成场景列表与段落映射。
 * - 同名场景复用已有场景 id（含本次新建的），保证场景背景音不断链
 * - 未识别（空字符串）的段落不分配场景
 * - 全部段落都没有场景名时返回 null，调用方应保留原场景数据
 */
export function buildSceneAssignments(
	paragraphs: Array<{ index: number; scene?: string; sceneNote?: string }>,
	existingScenes: AudiobookScene[] = [],
	makeId: () => string,
): SceneAssignmentResult | null {
	const recognized = paragraphs
		.filter((item) => Number.isFinite(item.index) && (item.scene ?? "").trim() !== "")
		.sort((a, b) => a.index - b.index);
	if (recognized.length === 0) return null;

	const scenes = [...existingScenes];
	const nameToId = new Map<string, string>(
		existingScenes.map((scene) => [scene.name.trim(), scene.id]),
	);
	const paragraphScenes: AudiobookParagraphScenes = {};
	let created = 0;

	for (const item of recognized) {
		const name = (item.scene ?? "").trim();
		let sceneId = nameToId.get(name);
		if (!sceneId) {
			sceneId = makeId();
			nameToId.set(name, sceneId);
			const note = (item.sceneNote ?? "").trim();
			scenes.push({ id: sceneId, name, ...(note ? { note } : {}) });
			created += 1;
		}
		paragraphScenes[item.index] = sceneId;
	}

	return { scenes, paragraphScenes, created };
}

/** 判断错误是否为主动取消 */
export function isAbortError(error: unknown): boolean {
	return error instanceof DOMException
		? error.name === "AbortError"
		: error instanceof Error && error.name === "AbortError";
}

/**
 * 按段落提取章节文本并自动匹配配音角色。
 * 复用 emotionAnalysis 中的对白切分与角色追踪逻辑，保证与朗读功能一致。
 */
export function buildAudiobookSegments(
	chapterContent: string,
	characters: CharacterInfo[],
): AudiobookSegment[] {
	const paragraphs = getNonEmptyParagraphs(chapterContent);
	const emotionCharacters: EmotionCharacter[] = characters.map((c) => ({
		name: c.name,
		aliases: c.aliases,
		role: c.role,
	}));
	const tracker = new LocalSpeakerTracker();
	const segments: AudiobookSegment[] = [];
	let order = 0;

	paragraphs.forEach((paragraph, paragraphIndex) => {
		const parts = splitDialogueSegments(paragraph, emotionCharacters, tracker);
		parts.forEach((part, partIndex) => {
			// 纯标点片段（如省略号、破折号）跳过，避免被列为配音片段
			if (!hasSpeakableContent(part.text)) return;
			const speaker = canonicalSpeaker(part.speaker, characters);
			segments.push({
				id: `${paragraphIndex}-${partIndex}`,
				paragraphIndex,
				order,
				type: part.type,
				text: part.text,
				speaker,
				status: "pending",
			});
			order += 1;
		});
	});

	return segments;
}

/** AI 分段请求的单批字符上限（超出后拆成多批，避免长章节被模型截断） */
export const AUDIOBOOK_AI_BATCH_MAX_CHARS = 1600;

/** AI 分段请求的单批段落数上限 */
export const AUDIOBOOK_AI_BATCH_MAX_PARAGRAPHS = 8;

/**
 * 把章节段落按字数与段数切分为多批 AI 请求范围（左闭右开）。
 * 单段超过字符上限时独立成批，保证段落原文不被拆开。
 */
export function chunkParagraphsForAI(
	paragraphs: string[],
	maxChars: number = AUDIOBOOK_AI_BATCH_MAX_CHARS,
	maxParagraphs: number = AUDIOBOOK_AI_BATCH_MAX_PARAGRAPHS,
): Array<{ start: number; end: number }> {
	const ranges: Array<{ start: number; end: number }> = [];
	let start = 0;
	let chars = 0;
	for (let i = 0; i < paragraphs.length; i += 1) {
		const length = paragraphs[i].replace(/\s/g, "").length;
		const count = i - start;
		if (count > 0 && (chars + length > maxChars || count >= maxParagraphs)) {
			ranges.push({ start, end: i });
			start = i;
			chars = 0;
		}
		chars += length;
	}
	if (start < paragraphs.length) ranges.push({ start, end: paragraphs.length });
	return ranges;
}

/**
 * 把分批请求的段落分析结果索引换算为章节内的绝对段落下标。
 * 模型可能返回相对编号或绝对编号，两种都能对齐；无法归属的结果丢弃，
 * 由 buildSegmentsFromAnalysis 回退到本地切分。
 */
export function shiftAnalysisIndexes<T>(
	results: Map<number, T>,
	startIndex: number,
	count: number,
): Map<number, T> {
	const shifted = new Map<number, T>();
	for (const [index, value] of results) {
		if (index >= startIndex && index < startIndex + count) {
			shifted.set(index, value);
		} else if (index >= 0 && index < count) {
			shifted.set(startIndex + index, value);
		}
	}
	return shifted;
}

/** 归一化文本用于保真比对：去情绪标签、标点与空白 */
function normalizeCoverageText(text: string): string {
	return stripEmotionTags(text).replace(/[^\p{L}\p{N}]/gu, "");
}

/** 分段文本保真下限（低于该比例视为 AI 丢句） */
export const AUDIOBOOK_TEXT_COVERAGE_MIN = 0.9;

/** 分段文本保真上限（高于该比例视为 AI 重复输出） */
export const AUDIOBOOK_TEXT_COVERAGE_MAX = 1.15;

/**
 * 计算 AI 分段结果相对段落原文的字符覆盖率。
 * 仅比较字母与数字，忽略标点、空白与情绪标签，避免引号 / 破折号差异误判。
 */
export function paragraphTextCoverage(original: string, parts: string[]): number {
	const target = normalizeCoverageText(original);
	if (!target) return 1;
	const produced = parts.map(normalizeCoverageText).join("");
	return produced.length / target.length;
}

/** 相邻片段合并的字符上限 */
export const AUDIOBOOK_SEGMENT_MERGE_MAX_CHARS = 500;

/** 合并音效候选：按「分类:检索词」去重、置信度降序、保留上限条数 */
function mergeSfxCandidates(
	a: AudiobookSfxCandidate[] = [],
	b: AudiobookSfxCandidate[] = [],
): AudiobookSfxCandidate[] {
	const byKey = new Map<string, AudiobookSfxCandidate>();
	for (const candidate of [...a, ...b]) {
		const key = `${candidate.category}:${candidate.query}`;
		const existing = byKey.get(key);
		if (!existing || existing.confidence < candidate.confidence) byKey.set(key, candidate);
	}
	return [...byKey.values()]
		.sort((x, y) => y.confidence - x.confidence)
		.slice(0, AUDIOBOOK_SFX_MAX_CANDIDATES);
}

/**
 * 合并同一段落内相邻的同角色、同标注片段。
 * 短句连续出现时合并成一次 TTS 请求，减少请求数量并让语流更自然；
 * 不跨段落合并，避免破坏环境音 / 场景的段落锚定。
 */
export function mergeAdjacentSegments(
	segments: AudiobookSegment[],
	maxChars: number = AUDIOBOOK_SEGMENT_MERGE_MAX_CHARS,
): AudiobookSegment[] {
	const merged: AudiobookSegment[] = [];
	for (const segment of segments) {
		const last = merged[merged.length - 1];
		if (
			last
			&& last.paragraphIndex === segment.paragraphIndex
			&& last.speaker === segment.speaker
			&& last.type === segment.type
			&& last.emotion === segment.emotion
			&& last.tone === segment.tone
			&& last.speed === segment.speed
			&& last.text.length + segment.text.length <= maxChars
		) {
			last.text = `${last.text}${segment.text}`;
			const sfx = mergeSfxCandidates(last.sfxCandidates, segment.sfxCandidates);
			if (sfx.length > 0) last.sfxCandidates = sfx;
			continue;
		}
		merged.push({ ...segment });
	}
	return merged;
}

/** 把别名 / 关系代称归一为角色本名 */
export function canonicalSpeaker(speaker: string, characters: CharacterInfo[]): string {
	if (!speaker || speaker === NARRATOR_NAME) return NARRATOR_NAME;
	const target = speaker.trim().toLowerCase();
	const matched = characters.find((c) => {
		if (c.name.toLowerCase() === target) return true;
		if (c.aliases?.some((a) => a.toLowerCase() === target)) return true;
		if (c.relationTerms?.some((r) => r.toLowerCase() === target)) return true;
		return false;
	});
	return matched?.name ?? speaker;
}

/** 为说话人匹配角色 */
export function findSpeakerCharacter(
	speaker: string,
	characters: CharacterInfo[],
): CharacterInfo | undefined {
	if (!speaker || speaker === NARRATOR_NAME) return undefined;
	const canonical = canonicalSpeaker(speaker, characters);
	return characters.find((c) => c.name === canonical);
}

export interface SegmentVoicePlan {
	config: TTSConfig;
	voice: string;
	voiceDesignPrompt?: string;
	dialect?: string;
	character?: CharacterInfo;
	/** 展示用音色说明 */
	voiceLabel: string;
}

/** 解析某一段落使用的音色配置（角色音色优先，其次按性别推荐） */
export function resolveSegmentVoice(
	speaker: string,
	characters: CharacterInfo[],
	config: TTSConfig,
	/** 旁白指定角色：仅对旁白片段生效 */
	narratorCharacter?: string,
): SegmentVoicePlan {
	const voiceSpeaker = !speaker || speaker === NARRATOR_NAME
		? (narratorCharacter?.trim() || NARRATOR_NAME)
		: speaker;
	const character = findSpeakerCharacter(voiceSpeaker, characters);
	let voice: string;
	if (config.provider === "external") {
		voice = externalVoiceForGender(config, character?.gender);
	} else {
		const custom = character?.voice?.trim()
			|| (character ? config.characterVoices?.[character.name] : undefined);
		if (custom) {
			voice = custom;
		} else if (character?.gender === "male") {
			voice = "苏打";
		} else if (character?.gender === "female") {
			voice = "冰糖";
		} else {
			voice = config.voice;
		}
	}

	const refPath = character?.localVoiceRefPath?.trim();
	const voiceConfig = refPath ? { ...config, localSpeakerRefPath: refPath } : config;

	return {
		config: voiceConfig,
		voice,
		voiceDesignPrompt: character ? buildVoiceDesignInstruction(character) : undefined,
		dialect: character?.dialect,
		character,
		voiceLabel: character ? `${character.name} · ${voice}` : `默认 · ${voice}`,
	};
}

/** 给文本加上 (情绪,语调) 前缀；已有标签或未标注情绪时保持原样 */
export function applyEmotionTag(text: string, emotion?: string, tone?: string): string {
	if (!emotion) return text;
	if (/^\([^)]*\)/.test(text)) return text;
	return tone ? `(${emotion},${tone})${text}` : `(${emotion})${text}`;
}

/** 合并方言标签（与情感朗读保持一致） */
export function applyDialectLabel(text: string, dialect?: string): string {
	if (!dialect) return text;
	if (text.startsWith(`(${dialect},`) || text.startsWith(`(${dialect})`)) return text;
	const match = text.match(/^\(([^)]+)\)/);
	if (match) {
		return `(${dialect},${match[1]})${text.slice(match[0].length)}`;
	}
	return `(${dialect})${text}`;
}

/** AI 情绪分析返回的单段结果 */
export interface EmotionAnalysisSegment {
	type?: "narration" | "dialogue";
	speaker?: string;
	emotion?: string;
	/** 情绪判断置信度 0 - 1 */
	emotionConfidence?: number;
	tone?: string;
	speed?: number;
	/** 音效候选（原始结构，解析时统一归一化） */
	sfx?: unknown;
	text: string;
}

/** 去除文本开头的 (情绪,语调) / (方言,情绪,语调) 标签 */
function stripEmotionTags(text: string): string {
	let value = text.trim();
	while (true) {
		const match = value.match(/^\([^)]*\)\s*/);
		if (!match) break;
		value = value.slice(match[0].length);
	}
	return value;
}

/** 归一化文本用于匹配（去标签、去空白与常见标点） */
function normalizeForMatch(text: string): string {
	return stripEmotionTags(text).replace(/[\s“”"'‘’「」『』，。！？、；：…—,.!?;:]/g, "");
}

/**
 * 判断文本是否包含可朗读内容。
 * 纯标点（省略号「……」、破折号「——」等）或纯空白不应送去配音，
 * 避免部分语音模型对符号产生幻觉朗读。
 */
export function hasSpeakableContent(text: string): boolean {
	return /[\p{L}\p{N}]/u.test(stripEmotionTags(text));
}

/**
 * 把 AI 情绪分析结果回填到配音片段。
 * 优先按段落内文本匹配（AI 与本地切分可能不一致），匹配失败时按顺序回退。
 */
export function applyEmotionAnalysis(
	segments: AudiobookSegment[],
	results: Map<number, { segments: EmotionAnalysisSegment[] }>,
): { segments: AudiobookSegment[]; changedIds: string[] } {
	const changedIds: string[] = [];
	const next = segments.map((segment) => {
		const paragraphResult = results.get(segment.paragraphIndex);
		if (!paragraphResult || paragraphResult.segments.length === 0) return segment;

		const candidates = paragraphResult.segments.filter((item) => item.emotion);
		if (candidates.length === 0) return segment;
		const normalizedOwn = normalizeForMatch(segment.text);
		const matched = candidates.find((item) => {
			const normalizedAi = normalizeForMatch(item.text);
			return normalizedAi.length > 0
				&& (normalizedAi.includes(normalizedOwn) || normalizedOwn.includes(normalizedAi));
		}) ?? paragraphResult.segments.find(
			(item) => item.emotion && normalizeForMatch(item.text) === normalizedOwn,
		);

		const picked = matched ?? (() => {
			const siblings = segments.filter((s) => s.paragraphIndex === segment.paragraphIndex);
			const index = siblings.findIndex((s) => s.id === segment.id);
			return paragraphResult.segments[index];
		})();
		if (!picked?.emotion) return segment;

		const speed = typeof picked.speed === "number" && Number.isFinite(picked.speed)
			? Math.max(1, Math.min(10, Math.round(picked.speed)))
			: segment.speed;
		const tone = picked.tone || segment.tone;
		const emotionConfidence = normalizeConfidence(picked.emotionConfidence);
		const sfxCandidates = normalizeSfxCandidates(picked.sfx);
		const sameSfx = JSON.stringify(segment.sfxCandidates ?? []) === JSON.stringify(sfxCandidates);
		if (
			segment.emotion === picked.emotion
			&& segment.tone === tone
			&& segment.speed === speed
			&& segment.emotionSource === "ai"
			&& (emotionConfidence === undefined || segment.emotionConfidence === emotionConfidence)
			&& sameSfx
		) {
			return segment;
		}
		changedIds.push(segment.id);
		return {
			...segment,
			emotion: picked.emotion,
			tone,
			speed,
			emotionSource: "ai" as const,
			...(emotionConfidence !== undefined ? { emotionConfidence } : {}),
			...(sfxCandidates.length > 0 ? { sfxCandidates } : {}),
		};
	});
	return { segments: next, changedIds };
}

/** AI 分段结果重建配音片段的详细结果 */
export interface AudiobookSegmentsRebuild {
	segments: AudiobookSegment[];
	/** 文本保真校验未通过、回退本地切分的段落数 */
	restoredParagraphs: number;
}

/**
 * 用大模型的段落分析结果重建配音片段：
 * 一段话中的多人对话会被拆成多个角色片段，并同步带入情绪 / 语调 / 语速。
 * 没有 AI 结果的段落回退到本地切分结果；AI 明显丢句或重复输出（文本保真校验
 * 不通过）的段落同样回退，避免整段文本被静默吞掉。
 */
export function buildSegmentsFromAnalysisDetailed(
	results: Map<number, { segments: EmotionAnalysisSegment[] }>,
	fallback: AudiobookSegment[],
	characters: CharacterInfo[],
): AudiobookSegmentsRebuild {
	const fallbackByParagraph = new Map<number, AudiobookSegment[]>();
	for (const segment of fallback) {
		const list = fallbackByParagraph.get(segment.paragraphIndex) ?? [];
		list.push(segment);
		fallbackByParagraph.set(segment.paragraphIndex, list);
	}

	const paragraphIndexes = [...fallbackByParagraph.keys()].sort((a, b) => a - b);
	const rebuilt: AudiobookSegment[] = [];
	let restoredParagraphs = 0;
	for (const paragraphIndex of paragraphIndexes) {
		const fallbackSegments = fallbackByParagraph.get(paragraphIndex) ?? [];
		const aiSegments = results.get(paragraphIndex)?.segments ?? [];
		const parts = aiSegments
			.map((item) => ({
				...item,
				text: stripEmotionTags(item.text).trim(),
			}))
			.filter((item) => item.text.length > 0 && hasSpeakableContent(item.text));

		if (parts.length === 0) {
			rebuilt.push(...fallbackSegments);
			continue;
		}

		// 文本保真校验：AI 丢句或重复时保留本地切分，避免内容缺失
		const reference = fallbackSegments.map((segment) => segment.text).join("");
		const coverage = paragraphTextCoverage(reference, parts.map((part) => part.text));
		if (coverage < AUDIOBOOK_TEXT_COVERAGE_MIN || coverage > AUDIOBOOK_TEXT_COVERAGE_MAX) {
			restoredParagraphs += 1;
			rebuilt.push(...fallbackSegments);
			continue;
		}

		parts.forEach((part, partIndex) => {
			const speaker = normalizeAiSpeaker(part.speaker, characters);
			const emotionConfidence = normalizeConfidence(part.emotionConfidence);
			const sfxCandidates = normalizeSfxCandidates(part.sfx);
			rebuilt.push({
				id: `${paragraphIndex}-ai-${partIndex}`,
				paragraphIndex,
				order: 0,
				type: part.type === "dialogue" || (!part.type && speaker !== NARRATOR_NAME)
					? "dialogue"
					: "narration",
				text: part.text,
				speaker,
				status: "pending",
				emotion: part.emotion || undefined,
				tone: part.tone || undefined,
				speed: typeof part.speed === "number" && Number.isFinite(part.speed)
					? Math.max(1, Math.min(10, Math.round(part.speed)))
					: undefined,
				emotionSource: "ai",
				...(emotionConfidence !== undefined ? { emotionConfidence } : {}),
				...(sfxCandidates.length > 0 ? { sfxCandidates } : {}),
			});
		});
	}
	const merged = mergeAdjacentSegments(rebuilt);
	merged.forEach((segment, index) => {
		segment.order = index;
	});
	return { segments: merged, restoredParagraphs };
}

/** 用大模型的段落分析结果重建配音片段（仅返回片段列表） */
export function buildSegmentsFromAnalysis(
	results: Map<number, { segments: EmotionAnalysisSegment[] }>,
	fallback: AudiobookSegment[],
	characters: CharacterInfo[],
): AudiobookSegment[] {
	return buildSegmentsFromAnalysisDetailed(results, fallback, characters).segments;
}

/** 归一化 AI 返回的说话人名称（旁白 / 角色名 / 别称） */
function normalizeAiSpeaker(speaker: string | undefined, characters: CharacterInfo[]): string {
	const raw = (speaker ?? "").trim();
	if (!raw) return NARRATOR_NAME;
	if (raw === NARRATOR_NAME || raw.toLowerCase() === "narrator") return NARRATOR_NAME;
	return canonicalSpeaker(raw, characters);
}

/** 把 AI 返回的置信度归一化到 0 - 1，支持百分制 */
function normalizeConfidence(value: unknown): number | undefined {
	const raw = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(raw)) return undefined;
	const normalized = raw > 1 ? raw / 100 : raw;
	return Math.max(0, Math.min(1, Math.round(normalized * 100) / 100));
}

/** 每段最多保留的音效候选数量 */
export const AUDIOBOOK_SFX_MAX_CANDIDATES = 3;

/**
 * 归一化 AI 返回的段落音效候选：
 * 要求给出中文检索词，去重、按置信度降序并限制数量。
 * 具体音效由面板通过 searchSfx 在 sounddino 全量目录中检索填充。
 */
export function normalizeSfxCandidates(raw: unknown): AudiobookSfxCandidate[] {
	if (!Array.isArray(raw)) return [];
	const bestByQuery = new Map<string, AudiobookSfxCandidate>();

	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const record = item as Record<string, unknown>;
		const query = typeof record.query === "string" ? record.query.trim() : "";
		if (!query) continue;
		const category = typeof record.category === "string" ? record.category.trim() : "";

		const confidence = normalizeConfidence(record.confidence);
		if (confidence === undefined) continue;

		const position = record.position === "before" || record.position === "during" || record.position === "after"
			? record.position
			: "during";
		const durationRaw = typeof record.duration === "number" ? record.duration : Number(record.duration);
		const duration = Number.isFinite(durationRaw)
			? Math.max(1, Math.min(30, Math.round(durationRaw)))
			: undefined;
		const reason = typeof record.reason === "string" && record.reason.trim()
			? record.reason.trim().slice(0, 60)
			: undefined;

		const candidate: AudiobookSfxCandidate = {
			category,
			query,
			confidence,
			position,
			duration,
			reason,
		};
		const key = `${category}:${query}`;
		const existing = bestByQuery.get(key);
		if (!existing || existing.confidence < confidence) {
			bestByQuery.set(key, candidate);
		}
	}

	return [...bestByQuery.values()]
		.sort((a, b) => b.confidence - a.confidence)
		.slice(0, AUDIOBOOK_SFX_MAX_CANDIDATES);
}


/** 按字符数估算朗读时长（秒） */
export function estimateSpeechSeconds(text: string): number {
	return Math.max(1.2, text.replace(/\s/g, "").length / 4.6);
}

/** 实际时长低于预估时长的该比例视为异常偏短（疑似截断） */
export const AUDIOBOOK_DURATION_SHORT_RATIO = 0.6;
/** 实际时长高于预估时长的该比例视为异常偏长（疑似重复/多读） */
export const AUDIOBOOK_DURATION_LONG_RATIO = 1.8;
/** 判定异常时至少需要偏离的绝对秒数，避免极短片段因取整误差误报 */
export const AUDIOBOOK_DURATION_MIN_DELTA_SECONDS = 1.0;

export type AudiobookDurationAnomaly = "short" | "long";

export interface AudiobookDurationAssessment {
	/** 按文本字数估算的时长（秒） */
	expectedSeconds: number;
	/** 实际音频时长（秒）；未生成时为 undefined */
	actualSeconds?: number;
	/** 实际时长 / 预计时长 */
	ratio?: number;
	/** 异常类型：short 偏短、long 偏长 */
	anomaly: AudiobookDurationAnomaly | null;
}

/** 评估单段音频时长：按文本字数预估，并与实际生成时长对比标注异常 */
export function assessAudiobookSegmentDuration(
	segment: Pick<AudiobookSegment, "text" | "duration">,
): AudiobookDurationAssessment {
	const expectedSeconds = estimateSpeechSeconds(segment.text);
	const actualSeconds =
		typeof segment.duration === "number" && Number.isFinite(segment.duration)
			? Math.max(0, segment.duration)
			: undefined;
	if (actualSeconds === undefined) {
		return { expectedSeconds, anomaly: null };
	}
	const ratio = expectedSeconds > 0 ? actualSeconds / expectedSeconds : 1;
	let anomaly: AudiobookDurationAnomaly | null = null;
	if (actualSeconds <= 0.05) {
		anomaly = "short";
	} else if (Math.abs(actualSeconds - expectedSeconds) >= AUDIOBOOK_DURATION_MIN_DELTA_SECONDS) {
		if (ratio < AUDIOBOOK_DURATION_SHORT_RATIO) anomaly = "short";
		else if (ratio > AUDIOBOOK_DURATION_LONG_RATIO) anomaly = "long";
	}
	return { expectedSeconds, actualSeconds, ratio, anomaly };
}

/** 章节标题段落朗读结束后额外增加的停顿（秒） */
export const AUDIOBOOK_TITLE_EXTRA_GAP_SECONDS = 0.9;

const CHAPTER_TITLE_LINE_PATTERN = /^(?:第\s*[0-9零〇一二三四五六七八九十百千万两]+\s*[章节回卷部篇]|(?:chapter|part)\s+\d+|序章|序言|前言|引子|楔子|尾声|后记|番外)/i;

function normalizeChapterTitleText(text: string): string {
	return text
		.replace(/[\s\u3000\u00a0]+/g, "")
		.replace(/^[【[(（〈《]+|[】\])）〉》]+$/g, "")
		.toLowerCase();
}

/** 定位章节标题所在段落序号（优先精确匹配标题，其次识别首段标题行） */
export function findChapterTitleParagraphIndex(
	paragraphs: string[],
	chapterTitle?: string,
): number | undefined {
	if (paragraphs.length === 0) return undefined;
	const normalizedTitle = normalizeChapterTitleText(chapterTitle ?? "");
	if (normalizedTitle) {
		const exact = paragraphs.findIndex((p) => normalizeChapterTitleText(p) === normalizedTitle);
		if (exact >= 0) return exact;
	}
	const first = normalizeChapterTitleText(paragraphs[0]);
	if (first.length > 0 && first.length <= 60 && CHAPTER_TITLE_LINE_PATTERN.test(first)) return 0;
	return undefined;
}

/** 判断某段之后是否为章节标题段落的结尾（需要更长停顿） */
function isTitleParagraphEnd(
	paragraphIndexes: number[],
	index: number,
	titleParagraphIndex: number | undefined,
): boolean {
	if (titleParagraphIndex === undefined) return false;
	const current = paragraphIndexes[index] ?? index;
	const next = paragraphIndexes[index + 1] ?? index + 1;
	return current === titleParagraphIndex && next !== titleParagraphIndex;
}

/** 章节总时长估算（含段落间隔，标题段落结束后额外加长停顿） */
export function estimateChapterSeconds(
	segments: AudiobookSegment[],
	gapMs: number,
	options: { titleParagraphIndex?: number } = {},
): number {
	const speech = segments.reduce((sum, s) => sum + (s.duration ?? estimateSpeechSeconds(s.text)), 0);
	const gaps = Math.max(0, segments.length - 1) * (gapMs / 1000);
	const paragraphIndexes = segments.map((segment) => segment.paragraphIndex);
	let titleExtra = 0;
	for (let i = 0; i < segments.length - 1; i += 1) {
		if (isTitleParagraphEnd(paragraphIndexes, i, options.titleParagraphIndex)) {
			titleExtra = AUDIOBOOK_TITLE_EXTRA_GAP_SECONDS;
			break;
		}
	}
	return speech + gaps + titleExtra;
}

/** 秒数格式化为 mm:ss */
export function formatClock(seconds: number): string {
	const total = Math.max(0, Math.round(seconds));
	const m = Math.floor(total / 60);
	const s = total % 60;
	return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** 获取音频时长（通过 Audio 元素读取元数据） */
export function getAudioDuration(arrayBuffer: ArrayBuffer): Promise<number> {
	return new Promise((resolve) => {
		if (typeof Audio === "undefined") {
			resolve(0);
			return;
		}
		const blob = new Blob([arrayBuffer]);
		const url = URL.createObjectURL(blob);
		const audio = new Audio();
		let settled = false;
		const finish = (value: number) => {
			if (settled) return;
			settled = true;
			URL.revokeObjectURL(url);
			resolve(value);
		};
		audio.preload = "metadata";
		audio.onloadedmetadata = () => {
			finish(Number.isFinite(audio.duration) ? audio.duration : 0);
		};
		audio.onerror = () => finish(0);
		audio.src = url;
	});
}

// ── 混音与 WAV 导出 ──

export interface AudiobookMixOptions {
	/** 按顺序排列的各段音频数据 */
	segmentBuffers: ArrayBuffer[];
	/** 与 segmentBuffers 一一对应的段落序号，用于定位环境音插入点 */
	segmentParagraphs?: number[];
	/** 与 segmentBuffers 一一对应的说话人，用于区分同角色 / 换角色停顿 */
	segmentSpeakers?: string[];
	/** 章节标题所在段落序号，朗读结束后使用更长停顿 */
	titleParagraphIndex?: number;
	gapMs: number;
	ambience: AmbienceTrack[];
	onProgress?: (ratio: number, label: string) => void;
}

/** 同一角色连续朗读时的停顿比例（相对换角色停顿，避免语流被割裂） */
export const AUDIOBOOK_SAME_SPEAKER_GAP_RATIO = 0.5;

/** 段落中音效超出配音时长的判定容差（秒） */
export const AUDIOBOOK_SFX_OVERFLOW_TOLERANCE_SECONDS = 0.3;

export interface ParagraphSfxOverflowAssessment {
	/** 音效按裁剪区间计算的可播放时长（秒） */
	sfxSeconds: number;
	/** 锚定段落配音占用时长（秒，含段落内部停顿） */
	voiceSeconds: number;
	/** 超出配音的秒数（> 0 表示配音结束后音效仍在播放） */
	overflowSeconds: number;
	/** 超出是否达到提示阈值 */
	overflow: boolean;
}

/** 计算音轨裁剪后的有效音效时长（秒） */
export function resolveTrackSfxDuration(
	track: Pick<AmbienceTrack, "remote" | "trimStart" | "trimEnd">,
): number {
	const total = track.remote?.duration ?? 0;
	if (!(total > 0)) return 0;
	const { start, end } = resolveTrackTrimRange(total, track.trimStart, track.trimEnd);
	return Math.max(0, end - start);
}

/** 计算指定段落范围在时间轴上的配音占用时长（秒，含段落内部停顿） */
export function measureParagraphVoiceSeconds(
	segments: AudiobookSegment[],
	paragraphIndex: number,
	paragraphSpan: number,
	gapMs: number,
): number {
	const span = Math.max(1, Math.round(paragraphSpan));
	const list = segments.filter((segment) =>
		segment.paragraphIndex >= paragraphIndex
		&& segment.paragraphIndex < paragraphIndex + span
		&& hasSpeakableContent(segment.text),
	);
	if (list.length === 0) return 0;
	const gapSeconds = Math.max(0, gapMs) / 1000;
	let total = 0;
	for (let i = 0; i < list.length; i += 1) {
		const segment = list[i];
		const actual = segment.duration;
		total += typeof actual === "number" && Number.isFinite(actual) && actual > 0
			? actual
			: estimateSpeechSeconds(segment.text);
		if (i < list.length - 1) {
			const next = list[i + 1];
			const sameSpeaker = Boolean(segment.speaker) && segment.speaker === next.speaker;
			total += sameSpeaker ? gapSeconds * AUDIOBOOK_SAME_SPEAKER_GAP_RATIO : gapSeconds;
		}
	}
	return total;
}

/** 评估段落中（during）音效是否会在配音播放结束后继续播放 */
export function assessParagraphSfxOverflow(
	track: Pick<AmbienceTrack, "position" | "paragraphIndex" | "paragraphSpan" | "remote" | "trimStart" | "trimEnd">,
	segments: AudiobookSegment[],
	gapMs: number,
): ParagraphSfxOverflowAssessment | null {
	if ((track.position ?? "chapter") !== "during" || typeof track.paragraphIndex !== "number") {
		return null;
	}
	const sfxSeconds = resolveTrackSfxDuration(track);
	const voiceSeconds = measureParagraphVoiceSeconds(
		segments,
		track.paragraphIndex,
		track.paragraphSpan ?? 1,
		gapMs,
	);
	if (sfxSeconds <= 0 || voiceSeconds <= 0) return null;
	const overflowSeconds = sfxSeconds - voiceSeconds;
	return {
		sfxSeconds,
		voiceSeconds,
		overflowSeconds,
		overflow: overflowSeconds > AUDIOBOOK_SFX_OVERFLOW_TOLERANCE_SECONDS,
	};
}

export interface AudiobookMixResult {
	buffer: ArrayBuffer;
	duration: number;
	sampleRate: number;
}

/** 时间轴上的片段位置（帧） */
export interface TimelineSegment {
	start: number;
	length: number;
}

/** 时间轴上的一段环境音叠加区间（帧） */
export interface TimelineAmbience {
	track: AmbienceTrack;
	start: number;
	end: number;
	/** 是否为独立插入（段首 / 段尾），占用额外时间轴 */
	standalone: boolean;
}

export interface AudiobookTimeline {
	segments: TimelineSegment[];
	ambiences: TimelineAmbience[];
	totalFrames: number;
}

/** before / after 独立插入所占帧数 */
function ambienceInsertFrames(track: AmbienceTrack, rate: number): number {
	const fallback = Math.max(3, track.fadeIn + track.fadeOut);
	const seconds = Math.min(30, Math.max(0.5, track.duration ?? fallback));
	return Math.round(seconds * rate);
}

/**
 * 计算有声书时间轴：把“段首插入 / 段尾插入”的环境音展开为独立时长，
 * 并给出“段中叠加 / 整章铺底”的叠加区间，供混音按位置嵌入。
 * 传入 speakers 后，同一角色连续朗读使用更短的停顿，换角色时保留完整停顿。
 */
export function layoutAudiobookTimeline(
	speechLengths: number[],
	paragraphIndexes: number[],
	gapFrames: number,
	ambience: AmbienceTrack[],
	tailFrames: number,
	rate: number,
	options: {
		speakers?: string[];
		sameSpeakerGapFrames?: number;
		/** 章节标题所在段落序号，朗读结束后追加更长停顿 */
		titleParagraphIndex?: number;
		/** 标题段落结束后额外停顿帧数，默认 AUDIOBOOK_TITLE_EXTRA_GAP_SECONDS */
		titleExtraGapFrames?: number;
	} = {},
): AudiobookTimeline {
	const count = speechLengths.length;
	const speakers = options.speakers;
	const sameSpeakerGapFrames = options.sameSpeakerGapFrames ?? Math.round(gapFrames * 0.5);
	const titleExtraGapFrames =
		options.titleExtraGapFrames ?? Math.round(rate * AUDIOBOOK_TITLE_EXTRA_GAP_SECONDS);
	const groups = new Map<number, number[]>();
	for (let i = 0; i < count; i += 1) {
		const paragraph = paragraphIndexes[i] ?? i;
		const list = groups.get(paragraph) ?? [];
		list.push(i);
		groups.set(paragraph, list);
	}

	const beforeBySegment = new Map<number, AmbienceTrack[]>();
	const afterBySegment = new Map<number, AmbienceTrack[]>();
	const duringTracks: Array<{ track: AmbienceTrack; first: number; last: number }> = [];

	for (const track of ambience) {
		const position = track.position ?? "chapter";
		if (position === "chapter" || typeof track.paragraphIndex !== "number") continue;
		const span = Math.max(1, Math.round(track.paragraphSpan ?? 1));
		const indexes: number[] = [];
		for (let p = track.paragraphIndex; p < track.paragraphIndex + span; p += 1) {
			const list = groups.get(p);
			if (list?.length) indexes.push(...list);
		}
		if (indexes.length === 0) continue;
		const first = indexes[0];
		const last = indexes[indexes.length - 1];
		if (position === "before") {
			beforeBySegment.set(first, [...(beforeBySegment.get(first) ?? []), track]);
		} else if (position === "after") {
			afterBySegment.set(last, [...(afterBySegment.get(last) ?? []), track]);
		} else {
			duringTracks.push({ track, first, last });
		}
	}

	const segments: TimelineSegment[] = [];
	const ambiences: TimelineAmbience[] = [];
	let cursor = 0;
	for (let i = 0; i < count; i += 1) {
		for (const track of beforeBySegment.get(i) ?? []) {
			const frames = ambienceInsertFrames(track, rate);
			ambiences.push({ track, start: cursor, end: cursor + frames, standalone: true });
			cursor += frames;
		}
		const length = Math.max(0, Math.round(speechLengths[i]));
		segments.push({ start: cursor, length });
		cursor += length;
		for (const track of afterBySegment.get(i) ?? []) {
			const frames = ambienceInsertFrames(track, rate);
			ambiences.push({ track, start: cursor, end: cursor + frames, standalone: true });
			cursor += frames;
		}
		if (i < count - 1) {
			if (isTitleParagraphEnd(paragraphIndexes, i, options.titleParagraphIndex)) {
				// 章节标题段落朗读完后延长停顿，给听众更明显的章节开场过渡
				cursor += gapFrames + titleExtraGapFrames;
			} else {
				const sameSpeaker = speakers
					? speakers[i] !== undefined && speakers[i] === speakers[i + 1]
					: false;
				cursor += sameSpeaker ? sameSpeakerGapFrames : gapFrames;
			}
		}
	}

	const totalFrames = cursor + Math.max(0, Math.round(tailFrames));
	for (const { track, first, last } of duringTracks) {
		const start = segments[first].start;
		const end = segments[last].start + segments[last].length;
		if (end > start) ambiences.push({ track, start, end, standalone: false });
	}
	for (const track of ambience) {
		if ((track.position ?? "chapter") === "chapter") {
			ambiences.push({ track, start: 0, end: totalFrames, standalone: false });
		}
	}

	return { segments, ambiences, totalFrames };
}

/** 将各段音频与环境音混合为一段完整章节音频（16-bit PCM WAV） */
export async function renderAudiobookMix(
	options: AudiobookMixOptions,
): Promise<AudiobookMixResult> {
	const { segmentBuffers, segmentParagraphs, segmentSpeakers, gapMs, ambience, onProgress } = options;
	if (segmentBuffers.length === 0) {
		throw new Error("没有可合成的音频，请先生成至少一个段落");
	}
	if (typeof OfflineAudioContext === "undefined") {
		throw new Error("当前运行环境不支持音频解码");
	}

	const report = (ratio: number, label: string) => onProgress?.(Math.min(1, Math.max(0, ratio)), label);
	const decoder = new OfflineAudioContext(1, 1, AUDIOBOOK_SAMPLE_RATE);
	const decoded: AudioBuffer[] = [];
	for (let i = 0; i < segmentBuffers.length; i += 1) {
		report((i / segmentBuffers.length) * 0.35, `解码第 ${i + 1}/${segmentBuffers.length} 段`);
		try {
			const buffer = await decoder.decodeAudioData(segmentBuffers[i].slice(0));
			decoded.push(buffer);
		} catch {
			throw new Error(`第 ${i + 1} 段音频解码失败，请重新生成该段`);
		}
	}

	const rate = AUDIOBOOK_SAMPLE_RATE;
	const gapFrames = Math.round((Math.max(0, gapMs) / 1000) * rate);
	const tailFrames = Math.round(rate * 0.6);
	const paragraphIndexes = decoded.map((_, index) => segmentParagraphs?.[index] ?? index);
	const timeline = layoutAudiobookTimeline(
		decoded.map((buffer) => buffer.length),
		paragraphIndexes,
		gapFrames,
		ambience,
		tailFrames,
		rate,
		{
			speakers: segmentSpeakers,
			sameSpeakerGapFrames: Math.round(gapFrames * AUDIOBOOK_SAME_SPEAKER_GAP_RATIO),
			titleParagraphIndex: options.titleParagraphIndex,
		},
	);
	const totalFrames = timeline.totalFrames;
	const left = new Float32Array(totalFrames);
	const right = new Float32Array(totalFrames);

	report(0.4, "拼接干声");
	const speechFade = Math.floor(rate * 0.008);
	decoded.forEach((buffer, index) => {
		const length = buffer.length;
		const channels = buffer.numberOfChannels;
		const ch0 = buffer.getChannelData(0);
		const ch1 = channels > 1 ? buffer.getChannelData(1) : ch0;
		const cursor = timeline.segments[index].start;
		for (let i = 0; i < length; i += 1) {
			const mono = channels > 1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
			let gain = 1;
			if (i < speechFade) gain = i / speechFade;
			else if (i > length - speechFade) gain = Math.max(0, (length - i) / speechFade);
			const sample = mono * gain;
			left[cursor + i] += sample;
			right[cursor + i] += sample;
		}
	});

	if (timeline.ambiences.length > 0) {
		report(0.55, "混入环境音");
		const sampleCache = new Map<string, Float32Array>();
		for (const placement of timeline.ambiences) {
			const { track, start, end } = placement;
			// 只使用 sounddino 真实音效：无地址或加载失败的轨道直接跳过（静默）
			const remoteUrl = track.remote?.url;
			if (!remoteUrl || track.volume <= 0 || end <= start) continue;
			// 需加载到裁剪终点，避免素材超过 12 秒时选区被截断
			const trimEndSeconds = resolveTrackTrimRange(
				track.remote?.duration ?? 0,
				track.trimStart,
				track.trimEnd,
			).end;
			const sampleKey = `${remoteUrl}@${Math.max(12, trimEndSeconds)}`;
			let ambienceSamples = sampleCache.get(sampleKey);
			if (!ambienceSamples) {
				try {
					ambienceSamples = await loadRemoteSfxSamples(remoteUrl, rate, Math.max(12, trimEndSeconds));
				} catch {
					continue;
				}
				sampleCache.set(sampleKey, ambienceSamples);
			}
			const volume = Math.min(1, Math.max(0, track.volume));
			const fadeIn = Math.max(0, track.fadeIn);
			const fadeOut = Math.max(0, track.fadeOut);
			// 只取用音频素材的裁剪区间（合并音效中截取其中一段），不足时在该区间内循环
			const trim = resolveTrackTrimRange(ambienceSamples.length / rate, track.trimStart, track.trimEnd);
			const sourceStart = Math.min(
				ambienceSamples.length - 1,
				Math.max(0, Math.round(trim.start * rate)),
			);
			const sourceEnd = Math.min(
				ambienceSamples.length,
				Math.max(sourceStart + 1, Math.round(trim.end * rate)),
			);
			const sourceLength = sourceEnd - sourceStart;
			if (sourceLength <= 0) continue;
			const limit = Math.min(totalFrames, end);
			for (let frame = start; frame < limit; frame += 1) {
				const elapsed = (frame - start) / rate;
				let gain = volume;
				if (fadeIn > 0 && elapsed < fadeIn) gain *= elapsed / fadeIn;
				const remaining = (end - frame) / rate;
				if (fadeOut > 0 && remaining < fadeOut) gain *= Math.max(0, remaining / fadeOut);
				if (gain <= 0) continue;
				const sample = ambienceSamples[sourceStart + ((frame - start) % sourceLength)] * gain;
				left[frame] += sample;
				right[frame] += sample;
			}
		}
	}

	report(0.75, "归一化响度");
	let peak = 0;
	for (let i = 0; i < totalFrames; i += 1) {
		const absL = Math.abs(left[i]);
		const absR = Math.abs(right[i]);
		if (absL > peak) peak = absL;
		if (absR > peak) peak = absR;
	}
	if (peak > 0.98) {
		const scale = 0.98 / peak;
		for (let i = 0; i < totalFrames; i += 1) {
			left[i] *= scale;
			right[i] *= scale;
		}
	}

	report(0.9, "写入 WAV");
	const result = encodeWav(left, right, rate);
	report(1, "合成完成");
	return {
		buffer: result,
		duration: totalFrames / rate,
		sampleRate: rate,
	};
}

/** 将左右声道 Float32 采样编码为 16-bit PCM WAV */
export function encodeWav(
	left: Float32Array,
	right: Float32Array,
	sampleRate: number,
): ArrayBuffer {
	const frames = Math.min(left.length, right.length);
	const dataSize = frames * 4;
	const buffer = new ArrayBuffer(44 + dataSize);
	const view = new DataView(buffer);

	const writeString = (offset: number, value: string) => {
		for (let i = 0; i < value.length; i += 1) {
			view.setUint8(offset + i, value.charCodeAt(i));
		}
	};

	writeString(0, "RIFF");
	view.setUint32(4, 36 + dataSize, true);
	writeString(8, "WAVE");
	writeString(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 2, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 4, true);
	view.setUint16(32, 4, true);
	view.setUint16(34, 16, true);
	writeString(36, "data");
	view.setUint32(40, dataSize, true);

	let offset = 44;
	for (let i = 0; i < frames; i += 1) {
		const l = Math.max(-1, Math.min(1, left[i]));
		const r = Math.max(-1, Math.min(1, right[i]));
		view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
		view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
		offset += 4;
	}

	return buffer;
}
