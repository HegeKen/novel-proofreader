// ============================================================
// avatarGenerator 单元测试 — 地址规范化、提示词、工作流与协议错误处理
// ============================================================
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AVATAR_CONFIG } from "../../stores/avatarConfigStore";
import {
	DEFAULT_COMFYUI_ENDPOINT,
	DEFAULT_IMG2IMG_DENOISE,
	DEFAULT_LOCAL_DREAM_ENDPOINT,
	LOCAL_DREAM_REFERENCE_MAX_SIDE,
	buildAvatarPrompt,
	buildComfyWorkflow,
	buildCoverPrompt,
	buildCoverReferenceCandidates,
	buildShotNegativePrompt,
	buildShotPrompt,
	createIncrementalSseParser,
	fillComfyWorkflowPlaceholders,
	findCharacterReferenceImage,
	findFirstImage,
	findCharactersMentionedInOverview,
	findImg2ImgReference,
	generateAvatar,
	normalizeAvatarEndpoint,
	parseSseDataPayloads,
	prepareLocalDreamReferenceImage,
	resolveAvatarDimensions,
	getDefaultAvatarEndpoint,
	resolveCoverDimensions,
	resolveEndpointForServiceChange,
	resolveImg2ImgDenoise,
	testAvatarService,
} from "../avatarGenerator";
import type { AvatarGenerateParams, ComfyWorkflowParams } from "../avatarGenerator";
import type { AvatarConfig } from "../../types";
import { STORE_DISK_PATHS } from "../diskPersistence";

const baseParams: AvatarGenerateParams = {
	prompt: "photorealistic portrait, woman",
	negativePrompt: "lowres",
	seed: 42,
	shotType: "portrait",
	steps: 20,
	cfgScale: 7,
};

const workflowParams: ComfyWorkflowParams = {
	prompt: "photorealistic portrait, woman",
	negativePrompt: "lowres",
	seed: 42,
	width: 512,
	height: 512,
	steps: 20,
	cfgScale: 7,
};

function jsonResponse(body: unknown, status = 200, contentType = "application/json"): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": contentType },
	});
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function makeJpegBytes(width: number, height: number): Uint8Array {
	const bytes = new Uint8Array(20);
	bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08], 0);
	bytes[7] = (height >> 8) & 0xff;
	bytes[8] = height & 0xff;
	bytes[9] = (width >> 8) & 0xff;
	bytes[10] = width & 0xff;
	bytes.set([0xff, 0xd9], 18);
	return bytes;
}

function bytesToDataUrl(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return `data:image/jpeg;base64,${btoa(binary)}`;
}

class LoadingImage {
	naturalWidth: number;
	naturalHeight: number;
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;

	constructor(width: number, height: number) {
		this.naturalWidth = width;
		this.naturalHeight = height;
	}

	set src(_value: string) {
		queueMicrotask(() => this.onload?.());
	}
}

describe("normalizeAvatarEndpoint", () => {
	it("补全缺失的协议并去掉末尾斜杠", () => {
		expect(normalizeAvatarEndpoint("192.168.1.100:8188/")).toBe("http://192.168.1.100:8188");
		expect(normalizeAvatarEndpoint("  https://comfy.local:8443/// ")).toBe("https://comfy.local:8443");
		expect(normalizeAvatarEndpoint("")).toBe("");
	});
});

describe("buildAvatarPrompt", () => {
	it("拼接写实风格前缀、真人性别描述与角色档案", () => {
		const result = buildAvatarPrompt(
			{ name: "林雪", gender: "female", age: "二十岁", appearance: "长发白衣" },
			"photorealistic photo",
			"anime, lowres, text",
		);
		expect(result.prompt).toContain("photorealistic photo");
		expect(result.prompt).toContain("woman");
		expect(result.prompt).not.toContain("1girl");
		expect(result.prompt).toContain("二十岁");
		expect(result.prompt).toContain("长发白衣");
		expect(result.negativePrompt).toBe("anime, lowres, text");
	});

	it("未知性别使用 person 且空画风不产生多余分隔符", () => {
		const result = buildAvatarPrompt({ name: "神秘人", gender: "other" }, "  ", "");
		expect(result.prompt).toBe("person");
		expect(result.prompt).not.toContain(", ,");
	});

	it("默认配置为拟真写实风格，不包含 anime 正向标签", () => {
		expect(DEFAULT_AVATAR_CONFIG.stylePrompt.toLowerCase()).not.toContain("anime");
		expect(DEFAULT_AVATAR_CONFIG.stylePrompt).toContain("photorealistic");
		expect(DEFAULT_AVATAR_CONFIG.negativePrompt).toContain("anime");
		expect(DEFAULT_AVATAR_CONFIG.negativePrompt).toContain("cartoon");
		expect(DEFAULT_AVATAR_CONFIG.coverStylePrompt.toLowerCase()).not.toContain("anime");
	});
});

