// ============================================================
// 校对结果状态
// ============================================================
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ParagraphResult, ProofreadError } from "../types";
import { useNovelStore } from "./novelStore";
import { logger } from "../utils/logger";
import { isDiskPersistenceEnabled } from "../utils/diskPersistence";
import {
	mirrorNovelScopedStateToDisk,
	proofreadResultsAdapter,
	removeNovelScopedStateFromDisk,
} from "../utils/novelScopedPersistence";

/** 采纳动画阶段 */
interface ApplyAnimation {
	chapterId: number;
	paragraphIndex: number;
	phase: "highlight-old" | "replacing" | "highlight-new";
	errorId?: string;
	originalText?: string;
	correctedText?: string;
	startIndex?: number;
	endIndex?: number;
}

interface ProofreadState {
	// 每个章节的段落检测结果，key = `${novelId}:${chapterId}`
	results: Record<string, ParagraphResult[]>;
	// 当前高亮的段落索引
	highlightedParagraph: number | null;
	// 校对起始行（从 0 开始），null 表示从头开始
	startLine: number | null;
	// 采纳动画
	applyAnimation: ApplyAnimation | null;

	// Actions
	setResults: (chapterId: number, results: ParagraphResult[], novelId?: string | null) => void;
	updateParagraphResult: (
		chapterId: number,
		paragraphIndex: number,
		result: Partial<ParagraphResult>,
		novelId?: string | null,
	) => void;
	toggleErrorApplied: (
		chapterId: number,
		paragraphIndex: number,
		errorId: string,
	) => void;
	toggleErrorSkipped: (
		chapterId: number,
		paragraphIndex: number,
		errorId: string,
	) => void;
	applyAllErrors: (chapterId: number, paragraphIndex: number) => void;
	skipAllErrors: (chapterId: number) => void;
	clearResults: (chapterId: number) => void;
	clearAllResults: () => void;
	/** 应用重启后把上次异常退出残留的 checking 状态复位为 pending */
	resetStaleCheckingStatuses: () => void;
	setHighlightedParagraph: (index: number | null) => void;
	setStartLine: (line: number | null) => void;
	setApplyAnimation: (anim: ApplyAnimation | null) => void;
	updateErrorIndices: (chapterId: number, paragraphIndex: number, startIndex: number, lengthDiff: number) => void;
}

/**
 * 结果存储键：按小说隔离。
 * 不同小说的章节序号都从 0 开始，若只用 chapterId 做键，
 * 切换小说后会读到另一本小说同序号章节的校对结果。
 */
export function proofreadResultKey(novelId: string | null | undefined, chapterId: number): string {
	return `${novelId ?? "none"}:${chapterId}`;
}

/** 当前小说下的结果键（UI 交互默认作用于当前小说） */
export function currentProofreadResultKey(chapterId: number): string {
	return proofreadResultKey(useNovelStore.getState().currentNovelId, chapterId);
}

/** 规范化章节结果：数组下标必须与 paragraphIndex 对齐，并按 paragraphIndex 去重（后者覆盖前者） */
function normalizeChapterResults(list: ParagraphResult[]): ParagraphResult[] {
	const byIndex = new Map<number, ParagraphResult>();
	for (const item of list) {
		if (!item || typeof item.paragraphIndex !== "number") continue;
		byIndex.set(item.paragraphIndex, item);
	}
	if (byIndex.size === 0) return [];
	const maxIndex = Math.max(...byIndex.keys());
	const normalized: ParagraphResult[] = [];
	for (let i = 0; i <= maxIndex; i++) {
		const item = byIndex.get(i);
		if (item) {
			normalized.push({ ...item, paragraphIndex: i });
		} else {
			normalized.push({ paragraphIndex: i, originalText: "", errors: [], status: "pending" as const });
		}
	}
	return normalized;
}

/** 获取章节结果副本（规范化后自动扩展数组长度） */
function getChapterResults(results: Record<string, ParagraphResult[]>, key: string, paragraphIndex: number): ParagraphResult[] {
	const arr = normalizeChapterResults(results[key] ?? []);
	while (arr.length <= paragraphIndex) {
		arr.push({ paragraphIndex: arr.length, originalText: "", errors: [], status: "pending" as const });
	}
	return arr;
}

