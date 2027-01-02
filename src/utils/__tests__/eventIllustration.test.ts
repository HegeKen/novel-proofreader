// ============================================================
// 事件配图生成单元测试 — 提示词拼接、参考图压缩与图生图参考选取
// ============================================================
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarConfig, CharacterInfo } from "../../types";

const mocks = vi.hoisted(() => ({
	generateImage: vi.fn(),
	compressReferenceImageDataUrl: vi.fn(),
}));

vi.mock("../avatarGenerator", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../avatarGenerator")>();
	return {
		...actual,
		generateImage: mocks.generateImage,
		compressReferenceImageDataUrl: mocks.compressReferenceImageDataUrl,
	};
});

import {
	buildEventIllustrationPrompt,
	EVENT_IMAGE_MAX_SIDE,
	EVENT_IMAGE_REFERENCE_DENOISE,
	findEventReferenceCandidates,
	findEventReferenceImage,
	generateEventIllustration,
} from "../eventIllustration";

function makeCharacter(overrides: Partial<CharacterInfo>): CharacterInfo {
	return {
		id: "c1",
		name: "林雪",
		gender: "female",
		...overrides,
	};
}

const avatarConfig: AvatarConfig = {
	service: "nightmare",
	endpoint: "http://127.0.0.1:8820",
	stylePrompt: "photorealistic portrait",
	negativePrompt: "lowres",
	coverStylePrompt: "cinematic cover art",
	steps: 4,
	cfgScale: 1,
	width: 512,
	height: 512,
	shotType: "portrait",
	seed: -1,
	comfyCheckpoint: "",
	comfyWorkflowJson: "",
	localDreamScheduler: "dpm",
	nightmareToken: "",
	nightmareModel: "",
};

beforeEach(() => {
	mocks.generateImage.mockReset();
	mocks.compressReferenceImageDataUrl.mockReset();
});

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

	it("收集全部有图角色作为候选，供多角色事件选择参考图", () => {
		const c1 = makeCharacter({ id: "c1", name: "林雪", avatar: "av1" });
		const c2 = makeCharacter({ id: "c2", name: "张三", avatarShots: { fullBody: "fb2" } });
		const noImage = makeCharacter({ id: "c3", name: "无图角色" });
		expect(findEventReferenceCandidates([noImage, c1, c2])).toEqual([
			{ character: c1, image: "av1" },
			{ character: c2, image: "fb2" },
		]);
		expect(findEventReferenceCandidates([noImage])).toEqual([]);
	});
});

describe("buildEventIllustrationPrompt", () => {
	it("以事件标题和内容为核心提示词，不再拼接角色外貌描述", () => {
		const prompt = buildEventIllustrationPrompt(
			{ title: "青云门拜师", description: "林雪在青云大殿正式拜师。" },
			"cinematic scene art",
		);
		expect(prompt).toContain("cinematic scene art");
		expect(prompt).toContain("事件标题：青云门拜师");
		expect(prompt).toContain("事件内容：林雪在青云大殿正式拜师。");
		expect(prompt).not.toContain("characters in the scene");
		expect(prompt).toContain("story illustration");
		expect(prompt).toContain("vertical 3:4 scene composition");
		expect(prompt).toContain("cinematic full scene of the event");
		expect(prompt).not.toContain("portrait scene composition");
		expect(prompt).not.toContain("landscape orientation");
	});

	it("内容为空时仅保留标题；标题为空时仅保留内容", () => {
		const titleOnly = buildEventIllustrationPrompt({ title: "夜袭敌营", description: "" }, "style");
		expect(titleOnly).toContain("事件标题：夜袭敌营");
		expect(titleOnly).not.toContain("事件内容：");

		const descOnly = buildEventIllustrationPrompt({ title: "", description: "敌营火光冲天" }, "style");
		expect(descOnly).toContain("事件内容：敌营火光冲天");
		expect(descOnly).not.toContain("事件标题：");
	});

	it("将其余角色以文字描述补充进提示词", () => {
		const prompt = buildEventIllustrationPrompt({ title: "大殿对峙", description: "两人在大殿针锋相对" }, "style", [
			makeCharacter({ id: "c1", name: "林雪", age: "二十岁", appearance: "长发白衣", identity: "剑客" }),
			makeCharacter({ id: "c2", name: "张三", gender: "male", identity: "掌门" }),
		]);
		expect(prompt).toContain("其他出场角色：woman (林雪): 二十岁, 长发白衣, 剑客; man (张三): 掌门");
	});
});

