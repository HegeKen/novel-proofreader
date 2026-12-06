import { describe, it, expect } from "vitest";
import { diffChars, diffLines, diffLinesFine, getDiffStats } from "../textDiff";

describe("diffChars", () => {
	it("相同文本只有 equal 片段", () => {
		const parts = diffChars("测试文本", "测试文本");
		expect(parts).toEqual([{ type: "equal", text: "测试文本" }]);
	});

	it("能识别单字增删", () => {
		const parts = diffChars("他说道。", "他说道了。");
		expect(parts.some((p) => p.type === "added" && p.text === "了")).toBe(true);
		expect(parts.some((p) => p.type === "equal")).toBe(true);
	});

	it("超长文本直接整段返回 removed/added", () => {
		const long = "字".repeat(2500);
		const parts = diffChars(long, `${long}尾`);
		expect(parts).toHaveLength(2);
		expect(parts[0].type).toBe("removed");
		expect(parts[1].type).toBe("added");
	});
});

describe("diffLines", () => {
	it("相同文本全部为 equal 行", () => {
		const lines = diffLines("第一行\n第二行", "第一行\n第二行");
		expect(lines.map((l) => l.type)).toEqual(["equal", "equal"]);
		expect(lines[1].lineNumberNew).toBe(2);
	});

	it("能识别删除行", () => {
		const lines = diffLines("第一行\n第二行", "第一行");
		expect(lines.map((l) => l.type)).toEqual(["equal", "removed"]);
		expect(lines[1].lineNumberOld).toBe(2);
		expect(lines[1].lineNumberNew).toBeNull();
	});

	it("单行修改会合并为 modified 并给出逐字 diff", () => {
		const lines = diffLines("他是一名学生", "他是一位学生");
		expect(lines).toHaveLength(1);
		expect(lines[0].type).toBe("modified");
	});

	it("统一处理 CRLF 与 CR 换行", () => {
		const lines = diffLines("第一行\r\n第二行", "第一行\n第二行");
		expect(lines.every((l) => l.type === "equal")).toBe(true);
	});
});

describe("diffLines 超长文本降级", () => {
	it("行数超过上限时快速返回块级对比结果", () => {
		const base = Array.from({ length: 2100 }, (_, i) => `第 ${i} 行内容`);
		const changed = [...base];
		changed[1000] = "被修改的一行";

		const startedAt = Date.now();
		const lines = diffLines(base.join("\n"), changed.join("\n"));
		const elapsed = Date.now() - startedAt;

		// 降级路径应该是毫秒级，不应出现 O(n*m) 的卡顿
		expect(elapsed).toBeLessThan(200);
		expect(lines.some((l) => l.type === "removed")).toBe(true);
		expect(lines.some((l) => l.type === "added")).toBe(true);
		// 公共前后缀仍保持 equal
		expect(lines[0].type).toBe("equal");
		expect(lines[lines.length - 1].type).toBe("equal");
	});
});

describe("diffLinesFine", () => {
	it("位置相近的删除/新增行会被配对为 modified", () => {
		const lines = diffLinesFine("他说道：走吧。", "他说道：快走吧。");
		expect(lines).toHaveLength(1);
		expect(lines[0].type).toBe("modified");
	});

	it("大量互不相似差异行时不会退化为全量两两比较", () => {
		const oldText = Array.from({ length: 300 }, (_, i) => `甲${i}`).join("\n");
		const newText = Array.from({ length: 300 }, (_, i) => `乙${i}`).join("\n");

		const startedAt = Date.now();
		const lines = diffLinesFine(oldText, newText);
		const elapsed = Date.now() - startedAt;

		expect(elapsed).toBeLessThan(1000);
		const stats = getDiffStats(lines);
		expect(stats.totalLines).toBeGreaterThan(0);
	});
});