/** 校对结果持久化上限（字节），超过后放弃本次写入，避免撑爆 localStorage 配额 */
const PERSIST_LIMIT_BYTES = 3_000_000;
/** 结果写入防抖：逐段校对会高频更新，合并 500ms 内的写入 */
const PERSIST_WRITE_DELAY = 500;

const pendingResultWrites = new Map<string, string>();
let resultWriteTimer: ReturnType<typeof setTimeout> | null = null;

/** 立即把待写入的校对结果落盘 */
export function flushProofreadResultWrites(): void {
	if (resultWriteTimer !== null) {
		clearTimeout(resultWriteTimer);
		resultWriteTimer = null;
	}
	if (pendingResultWrites.size === 0) return;
	pendingResultWrites.forEach((value, name) => {
		if (isDiskPersistenceEnabled()) {
			// 原生端直接落盘，不写 localStorage
			mirrorNovelScopedStateToDisk(proofreadResultsAdapter, value);
			return;
		}
		try {
			localStorage.setItem(name, value);
		} catch (e) {
			logger.errorGeneric("[Proofread]", "保存校对结果失败:", e);
		}
	});
	pendingResultWrites.clear();
}

const resultStorage = createJSONStorage<Partial<ProofreadState>>(() => ({
	getItem: (name: string) => (isDiskPersistenceEnabled() ? null : localStorage.getItem(name)),
	setItem: (name: string, value: string) => {
		// 网页端受 localStorage 配额限制；原生端落盘文件不受该上限约束
		if (value.length > PERSIST_LIMIT_BYTES && !isDiskPersistenceEnabled()) {
			logger.warn("[Proofread]", `校对结果体积 ${value.length} 字节超过持久化上限，本次不写入`);
			return;
		}
		pendingResultWrites.set(name, value);
		if (resultWriteTimer !== null) clearTimeout(resultWriteTimer);
		resultWriteTimer = setTimeout(flushProofreadResultWrites, PERSIST_WRITE_DELAY);
	},
	removeItem: (name: string) => {
		pendingResultWrites.delete(name);
		if (isDiskPersistenceEnabled()) {
			removeNovelScopedStateFromDisk(proofreadResultsAdapter);
			return;
		}
		localStorage.removeItem(name);
	},
}));

if (typeof window !== "undefined") {
	window.addEventListener("pagehide", flushProofreadResultWrites);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") flushProofreadResultWrites();
	});
}

