// ============================================================
// 剧本解析词表 — 非角色标记与表演词（情绪/语调/音色）统一查找集合
// 供剧本解析、剧本整理共用，避免各文件各自维护一份词表
// ============================================================
import { AUDIOBOOK_EMOTIONS, TIMBRE_LABELS, TONE_LABELS } from "./emotionLexicon";

/** 非角色标记：解析剧本时用于排除「动作/场景」等段落，不当作角色名 */
export const NON_CHARACTER_MARKERS = ["动作", "场景", "转场", "内心独白", "人物", "场景描述", "旁白"];

/** 剧本里常见、但情绪库未收录的口语化表演词，仅用于从（...）中识别情绪/语调 */
const COLLOQUIAL_PERFORMANCE_WORDS = [
	"紧张", "轻松", "虚弱", "犹豫", "轻蔑", "冷笑", "叹息", "烦躁", "暴躁", "温和",
	"亲切", "轻柔", "尖锐", "鄙夷", "高亢", "缓慢", "扭曲", "嘶吼", "嘶哑", "喘息", "颤抖",
];

/** 表演词查找集合：情绪 + 语调 + 音色 + 口语化表演词，按词长降序以便优先命中更长的词 */
export const PERFORMANCE_WORDS: string[] = [
	...new Set([
		...AUDIOBOOK_EMOTIONS,
		...TONE_LABELS,
		...TIMBRE_LABELS,
		...COLLOQUIAL_PERFORMANCE_WORDS,
	]),
].sort((a, b) => b.length - a.length);
