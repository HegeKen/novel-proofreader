import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createNovelScopedDiskStorage, novelsAdapter } from "../utils/novelScopedPersistence";
import type { Novel, Chapter, NovelMetaPatch, NovelUpdateMark } from "../types";
import {
	saveNovelToStorage,
	loadNovelsFromStorage,
	deleteNovelFromStorage,
	getNovelScriptPath,
	getNovelScriptsDirPath,
} from "../utils/fileExport";
import {
	saveNovelText,
	loadNovelText,
	deleteNovelText,
	getNovelStorageKey,
	listNovelKeys,
} from "../utils/novelStorage";
import {
	deleteDiskDirNow,
	isDiskPersistenceEnabled,
	readDiskDirEntries,
	readDiskFile,
	writeDiskFileNow,
} from "../utils/diskPersistence";
import { normalizeCJKVariants } from "../utils/normalizeCJK";
import { generateId } from "../utils/id";
import { normalizeWhitespace, findWhitespaceInsensitive } from "../utils/textSearch";
import { logger } from "../utils/logger";
import { useReadingProgressStore } from "./readingProgressStore";
import { useUIStore } from "./uiStore";
import { saveChapterSnapshot, clearNovelSnapshots, clearAllSnapshots } from "../utils/proofreadSnapshot";

interface ScriptResult {
	chapterId: number;
	segments: { chapterTitle: string; content: string; originalText: string }[];
}

/** 剧本结果的 IndexedDB 键（localStorage 只放元数据，剧本全文走 IndexedDB） */
function scriptStorageKey(novelId: string, chapterId: number): string {
	return `script:${novelId}:${chapterId}`;
}

/** 已从 IndexedDB 恢复过剧本结果的小说，避免重复读取 */
const scriptHydratedNovels = new Set<string>();

/** 从 IndexedDB 恢复指定小说的剧本结果（切换小说后调用） */
export async function hydrateScriptResults(novelId: string): Promise<void> {
	if (scriptHydratedNovels.has(novelId)) return;
	scriptHydratedNovels.add(novelId);
	try {
		const restored: Record<number, ScriptResult> = {};
		if (isDiskPersistenceEnabled()) {
			// 原生端剧本结果按章节存在 novels/<novelId>/scripts/<chapterId>.json
			const dir = getNovelScriptsDirPath(novelId);
			const entries = await readDiskDirEntries(dir);
			for (const entry of entries) {
				if (entry.isDirectory || !entry.name.endsWith(".json")) continue;
				const chapterId = Number(entry.name.slice(0, -".json".length));
				if (!Number.isFinite(chapterId)) continue;
				const raw = await readDiskFile(`${dir}/${entry.name}`);
				if (!raw) continue;
				try {
					restored[chapterId] = { chapterId, segments: JSON.parse(raw) };
				} catch (e) {
					logger.errorGeneric("[novelStore]", `剧本结果解析失败: ${dir}/${entry.name}`, e);
				}
			}
		} else {
			const prefix = `script:${novelId}:`;
			const keys = (await listNovelKeys()).filter((key) => key.startsWith(prefix));
			for (const key of keys) {
				const chapterId = Number(key.slice(key.lastIndexOf(":") + 1));
				if (!Number.isFinite(chapterId)) continue;
				const raw = await loadNovelText(key);
				if (!raw) continue;
				try {
					restored[chapterId] = { chapterId, segments: JSON.parse(raw) };
				} catch (e) {
					logger.errorGeneric("[novelStore]", `剧本结果解析失败: key=${key}`, e);
				}
			}
		}
		if (Object.keys(restored).length === 0) return;
		useNovelStore.setState((state) => ({ scriptResults: { ...state.scriptResults, ...restored } }));
		logger.info("[novelStore]", `已恢复剧本结果: novelId=${novelId}, 章节数=${Object.keys(restored).length}`);
	} catch (e) {
		logger.errorGeneric("[novelStore]", "恢复剧本结果失败:", e);
	}
}

interface NovelState {
	novels: Novel[];
	currentNovelId: string | null;
	chapters: Chapter[];
	currentChapterIndex: number;
	nextBookId: number;
	proofreadStatus: Record<number, boolean>;
	scriptResults: Record<number, ScriptResult>;
	lastCacheSaveTime: number | null;
	/** 小说更新标记：按小说 id 记录新增/变更章节的待分析事项 */
	novelUpdateMarks: Record<string, NovelUpdateMark>;

