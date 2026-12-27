// ============================================================
// 角色头像编辑区测试 — 外部图片导入 / 裁切 / 校验 / 移除
// ============================================================
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CharacterAvatarEditor } from "../character-settings/CharacterAvatarEditor";

beforeAll(() => {
	// jsdom 未提供 ResizeObserver（滑块与弹窗布局测量依赖）
	vi.stubGlobal("ResizeObserver", class {
		observe() {}
		unobserve() {}
		disconnect() {}
	});
});

const mocks = vi.hoisted(() => ({
	readAvatarFromFile: vi.fn(),
	readAvatarImportSource: vi.fn(),
	validateAvatarImportFile: vi.fn(),
	cropAvatarImageToDataUrl: vi.fn(),
	showToast: vi.fn(),
}));

vi.mock("../../utils/avatarImport", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/avatarImport")>();
	return {
		...actual,
		readAvatarFromFile: mocks.readAvatarFromFile,
		readAvatarImportSource: mocks.readAvatarImportSource,
		validateAvatarImportFile: mocks.validateAvatarImportFile,
		cropAvatarImageToDataUrl: mocks.cropAvatarImageToDataUrl,
	};
});
vi.mock("../../stores/uiStore", () => ({
	useUIStore: { getState: () => ({ showToast: mocks.showToast }) },
}));

const importedDataUrl = "data:image/jpeg;base64,AAAA";
const croppedDataUrl = "data:image/jpeg;base64,CCCC";

async function openCropModal(file: File): Promise<HTMLImageElement> {
	const input = screen.getByLabelText("选择本地头像图片") as HTMLInputElement;
	fireEvent.change(input, { target: { files: [file] } });
	const preview = (await screen.findByAltText("待导入图片预览")) as HTMLImageElement;
	fireEvent.load(preview);
	return preview;
}

describe("CharacterAvatarEditor 外部导入", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.validateAvatarImportFile.mockReturnValue(null);
		mocks.readAvatarImportSource.mockResolvedValue({
			dataUrl: "data:image/png;base64,SOURCE",
			width: 1536,
			height: 1536,
		});
		mocks.readAvatarFromFile.mockResolvedValue(importedDataUrl);
		mocks.cropAvatarImageToDataUrl.mockReturnValue(croppedDataUrl);
	});

	it("选择本地图片后打开裁切弹窗，确认裁切后写入当前头像与对应画面类型", async () => {
		const onApply = vi.fn();
		render(<CharacterAvatarEditor character={{ name: "尼克" }} onApply={onApply} />);
		const file = new File(["avatar"], "nick.png", { type: "image/png" });

		const preview = await openCropModal(file);
		expect(mocks.readAvatarImportSource).toHaveBeenCalledWith(file);
		expect(screen.getByText(/裁切头像 · 头像（1:1）/)).toBeTruthy();
		expect(screen.getByText(/输出 1536×1536 像素/)).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: /确认裁切/ }));
		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(mocks.cropAvatarImageToDataUrl).toHaveBeenCalledWith(
			preview,
			{ x: 0, y: 0, width: 1536, height: 1536 },
			{ maxSide: 2048 },
		);
		expect(onApply).toHaveBeenCalledWith({
			avatar: croppedDataUrl,
			avatarShots: { portrait: croppedDataUrl },
		});
		expect(mocks.showToast).toHaveBeenCalledWith("头像已裁切，点击保存后生效", "success");
		expect(screen.queryByAltText("待导入图片预览")).toBeNull();
	});

	it("编辑已有角色确认裁切后立即同步角色并覆盖磁盘图片", async () => {
		const onApply = vi.fn();
		const onImported = vi.fn().mockResolvedValue(undefined);
		render(
			<CharacterAvatarEditor
				character={{ name: "尼克", avatar: "data:image/jpeg;base64,OLD", avatarShots: { portrait: "data:image/jpeg;base64,OLD" } }}
				onApply={onApply}
				onImported={onImported}
			/>,
		);

		await openCropModal(new File(["avatar"], "nick.png", { type: "image/png" }));
		fireEvent.click(screen.getByRole("button", { name: /确认裁切/ }));

		await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
		const expectedPatch = {
			avatar: croppedDataUrl,
			avatarShots: { portrait: croppedDataUrl },
		};
		expect(onApply).toHaveBeenCalledWith(expectedPatch);
		expect(onImported).toHaveBeenCalledWith(expectedPatch);
		expect(mocks.showToast).toHaveBeenCalledWith("头像已裁切并保存", "success");
	});

	it("可选择整图不裁切，沿用原始导入逻辑与原始 JPEG 字节优先", async () => {
		const onApply = vi.fn();
		render(<CharacterAvatarEditor character={{ name: "尼克" }} onApply={onApply} />);
		const file = new File(["avatar"], "nick.png", { type: "image/png" });

		await openCropModal(file);
		fireEvent.click(screen.getByRole("button", { name: "整图不裁切" }));

		await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
		expect(mocks.readAvatarFromFile).toHaveBeenCalledWith(file, 2048);
		expect(mocks.cropAvatarImageToDataUrl).not.toHaveBeenCalled();
		expect(onApply).toHaveBeenCalledWith({
			avatar: importedDataUrl,
			avatarShots: { portrait: importedDataUrl },
		});
		expect(mocks.showToast).toHaveBeenCalledWith("头像已导入，点击保存后生效", "success");
	});

	it("取消裁切不写入头像并关闭弹窗", async () => {
		const onApply = vi.fn();
		render(<CharacterAvatarEditor character={{ name: "尼克" }} onApply={onApply} />);

		await openCropModal(new File(["avatar"], "nick.png", { type: "image/png" }));
		fireEvent.click(screen.getByRole("button", { name: "取消" }));

		expect(screen.queryByAltText("待导入图片预览")).toBeNull();
		expect(onApply).not.toHaveBeenCalled();
		expect(mocks.cropAvatarImageToDataUrl).not.toHaveBeenCalled();
	});

	it("非法文件提示警告且不打开裁切弹窗", async () => {
		mocks.validateAvatarImportFile.mockReturnValue("请选择 JPG / PNG / WebP / GIF / BMP 图片");
		const onApply = vi.fn();
		render(<CharacterAvatarEditor character={{ name: "尼克" }} onApply={onApply} />);
		const input = screen.getByLabelText("选择本地头像图片");
		fireEvent.change(input, { target: { files: [new File(["x"], "a.txt", { type: "text/plain" })] } });

		await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
			"请选择 JPG / PNG / WebP / GIF / BMP 图片",
			"warning",
		));
		expect(mocks.readAvatarImportSource).not.toHaveBeenCalled();
		expect(screen.queryByAltText("待导入图片预览")).toBeNull();
		expect(onApply).not.toHaveBeenCalled();
	});

	it("移除头像时同步清空各画面类型并触发即时落盘清理", () => {
		const onApply = vi.fn();
		const onImported = vi.fn();
		render(
			<CharacterAvatarEditor
				character={{ name: "尼克", avatar: importedDataUrl, avatarShots: { portrait: importedDataUrl } }}
				onApply={onApply}
				onImported={onImported}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "移除头像" }));
		expect(onApply).toHaveBeenCalledWith({ avatar: undefined, avatarShots: undefined });
		expect(onImported).toHaveBeenCalledWith({ avatar: undefined, avatarShots: undefined });
	});
});