describe("服务地址默认值切换", () => {
	it("两种服务有各自的默认地址", () => {
		expect(DEFAULT_COMFYUI_ENDPOINT).toBe("http://127.0.0.1:8188");
		expect(DEFAULT_LOCAL_DREAM_ENDPOINT).toBe("http://127.0.0.1:8081");
		expect(getDefaultAvatarEndpoint("comfyui")).toBe(DEFAULT_COMFYUI_ENDPOINT);
		expect(getDefaultAvatarEndpoint("localdream")).toBe(DEFAULT_LOCAL_DREAM_ENDPOINT);
	});

	it("切换到 LocalDream 时把默认 ComfyUI 地址或空地址替换为 8081", () => {
		expect(resolveEndpointForServiceChange(DEFAULT_COMFYUI_ENDPOINT, "localdream")).toBe(
			DEFAULT_LOCAL_DREAM_ENDPOINT,
		);
		expect(resolveEndpointForServiceChange("", "localdream")).toBe(DEFAULT_LOCAL_DREAM_ENDPOINT);
		expect(resolveEndpointForServiceChange(DEFAULT_LOCAL_DREAM_ENDPOINT, "comfyui")).toBe(
			DEFAULT_COMFYUI_ENDPOINT,
		);
	});

	it("保留用户自定义的远程地址", () => {
		expect(resolveEndpointForServiceChange("http://192.168.1.20:8188", "localdream")).toBeNull();
		expect(resolveEndpointForServiceChange("http://192.168.1.20:8081/", "comfyui")).toBeNull();
	});

	it("头像配置 Store 已注册原生端磁盘持久化路径", () => {
		expect(STORE_DISK_PATHS["novel-proofreader-avatar-config"]).toBe("config/avatar-config.json");
	});
});

describe("小说封面提示词与尺寸", () => {
	it("全量拼接风格、世界观概述、标签及提及角色并约定封面排版小说名与作者名", () => {
		const result = buildCoverPrompt(
			{ name: "星海", author: "墨鱼", worldOverview: "少年林雪驾驶飞船穿越星海", tags: ["科幻", "冒险"] },
			"cinematic cover",
			"anime, lowres, text, typography, watermark",
			[{ id: "c1", name: "林雪", gender: "female", age: "二十岁", appearance: "长发白衣", identity: "飞行员" }],
		);
		expect(result.prompt).toContain("cinematic cover");
		expect(result.prompt).toContain("少年林雪驾驶飞船穿越星海");
		expect(result.prompt).toContain("themes: 科幻, 冒险");
		expect(result.prompt).toContain("woman (林雪): 二十岁, 长发白衣, 飞行员");
		expect(result.prompt).toContain('"星海"');
		expect(result.prompt).toContain("top of the cover");
		expect(result.prompt).toContain("©作者：墨鱼");
		expect(result.prompt).toContain("bottom of the cover");
		expect(result.prompt).toContain("professional book cover design");
		expect(result.prompt).not.toContain("no text");
		// 保留低质量排除项，剔除会压制封面文字的 text/typography，并追加水印/乱码排除
		expect(result.negativePrompt).toContain("anime");
		expect(result.negativePrompt).toContain("watermark");
		expect(result.negativePrompt).toContain("garbled characters");
		expect(result.negativePrompt).not.toContain("typography");
		expect(result.negativePrompt.split(",").map((term) => term.trim())).not.toContain("text");
	});

	it("缺少作者时不输出作者排版约束，缺少世界观概述时用标签兜底", () => {
		const tagsOnly = buildCoverPrompt({ name: "星海", tags: ["悬疑"] }, "style", "");
		expect(tagsOnly.prompt).toContain("悬疑");
		expect(tagsOnly.prompt).not.toContain("themes:");
		expect(tagsOnly.prompt).toContain('"星海"');
		expect(tagsOnly.prompt).not.toContain("author name");
		const nameOnly = buildCoverPrompt({ name: "孤城" }, "style", "");
		expect(nameOnly.prompt).toContain("孤城");
	});

	it("封面固定 2:3 竖版并保持 8 的倍数", () => {
		expect(resolveCoverDimensions({ width: 512, height: 512 })).toEqual({ width: 512, height: 768 });
		// 取较小边为基准：短边 480 → 480×720
		const dims = resolveCoverDimensions({ width: 640, height: 480 });
		expect(dims).toEqual({ width: 480, height: 720 });
		expect(dims.width % 8).toBe(0);
		expect(dims.height % 8).toBe(0);
	});

	it("题材标签映射为英文视觉关键词并注入封面提示词", () => {
		const result = buildCoverPrompt(
			{ name: "星海", tags: ["科幻", "冒险"] },
			"cinematic cover",
			"",
		);
		// 科幻 → science fiction / futuristic；冒险 → adventure
		expect(result.prompt).toContain("science fiction");
		expect(result.prompt).toContain("futuristic");
		expect(result.prompt).toContain("adventure");
		// 缺少世界观概述时标签仍以原始形式作为场景主体兜底
		expect(result.prompt).toContain("科幻");
		// 拼音类别键同样可识别
		const pinyin = buildCoverPrompt({ name: "无名", tags: ["xuanhuan"] }, "style", "");
		expect(pinyin.prompt).toContain("epic fantasy");
	});
});

