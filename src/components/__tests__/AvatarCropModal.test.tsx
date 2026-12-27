// ============================================================
// 头像裁切弹窗测试 — 画面比例 / 缩放拖动 / 确认与整图导入
// ============================================================
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AvatarCropModal } from "../AvatarCropModal";

const mocks = vi.hoisted(() => ({
	cropAvatarImageToDataUrl: vi.fn(),
	showToast: vi.fn(),
}));

vi.mock("../../utils/avatarImport", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/avatarImport")>();
	return { ...actual, cropAvatarImageToDataUrl: mocks.cropAvatarImageToDataUrl };
});
vi.mock("../../stores/uiStore", () => ({
	useUIStore: { getState: () => ({ showToast: mocks.showToast }) },
}));

beforeAll(() => {
	vi.stubGlobal("ResizeObserver", class {
		observe() {}
		unobserve() {}
		disconnect() {}
	});
});

function renderModal(overrides: Partial<Parameters<typeof AvatarCropModal>[0]> = {}) {
	const onCancel = vi.fn();
	const onConfirm = vi.fn();
	const onUseOriginal = vi.fn();
	const utils = render(
		<AvatarCropModal
			open
			imageUrl="data:image/jpeg;base64,SOURCE"
			imageWidth={1536}
			imageHeight={1536}
			shotType="portrait"
			onCancel={onCancel}
			onConfirm={onConfirm}
			onUseOriginal={onUseOriginal}
			{...overrides}
		/>,
	);
	const preview = screen.getByAltText("待导入图片预览") as HTMLImageElement;
	fireEvent.load(preview);
	return { ...utils, preview, onCancel, onConfirm, onUseOriginal };
}

describe("AvatarCropModal 头像裁切", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.cropAvatarImageToDataUrl.mockReturnValue("data:image/jpeg;base64,CROPPED");
	});

	it("按画面类型比例显示裁切框并输出对应区域", async () => {
		const { preview, onConfirm } = renderModal({ shotType: "fullBody" });

		expect(screen.getByText(/裁切头像 · 全身照（2:3）/)).toBeTruthy();
		expect(screen.getByText(/裁切比例 2:3/)).toBeTruthy();
		expect(screen.getByText(/输出 1024×1536 像素/)).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: /确认裁切/ }));
		await waitFor(() => expect(onConfirm).toHaveBeenCalledWith("data:image/jpeg;base64,CROPPED"));
		expect(mocks.cropAvatarImageToDataUrl).toHaveBeenCalledWith(
			preview,
			{ x: 256, y: 0, width: 1024, height: 1536 },
			{ maxSide: 2048 },
		);
	});

	it("未加载完成时禁用确认，缩放后可拖动调整裁切区域", async () => {
		render(
			<AvatarCropModal
				open
				imageUrl="data:image/jpeg;base64,SOURCE"
				imageWidth={1536}
				imageHeight={1536}
				shotType="portrait"
				onCancel={() => {}}
				onConfirm={() => {}}
				onUseOriginal={() => {}}
			/>,
		);
		const confirmButton = screen.getByRole("button", { name: /确认裁切/ }) as HTMLButtonElement;
		expect(confirmButton.disabled).toBe(true);

		const preview = screen.getByAltText("待导入图片预览") as HTMLImageElement;
		fireEvent.load(preview);
		expect(confirmButton.disabled).toBe(false);

		const slider = screen.getByRole("slider");
		fireEvent.keyDown(slider, { key: "End" });
		expect(screen.getByText(/输出 384×384 像素/)).toBeTruthy();

		const stage = document.querySelector(".avatar-crop-stage") as HTMLElement;
		vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
			left: 0,
			top: 0,
			right: 256,
			bottom: 256,
			width: 256,
			height: 256,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		});
		fireEvent.pointerDown(stage, { pointerId: 1, clientX: 128, clientY: 128 });
		fireEvent.pointerMove(stage, { pointerId: 1, clientX: 78, clientY: 78 });
		fireEvent.pointerUp(stage, { pointerId: 1, clientX: 78, clientY: 78 });

		fireEvent.click(confirmButton);
		await waitFor(() => expect(mocks.cropAvatarImageToDataUrl).toHaveBeenCalledTimes(1));
		const rect = mocks.cropAvatarImageToDataUrl.mock.calls[0][1] as { x: number; y: number; width: number; height: number };
		expect(rect.width).toBe(384);
		expect(rect.height).toBe(384);
		// 向左上拖动图片后，裁切框向右下移动
		expect(rect.x).toBeGreaterThan(576);
		expect(rect.y).toBeGreaterThan(576);
	});

	it("取消、整图不裁切与图片加载失败处理", () => {
		const { onCancel, onUseOriginal } = renderModal();
		fireEvent.click(screen.getByRole("button", { name: "取消" }));
		expect(onCancel).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: "整图不裁切" }));
		expect(onUseOriginal).toHaveBeenCalledTimes(1);
	});

	it("图片加载失败时提示错误并禁用确认", () => {
		const { preview } = renderModal();
		// 已加载后触发错误会显示失败提示并禁用确认
		fireEvent.error(preview);
		expect(screen.getByText("图片加载失败，请重新选择图片")).toBeTruthy();
		const confirmButton = screen.getByRole("button", { name: /确认裁切/ }) as HTMLButtonElement;
		expect(confirmButton.disabled).toBe(true);
	});
});