	addNovel: (novel: Novel) => void;
	/** 更新小说基本信息（名称 / 作者 / 简介 / 连载状态 / 封面） */
	updateNovelMeta: (novelId: string, patch: NovelMetaPatch) => void;
	removeNovel: (id: string) => void;
	selectNovel: (id: string | null) => void;
	setChapters: (chapters: Chapter[]) => void;
	setCurrentChapterIndex: (index: number) => void;
	clearFile: () => void;
	toggleProofreadStatus: (chapterId: number) => void;

	replaceParagraphText: (
		chapterId: number,
		paragraphIndex: number,
		oldText: string,
		newText: string,
		startIndex?: number,
		endIndex?: number,
	) => boolean;
	replaceParagraphTextBatch: (
		chapterId: number,
		paragraphIndex: number,
		errors: Array<{ oldText: string; newText: string; startIndex: number; endIndex: number }>,
	) => number;
	replaceLine: (chapterId: number, lineIndex: number, newLine: string) => void;

	/** 全书批量替换（词典替换词应用），返回替换总次数 */
	replaceAllInChapters: (replacements: Array<{ from: string; to: string }>) => number;

	/** 合并两个相邻段落（客户端直接拼接，无需 AI 返回合并文本） */
	mergeParagraphs: (
		chapterId: number,
		firstParagraphIndex: number,
		secondParagraphIndex: number,
	) => boolean;

	/** 为当前章节保存一份修订前快照，供整章回滚 */
	saveChapterSnapshot: (chapterId: number, errorCount?: number) => Promise<void>;
	/** 将指定章节正文回滚到快照内容 */
	restoreChapterSnapshotContent: (chapterId: number, content: string) => boolean;

	/** 追加内容到指定章节末尾（用于AI续写） */
	appendToChapter: (chapterIndex: number, content: string) => void;

	setScriptResult: (chapterId: number, segments: ScriptResult["segments"]) => void;
	getScriptResult: (chapterId: number) => ScriptResult | undefined;

	/** 用新版本全文替换指定小说内容（保留小说 id 与已有分析数据），并写入更新标记 */
	replaceNovelContent: (novelId: string, fullText: string, chapters: Chapter[], mark: NovelUpdateMark) => void;
	/** 将指定章节从待分析大事记列表中移除 */
	removePendingEventChapters: (novelId: string, chapterTitles: string[]) => void;
	/** 清空待分析大事记章节（全书重新生成大事记后调用） */
	clearPendingEventChapters: (novelId: string) => void;
	/** 清空待分析角色章节（完成新增内容角色分析后调用） */
	clearPendingCharacterChapters: (novelId: string) => void;
	/** 关闭角色页的小说更新提示条 */
	dismissCharacterUpdateBanner: (novelId: string) => void;
	/** 关闭大事记页的小说更新提示条 */
	dismissEventUpdateBanner: (novelId: string) => void;

	saveCache: () => void;
	saveCurrentNovel: () => void;
	clearAllCache: () => void;
	refreshNovels: () => Promise<void>;
}

function syncNovelsFromChapters(chapters: Chapter[], novels: Novel[], novelId: string | null): Novel[] {
	if (!novelId) return novels;
	return novels.map((n) => {
		if (n.id !== novelId) return n;
		return { ...n, fullText: chapters.map((ch) => ch.content).join("") };
	});
}

/** 落盘防抖间隔：避免每接受一处修订就重写整本小说 */
const SAVE_DEBOUNCE_MS = 1200;

/** 落盘失败提示节流：连续失败只提示一次，避免刷屏 */
let lastSaveFailureToastAt = 0;

/** 提示用户落盘失败（写盘失败此前只写日志，用户会误以为已保存） */
function notifySaveFailure(fileName: string): void {
	const now = Date.now();
	if (now - lastSaveFailureToastAt < 10_000) return;
	lastSaveFailureToastAt = now;
	useUIStore.getState().showToast(`保存《${fileName}》失败，请检查磁盘空间或存储权限`, "error");
}

