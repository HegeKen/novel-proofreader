// ============================================================
// 封面生成弹窗测试 — 参考角色自动匹配与手动选择
// ============================================================
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarConfig, CharacterInfo } from "../../types";

const mocks = vi.hoisted(() => ({
	generateImage: vi.fn(),
	generateCoverImagePrompt: vi.fn(),
}));

const avatarConfig: AvatarConfig = {
	service: "comfyui",
	endpoint: "http://127.0.0.1:8188",
	stylePrompt: "photorealistic portrait",
	negativePrompt: "lowres",
	coverStylePrompt: "cinematic cover art",
	steps: 20,
	cfgScale: 7,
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

vi.mock("../../stores/avatarConfigStore", () => ({
	useAvatarConfigStore: (selector: (state: { avatarConfig: AvatarConfig }) => unknown) =>
		selector({ avatarConfig }),
}));

vi.mock("../../stores/aiConfigStore", () => ({
	useAIConfigStore: (selector: (state: unknown) => unknown) =>
		selector({
			aiConfig: {
				baseURL: "https://api.deepseek.com/v1",
				apiKey: "test-key",
				model: "deepseek-chat",
				customHeaders: {},
				maxCharsPerRequest: 2000,
				enableLogging: false,
				apiFormat: "openai",
			},
			localModelConfig: {
				modelSource: "cloud",
				externalEndpoint: "",
				externalApiKey: "",
				externalModel: "",
				builtinModelPath: "",
				builtinContextSize: 4096,
				gpuLayers: -1,
				enabled: false,
			},
		}),
}));

vi.mock("../../utils/avatarGenerator", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/avatarGenerator")>();
	return { ...actual, generateImage: mocks.generateImage };
});

vi.mock("../../utils/aiClient", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/aiClient")>();
	return { ...actual, generateCoverImagePrompt: mocks.generateCoverImagePrompt };
});

import { CoverGenerateModal } from "../CoverGenerateModal";

const characters: CharacterInfo[] = [
	{ id: "c1", name: "林雪", gender: "female", appearance: "长发白衣", avatar: "auto-avatar" },
	{ id: "c2", name: "苏晚", gender: "female", appearance: "短发黑衣", avatar: "manual-avatar" },
	{ id: "c3", name: "秦风", gender: "male", appearance: "青衫佩剑" },
];

function getPromptValue(): string {
	return (screen.getByPlaceholderText("描述封面的场景、主体与氛围") as HTMLTextAreaElement).value;
}

