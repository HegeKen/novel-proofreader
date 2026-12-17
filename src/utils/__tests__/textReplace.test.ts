// 敏感词替换匹配辅助函数测试
import { describe, it, expect, afterEach } from "vitest";
import { applyWordReplacements, findWordReplacementMatches } from "../textReplace";
import { useWordReplacementStore } from "../../stores/wordReplacementStore";

afterEach(() => {
	useWordReplacementStore.setState({ enabled: true, replacements: [] });
});

describe("findWordReplacementMatches", () => {
	it("仅返回文本中命中的有效规则", () => {
		const matches = findWordReplacementMatches("这是一段敏感内容，提到敏感词。", [
			{ original: " 敏感 ", replacement: " 温和 " },
			{ original: "敏感词", replacement: "关键词" },
			{ original: "不存在", replacement: "随便" },
		]);
		expect(matches).toEqual([
			{ original: "敏感", replacement: "温和" },
			{ original: "敏感词", replacement: "关键词" },
		]);
	});

	it("忽略空规则与原文替换为相同内容的规则", () => {
		const matches = findWordReplacementMatches("测试文本", [
			{ original: "", replacement: "空" },
			{ original: "测试", replacement: "  " },
			{ original: "测试", replacement: "测试" },
			{ original: "文本", replacement: "内容" },
		]);
		expect(matches).toEqual([{ original: "文本", replacement: "内容" }]);
	});

	it("无命中时返回空数组", () => {
		expect(findWordReplacementMatches("普通文本", [{ original: "敏感", replacement: "温和" }])).toEqual([]);
	});
});

describe("applyWordReplacements 按词跳过", () => {
	it("仅跳过指定词，其余规则照常替换", () => {
		useWordReplacementStore.setState({
			enabled: true,
			replacements: [
				{ id: "r1", original: "敏感", replacement: "温和" },
				{ id: "r2", original: "内容", replacement: "数据" },
			],
		});
		expect(applyWordReplacements("这是敏感内容。", new Set(["敏感"]))).toBe("这是敏感数据。");
		expect(applyWordReplacements("这是敏感内容。", new Set(["敏感", "内容"]))).toBe("这是敏感内容。");
	});
});
