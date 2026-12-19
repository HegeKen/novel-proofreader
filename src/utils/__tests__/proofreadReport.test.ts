// ============================================================
// 校对报告生成测试 — 覆盖汇总、排序、Markdown/CSV 渲染
// ============================================================
import { describe, it, expect } from "vitest";
import type { Chapter, ParagraphResult } from "../../types";
import {
	buildProofreadReport,
	renderReportMarkdown,
	renderReportCsv,
	buildReportFileName,
} from "../proofreadReport";

function makeChapter(id: number, title: string, content: string): Chapter {
	return { id, title, startIndex: 0, endIndex: content.length, content };
}

function makeParagraph(paragraphIndex: number, text: string, errors: ParagraphResult["errors"]): ParagraphResult {
	return { paragraphIndex, originalText: text, errors, status: "done" };
}

function makeError(overrides: Partial<ParagraphResult["errors"][number]> = {}) {
	return {
		id: "e1",
		startIndex: 0,
		endIndex: 2,
		errorType: "typo" as const,
		suggestion: "错别字",
		originalText: "倾盘",
		correctedText: "倾盆",
		applied: false,
		skipped: false,
		...overrides,
	};
}

const chapters = [makeChapter(0, "第一章 风起", "倾盘大雨。"), makeChapter(1, "第二章 云涌", "风平浪静。")];

describe("buildProofreadReport", () => {
	it("仅汇总当前小说的校对结果", () => {
		const results = {
			"n1:0": [makeParagraph(0, "倾盘大雨。", [makeError()])],
			"n2:0": [makeParagraph(0, "别的小说的错误。", [makeError({ id: "e2" })])],
		};
		const report = buildProofreadReport(results, "n1", chapters, "测试小说");
		expect(report.totalErrors).toBe(1);
		expect(report.entries[0].chapterTitle).toBe("第一章 风起");
	});

	it("统计采纳、忽略与待处理数量", () => {
		const results = {
			"n1:0": [
				makeParagraph(0, "文本。", [
					makeError({ id: "a", applied: true }),
					makeError({ id: "b", skipped: true }),
					makeError({ id: "c" }),
				]),
			],
		};
		const report = buildProofreadReport(results, "n1", chapters, "测试小说");
		expect(report.appliedCount).toBe(1);
		expect(report.skippedCount).toBe(1);
		expect(report.pendingCount).toBe(1);
	});

	it("按类型与章节统计", () => {
		const results = {
			"n1:0": [
				makeParagraph(0, "倾盘大雨。", [
					makeError({ id: "a", errorType: "typo" }),
					makeError({ id: "b", errorType: "punctuation" }),
				]),
			],
			"n1:1": [makeParagraph(0, "风平浪静。", [makeError({ id: "c", errorType: "typo" })])],
		};
		const report = buildProofreadReport(results, "n1", chapters, "测试小说");
		expect(report.byType).toEqual({ typo: 2, punctuation: 1 });
		expect(report.byChapter).toEqual([
			{ chapterTitle: "第一章 风起", count: 2 },
			{ chapterTitle: "第二章 云涌", count: 1 },
		]);
	});

	it("条目按章节、段落、位置排序", () => {
		const results = {
			"n1:1": [makeParagraph(0, "后文。", [makeError({ id: "b", startIndex: 0 })])],
			"n1:0": [
				makeParagraph(0, "前文。", [makeError({ id: "a", startIndex: 5 })]),
				makeParagraph(1, "后文。", [makeError({ id: "c", startIndex: 0 })]),
			],
		};
		const report = buildProofreadReport(results, "n1", chapters, "测试小说");
		expect(report.entries.map((e) => e.error.id)).toEqual(["a", "c", "b"]);
	});

	it("生成错误位置的上下文片段", () => {
		const results = {
			"n1:0": [makeParagraph(0, "倾盘大雨下了整夜，地面全是积水。", [makeError({ startIndex: 0, endIndex: 2 })])],
		};
		const report = buildProofreadReport(results, "n1", chapters, "测试小说");
		expect(report.entries[0].context).toContain("倾盘");
	});

	it("无章节标题时回退到第 N 章", () => {
		const results = { "n1:5": [makeParagraph(0, "x", [makeError()])] };
		const report = buildProofreadReport(results, "n1", chapters, "测试小说");
		expect(report.entries[0].chapterTitle).toBe("第 6 章");
	});

	it("空结果生成空报告", () => {
		const report = buildProofreadReport({}, "n1", chapters, "测试小说");
		expect(report.totalErrors).toBe(0);
		expect(report.entries).toEqual([]);
	});
});

describe("renderReportMarkdown", () => {
	it("包含标题、汇总与问题清单", () => {
		const results = {
			"n1:0": [makeParagraph(0, "倾盘大雨。", [makeError({ id: "a" })])],
		};
		const report = buildProofreadReport(results, "n1", chapters, "测试小说", Date.parse("2026-01-02T03:04:05"));
		const md = renderReportMarkdown(report);
		expect(md).toContain("# 《测试小说》校对报告");
		expect(md).toContain("错误总数：1 处");
		expect(md).toContain("## 错误类型分布");
		expect(md).toContain("- 错别字：1 处");
		expect(md).toContain("## 章节分布");
		expect(md).toContain("### 第一章 风起");
		expect(md).toContain("- **错别字**");
		expect(md).toContain("- 建议：倾盆");
	});

	it("无错误时输出空态提示", () => {
		const report = buildProofreadReport({}, "n1", chapters, "测试小说");
		expect(renderReportMarkdown(report)).toContain("本次校对未发现问题");
	});

	it("已采纳与已忽略状态正确标注", () => {
		const results = {
			"n1:0": [
				makeParagraph(0, "x。", [
					makeError({ id: "a", applied: true }),
					makeError({ id: "b", skipped: true }),
				]),
			],
		};
		const md = renderReportMarkdown(buildProofreadReport(results, "n1", chapters, "测试小说"));
		expect(md).toContain("已采纳");
		expect(md).toContain("已忽略");
	});
});

describe("renderReportCsv", () => {
	it("输出表头与数据行", () => {
		const results = { "n1:0": [makeParagraph(0, "倾盘大雨。", [makeError({ id: "a" })])] };
		const csv = renderReportCsv(buildProofreadReport(results, "n1", chapters, "测试小说"));
		expect(csv).toContain("章节");
		expect(csv).toContain("第一章 风起");
		expect(csv).toContain("倾盘");
		expect(csv).toContain("倾盆");
	});

	it("字段中的引号被正确转义", () => {
		const results = {
			"n1:0": [
				makeParagraph(0, "他说\"你好\"。", [makeError({ id: "a", originalText: '他说"你好"' })]),
			],
		};
		const csv = renderReportCsv(buildProofreadReport(results, "n1", chapters, "测试小说"));
		expect(csv).toContain('他说""你好""');
	});
});

describe("buildReportFileName", () => {
	it("清洗非法字符并附带时间戳", () => {
		expect(buildReportFileName("我的/小说", "md", new Date(2026, 0, 2, 3, 4, 5))).toBe(
			"我的_小说-校对报告-20260102-030405.md",
		);
	});

	it("清洗后为空时回退到 novel", () => {
		expect(buildReportFileName("///", "csv", new Date(2026, 0, 2, 3, 4, 5))).toBe(
			"novel-校对报告-20260102-030405.csv",
		);
	});
});
