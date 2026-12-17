// ============================================================
// 小说更新比对 — 比对旧版与新版章节，得出新增/变更/移除章节并生成更新标记
// ============================================================
import type { Chapter, NovelUpdateMark } from "../types";
import { findMatchedChapter, normalizeChapterTitle, parseChapterInfo } from "./chapterMatch";

/** 新旧章节比对结果 */
export interface ChapterDiffResult {
	/** 新版新增的章节（不含分卷） */
	added: Chapter[];
	/** 内容或标题有变更的章节（不含分卷，取新版章节对象） */
	modified: Chapter[];
	/** 新版中已移除的章节（不含分卷，取旧版章节对象） */
	removed: Chapter[];
	/** 内容未变化的章节（不含分卷，取新版章节对象） */
	unchanged: Chapter[];
}

interface MatchableOldChapter {
	chapter: Chapter;
	used: boolean;
	normalizedTitle: string;
	info: ReturnType<typeof parseChapterInfo>;
}

/** 标题归一化：统一中文数字为阿拉伯数字并去除空白，便于比较 */
function compactTitle(title: string): string {
	return normalizeChapterTitle(title).replace(/\s+/g, "");
}

/** 提取章节正文（去掉首行章节标题），并统一换行与空白，避免排版差异误判为内容变更 */
function normalizeChapterBody(chapter: Chapter): string {
	let body = chapter.content.replace(/\r\n/g, "\n");
	const leadingTrimmed = body.replace(/^[\s\u3000]+/, "");
	const firstLineEnd = leadingTrimmed.indexOf("\n");
	const firstLine = (firstLineEnd >= 0 ? leadingTrimmed.slice(0, firstLineEnd) : leadingTrimmed).trim();
	// 章节内容通常以章节标题行开头，比对时剔除标题行
	if (firstLine === chapter.title) {
		body = firstLineEnd >= 0 ? leadingTrimmed.slice(firstLineEnd + 1) : "";
	} else {
		body = leadingTrimmed;
	}
	return body.replace(/[ \t\u3000]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

/** 在未使用的旧章节中查找与新版章节对应的章节 */
function matchOldChapter(item: MatchableOldChapter[], next: Chapter, nextNormalizedTitle: string): MatchableOldChapter | undefined {
	// 1. 归一化标题完全一致
	const byTitle = item.find((old) => !old.used && old.normalizedTitle === nextNormalizedTitle);
	if (byTitle) return byTitle;

	// 2. 按卷号 + 章号匹配（兼容标题文案变化）
	const nextInfo = parseChapterInfo(next.title);
	if (nextInfo.hasChapter) {
		const byVolumeAndChapter = item.find((old) => {
			if (old.used || !old.info.hasChapter) return false;
			if (old.info.chapterNum !== nextInfo.chapterNum) return false;
			if (old.info.hasVolume && nextInfo.hasVolume) {
				return old.info.volumeNum === nextInfo.volumeNum;
			}
			// 仅一侧含卷信息时放宽匹配，避免分卷写法差异导致整章误判为新增
			return true;
		});
		if (byVolumeAndChapter) return byVolumeAndChapter;
		return undefined;
	}

	// 3. 无“第X章”写法时，按标题包含关系匹配（如纯标题“开端”）
	if (nextNormalizedTitle.length >= 2) {
		const normalizedNext = normalizeChapterTitle(next.title);
		return item.find((old) => {
			if (old.used) return false;
			const normalizedOld = normalizeChapterTitle(old.chapter.title);
			return normalizedOld.includes(normalizedNext) || normalizedNext.includes(normalizedOld);
		});
	}

	return undefined;
}

/**
 * 比对旧版与新版章节列表，识别新增、修改、移除的章节。
 * 分卷项不参与比对；章节内容比对会忽略标题行与空白排版差异。
 */
export function computeChapterDiff(oldChapters: Chapter[], newChapters: Chapter[]): ChapterDiffResult {
	const oldItems: MatchableOldChapter[] = oldChapters
		.filter((ch) => !ch.isVolume)
		.map((chapter) => ({
			chapter,
			used: false,
			normalizedTitle: compactTitle(chapter.title),
			info: parseChapterInfo(chapter.title),
		}));

	const added: Chapter[] = [];
	const modified: Chapter[] = [];
	const unchanged: Chapter[] = [];

	const newBodyChapters = newChapters.filter((ch) => !ch.isVolume);
	for (const next of newBodyChapters) {
		const nextNormalizedTitle = compactTitle(next.title);
		const matched = matchOldChapter(oldItems, next, nextNormalizedTitle);

		if (!matched) {
			added.push(next);
			continue;
		}

		matched.used = true;
		const oldNormalizedTitle = compactTitle(matched.chapter.title);
		const contentChanged = normalizeChapterBody(matched.chapter) !== normalizeChapterBody(next);
		const titleChanged = oldNormalizedTitle !== nextNormalizedTitle;
		if (contentChanged || titleChanged) {
			modified.push(next);
		} else {
			unchanged.push(next);
		}
	}

	const removed = oldItems.filter((old) => !old.used).map((old) => old.chapter);

	return { added, modified, removed, unchanged };
}

/** 根据章节比对结果生成持久化的更新标记 */
export function createNovelUpdateMark(diff: ChapterDiffResult): NovelUpdateMark {
	const addedChapterTitles = diff.added.map((ch) => ch.title);
	const modifiedChapterTitles = diff.modified.map((ch) => ch.title);
	const pendingTitles = [...addedChapterTitles, ...modifiedChapterTitles];
	return {
		updatedAt: Date.now(),
		previousChapterCount: diff.modified.length + diff.unchanged.length + diff.removed.length,
		chapterCount: diff.added.length + diff.modified.length + diff.unchanged.length,
		addedChapterTitles,
		modifiedChapterTitles,
		removedChapterTitles: diff.removed.map((ch) => ch.title),
		pendingEventChapters: [...pendingTitles],
		pendingCharacterChapters: [...pendingTitles],
	};
}

/** 按章节标题在章节列表中定位章节（用于把更新标记映射回当前章节结构） */
export function findChaptersByTitles(chapters: Chapter[], titles: string[]): Chapter[] {
	if (titles.length === 0) return [];
	const result: Chapter[] = [];
	const seen = new Set<number>();
	const nonVolumeChapters = chapters.filter((ch) => !ch.isVolume);
	for (const title of titles) {
		const normalized = compactTitle(title);
		const matched =
			nonVolumeChapters.find((ch) => ch.title === title) ??
			nonVolumeChapters.find((ch) => compactTitle(ch.title) === normalized) ??
			findMatchedChapter(chapters, title);
		if (matched && !matched.isVolume && !seen.has(matched.id)) {
			seen.add(matched.id);
			result.push(matched);
		}
	}
	// 保持章节在列表中的原始顺序
	result.sort((a, b) => a.id - b.id);
	return result;
}