describe("世界观概述提及角色与参考头像", () => {
	const characters = [
		{ id: "c1", name: "林雪", gender: "female" as const, aliases: ["雪儿"], avatar: "avatar-lin" },
		{ id: "c2", name: "陆沉", gender: "male" as const, avatarShots: { fullBody: "fb-lu", halfBody: "hb-lu" } },
		{ id: "c3", name: "秦风", gender: "male" as const },
	];

	it("按姓名与别称匹配世界观概述中提及的角色，不误匹配单字泛称", () => {
		expect(
			findCharactersMentionedInOverview("雪儿与陆沉自幼相识，后来踏上旅途", characters).map((c) => c.id),
		).toEqual(["c1", "c2"]);
		expect(findCharactersMentionedInOverview("故事发生在一座孤城", characters)).toEqual([]);
		expect(findCharactersMentionedInOverview("", characters)).toEqual([]);
	});

	it("封面参考候选收录全部有头像角色，并区分自动匹配与手动可选", () => {
		const list = [
			...characters,
			{ id: "c4", name: "苏晚", gender: "female" as const, avatar: "avatar-su" },
		];
		const candidates = buildCoverReferenceCandidates("雪儿与陆沉自幼相识", list);
		expect(candidates.map((item) => [item.character.id, item.image, item.mentioned])).toEqual([
			["c1", "avatar-lin", true],
			["c2", "fb-lu", true],
			// 未在概述中提及的有头像角色保留为手动选择，无头像角色不入选
			["c4", "avatar-su", false],
		]);
		expect(buildCoverReferenceCandidates("", list).every((item) => !item.mentioned)).toBe(true);
		expect(buildCoverReferenceCandidates("林雪", [characters[2]])).toEqual([]);
	});

	it("优先当前头像，其次按全身 > 半身 > 头像 > 三视图选取角色参考图", () => {
		expect(findCharacterReferenceImage(characters[0])).toBe("avatar-lin");
		expect(findCharacterReferenceImage(characters[1])).toBe("fb-lu");
		expect(findCharacterReferenceImage(characters[2])).toBeNull();
		// 导入新照片替换当前头像后，即使仍存有旧的全身照，也应以当前头像为参考
		expect(findCharacterReferenceImage({
			...characters[1],
			avatar: "imported-new",
			avatarShots: { fullBody: "fb-old" },
		})).toBe("imported-new");
	});
});

describe("画面类型（头像 / 半身 / 全身 / 三视图）", () => {
	it("为全身照追加全身构图描述并排除裁切", () => {
		const prompt = buildShotPrompt("photorealistic photo, woman", "fullBody");
		expect(prompt).toContain("full body shot");
		expect(prompt).toContain("head to toe");
		expect(buildShotNegativePrompt("anime, lowres", "fullBody")).toContain("cropped");
	});

	it("为三视图追加正面/侧面/背面与角色设定表描述", () => {
		const prompt = buildShotPrompt("photorealistic photo, man", "threeView");
		expect(prompt).toContain("character reference sheet");
		expect(prompt).toContain("front view");
		expect(prompt).toContain("side view");
		expect(prompt).toContain("back view");
		expect(prompt).toContain("full body visible head to toe");
		expect(prompt).toContain("landscape horizontal image");
		expect(prompt).toContain("identical in proportions, height and scale");
		expect(buildShotNegativePrompt("anime", "threeView")).toContain("different characters");
		expect(buildShotNegativePrompt("anime", "threeView")).toContain("vertical layout");
	});

	it("三视图固定为横图（宽大于高）", () => {
		const threeView = resolveAvatarDimensions({ width: 512, height: 512 }, "threeView");
		expect(threeView.width).toBeGreaterThan(threeView.height);
		// 非方形配置同样保持横图
		const tall = resolveAvatarDimensions({ width: 384, height: 768 }, "threeView");
		expect(tall.width).toBeGreaterThan(tall.height);
	});

	it("按画面类型换算宽高并保持 8 的倍数", () => {
		expect(resolveAvatarDimensions({ width: 512, height: 512 }, "portrait")).toEqual({ width: 512, height: 512 });
		expect(resolveAvatarDimensions({ width: 512, height: 512 }, "halfBody")).toEqual({ width: 512, height: 680 });
		expect(resolveAvatarDimensions({ width: 512, height: 512 }, "fullBody")).toEqual({ width: 512, height: 768 });
		expect(resolveAvatarDimensions({ width: 512, height: 512 }, "threeView")).toEqual({ width: 912, height: 512 });
		const threeView = resolveAvatarDimensions({ width: 512, height: 512 }, "threeView");
		expect(threeView.width % 8).toBe(0);
		expect(threeView.height % 8).toBe(0);
	});

	it("构图约束置于正向提示词首尾，避免被风格前缀稀释或在截断时丢失", () => {
		const prompt = buildShotPrompt("photorealistic portrait photo, woman", "portrait");
		expect(prompt.startsWith("close-up headshot portrait")).toBe(true);
		expect(prompt.endsWith("centered composition, single person")).toBe(true);
		expect(prompt).toContain("photorealistic portrait photo, woman");
		const threeView = buildShotPrompt("photorealistic portrait photo, man", "threeView");
		expect(threeView.startsWith("character turnaround reference sheet")).toBe(true);
	});

	it("各画面类型反向提示词互斥排除其他景别", () => {
		expect(buildShotNegativePrompt("anime", "portrait")).toContain("full body");
		expect(buildShotNegativePrompt("anime", "portrait")).toContain("legs");
		expect(buildShotNegativePrompt("anime", "portrait")).toContain("three views");
		expect(buildShotNegativePrompt("anime", "halfBody")).toContain("full body");
		expect(buildShotNegativePrompt("anime", "halfBody")).toContain("head to toe");
		expect(buildShotNegativePrompt("anime", "fullBody")).toContain("half body");
		expect(buildShotNegativePrompt("anime", "fullBody")).toContain("headshot");
		expect(buildShotNegativePrompt("anime", "threeView")).toContain("half body");
		expect(buildShotNegativePrompt("anime", "threeView")).toContain("upper body only");
		expect(buildShotNegativePrompt("anime", "threeView")).toContain("portrait");
	});

	it("反向提示词合并时去重（忽略大小写并保留原始写法）", () => {
		const merged = buildShotNegativePrompt("Anime, full body, lowres", "portrait");
		expect(merged).toContain("Anime");
		expect(merged.toLowerCase().split(", ").filter((t) => t === "full body")).toHaveLength(1);
		expect(merged).not.toContain("full body, full body");
	});

	it("景别变化时提高图生图去噪强度，相同景别保持默认", () => {
		expect(resolveImg2ImgDenoise("portrait", "portrait")).toBe(DEFAULT_IMG2IMG_DENOISE);
		// 全身/三视图参考生成头像：需要重绘近景，避免沿用参考图景别
		expect(resolveImg2ImgDenoise("portrait", "fullBody")).toBeGreaterThan(DEFAULT_IMG2IMG_DENOISE);
		expect(resolveImg2ImgDenoise("portrait", "threeView")).toBeGreaterThan(DEFAULT_IMG2IMG_DENOISE);
		// 头像参考生成全身/三视图：需要重绘构图，否则容易只出半身
		expect(resolveImg2ImgDenoise("fullBody", "portrait")).toBeGreaterThan(0.75);
		expect(resolveImg2ImgDenoise("threeView", "portrait")).toBeGreaterThan(0.8);
		expect(resolveImg2ImgDenoise("threeView", "fullBody")).toBeGreaterThan(0.8);
		// 未标注参考图类型时按头像参考处理
		expect(resolveImg2ImgDenoise("portrait", undefined)).toBe(DEFAULT_IMG2IMG_DENOISE);
		expect(resolveImg2ImgDenoise("fullBody", undefined)).toBe(resolveImg2ImgDenoise("fullBody", "portrait"));
		expect(resolveImg2ImgDenoise("threeView", undefined)).toBe(resolveImg2ImgDenoise("threeView", "portrait"));
	});
});

