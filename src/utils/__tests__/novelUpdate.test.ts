// ============================================================
// 小说更新比对工具测试
// ============================================================
import { describe, it, expect } from "vitest";
import { computeChapterDiff, createNovelUpdateMark, findChaptersByTitles } from "../novelUpdate";
import type { Chapter } from "../../types";

function makeChapter(id: number, title: string, body: string): Chapter {
	return {
		id,
		title,
		startIndex: 0,
		endIndex: body.length,
		content: `${title}\n${body}`,
	};
}

describe("computeChapterDiff", () => {
	it("识别末尾新增章节", () => {
		const oldChapters = [
			makeChapter(0, "第1章 开端", "正文一"),
			makeChapter(1, "第2章 发展", "正文二"),
		];
		const newChapters = [
			makeChapter(0, "第1章 开端", "正文一"),
			makeChapter(1, "第2章 发展", "正文二"),
			makeChapter(2, "第3章 结局", "正文三"),
		];
		const diff = computeChapterDiff(oldChapters, newChapters);
		expect(diff.added.map((c) => c.title)).toEqual(["第3章 结局"]);
		expect(diff.modified).toHaveLength(0);
		expect(diff.removed).toHaveLength(0);
		expect(diff.unchanged).toHaveLength(2);
	});

	it("识别内容变更章节", () => {
		const oldChapters = [
			makeChapter(0, "第1章 开端", "旧正文"),
			makeChapter(1, "第2章 发展", "正文二"),
		];
		const newChapters = [
			makeChapter(0, "第1章 开端", "修订后的正文"),
			makeChapter(1, "第2章 发展", "正文二"),
		];
		const diff = computeChapterDiff(oldChapters, newChapters);
		expect(diff.modified.map((c) => c.title)).toEqual(["第1章 开端"]);
		expect(diff.added).toHaveLength(0);
	});

	it("兼容中文数字与阿拉伯数字标题", () => {
		const oldChapters = [makeChapter(0, "第一章 开端", "正文一")];
		const newChapters = [makeChapter(0, "第1章 开端", "正文一")];
		const diff = computeChapterDiff(oldChapters, newChapters);
		expect(diff.added).toHaveLength(0);
		expect(diff.modified).toHaveLength(0);
		expect(diff.unchanged).toHaveLength(1);
	});

	it("章号一致但标题文案变化时视为变更", () => {
		const oldChapters = [makeChapter(0, "第1章 开端", "正文一")];
		const newChapters = [makeChapter(0, "第1章 初始", "正文一")];
		const diff = computeChapterDiff(oldChapters, newChapters);
		expect(diff.added).toHaveLength(0);
		expect(diff.modified.map((c) => c.title)).toEqual(["第1章 初始"]);
	});

	it("识别被移除的章节并忽略分卷项", () => {
		const oldChapters: Chapter[] = [
			{ id: 0, title: "第1卷 正文", startIndex: 0, endIndex: 10, content: "第1卷 正文", isVolume: true },
			makeChapter(1, "第1章 开端", "正文一"),
			makeChapter(2, "第2章 旧章", "正文二"),
		];
		const newChapters: Chapter[] = [
			{ id: 0, title: "第1卷 正文", startIndex: 0, endIndex: 10, content: "第1卷 正文", isVolume: true },
			makeChapter(1, "第1章 开端", "正文一"),
		];
		const diff = computeChapterDiff(oldChapters, newChapters);
		expect(diff.added).toHaveLength(0);
		expect(diff.modified).toHaveLength(0);
		expect(diff.removed.map((c) => c.title)).toEqual(["第2章 旧章"]);
	});
});

describe("createNovelUpdateMark", () => {
	it("新增与变更章节同时进入待分析列表", () => {
		const diff = computeChapterDiff(
			[makeChapter(0, "第1章 开端", "旧正文"), makeChapter(1, "第2章 发展", "正文二")],
			[
				makeChapter(0, "第1章 开端", "新正文"),
				makeChapter(1, "第2章 发展", "正文二"),
				makeChapter(2, "第3章 结局", "正文三"),
			],
		);
		const mark = createNovelUpdateMark(diff);
		expect(mark.previousChapterCount).toBe(2);
		expect(mark.chapterCount).toBe(3);
		expect(mark.addedChapterTitles).toEqual(["第3章 结局"]);
		expect(mark.modifiedChapterTitles).toEqual(["第1章 开端"]);
		expect(mark.pendingEventChapters).toEqual(["第3章 结局", "第1章 开端"]);
		expect(mark.pendingCharacterChapters).toEqual(["第3章 结局", "第1章 开端"]);
	});
});

describe("findChaptersByTitles", () => {
	it("按标题匹配章节并保持原始顺序", () => {
		const chapters = [
			makeChapter(0, "第1章 开端", "正文一"),
			makeChapter(1, "第2章 发展", "正文二"),
			makeChapter(2, "第3章 结局", "正文三"),
		];
		const result = findChaptersByTitles(chapters, ["第3章 结局", "第1章 开端"]);
		expect(result.map((c) => c.id)).toEqual([0, 2]);
	});
});