/** 保存小说全文到 FS（novels/<novelId>/<name>.txt）；网页端额外写入 IndexedDB，并在失败时提示用户 */
function persistNovelText(novelId: string, name: string, fullText: string): void {
	void saveNovelToStorage(novelId, `${name}.txt`, fullText).then((ok) => {
		if (!ok) notifySaveFailure(name);
	});
	if (isDiskPersistenceEnabled()) return;
	void saveNovelText(getNovelStorageKey(name), fullText).then((ok) => {
		if (!ok) notifySaveFailure(name);
	});
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSave: { novelId: string; name: string; fullText: string } | null = null;

/** 立即把待写入的小说全文落盘（无待写入内容时为空操作） */
function flushPendingSave(): void {
	if (saveTimer !== null) {
		clearTimeout(saveTimer);
		saveTimer = null;
	}
	const pending = pendingSave;
	pendingSave = null;
	if (!pending) return;
	persistNovelText(pending.novelId, pending.name, pending.fullText);
}

/** 丢弃待写入内容（删除小说/清空缓存时调用，避免已删除的内容被重新写回） */
export function cancelPendingSave(): void {
	if (saveTimer !== null) {
		clearTimeout(saveTimer);
		saveTimer = null;
	}
	pendingSave = null;
}

function saveCurrentNovel(state: { currentNovelId: string | null; novels: Novel[] }): void {
	// 先写掉更早的待写入内容，保证写入顺序
	flushPendingSave();
	const novel = state.novels.find(n => n.id === state.currentNovelId);
	if (novel) {
		persistNovelText(novel.id, novel.name, novel.fullText);
	}
}

/** 延迟落盘：连续修订只在停止操作后写一次全书 */
function scheduleNovelSave(state: { currentNovelId: string | null; novels: Novel[] }): void {
	const novel = state.novels.find(n => n.id === state.currentNovelId);
	if (!novel) return;
	pendingSave = { novelId: novel.id, name: novel.name, fullText: novel.fullText };
	if (saveTimer !== null) clearTimeout(saveTimer);
	saveTimer = setTimeout(() => {
		saveTimer = null;
		flushPendingSave();
	}, SAVE_DEBOUNCE_MS);
}

// 页面隐藏/卸载时立刻落盘，避免防抖窗口内关闭应用丢失最后一次修订
if (typeof window !== "undefined") {
	window.addEventListener("pagehide", flushPendingSave);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") flushPendingSave();
	});
}

function findExactMatch(para: string, oldText: string, startIndex?: number, endIndex?: number): { found: boolean; start: number; end: number } {
	if (startIndex !== undefined && endIndex !== undefined && startIndex >= 0 && endIndex > startIndex && endIndex <= para.length) {
		const actualText = para.slice(startIndex, endIndex);
		if (actualText === oldText) {
			return { found: true, start: startIndex, end: endIndex };
		}
		if (normalizeWhitespace(actualText) === normalizeWhitespace(oldText)) {
			return { found: true, start: startIndex, end: endIndex };
		}
	}
	return { found: false, start: 0, end: 0 };
}

function findLocalMatch(para: string, oldText: string, startIndex?: number): { found: boolean; start: number; end: number } {
	if (startIndex === undefined) {
		return { found: false, start: 0, end: 0 };
	}

	const searchStart = Math.max(0, startIndex - 10);
	const searchEnd = Math.min(para.length, startIndex + oldText.length + 10);
	const searchRange = para.slice(searchStart, searchEnd);

	const relativeIdx = searchRange.indexOf(oldText);
	if (relativeIdx >= 0) {
		const foundIdx = searchStart + relativeIdx;
		return { found: true, start: foundIdx, end: foundIdx + oldText.length };
	}

	const wsMatch = findWhitespaceInsensitive(searchRange, oldText);
	if (wsMatch) {
		return { found: true, start: searchStart + wsMatch.start, end: searchStart + wsMatch.end };
	}

	return { found: false, start: 0, end: 0 };
}

function findGlobalMatch(para: string, oldText: string): { found: boolean; start: number; end: number } {
	const globalIdx = para.indexOf(oldText);
	if (globalIdx >= 0) {
		return { found: true, start: globalIdx, end: globalIdx + oldText.length };
	}

	const wsMatch = findWhitespaceInsensitive(para, oldText);
	if (wsMatch) {
		return { found: true, start: wsMatch.start, end: wsMatch.end };
	}

	return { found: false, start: 0, end: 0 };
}

function replaceTextInParagraph(para: string, oldText: string, newText: string, startIndex?: number, endIndex?: number): { replaced: boolean; result: string } {
	if (oldText === newText) {
		return { replaced: false, result: para };
	}

	const exactMatch = findExactMatch(para, oldText, startIndex, endIndex);
	if (exactMatch.found) {
		return { replaced: true, result: para.slice(0, exactMatch.start) + newText + para.slice(exactMatch.end) };
	}

	const localMatch = findLocalMatch(para, oldText, startIndex);
	if (localMatch.found) {
		return { replaced: true, result: para.slice(0, localMatch.start) + newText + para.slice(localMatch.end) };
	}

	const globalMatch = findGlobalMatch(para, oldText);
	if (globalMatch.found) {
		return { replaced: true, result: para.slice(0, globalMatch.start) + newText + para.slice(globalMatch.end) };
	}

	return { replaced: false, result: para };
}