describe("fillComfyWorkflowPlaceholders", () => {
	it("整串占位符替换为数字，内嵌占位符替换为字符串", () => {
		const template = {
			seed: "{{seed}}",
			text: "quality, {{prompt}}",
			nested: ["{{width}}", { cfg: "{{ cfg }}" }],
		};
		expect(
			fillComfyWorkflowPlaceholders(template, {
				seed: 42,
				prompt: "1girl",
				width: 512,
				cfg: 7,
			}),
		).toEqual({
			seed: 42,
			text: "quality, 1girl",
			nested: [512, { cfg: 7 }],
		});
	});
});

describe("buildComfyWorkflow", () => {
	it("无模板时生成内置 txt2img 工作流", () => {
		const workflow = buildComfyWorkflow(DEFAULT_AVATAR_CONFIG, workflowParams, "realisticVision_v51.safetensors");
		expect(workflow["4"]).toMatchObject({
			class_type: "CheckpointLoaderSimple",
			inputs: { ckpt_name: "realisticVision_v51.safetensors" },
		});
		expect(workflow["3"]).toMatchObject({
			class_type: "KSampler",
			inputs: { seed: 42, steps: 20, cfg: 7 },
		});
	});

	it("无模板且缺少 checkpoint 时抛出错误", () => {
		expect(() => buildComfyWorkflow(DEFAULT_AVATAR_CONFIG, workflowParams, "")).toThrow(/Checkpoint/);
	});

	it("自定义模板替换占位符，非法 JSON 抛出错误", () => {
		const config: AvatarConfig = {
			...DEFAULT_AVATAR_CONFIG,
			comfyWorkflowJson: JSON.stringify({
				"1": { class_type: "CLIPTextEncode", inputs: { text: "{{prompt}}" } },
				"2": { class_type: "KSampler", inputs: { seed: "{{seed}}", cfg: "{{cfg}}" } },
			}),
		};
		const workflow = buildComfyWorkflow(config, workflowParams, "");
		expect(workflow).toEqual({
			"1": { class_type: "CLIPTextEncode", inputs: { text: "photorealistic portrait, woman" } },
			"2": { class_type: "KSampler", inputs: { seed: 42, cfg: 7 } },
		});
		expect(() =>
			buildComfyWorkflow({ ...config, comfyWorkflowJson: "{not-json" }, workflowParams, ""),
		).toThrow(/JSON/);
	});
});