describe("CoverGenerateModal 参考角色选择", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.generateImage.mockResolvedValue({ dataUrl: "data:image/jpeg;base64,RESULT" });
	});

	it("默认自动匹配概述提及角色，并可手动改选其他角色作为参考图", async () => {
		render(
			<CoverGenerateModal
				open
				onClose={() => {}}
				novel={{ name: "孤城", worldOverview: "林雪踏入孤城寻找失散的亲人", tags: ["悬疑"] }}
				characters={characters}
				onApply={() => {}}
			/>,
		);

		// 自动匹配到林雪作为默认参考，未提及角色出现在手动选择分组
		expect(screen.getByText(/参考角色：林雪/)).toBeTruthy();
		expect(screen.getByText("自动匹配 · 世界观概述中提及")).toBeTruthy();
		expect(screen.getByText("手动选择 · 其他已生成头像的角色")).toBeTruthy();
		// 无头像角色不提供参考
		expect(screen.queryByTitle("以 秦风 的已生成头像作为封面参考")).toBeNull();
		// 提示词仅携带默认选中的林雪信息，不携带未选中的其他角色
		expect(getPromptValue()).toContain("woman (林雪): 长发白衣");
		expect(getPromptValue()).not.toContain("woman (苏晚)");

		fireEvent.click(screen.getByTitle("以 苏晚 的已生成头像作为封面参考"));
		expect(screen.getByText(/参考角色：苏晚/)).toBeTruthy();
		expect(screen.getByText("手动选择")).toBeTruthy();
		// 改选后提示词同步替换为苏晚信息，不再携带林雪信息
		expect(getPromptValue()).toContain("woman (苏晚): 短发黑衣");
		expect(getPromptValue()).not.toContain("woman (林雪)");
		expect(getPromptValue()).not.toContain("长发白衣");

		fireEvent.click(screen.getByRole("button", { name: /开始生成/ }));
		await waitFor(() => expect(mocks.generateImage).toHaveBeenCalledTimes(1));
		const request = mocks.generateImage.mock.calls[0][1] as {
			referenceImageDataUrl?: string;
			denoiseStrength?: number;
			prompt?: string;
		};
		expect(request.referenceImageDataUrl).toBe("manual-avatar");
		// 参考头像生成封面时提高去噪强度，避免直接复刻参考图
		expect(request.denoiseStrength).toBeGreaterThanOrEqual(0.9);
		expect(request.denoiseStrength).toBeLessThanOrEqual(0.95);
		expect(request.prompt).toContain("woman (苏晚): 短发黑衣");
		expect(request.prompt).not.toContain("woman (林雪)");
		await waitFor(() => expect(screen.getByText("使用这张封面")).toBeTruthy());
	});

	it("AI 生成提示词按钮会将小说信息与选中角色交给 AI 并回填提示词", async () => {
		mocks.generateCoverImagePrompt.mockResolvedValue(
			"cinematic book cover, ancient city at dusk, woman with long white hair",
		);
		render(
			<CoverGenerateModal
				open
				onClose={() => {}}
				novel={{
					name: "孤城",
					author: "张三",
					worldOverview: "林雪踏入孤城寻找失散的亲人",
					tags: ["悬疑"],
				}}
				characters={characters}
				onApply={() => {}}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: /AI 生成提示词/ }));
		await waitFor(() => expect(mocks.generateCoverImagePrompt).toHaveBeenCalledTimes(1));
		const input = mocks.generateCoverImagePrompt.mock.calls[0][0] as {
			novelName?: string;
			author?: string;
			stylePrompt?: string;
			character?: { name?: string; appearance?: string };
			currentPrompt?: string;
		};
		expect(input.novelName).toBe("孤城");
		expect(input.author).toBe("张三");
		expect(input.stylePrompt).toBe("cinematic cover art");
		expect(input.character).toMatchObject({ name: "林雪", appearance: "长发白衣" });
		// 默认拼接的提示词不传给 AI，避免退化为逐句翻译
		expect(input.currentPrompt).toBeUndefined();
		await waitFor(() =>
			expect(getPromptValue()).toBe(
				"cinematic book cover, ancient city at dusk, woman with long white hair",
			),
		);

		// 用户手动修改提示词后，会作为画面意图补充传给 AI
		mocks.generateCoverImagePrompt.mockResolvedValue("second ai cover prompt");
		fireEvent.change(screen.getByPlaceholderText("描述封面的场景、主体与氛围"), {
			target: { value: "雪夜孤城，林雪提灯回望" },
		});
		fireEvent.click(screen.getByRole("button", { name: /AI 生成提示词/ }));
		await waitFor(() => expect(mocks.generateCoverImagePrompt).toHaveBeenCalledTimes(2));
		const secondInput = mocks.generateCoverImagePrompt.mock.calls[1][0] as { currentPrompt?: string };
		expect(secondInput.currentPrompt).toBe("雪夜孤城，林雪提灯回望");
		await waitFor(() => expect(getPromptValue()).toBe("second ai cover prompt"));
	});

	it("未匹配到概述角色时可手动选择，也可切回不使用参考图", async () => {
		render(
			<CoverGenerateModal
				open
				onClose={() => {}}
				novel={{ name: "孤城", worldOverview: "故事发生在一座与世隔绝的孤城", tags: [] }}
				characters={characters}
				onApply={() => {}}
			/>,
		);

		// 没有自动匹配结果，默认不传参考图，提示词也不携带任何角色信息
		expect(screen.queryByText(/参考角色：/)).toBeNull();
		expect(screen.queryByText("自动匹配 · 世界观概述中提及")).toBeNull();
		expect(getPromptValue()).not.toContain("characters in the cover");

		fireEvent.click(screen.getByTitle("以 苏晚 的已生成头像作为封面参考"));
		expect(screen.getByText(/参考角色：苏晚/)).toBeTruthy();
		expect(getPromptValue()).toContain("woman (苏晚): 短发黑衣");

		// 切回不使用参考图后按文生图提交，角色信息从提示词中移除
		fireEvent.click(screen.getByRole("button", { name: "不使用参考图" }));
		expect(screen.queryByText(/参考角色：/)).toBeNull();
		expect(getPromptValue()).not.toContain("characters in the cover");
		expect(getPromptValue()).not.toContain("苏晚");

		fireEvent.click(screen.getByRole("button", { name: /开始生成/ }));
		await waitFor(() => expect(mocks.generateImage).toHaveBeenCalledTimes(1));
		const request = mocks.generateImage.mock.calls[0][1] as {
			referenceImageDataUrl?: string;
			denoiseStrength?: number;
		};
		expect(request.referenceImageDataUrl).toBeUndefined();
		expect(request.denoiseStrength).toBeUndefined();
	});

	it("所有角色都没有头像时提示将以文生图生成", () => {
		render(
			<CoverGenerateModal
				open
				onClose={() => {}}
				novel={{ name: "孤城", worldOverview: "林雪踏入孤城", tags: [] }}
				characters={[characters[2]]}
				onApply={() => {}}
			/>,
		);

		expect(screen.getByText(/当前角色都尚未生成头像/)).toBeTruthy();
		expect(screen.queryByTitle(/作为封面参考/)).toBeNull();
		expect(getPromptValue()).not.toContain("characters in the cover");
	});
});
