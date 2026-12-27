// ============================================================
// 角色类型与关系中文标签测试
// ============================================================
import { describe, expect, it } from "vitest";
import { getRelationshipLabel } from "../characterRoles";

describe("getRelationshipLabel 关系中文标签", () => {
	it("将单个及多个关系枚举转换为中文并保持顺序", () => {
		expect(getRelationshipLabel(["friend"])).toBe("朋友");
		expect(getRelationshipLabel(["father-son", "colleague"])).toBe("父子、同事");
	});

	it("优先显示自定义关系并去除首尾空白", () => {
		expect(getRelationshipLabel(["other"], "  战友  ")).toBe("战友");
		expect(getRelationshipLabel([], "搭档")).toBe("搭档");
		expect(getRelationshipLabel(["other"], "   ")).toBe("其他");
	});

	it("兼容空数据与未收录的中文关系", () => {
		expect(getRelationshipLabel(undefined)).toBe("");
		expect(getRelationshipLabel(["旧关系"])).toBe("旧关系");
	});
});