describe("parseSseDataPayloads", () => {
	it("解析多个事件并忽略非法片段", () => {
		const text = [
			"event: progress",
			'data: {"type":"progress","step":3,"total_steps":20}',
			"",
			"event: broken",
			"data: {oops}",
			"",
			"event: complete",
			'data: {"type":"complete","image":"AAA","width":512,"height":512,"channels":3,"seed":9}',
			"",
		].join("\n");
		const payloads = parseSseDataPayloads(text);
		expect(payloads).toHaveLength(2);
		expect(payloads[0]).toEqual({ type: "progress", step: 3, total_steps: 20 });
		expect(payloads[1]).toMatchObject({ type: "complete", width: 512, seed: 9 });
	});
});

describe("testAvatarService", () => {
	it("ComfyUI 测试返回检测到的模型数量", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ system: {} }))
			.mockResolvedValueOnce(
				jsonResponse({
					CheckpointLoaderSimple: {
						input: { required: { ckpt_name: [["a.safetensors", "b.safetensors"]] } },
					},
				}),
			);
		vi.stubGlobal("fetch", fetchMock);
		const message = await testAvatarService({
			...DEFAULT_AVATAR_CONFIG,
			service: "comfyui",
			endpoint: "http://127.0.0.1:8188",
		});
		expect(message).toBe("连接成功，检测到 2 个模型");
		expect(fetchMock).toHaveBeenCalledWith(
			"http://127.0.0.1:8188/system_stats",
			expect.objectContaining({ method: "GET" }),
		);
	});

	it("LocalDream 测试调用 /tokenize", async () => {
		const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ count: 2, max_length: 77 }));
		vi.stubGlobal("fetch", fetchMock);
		const message = await testAvatarService({
			...DEFAULT_AVATAR_CONFIG,
			service: "localdream",
			endpoint: "127.0.0.1:8081",
		});
		expect(message).toBe("连接成功");
		expect(fetchMock).toHaveBeenCalledWith(
			"http://127.0.0.1:8081/tokenize",
			expect.objectContaining({ method: "POST" }),
		);
	});

	it("未填写地址时抛出错误", async () => {
		await expect(
			testAvatarService({ ...DEFAULT_AVATAR_CONFIG, endpoint: "  " }),
		).rejects.toThrow(/服务地址/);
	});
});

describe("generateAvatar 错误处理", () => {
	it("ComfyUI 返回 node_errors 时抛出可读错误", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValueOnce(
				jsonResponse({ prompt_id: "p1", node_errors: { "4": { errors: ["model not found"] } } }),
			),
		);
		await expect(
			generateAvatar(
				{ ...DEFAULT_AVATAR_CONFIG, service: "comfyui", comfyCheckpoint: "x.safetensors" },
				baseParams,
			),
		).rejects.toThrow(/节点错误/);
	});

	it("LocalDream 返回非 2xx 时抛出服务端错误信息", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValueOnce(
				jsonResponse({ error: "missing prompt" }, 400),
			),
		);
		await expect(
			generateAvatar({ ...DEFAULT_AVATAR_CONFIG, service: "localdream" }, baseParams),
		).rejects.toThrow(/missing prompt/);
	});

	it("LocalDream SSE error 事件抛出错误", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValueOnce(
				new Response('event: error\ndata: {"type":"error","message":"out of memory"}\n\n', {
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				}),
			),
		);
		await expect(
			generateAvatar({ ...DEFAULT_AVATAR_CONFIG, service: "localdream" }, baseParams),
		).rejects.toThrow(/out of memory/);
	});

	it("LocalDream 流式响应实时回调 progress 步数，再抛出 error 事件", async () => {
		const progressEvents: Array<{ step?: number; totalSteps?: number; statusText?: string }> = [];
		const encoder = new TextEncoder();
		const sseText = [
			'event: progress\ndata: {"type":"progress","step":3,"total_steps":20,"image":"AAAA"}\n\n',
			'event: progress\r\ndata: {"type":"progress","step":8,"total_steps":20}\r\n\r\n',
			'event: error\ndata: {"type":"error","message":"boom"}\n\n',
		].join("");
		const bytes = encoder.encode(sseText);
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				// 故意按小块切分，覆盖跨块拼行与 CRLF 处理
				for (let offset = 0; offset < bytes.length; offset += 11) {
					controller.enqueue(bytes.slice(offset, offset + 11));
				}
				controller.close();
			},
		});
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValueOnce(
				new Response(stream, {
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				}),
			),
		);
		await expect(
			generateAvatar({ ...DEFAULT_AVATAR_CONFIG, service: "localdream" }, baseParams, (progress) => {
				if (progress.step !== undefined) progressEvents.push(progress);
			}),
		).rejects.toThrow(/boom/);
		expect(progressEvents).toHaveLength(2);
		expect(progressEvents[0]).toEqual({
			statusText: "LocalDream 生成中… 3/20 步",
			step: 3,
			totalSteps: 20,
		});
		expect(progressEvents[1]).toMatchObject({ step: 8, totalSteps: 20 });
	});

	it("LocalDream 流式响应收到 complete 后解码原始 RGB 图片", async () => {
		const rgb = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
		let binary = "";
		for (const byte of rgb) binary += String.fromCharCode(byte);
		const complete = {
			type: "complete",
			image: btoa(binary),
			width: 2,
			height: 2,
			channels: 3,
			seed: 9,
		};
		const sseText = `event: progress\ndata: {"type":"progress","step":2,"total_steps":2}\n\nevent: complete\ndata: ${JSON.stringify(complete)}\n\n`;
		const bytes = new TextEncoder().encode(sseText);
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				for (let offset = 0; offset < bytes.length; offset += 13) {
					controller.enqueue(bytes.slice(offset, offset + 13));
				}
				controller.close();
			},
		});
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValueOnce(
				new Response(stream, {
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				}),
			),
		);
		const context = {
			fillStyle: "",
			fillRect: vi.fn(),
			drawImage: vi.fn(),
			createImageData: vi.fn((width: number, height: number) => ({
				data: new Uint8ClampedArray(width * height * 4),
			})),
			putImageData: vi.fn(),
		};
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
			context as unknown as CanvasRenderingContext2D,
		);
		vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,ok");

		const steps: number[] = [];
		const result = await generateAvatar(
			{ ...DEFAULT_AVATAR_CONFIG, service: "localdream" },
			baseParams,
			(progress) => {
				if (progress.step !== undefined) steps.push(progress.step);
			},
		);
		expect(result).toEqual({ dataUrl: "data:image/jpeg;base64,ok", seed: 9 });
		expect(steps).toEqual([2]);
	});

	it("增量 SSE 解析器支持跨块拼行并忽略半截数据", () => {
		const payloads: unknown[] = [];
		const parser = createIncrementalSseParser((payload) => payloads.push(payload));
		parser.feed("event: progress\r\ndata: {\"type\":\"pro");
		parser.feed("gress\",\"step\":1,\"total_steps\":4}\r\n\r\n");
		parser.feed("data: {broken\n\ndata: {\"type\":\"progress\",\"step\":2,\"total_steps\":4}");
		parser.flush();
		expect(payloads).toEqual([
			{ type: "progress", step: 1, total_steps: 4 },
			{ type: "progress", step: 2, total_steps: 4 },
		]);
	});

	it("未配置地址时直接抛出错误", async () => {
		await expect(
			generateAvatar({ ...DEFAULT_AVATAR_CONFIG, endpoint: "" }, baseParams),
		).rejects.toThrow(/服务地址/);
	});
});

