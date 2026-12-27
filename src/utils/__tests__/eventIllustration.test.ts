// ============================================================
// 事件配图生成单元测试 — 提示词拼接与图生图参考选取
// ============================================================
import { describe, expect, it } from "vitest";
import { buildEventIllustrationPrompt, findEventReferenceImage } from "../eventIllustration";
import type { CharacterInfo } from "../../types";

function makeCharacter(overrides: Partial<CharacterInfo>): CharacterInfo {
	return {
		id: "c1",
		name: "林雪",
		gender: "female",
		...overrides,
	};
}

describe("findEventReferenceImage", () => {
	it("按全身 > 半身 > 头像 > 三视图优先选取第一个有图角色的参考图", () => {
		const fullBody = makeCharacter({ avatarShots: { fullBody: "fb", halfBody: "hb", portrait: "pt" } });
		expect(findEventReferenceImage([fullBody])).toBe("fb");

		const halfBodyOnly = makeCharacter({ avatarShots: { halfBody: "hb", portrait: "pt" } });
		expect(findEventReferenceImage([halfBodyOnly])).toBe("hb");

		const avatarOnly = makeCharacter({ avatar: "av" });
		expect(findEventReferenceImage([avatarOnly])).toBe("av");

		const threeViewOnly = makeCharacter({ avatarShots: { threeView: "tv" } });
		expect(findEventReferenceImage([threeViewOnly])).toBe("tv");
	});

	it("跳过没有生成图的角色，取第一个有图的角色；全部无图返回 null", () => {
		const noImage = makeCharacter({ id: "c0", name: "无图角色" });
		const withImage = makeCharacter({ id: "c1", name: "有图角色", avatarShots: { halfBody: "hb" } });
		expect(findEventReferenceImage([noImage, withImage])).toBe("hb");
		expect(findEventReferenceImage([noImage])).toBeNull();
		expect(findEventReferenceImage([])).toBeNull();
	});
});

describe("buildEventIllustrationPrompt", () => {
	it("拼接画风基底、角色外貌与事件场景描述", () => {
		const prompt = buildEventIllustrationPrompt(
			{ title: "青云门拜师", description: "林雪在青云大殿正式拜师。" },
			[
				makeCharacter({
					age: "二十岁",
					appearance: "长发白衣",
					identity: "剑客",
				}),
			],
			"cinematic scene art",
		);
		expect(prompt).toContain("cinematic scene art");
		expect(prompt).toContain("woman (林雪): 二十岁, 长发白衣, 剑客");
		expect(prompt).toContain("scene: 林雪在青云大殿正式拜师。");
		expect(prompt).toContain("story illustration");
		expect(prompt).toContain("landscape orientation");
	});

	it("描述为空时用事件标题兜底；无涉及角色时不含角色段", () => {
		const prompt = buildEventIllustrationPrompt(
			{ title: "夜袭敌营", description: "" },
			[],
			"style",
		);
		expect(prompt).toContain("scene about: 夜袭敌营");
		expect(prompt).not.toContain("characters in the scene");
	});
});
