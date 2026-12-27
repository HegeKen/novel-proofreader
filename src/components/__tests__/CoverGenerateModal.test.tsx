// ============================================================
// 封面生成弹窗测试 — 参考角色自动匹配与手动选择
// ============================================================
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarConfig, CharacterInfo } from "../../types";

const mocks = vi.hoisted(() => ({
	generateImage: vi.fn(),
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
};

vi.mock("../../stores/avatarConfigStore", () => ({
	useAvatarConfigStore: (selector: (state: { avatarConfig: AvatarConfig }) => unknown) =>
		selector({ avatarConfig }),
}));

vi.mock("../../utils/avatarGenerator", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/avatarGenerator")>();
	return { ...actual, generateImage: mocks.generateImage };
});

import { CoverGenerateModal } from "../CoverGenerateModal";

const characters: CharacterInfo[] = [
	{ id: "c1", name: "林雪", gender: "female", avatar: "auto-avatar" },
	{ id: "c2", name: "苏晚", gender: "female", avatar: "manual-avatar" },
	{ id: "c3", name: "秦风", gender: "male" },
];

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

		fireEvent.click(screen.getByTitle("以 苏晚 的已生成头像作为封面参考"));
		expect(screen.getByText(/参考角色：苏晚/)).toBeTruthy();
		expect(screen.getByText("手动选择")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: /开始生成/ }));
		await waitFor(() => expect(mocks.generateImage).toHaveBeenCalledTimes(1));
		const request = mocks.generateImage.mock.calls[0][1] as { referenceImageDataUrl?: string; denoiseStrength?: number };
		expect(request.referenceImageDataUrl).toBe("manual-avatar");
		// 参考头像生成封面时提高去噪强度，避免直接复刻参考图
		expect(request.denoiseStrength).toBeGreaterThanOrEqual(0.85);
		await waitFor(() => expect(screen.getByText("使用这张封面")).toBeTruthy());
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

		// 没有自动匹配结果，默认不传参考图
		expect(screen.queryByText(/参考角色：/)).toBeNull();
		expect(screen.queryByText("自动匹配 · 世界观概述中提及")).toBeNull();

		fireEvent.click(screen.getByTitle("以 苏晚 的已生成头像作为封面参考"));
		expect(screen.getByText(/参考角色：苏晚/)).toBeTruthy();

		// 切回不使用参考图后按文生图提交
		fireEvent.click(screen.getByRole("button", { name: "不使用参考图" }));
		expect(screen.queryByText(/参考角色：/)).toBeNull();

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
	});
});