describe("图生图参考图与 img2img 工作流", () => {
	const referenceDataUrl = `data:image/jpeg;base64,${btoa("hello")}`;

	it("已生成其他画面类型时优先选该类型作参考，未生成其他类型时才用当前头像兜底", () => {
		expect(findImg2ImgReference(undefined, "portrait")).toBeNull();
		expect(findImg2ImgReference({ portrait: "p", fullBody: "f" }, "portrait")).toEqual({
			dataUrl: "f",
			shotType: "fullBody",
		});
		expect(findImg2ImgReference({ portrait: "p" }, "halfBody")).toEqual({
			dataUrl: "p",
			shotType: "portrait",
		});
		// 只生成了当前类型时不使用同类型图片，也不重复使用与当前类型相同的头像兜底
		expect(findImg2ImgReference({ portrait: "p" }, "portrait")).toBeNull();
		expect(findImg2ImgReference({ portrait: "p" }, "portrait", "p")).toBeNull();
		expect(findImg2ImgReference({ portrait: "p" }, "portrait", "avatar")).toEqual({
			dataUrl: "avatar",
		});
	});

	it("内置工作流在提供参考图时生成 LoadImage + ImageScale + VAEEncode 图生图流程", () => {
		const workflow = buildComfyWorkflow(
			DEFAULT_AVATAR_CONFIG,
			{ ...workflowParams, referenceImage: "ref.jpg", denoise: 0.55 },
			"model.safetensors",
		) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
		expect(workflow["1"]).toMatchObject({ class_type: "LoadImage", inputs: { image: "ref.jpg" } });
		expect(workflow["10"]).toMatchObject({
			class_type: "ImageScale",
			inputs: { width: 512, height: 512, crop: "center" },
		});
		expect(workflow["11"]).toMatchObject({
			class_type: "VAEEncode",
			inputs: { pixels: ["10", 0], vae: ["4", 2] },
		});
		expect(workflow["3"].inputs).toMatchObject({ denoise: 0.55, latent_image: ["11", 0] });
		expect(workflow["5"]).toBeUndefined();
	});

	it("自定义模板缺少 {{image}} 或 {{denoise}} 时图生图回退内置工作流，被引用的模板则填充 {{image}} 与 {{denoise}}", () => {
		const noImageTemplate: AvatarConfig = {
			...DEFAULT_AVATAR_CONFIG,
			comfyWorkflowJson: JSON.stringify({
				"1": { class_type: "KSampler", inputs: { seed: "{{seed}}" } },
			}),
		};
		const fallback = buildComfyWorkflow(
			noImageTemplate,
			{ ...workflowParams, referenceImage: "ref.jpg" },
			"model.safetensors",
		) as Record<string, { class_type: string }>;
		expect(fallback["1"].class_type).toBe("LoadImage");

		// 模板只有 {{image}} 没有 {{denoise}}：避免固定低去噪直接复刻参考图，回退内置图生图工作流
		const noDenoiseTemplate: AvatarConfig = {
			...DEFAULT_AVATAR_CONFIG,
			comfyWorkflowJson: JSON.stringify({
				"1": { class_type: "LoadImage", inputs: { image: "{{image}}" } },
				"2": { class_type: "KSampler", inputs: { denoise: 0.3, seed: "{{seed}}" } },
			}),
		};
		const fallbackNoDenoise = buildComfyWorkflow(
			noDenoiseTemplate,
			{ ...workflowParams, referenceImage: "ref.jpg", denoise: 0.9 },
			"model.safetensors",
		) as Record<string, { class_type: string }>;
		expect(fallbackNoDenoise["10"].class_type).toBe("ImageScale");
		expect(fallbackNoDenoise["11"].class_type).toBe("VAEEncode");
		expect(fallbackNoDenoise["2"]).toBeUndefined();

		const imgTemplate: AvatarConfig = {
			...DEFAULT_AVATAR_CONFIG,
			comfyWorkflowJson: JSON.stringify({
				"1": { class_type: "LoadImage", inputs: { image: "{{image}}" } },
				"2": { class_type: "KSampler", inputs: { denoise: "{{denoise}}", seed: "{{seed}}" } },
			}),
		};
		expect(
			buildComfyWorkflow(
				imgTemplate,
				{ ...workflowParams, referenceImage: "ref.jpg", denoise: 0.5 },
				"",
			),
		).toEqual({
			"1": { class_type: "LoadImage", inputs: { image: "ref.jpg" } },
			"2": { class_type: "KSampler", inputs: { denoise: 0.5, seed: 42 } },
		});
	});

	it("LocalDream 图生图请求携带临时压缩后的参考图 base64 与去噪强度", async () => {
		vi.stubGlobal("Image", class extends LoadingImage {
			constructor() {
				super(384, 384);
			}
		});
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			fillStyle: "",
			fillRect: vi.fn(),
			drawImage: vi.fn(),
		} as unknown as CanvasRenderingContext2D);
		vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
			.mockReturnValue(`data:image/jpeg;base64,${btoa("hello")}`);
		const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ error: "bad request" }, 400));
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			generateAvatar(
				{ ...DEFAULT_AVATAR_CONFIG, service: "localdream" },
				{ ...baseParams, shotType: "fullBody", referenceImage: referenceDataUrl },
			),
		).rejects.toThrow(/bad request/);
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		const body = JSON.parse(String(init.body)) as Record<string, unknown>;
		expect(body.image).toBe(btoa("hello"));
		// 头像参考 → 全身照，景别变化需要更高去噪重绘构图
		expect(body.denoise_strength).toBe(resolveImg2ImgDenoise("fullBody", undefined));
		expect(body.denoise_strength).toBeGreaterThan(DEFAULT_IMG2IMG_DENOISE);
	});

	it("LocalDream 参考图未超过 512 也临时重编码为低画质 JPEG，不修改原头像", async () => {
		expect(LOCAL_DREAM_REFERENCE_MAX_SIDE).toBe(512);
		const original = makeJpegBytes(384, 384);
		const originalUrl = bytesToDataUrl(original);
		vi.stubGlobal("Image", class extends LoadingImage {
			constructor() {
				super(384, 384);
			}
		});
		const fillRect = vi.fn();
		const drawImage = vi.fn();
		const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			fillStyle: "",
			fillRect,
			drawImage,
		} as unknown as CanvasRenderingContext2D);
		const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
			.mockReturnValue(`data:image/jpeg;base64,${btoa("low")}`);

		const prepared = await prepareLocalDreamReferenceImage(originalUrl);
		expect(prepared.compressed).toBe(true);
		expect(prepared.width).toBe(384);
		expect(prepared.height).toBe(384);
		expect(prepared.bytes).not.toEqual(original);
		const canvas = getContext.mock.instances[0] as HTMLCanvasElement;
		expect(canvas.width).toBe(384);
		expect(canvas.height).toBe(384);
		expect(toDataURL).toHaveBeenCalledWith("image/jpeg", 0.5);
		// 仅压缩交付给 LocalDream 的副本，原头像 data URL 保持不变
		expect(originalUrl).toBe(bytesToDataUrl(original));
	});

	it("LocalDream 参考图超过 512 长边时等比压缩并重编码为低画质 JPEG", async () => {
		expect(LOCAL_DREAM_REFERENCE_MAX_SIDE).toBe(512);
		const largeUrl = bytesToDataUrl(makeJpegBytes(1536, 1536));
		vi.stubGlobal("Image", class extends LoadingImage {
			constructor() {
				super(1536, 1536);
			}
		});
		const fillRect = vi.fn();
		const drawImage = vi.fn();
		const context = { fillStyle: "", fillRect, drawImage };
		const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
			.mockReturnValue(context as unknown as CanvasRenderingContext2D);
		const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
			.mockReturnValue(`data:image/jpeg;base64,${btoa("small")}`);
		const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ error: "bad request" }, 400));
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			generateAvatar(
				{ ...DEFAULT_AVATAR_CONFIG, service: "localdream" },
				{ ...baseParams, shotType: "fullBody", referenceImage: largeUrl },
			),
		).rejects.toThrow(/bad request/);

		const canvas = getContext.mock.instances[0] as HTMLCanvasElement;
		expect(canvas.width).toBe(512);
		expect(canvas.height).toBe(512);
		expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1536, 1536, 0, 0, 512, 512);
		expect(toDataURL).toHaveBeenCalledWith("image/jpeg", 0.5);
		const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<string, unknown>;
		expect(body.image).toBe(btoa("small"));
		expect(body.denoise_strength).toBe(resolveImg2ImgDenoise("fullBody", undefined));
	});

	it("局部压缩横向参考图保持比例，无法解码时回退原始字节", async () => {
		const wideUrl = bytesToDataUrl(makeJpegBytes(2048, 1024));
		vi.stubGlobal("Image", class extends LoadingImage {
			constructor() {
				super(2048, 1024);
			}
		});
		const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			fillStyle: "",
			fillRect: vi.fn(),
			drawImage: vi.fn(),
		} as unknown as CanvasRenderingContext2D);
		vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,AAAA");

		const compressed = await prepareLocalDreamReferenceImage(wideUrl);
		expect(compressed.compressed).toBe(true);
		expect(compressed.width).toBe(512);
		expect(compressed.height).toBe(256);
		const canvas = getContext.mock.instances[0] as HTMLCanvasElement;
		expect(canvas.width).toBe(512);
		expect(canvas.height).toBe(256);

		// 图片解码失败时回退原始字节，保证图生图仍可继续请求
		vi.stubGlobal("Image", class {
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			set src(_value: string) {
				queueMicrotask(() => this.onerror?.());
			}
		});
		const fallback = await prepareLocalDreamReferenceImage(wideUrl);
		expect(fallback.compressed).toBe(false);
		expect(fallback.width).toBe(2048);
		expect(fallback.height).toBe(1024);
		expect(fallback.bytes).toEqual(makeJpegBytes(2048, 1024));
	});

	it("ComfyUI 图生图先以 multipart 上传参考图，再提交包含 LoadImage 的工作流", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(jsonResponse({ name: "proofreader_ref.jpg", subfolder: "", type: "input" }))
			.mockResolvedValueOnce(jsonResponse({ prompt_id: "p1", node_errors: { "3": { errors: ["boom"] } } }));
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			generateAvatar(
				{ ...DEFAULT_AVATAR_CONFIG, service: "comfyui", comfyCheckpoint: "model.safetensors" },
				{ ...baseParams, shotType: "halfBody", referenceImage: referenceDataUrl },
			),
		).rejects.toThrow(/节点错误/);
		const [uploadUrl, uploadInit] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(uploadUrl).toBe("http://127.0.0.1:8188/upload/image");
		expect(String((uploadInit.headers as Record<string, string>)["Content-Type"])).toContain(
			"multipart/form-data; boundary=",
		);
		const [, submitInit] = fetchMock.mock.calls[1] as [string, RequestInit];
		const workflow = (JSON.parse(String(submitInit.body)) as { prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> }).prompt;
		expect(workflow["1"]).toMatchObject({
			class_type: "LoadImage",
			inputs: { image: "proofreader_ref.jpg" },
		});
		expect(workflow["3"].inputs).toMatchObject({
			denoise: resolveImg2ImgDenoise("halfBody", undefined),
			latent_image: ["11", 0],
		});
		expect(workflow["11"].class_type).toBe("VAEEncode");
	});
});

