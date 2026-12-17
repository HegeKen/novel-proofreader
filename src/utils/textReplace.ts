// ============================================================
// 文本替换工具 — 基于词组替换表的纯文本处理
// ============================================================
import { useWordReplacementStore, type WordReplacement } from "../stores/wordReplacementStore";

/** 文本命中的一条敏感词替换规则（已去除前后空格） */
export interface WordReplacementMatch {
	original: string;
	replacement: string;
}

/**
 * 对文本进行词组替换
 * @param text 要处理的文本
 * @returns 替换后的文本
 */
export function applyWordReplacements(text: string, skippedOriginals?: ReadonlySet<string>): string {
	const { enabled, replacements } = useWordReplacementStore.getState();
	if (!enabled) return text;
	let result = text;

	for (const { original, replacement } of replacements) {
		// 容忍用户录入时误带的前后空格
		const from = original.trim();
		const to = replacement.trim();
		// 单段跳过指定敏感词时，仅保留该词原文，其余规则照常替换
		if (skippedOriginals?.has(from)) continue;
		if (from && to && from !== to) {
			result = result.split(from).join(to);
		}
	}

	return result;
}

/** 找出文本命中的可替换规则，供界面判断段落是否包含敏感词并展示命中项 */
export function findWordReplacementMatches(
	text: string,
	replacements: ReadonlyArray<Pick<WordReplacement, "original" | "replacement">>,
): WordReplacementMatch[] {
	const matches: WordReplacementMatch[] = [];
	for (const { original, replacement } of replacements) {
		const from = original.trim();
		const to = replacement.trim();
		if (!from || !to || from === to) continue;
		if (text.includes(from)) {
			matches.push({ original: from, replacement: to });
		}
	}
	return matches;
}

/** 当前替换规则指纹：规则或开关状态变化时使 TTS 音频缓存失效 */
export function getWordReplacementFingerprint(): string {
	const { enabled, replacements } = useWordReplacementStore.getState();
	if (!enabled) return "disabled";
	return replacements
		.map((r) => `${r.original.trim()}\u0001${r.replacement.trim()}`)
		.join("\u0002");
}