export { normalizeWhitespace, findExactMatch, findLocalMatch, findGlobalMatch, replaceTextInParagraph };

export const useNovelStore = create<NovelState>()(
	persist(
		(set, get) => ({
			novels: [],
			currentNovelId: null,
			chapters: [],
			currentChapterIndex: 0,
			nextBookId: 1,
			proofreadStatus: {},
			scriptResults: {},
			lastCacheSaveTime: null,
			novelUpdateMarks: {},

			addNovel: (novel) =>
				set((state) => {
					const bookId = state.nextBookId;
					logger.info('[novelStore]', `添加小说: name=${novel.name}, id=${novel.id}, bookId=${bookId}`);
					return {
						novels: [...state.novels, { ...novel, bookId }],
						currentNovelId: novel.id,
						nextBookId: state.nextBookId + 1,
					};
				}),

			updateNovelMeta: (novelId, patch) => {
				const state = get();
				const target = state.novels.find((n) => n.id === novelId);
				if (!target) return;
				const trimmedName = patch.name?.trim();
				if (patch.name !== undefined && !trimmedName) return;
				const nextName = trimmedName ?? target.name;
				// 书名是存储键，重名会覆盖另一本小说的正文文件，这里直接拒绝
				if (nextName !== target.name && state.novels.some((n) => n.id !== novelId && n.name === nextName)) {
					useUIStore.getState().showToast(`已存在同名小说「${nextName}」，请换一个名称`, "error");
					return;
				}
				const nextPatch: NovelMetaPatch = {
					...patch,
					...(trimmedName ? { name: trimmedName } : {}),
				};
				set({
					novels: state.novels.map((n) => (n.id === novelId ? { ...n, ...nextPatch } : n)),
				});
				// 重命名时迁移磁盘 / IndexedDB 中的全文文件，避免刷新列表后出现重复旧条目
				if (nextName !== target.name) {
					if (pendingSave?.name === target.name) cancelPendingSave();
					const fullText = target.fullText;
					void (async () => {
						try {
							await saveNovelToStorage(novelId, `${nextName}.txt`, fullText);
							await deleteNovelFromStorage(novelId, `${target.name}.txt`);
							if (!isDiskPersistenceEnabled()) {
								await saveNovelText(getNovelStorageKey(nextName), fullText);
								await deleteNovelText(getNovelStorageKey(target.name));
							}
						} catch (error) {
							logger.errorGeneric("[novelStore]", "重命名迁移小说存储失败:", error);
						}
					})();
				}
			},

			removeNovel: (id) =>
				set((state) => {
					logger.info('[novelStore]', `删除小说: id=${id}`);
					const target = state.novels.find((n) => n.id === id);
					// 该小说的待写入内容直接丢弃，避免异步写盘把已删除的文件写回来
					if (target && pendingSave?.name === target.name) {
						cancelPendingSave();
					}
					// 清理该小说存放在 IndexedDB 的剧本结果，避免留下孤儿数据
					scriptHydratedNovels.delete(id);
					// 同步清理该小说的整章校对快照
					void clearNovelSnapshots(id);
					if (isDiskPersistenceEnabled()) {
						void deleteDiskDirNow(getNovelScriptsDirPath(id));
					} else {
						void listNovelKeys()
							.then((keys) => {
								const prefix = `script:${id}:`;
								return Promise.all(
									keys.filter((key) => key.startsWith(prefix)).map((key) => deleteNovelText(key)),
								);
							})
							.catch((e) => logger.errorGeneric("[novelStore]", "清理剧本结果失败:", e));
					}
					const novels = state.novels.filter((n) => n.id !== id);
					const novelUpdateMarks = { ...state.novelUpdateMarks };
					delete novelUpdateMarks[id];
					return {
						novels,
						novelUpdateMarks,
						currentNovelId: state.currentNovelId === id ? (novels[0]?.id ?? null) : state.currentNovelId,
					};
				}),

			selectNovel: (id) => {
				logger.info('[novelStore]', `选择小说: ${id ?? 'null'}`);
				// 切换前先把当前小说的修订落盘，避免防抖窗口内切换导致内容写到别的小说
				flushPendingSave();
				// 剧本结果按小说隔离在内存中（全文存 IndexedDB），切换时清空后按需恢复
				set({ currentNovelId: id, scriptResults: {} });
				if (id) void hydrateScriptResults(id);
			},

			setChapters: (chapters) => {
				logger.info('[novelStore]', `设置章节: 共 ${chapters.length} 章`);
				set((state) => {
					// 标准化 CJK 变体字/部首字
					const normalized = chapters.map(ch => ({
						...ch,
						content: normalizeCJKVariants(ch.content),
					}));
					return { chapters: normalized, currentChapterIndex: state.currentChapterIndex };
				});
			},

			setCurrentChapterIndex: (index) => {
				logger.info('[novelStore]', `设置章节索引: ${index}`);
				const state = get();
				set({ currentChapterIndex: index });
				if (!state.currentNovelId) return;
				const progressStore = useReadingProgressStore.getState();
				const existing = progressStore.getReadingProgress(state.currentNovelId);
				// 已是该章节的已保存进度（如切换小说时恢复）则不再重写，避免覆盖段落位置
				if (existing?.currentChapterIndex === index) return;
				// 章节切换即写入阅读进度，避免未点击段落时刷新后回到旧章节
				progressStore.saveReadingProgress(state.currentNovelId, index, 0);
			},

			clearFile: () => {
				logger.info('[novelStore]', '清空文件状态');
				flushPendingSave();
				set({ chapters: [], currentChapterIndex: 0, scriptResults: {}, proofreadStatus: {} });
			},

			toggleProofreadStatus: (chapterId) =>
				set((state) => ({
					proofreadStatus: { ...state.proofreadStatus, [chapterId]: !state.proofreadStatus[chapterId] },
				})),

			replaceParagraphText: (chapterId, paragraphIndex, oldText, newText, startIndex?: number, endIndex?: number) => {
				logger.info('[novelStore]', `替换段落文本: chapterId=${chapterId}, paragraphIndex=${paragraphIndex}, oldText="${oldText.slice(0, 20)}${oldText.length > 20 ? '...' : ''}", newText="${newText.slice(0, 20)}${newText.length > 20 ? '...' : ''}"`);
				let replaced = false;
				set((state) => {
					const chapters = state.chapters.map((ch) => {
						if (ch.id !== chapterId) return ch;
						const paragraphs = ch.content.split("\n");
						
						if (paragraphIndex >= paragraphs.length) {
							logger.warn('[novelStore]', `段落索引越界: paragraphIndex=${paragraphIndex}, total=${paragraphs.length}`);
							return ch;
						}

						const para = paragraphs[paragraphIndex];
						const { replaced: resultReplaced, result: newPara } = replaceTextInParagraph(para, oldText, newText, startIndex, endIndex);

						if (resultReplaced) {
							replaced = true;
							logger.info('[novelStore]', '替换成功');
							paragraphs[paragraphIndex] = newPara;
						} else {
							logger.warn('[novelStore]', `替换失败: 在段落中找不到 "${oldText.slice(0, 30)}${oldText.length > 30 ? '...' : ''}"`);
						}

						return { ...ch, content: paragraphs.join("\n") };
					});

					const novels = syncNovelsFromChapters(chapters, state.novels, state.currentNovelId);
					return { chapters, novels };
				});
				if (replaced) scheduleNovelSave(get());
				return replaced;
			},

			replaceParagraphTextBatch: (chapterId, paragraphIndex, errors) => {
				let replacedCount = 0;
				set((state) => {
					const chapters = state.chapters.map((ch) => {
						if (ch.id !== chapterId) return ch;
						const paragraphs = ch.content.split("\n");
						if (paragraphIndex >= paragraphs.length) return ch;

						let para = paragraphs[paragraphIndex];
						const original = para;
						// 从后往前替换，保证前面的 startIndex/endIndex 仍然有效
						const sortedErrors = [...errors].sort((a, b) => b.startIndex - a.startIndex);

						for (const err of sortedErrors) {
							// 优先使用 AI 返回的区间定位，避免同段落重复字词改错位置
							const { replaced, result } = replaceTextInParagraph(
								para,
								err.oldText,
								err.newText,
								err.startIndex,
								err.endIndex,
							);
							if (replaced) {
								para = result;
								replacedCount++;
							}
						}

						if (para !== original) paragraphs[paragraphIndex] = para;
						return { ...ch, content: paragraphs.join("\n") };
					});

					const novels = syncNovelsFromChapters(chapters, state.novels, state.currentNovelId);
					return { chapters, novels };
				});
				if (replacedCount > 0) scheduleNovelSave(get());
				return replacedCount;
			},

			replaceLine: (chapterId, lineIndex, newLine) => {
				set((state) => {
					const chapters = state.chapters.map((ch) => {
						if (ch.id !== chapterId) return ch;
						const lines = ch.content.split("\n");
						if (lineIndex >= lines.length) return ch;
						lines[lineIndex] = newLine;
						return { ...ch, content: lines.join("\n") };
					});
					const novels = syncNovelsFromChapters(chapters, state.novels, state.currentNovelId);
					return { chapters, novels };
				});
				scheduleNovelSave(get());
			},

			replaceAllInChapters: (replacements) => {
				let count = 0;
				set((state) => {
					const chapters = state.chapters.map((ch) => {
						let content = ch.content;
						for (const { from, to } of replacements) {
							if (!from || from === to) continue;
							const parts = content.split(from);
							if (parts.length > 1) {
								count += parts.length - 1;
								content = parts.join(to);
							}
						}
						return content === ch.content ? ch : { ...ch, content };
					});
					const novels = syncNovelsFromChapters(chapters, state.novels, state.currentNovelId);
					return { chapters, novels };
				});
				if (count > 0) scheduleNovelSave(get());
				logger.info('[novelStore]', `全书批量替换完成: 替换 ${count} 处`);
				return count;
			},

			mergeParagraphs: (chapterId, firstParagraphIndex, secondParagraphIndex) => {
				logger.info('[novelStore]', `合并段落: chapterId=${chapterId}, firstIndex=${firstParagraphIndex}, secondIndex=${secondParagraphIndex}`);
				let success = false;
				set((state) => {
					const chapters = state.chapters.map((ch) => {
						if (ch.id !== chapterId) return ch;
						const paragraphs = ch.content.split("\n");

						// 验证索引有效性
						if (firstParagraphIndex < 0 || firstParagraphIndex >= paragraphs.length) return ch;
						if (secondParagraphIndex < 0 || secondParagraphIndex >= paragraphs.length) return ch;

						// 确保 secondParagraphIndex > firstParagraphIndex
						if (secondParagraphIndex <= firstParagraphIndex) return ch;

						// 客户端直接拼接两段（不使用 \n 连接，避免 splitParagraphs 再次拆分）
						const merged = `${paragraphs[firstParagraphIndex]}${paragraphs[secondParagraphIndex]}`;

						// 替换第一个段落为合并文本，移除第二个段落
						paragraphs.splice(firstParagraphIndex, 1, merged);
						paragraphs.splice(secondParagraphIndex, 1); // secondIndex 不需要调整（splice 替换操作不改变后续索引）

						success = true;
						return { ...ch, content: paragraphs.join("\n") };
					});

					if (success) {
						const novels = syncNovelsFromChapters(chapters, state.novels, state.currentNovelId);
						return { chapters, novels };
					}
					return state;
				});

				if (success) {
					logger.info('[novelStore]', '段落合并成功');
					scheduleNovelSave(get());
				} else {
					logger.warn('[novelStore]', '段落合并失败');
				}
				return success;
			},

			appendToChapter: (chapterIndex, content) => {
				logger.info('[novelStore]', `追加内容到章节: chapterIndex=${chapterIndex}, 新增 ${content.length} 字符`);
				set((state) => {
					if (chapterIndex < 0 || chapterIndex >= state.chapters.length) return state;
					const chapters = state.chapters.map((ch, i) => {
						if (i !== chapterIndex) return ch;
						return { ...ch, content: ch.content + "\n" + content };
					});
					const novels = syncNovelsFromChapters(chapters, state.novels, state.currentNovelId);
					return { chapters, novels };
				});
				scheduleNovelSave(get());
			},

			setScriptResult: (chapterId, segments) => {
				const novelId = get().currentNovelId;
				set((state) => ({
					scriptResults: { ...state.scriptResults, [chapterId]: { chapterId, segments } },
				}));
				// 剧本含整章全文，原生端写磁盘 novels/<novelId>/scripts/<chapterId>.json，网页端写 IndexedDB
				if (novelId) {
					if (isDiskPersistenceEnabled()) {
						void writeDiskFileNow(getNovelScriptPath(novelId, chapterId), JSON.stringify(segments));
					} else {
						void saveNovelText(scriptStorageKey(novelId, chapterId), JSON.stringify(segments));
					}
				}
			},

			getScriptResult: (chapterId) => get().scriptResults[chapterId],

			replaceNovelContent: (novelId, fullText, chapters, mark) => {
				logger.info('[novelStore]', `更新小说内容: id=${novelId}, 新增 ${mark.addedChapterTitles.length} 章, 变更 ${mark.modifiedChapterTitles.length} 章`);
				// 先落盘旧版待写入内容，避免旧内容稍后覆写新版本
				flushPendingSave();
				const state = get();
				const target = state.novels.find((n) => n.id === novelId);
				if (!target) return;
				const isCurrent = state.currentNovelId === novelId;
				const nextChapters = isCurrent ? chapters : state.chapters;
				const nextIndex = isCurrent
					? Math.max(0, Math.min(state.currentChapterIndex, Math.max(0, chapters.length - 1)))
					: state.currentChapterIndex;
				set({
					novels: state.novels.map((n) => (n.id === novelId ? { ...n, fullText } : n)),
					novelUpdateMarks: { ...state.novelUpdateMarks, [novelId]: mark },
					...(isCurrent ? { chapters: nextChapters, currentChapterIndex: nextIndex } : {}),
				});
				// 立即把新版本全文写入持久化存储（novels/<novelId>/<name>.txt）
				void saveNovelToStorage(novelId, `${target.name}.txt`, fullText);
				if (!isDiskPersistenceEnabled()) {
					void saveNovelText(getNovelStorageKey(target.name), fullText);
				}
			},

			removePendingEventChapters: (novelId, chapterTitles) =>
				set((state) => {
					const mark = state.novelUpdateMarks[novelId];
					if (!mark || chapterTitles.length === 0) return state;
					const done = new Set(chapterTitles);
					const pendingEventChapters = mark.pendingEventChapters.filter((title) => !done.has(title));
					if (pendingEventChapters.length === mark.pendingEventChapters.length) return state;
					return {
						novelUpdateMarks: {
							...state.novelUpdateMarks,
							[novelId]: { ...mark, pendingEventChapters },
						},
					};
				}),

			clearPendingEventChapters: (novelId) =>
				set((state) => {
					const mark = state.novelUpdateMarks[novelId];
					if (!mark || mark.pendingEventChapters.length === 0) return state;
					return {
						novelUpdateMarks: {
							...state.novelUpdateMarks,
							[novelId]: { ...mark, pendingEventChapters: [] },
						},
					};
				}),

			clearPendingCharacterChapters: (novelId) =>
				set((state) => {
					const mark = state.novelUpdateMarks[novelId];
					if (!mark || mark.pendingCharacterChapters.length === 0) return state;
					return {
						novelUpdateMarks: {
							...state.novelUpdateMarks,
							[novelId]: { ...mark, pendingCharacterChapters: [] },
						},
					};
				}),

			dismissCharacterUpdateBanner: (novelId) =>
				set((state) => {
					const mark = state.novelUpdateMarks[novelId];
					if (!mark || mark.characterBannerDismissed) return state;
					return {
						novelUpdateMarks: {
							...state.novelUpdateMarks,
							[novelId]: { ...mark, characterBannerDismissed: true },
						},
					};
				}),

			dismissEventUpdateBanner: (novelId) =>
				set((state) => {
					const mark = state.novelUpdateMarks[novelId];
					if (!mark || mark.eventBannerDismissed) return state;
					return {
						novelUpdateMarks: {
							...state.novelUpdateMarks,
							[novelId]: { ...mark, eventBannerDismissed: true },
						},
					};
				}),

			saveCache: () => {
				const now = Date.now();
				set((state) => ({
					novels: state.novels.map((n) => n.id === state.currentNovelId ? { ...n, lastCacheSaveTime: now } : n),
					lastCacheSaveTime: now,
				}));
			},

			saveCurrentNovel: () => {
				saveCurrentNovel(get());
			},

			/** 为当前章节保存一份修订前快照，供整章回滚 */
			saveChapterSnapshot: async (chapterId, errorCount = 0) => {
				const state = get();
				if (!state.currentNovelId) return;
				const chapter = state.chapters.find((ch) => ch.id === chapterId);
				if (!chapter || !chapter.content) return;
				await saveChapterSnapshot(
					state.currentNovelId,
					chapterId,
					chapter.title,
					chapter.content,
					errorCount,
				);
			},

			/** 将指定章节正文回滚到快照内容 */
			restoreChapterSnapshotContent: (chapterId, content) => {
				let restored = false;
				set((state) => {
					const chapters = state.chapters.map((ch) => {
						if (ch.id !== chapterId) return ch;
						restored = true;
						return { ...ch, content };
					});
					const novels = syncNovelsFromChapters(chapters, state.novels, state.currentNovelId);
					return { chapters, novels };
				});
				if (restored) scheduleNovelSave(get());
				return restored;
			},

			clearAllCache: () => {
				// 用户要清空全部数据，待写入内容一并丢弃
				cancelPendingSave();
				// 整章校对快照一并清空，避免残留孤儿数据
				void clearAllSnapshots();
				set({
					novels: [],
					currentNovelId: null,
					chapters: [],
					currentChapterIndex: 0,
					nextBookId: 1,
					proofreadStatus: {},
					scriptResults: {},
					novelUpdateMarks: {},
				});
			},

			refreshNovels: async () => {
				logger.info('[novelStore]', '刷新小说列表');
				const storedFiles = await loadNovelsFromStorage();
				// 读取失败（非"目录为空"）时保留现有书库，避免一次瞬时错误清空元数据
				if (storedFiles === null) {
					useUIStore.getState().showToast("读取小说目录失败，已保留当前书库", "error");
					return;
				}
				const existingNovels = get().novels;
				const existingNovelId = get().currentNovelId;

				if (storedFiles.length === 0) {
					set({ novels: [], currentNovelId: null, chapters: [], currentChapterIndex: 0, novelUpdateMarks: {} });
					return;
				}

				const loadedNovels: Novel[] = [];
				const seenNames = new Set<string>();
				for (const file of storedFiles) {
					const name = file.fileName.replace(/\.txt$/i, '');
					if (seenNames.has(name)) continue;
					seenNames.add(name);
					const existingNovel = existingNovels.find((n) => n.name === name || (!!file.novelId && n.id === file.novelId));
					loadedNovels.push({
						id: existingNovel?.id ?? file.novelId ?? generateId("novel"),
						name,
						author: existingNovel?.author,
						description: existingNovel?.description,
						status: existingNovel?.status,
						cover: existingNovel?.cover,
						tags: existingNovel?.tags,
						language: existingNovel?.language,
						fullText: existingNovel?.fullText ?? '',
						importedAt: existingNovel?.importedAt ?? Date.now(),
						chapters: existingNovel?.chapters ?? [],
					});
				}

				if (loadedNovels.length > 0) {
					let selectedId = existingNovelId;
					if (!loadedNovels.find((n) => n.id === existingNovelId)) {
						selectedId = loadedNovels[0].id;
					}
					// 清理已不存在小说的更新标记
					const validIds = new Set(loadedNovels.map((n) => n.id));
					const novelUpdateMarks = Object.fromEntries(
						Object.entries(get().novelUpdateMarks).filter(([id]) => validIds.has(id)),
					);
					set({
						novels: loadedNovels,
						currentNovelId: selectedId,
						novelUpdateMarks,
					});
				} else {
					set({ novels: [], currentNovelId: null, chapters: [], currentChapterIndex: 0, novelUpdateMarks: {} });
				}
			},
		}),
		{
			name: "novel-proofreader-novels",
			storage: createNovelScopedDiskStorage(novelsAdapter),
			version: 1,
			// 旧版本持久化数据结构可能缺字段，这里做最小校验，避免运行时空值崩溃
			migrate: (persistedState) => {
				const state = (persistedState ?? {}) as Partial<NovelState>;
				return {
					...state,
					novels: Array.isArray(state.novels) ? state.novels : [],
					chapters: Array.isArray(state.chapters) ? state.chapters : [],
					proofreadStatus: state.proofreadStatus ?? {},
					scriptResults: state.scriptResults ?? {},
					novelUpdateMarks: state.novelUpdateMarks ?? {},
				} as NovelState;
			},
			// 排除 fullText / chapters content / 剧本全文，避免 localStorage 溢出
			// 大文本通过 IndexedDB / Tauri FS 单独存储
			partialize: (state) => ({
				...state,
				// 剧本结果含每章全文副本，单独存 IndexedDB，不写入 localStorage
				scriptResults: {},
				// 清空 novels 中的 fullText，只保留元数据
				novels: state.novels.map(n => ({
					...n,
					fullText: "",
					chapters: n.chapters.map(ch => ({
						title: ch.title,
						content: "",
					})),
				})),
				// 清空当前章节内容，只保留结构
				chapters: state.chapters.map(ch => ({
					...ch,
					content: "",
				})),
			}),
		},
	),
);