describe("ComfyUI 输出图片选择", () => {
	it("优先选择正式输出节点，跳过参考图及其预览，避免把参考图当成品返回", () => {
		const entry = {
			outputs: {
				"1": {
					images: [
						{ filename: "proofreader_ref_123.jpg", type: "temp" },
						{ filename: "ComfyUI_temp_preview.png", type: "temp" },
					],
				},
				"9": { images: [{ filename: "proofreader_avatar_0001.png", type: "output" }] },
			},
		};
		expect(findFirstImage(entry, "proofreader_ref_123.jpg")).toEqual({
			filename: "proofreader_avatar_0001.png",
			type: "output",
		});
	});

	it("只有预览输出时跳过参考图，其余预览按顺序回退", () => {
		const entry = {
			outputs: {
				"1": { images: [{ filename: "ref.png", type: "temp" }] },
				"2": { images: [{ filename: "final_preview.png", type: "temp" }] },
			},
		};
		expect(findFirstImage(entry, "sub/ref.png")).toEqual({ filename: "final_preview.png", type: "temp" });
		// 输出中只有参考图时返回 null，而不是把参考图当成品
		expect(findFirstImage({ outputs: { "1": { images: [{ filename: "ref.png", type: "output" }] } } }, "ref.png")).toBeNull();
	});
});