describe("generateEventIllustration", () => {
	it("将参考图压缩为 512px data URL，并以标题和内容调用生图", async () => {
		mocks.compressReferenceImageDataUrl.mockResolvedValue("data:image/jpeg;base64,COMPRESSED");
		mocks.generateImage.mockResolvedValue({ dataUrl: "data:image/jpeg;base64,OUTPUT" });

		const character = makeCharacter({ avatar: "data:image/png;base64,RAW" });
		const result = await generateEventIllustration(avatarConfig, {
			event: { title: "青云门拜师", description: "林雪在青云大殿正式拜师。" },
			characters: [character],
			negativePrompt: "blurry",
		});

		expect(mocks.compressReferenceImageDataUrl).toHaveBeenCalledWith(
			"data:image/png;base64,RAW",
			EVENT_IMAGE_MAX_SIDE,
		);
		expect(EVENT_IMAGE_MAX_SIDE).toBe(512);
		expect(result).toEqual({ dataUrl: "data:image/jpeg;base64,OUTPUT", referenceUsed: true });

		const request = mocks.generateImage.mock.calls[0][1] as {
			prompt: string;
			negativePrompt: string;
			referenceImageDataUrl?: string;
			width: number;
			height: number;
			aspectRatio: string;
			denoiseStrength?: number;
		};
		expect(request.referenceImageDataUrl).toBe("data:image/jpeg;base64,COMPRESSED");
		expect(request.prompt).toContain("事件标题：青云门拜师");
		expect(request.prompt).toContain("事件内容：林雪在青云大殿正式拜师。");
		expect(request.width).toBe(512);
		expect(request.height).toBe(680);
		expect(request.aspectRatio).toBe("3:4");
		expect(request.denoiseStrength).toBe(EVENT_IMAGE_REFERENCE_DENOISE);
		expect(EVENT_IMAGE_REFERENCE_DENOISE).toBe(0.9);
		expect(request.negativePrompt).toContain("landscape orientation");
		expect(request.negativePrompt).toContain("solo portrait");
	});

	it("多角色时按用户确认的参考角色推送，其余角色写入提示词", async () => {
		mocks.compressReferenceImageDataUrl.mockResolvedValue("data:image/jpeg;base64,CHOSEN");
		mocks.generateImage.mockResolvedValue({ dataUrl: "data:image/jpeg;base64,OUTPUT" });

		const c1 = makeCharacter({ id: "c1", name: "林雪", avatar: "data:image/png;base64,AV1", appearance: "长发白衣" });
		const c2 = makeCharacter({ id: "c2", name: "张三", gender: "male", avatar: "data:image/png;base64,AV2", appearance: "青袍" });
		await generateEventIllustration(avatarConfig, {
			event: { title: "大殿对峙", description: "两人在大殿针锋相对" },
			characters: [c1, c2],
			referenceCharacterId: "c2",
			negativePrompt: "",
		});

		expect(mocks.compressReferenceImageDataUrl).toHaveBeenCalledWith(
			"data:image/png;base64,AV2",
			EVENT_IMAGE_MAX_SIDE,
		);
		const request = mocks.generateImage.mock.calls[0][1] as {
			prompt: string;
			referenceImageDataUrl?: string;
		};
		expect(request.referenceImageDataUrl).toBe("data:image/jpeg;base64,CHOSEN");
		expect(request.prompt).toContain("其他出场角色：woman (林雪): 长发白衣");
		expect(request.prompt).not.toContain("man (张三)");
	});

	it("角色没有可用图片时不传参考图、不触发压缩", async () => {
		mocks.generateImage.mockResolvedValue({ dataUrl: "data:image/jpeg;base64,OUTPUT" });
		const result = await generateEventIllustration(avatarConfig, {
			event: { title: "夜袭敌营", description: "火光冲天" },
			characters: [makeCharacter({})],
			negativePrompt: "",
		});
		expect(mocks.compressReferenceImageDataUrl).not.toHaveBeenCalled();
		const request = mocks.generateImage.mock.calls[0][1] as {
			referenceImageDataUrl?: string;
			denoiseStrength?: number;
		};
		expect(request.referenceImageDataUrl).toBeUndefined();
		expect(request.denoiseStrength).toBeUndefined();
		expect(result.referenceUsed).toBe(false);
	});
});