export const useProofreadStore = create<ProofreadState>()(
	persist(
		(set) => ({
			results: {},
			highlightedParagraph: null,
			startLine: null,
			applyAnimation: null,

			setResults: (chapterId, results, novelId) =>
				set((state) => ({
					results: {
						...state.results,
						[proofreadResultKey(novelId ?? useNovelStore.getState().currentNovelId, chapterId)]:
							normalizeChapterResults(results),
					},
				})),

			updateParagraphResult: (chapterId, paragraphIndex, result, novelId) =>
				set((state) => {
					const key = proofreadResultKey(
						novelId ?? useNovelStore.getState().currentNovelId,
						chapterId,
					);
					const updated = getChapterResults(state.results, key, paragraphIndex);
					updated[paragraphIndex] = {
						...updated[paragraphIndex],
						...result,
						paragraphIndex,
					};
					return { results: { ...state.results, [key]: updated } };
				}),

			toggleErrorApplied: (chapterId, paragraphIndex, errorId) =>
				set((state) => {
					const key = currentProofreadResultKey(chapterId);
					const updated = getChapterResults(state.results, key, paragraphIndex);
					const para = updated[paragraphIndex];
					if (para) {
						updated[paragraphIndex] = {
							...para,
							paragraphIndex,
							errors: para.errors.map((e: ProofreadError) =>
								e.id === errorId ? { ...e, applied: !e.applied } : e,
							),
						};
					}
					return { results: { ...state.results, [key]: updated } };
				}),

			applyAllErrors: (chapterId: number, paragraphIndex: number) =>
				set((state) => {
					const key = currentProofreadResultKey(chapterId);
					const updated = getChapterResults(state.results, key, paragraphIndex);
					const para = updated[paragraphIndex];
					if (para) {
						updated[paragraphIndex] = {
							...para,
							paragraphIndex,
							errors: para.errors.map((e: ProofreadError) => ({
								...e,
								applied: true,
								skipped: false,
							})),
						};
					}
					return { results: { ...state.results, [key]: updated } };
				}),

			// 批量忽略章节内所有未处理错误（已采纳的不动）
			skipAllErrors: (chapterId) =>
				set((state) => {
					const key = currentProofreadResultKey(chapterId);
					const chapterResults = state.results[key] ?? [];
					let changed = false;
					const updated = chapterResults.map((para) => {
						if (!para.errors.some((e) => !e.applied && !e.skipped)) return para;
						changed = true;
						return {
							...para,
							errors: para.errors.map((e) =>
								!e.applied && !e.skipped ? { ...e, skipped: true } : e,
							),
						};
					});
					return changed ? { results: { ...state.results, [key]: updated } } : state;
				}),

			toggleErrorSkipped: (chapterId, paragraphIndex, errorId) =>
				set((state) => {
					const key = currentProofreadResultKey(chapterId);
					const updated = getChapterResults(state.results, key, paragraphIndex);
					const para = updated[paragraphIndex];
					if (para) {
						updated[paragraphIndex] = {
							...para,
							paragraphIndex,
							errors: para.errors.map((e: ProofreadError) =>
								e.id === errorId ? { ...e, skipped: !e.skipped } : e,
							),
						};
					}
					return { results: { ...state.results, [key]: updated } };
				}),

			clearResults: (chapterId) =>
				set((state) => {
					const newResults = { ...state.results };
					delete newResults[currentProofreadResultKey(chapterId)];
					return { results: newResults };
				}),

			clearAllResults: () => set({ results: {} }),

			resetStaleCheckingStatuses: () =>
				set((state) => {
					let changed = false;
					const results: Record<string, ParagraphResult[]> = {};
					for (const [key, list] of Object.entries(state.results)) {
						const normalized = normalizeChapterResults(list);
						const needsStructureFix =
							list.length !== normalized.length ||
							list.some((item, i) => !item || item.paragraphIndex !== i);
						const next = normalized.map((r) =>
							r.status === "checking" ? { ...r, status: "pending" as const } : r,
						);
						if (needsStructureFix || next.some((r, i) => r.status !== list[i]?.status)) {
							changed = true;
						}
						results[key] = next;
					}
					return changed ? { results } : state;
				}),

			setHighlightedParagraph: (index) => set({ highlightedParagraph: index }),

			setStartLine: (line) => set({ startLine: line }),

			setApplyAnimation: (anim) => set({ applyAnimation: anim }),

			/** 更新段落中剩余错误的索引（当文本被修改后） */
			updateErrorIndices: (chapterId: number, paragraphIndex: number, startIndex: number, lengthDiff: number) =>
				set((state) => {
					const key = currentProofreadResultKey(chapterId);
					const chapterResults = state.results[key] ?? [];
					if (!chapterResults.some((r) => r?.paragraphIndex === paragraphIndex)) return state;
					const updated = getChapterResults(state.results, key, paragraphIndex);
					const para = updated[paragraphIndex];
					if (!para) return state;
					updated[paragraphIndex] = {
						...para,
						errors: para.errors.map((e: ProofreadError) => {
							if (e.startIndex > startIndex) {
								return {
									...e,
									startIndex: e.startIndex + lengthDiff,
									endIndex: e.endIndex + lengthDiff,
								};
							}
							return e;
						}),
					};
					return { results: { ...state.results, [key]: updated } };
				}),
		}),
		{
			name: "novel-proofreader-proofread-results",
			version: 1,
			storage: resultStorage,
			// 只持久化结果本身，动画/高亮等瞬时状态不落盘
			partialize: (state) => ({ results: state.results }),
		},
	),
);
