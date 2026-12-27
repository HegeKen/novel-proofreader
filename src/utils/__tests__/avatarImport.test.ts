// ============================================================
// 角色头像外部导入工具测试
// ============================================================
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AVATAR_CROP_MAX_ZOOM,
	AVATAR_IMPORT_MAX_SIDE,
	MAX_AVATAR_IMPORT_FILE_SIZE,
	cropAvatarImageToDataUrl,
	detectImageDimensions,
	readAvatarFromFile,
	readAvatarImportSource,
	resolveAvatarCropRect,
	validateAvatarImportFile,
} from "../avatarImport";

function makeFile(type = "image/png", size = 1024): File {
	const file = new File(["x"], "avatar.png", { type });
	Object.defineProperty(file, "size", { value: size });
	return file;
}

class FakeImage {
	naturalWidth = 0;
	naturalHeight = 0;
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	private srcValue = "";

	constructor(width = 800, height = 400) {
		this.naturalWidth = width;
		this.naturalHeight = height;
	}

	get src() {
		return this.srcValue;
	}

	set src(value: string) {
		this.srcValue = value;
		queueMicrotask(() => {
			if (value === "invalid-image") this.onerror?.();
			else this.onload?.();
		});
	}
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("角色头像外部导入", () => {
	it("校验图片类型与体积", () => {
		expect(validateAvatarImportFile(makeFile("image/jpeg"))).toBeNull();
		expect(validateAvatarImportFile(makeFile("image/png"))).toBeNull();
		expect(validateAvatarImportFile(makeFile("image/webp"))).toBeNull();
		expect(validateAvatarImportFile(makeFile("image/gif"))).toBeNull();
		expect(validateAvatarImportFile(makeFile("image/bmp"))).toBeNull();
		expect(validateAvatarImportFile(makeFile("application/pdf"))).toContain("请选择");
		expect(validateAvatarImportFile(makeFile("image/png", MAX_AVATAR_IMPORT_FILE_SIZE + 1)))
			.toContain("图片过大");
	});

	it("非法文件直接拒绝，不创建 ObjectURL", async () => {
		const createObjectURL = vi.fn();
		vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
		await expect(readAvatarFromFile(makeFile("text/plain"))).rejects.toThrow("请选择");
		expect(createObjectURL).not.toHaveBeenCalled();
	});

	it("超出长边上限时等比缩放、铺白底并输出 JPEG，且释放 ObjectURL", async () => {
		vi.stubGlobal("Image", class extends FakeImage {
			constructor() {
				super(4000, 2000);
			}
		});
		const createObjectURL = vi.fn(() => "blob:avatar");
		const revokeObjectURL = vi.fn();
		vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
		const fillRect = vi.fn();
		const drawImage = vi.fn();
		const context = { fillStyle: "", fillRect, drawImage };
		const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
			.mockReturnValue(context as unknown as CanvasRenderingContext2D);
		const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
			.mockReturnValue("data:image/jpeg;base64,AAAA");

		const result = await readAvatarFromFile(makeFile("image/webp"));

		expect(result).toBe("data:image/jpeg;base64,AAAA");
		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:avatar");
		expect(getContext).toHaveBeenCalledWith("2d");
		// 4000×2000 → 长边缩放至 2048，等比得到 2048×1024
		const canvas = getContext.mock.instances[0] as HTMLCanvasElement;
		expect(AVATAR_IMPORT_MAX_SIDE).toBe(2048);
		expect(canvas.width).toBe(AVATAR_IMPORT_MAX_SIDE);
		expect(canvas.height).toBe(AVATAR_IMPORT_MAX_SIDE / 2);
		expect(context.fillStyle).toBe("#ffffff");
		expect(fillRect).toHaveBeenCalledWith(0, 0, AVATAR_IMPORT_MAX_SIDE, AVATAR_IMPORT_MAX_SIDE / 2);
		expect(drawImage).toHaveBeenCalledWith(expect.any(FakeImage), 0, 0, 4000, 2000, 0, 0, 2048, 1024);
		expect(toDataURL).toHaveBeenCalledWith("image/jpeg", 0.92);
	});

	it("超分后的高清图保留原始分辨率，不再被压缩回 384", async () => {
		vi.stubGlobal("Image", class extends FakeImage {
			constructor() {
				super(1536, 1536);
			}
		});
		const createObjectURL = vi.fn(() => "blob:hires");
		const revokeObjectURL = vi.fn();
		vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
		const drawImage = vi.fn();
		const context = { fillStyle: "", fillRect: vi.fn(), drawImage };
		const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
			.mockReturnValue(context as unknown as CanvasRenderingContext2D);
		const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
			.mockReturnValue("data:image/jpeg;base64,AAAA");

		// PNG 高清图走画布重编码，但尺寸保持 1536×1536 不变
		await readAvatarFromFile(makeFile("image/png", 1024));
		const canvas = getContext.mock.instances[0] as HTMLCanvasElement;
		expect(canvas.width).toBe(1536);
		expect(canvas.height).toBe(1536);
		expect(drawImage).toHaveBeenCalledWith(expect.any(FakeImage), 0, 0, 1536, 1536, 0, 0, 1536, 1536);
		expect(toDataURL).toHaveBeenCalledWith("image/jpeg", 0.92);
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:hires");
	});

	it("未超上限的 JPEG 直接沿用原始字节，避免二次压缩损失超分细节", async () => {
		vi.stubGlobal("Image", class extends FakeImage {
			constructor() {
				super(1536, 1536);
			}
		});
		vi.stubGlobal("URL", { ...URL, createObjectURL: () => "blob:raw", revokeObjectURL: vi.fn() });
		const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL");
		const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], "陆晚宁-头像.jpg", {
			type: "image/jpeg",
		});

		const result = await readAvatarFromFile(file);

		expect(result.startsWith("data:image/jpeg;base64,")).toBe(true);
		// 原始字节为 FF D8 FF D9 → base64 /9j/2Q==
		expect(result).toBe("data:image/jpeg;base64,/9j/2Q==");
		expect(toDataURL).not.toHaveBeenCalled();
	});

	it("小图不放大，解码失败时仍释放 ObjectURL", async () => {
		vi.stubGlobal("Image", class extends FakeImage {
			constructor() {
				super(100, 80);
			}
		});
		const revokeObjectURL = vi.fn();
		vi.stubGlobal("URL", { ...URL, createObjectURL: () => "blob:small", revokeObjectURL });
		const context = { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };
		vi.spyOn(HTMLCanvasElement.prototype, "getContext")
			.mockReturnValue(context as unknown as CanvasRenderingContext2D);
		vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
			.mockReturnValue("data:image/jpeg;base64,BBBB");

		const result = await readAvatarFromFile(makeFile("image/png"));
		expect(result).toBe("data:image/jpeg;base64,BBBB");
		expect(context.drawImage).toHaveBeenCalledWith(expect.any(FakeImage), 0, 0, 100, 80, 0, 0, 100, 80);
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:small");

		vi.stubGlobal("Image", class extends FakeImage {
			constructor() {
				super(100, 80);
			}
			set src(_value: string) {
				queueMicrotask(() => this.onerror?.());
			}
		});
		await expect(readAvatarFromFile(makeFile("image/png"))).rejects.toThrow("图片加载失败");
	});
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

describe("图片尺寸解析 detectImageDimensions", () => {
	it("解析 JPEG / PNG / GIF / BMP / WebP 尺寸", () => {
		expect(detectImageDimensions(makeJpegBytes(1536, 1024))).toEqual({ width: 1536, height: 1024 });

		const png = new Uint8Array(24);
		png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
		const pngView = new DataView(png.buffer);
		pngView.setUint32(16, 1536);
		pngView.setUint32(20, 2048);
		expect(detectImageDimensions(png)).toEqual({ width: 1536, height: 2048 });

		const gif = new Uint8Array(10);
		gif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
		const gifView = new DataView(gif.buffer);
		gifView.setUint16(6, 320, true);
		gifView.setUint16(8, 200, true);
		expect(detectImageDimensions(gif)).toEqual({ width: 320, height: 200 });

		const bmp = new Uint8Array(30);
		bmp.set([0x42, 0x4d], 0);
		const bmpView = new DataView(bmp.buffer);
		bmpView.setInt32(18, 800, true);
		bmpView.setInt32(22, -600, true);
		expect(detectImageDimensions(bmp)).toEqual({ width: 800, height: 600 });

		const webp = new Uint8Array(30);
		webp.set([0x52, 0x49, 0x46, 0x46], 0);
		webp.set([0x57, 0x45, 0x42, 0x50], 8);
		webp.set([0x56, 0x50, 0x38, 0x58], 12);
		webp.set([0x00, 0x04, 0x00], 24); // 1025 - 1
		webp.set([0x01, 0x04, 0x00], 27); // 1025? 按 24 位小端 0x000401 = 1025 → 1026
		expect(detectImageDimensions(webp)).toEqual({ width: 1025, height: 1026 });
	});

	it("无法识别的字节或截断数据返回 null", () => {
		expect(detectImageDimensions(new TextEncoder().encode("hello"))).toBeNull();
		expect(detectImageDimensions(new Uint8Array([0xff, 0xd8]))).toBeNull();
		expect(detectImageDimensions(new Uint8Array())).toBeNull();
	});
});

describe("头像裁切区域计算 resolveAvatarCropRect", () => {
	it("默认按目标比例取最大居中裁切区域", () => {
		// 1:1 裁切横向大图取居中正方形
		expect(resolveAvatarCropRect(1600, 1000, 1)).toEqual({ x: 300, y: 0, width: 1000, height: 1000 });
		// 2:3 竖版全身照
		expect(resolveAvatarCropRect(1536, 1536, 2 / 3)).toEqual({ x: 256, y: 0, width: 1024, height: 1536 });
		// 16:9 横版三视图
		expect(resolveAvatarCropRect(1536, 1536, 16 / 9)).toEqual({ x: 0, y: 336, width: 1536, height: 864 });
	});

	it("支持缩放与拖动，并限制在图片范围内", () => {
		expect(resolveAvatarCropRect(1000, 1000, 1, 2)).toEqual({ x: 250, y: 250, width: 500, height: 500 });
		// 中心超出边界时自动贴边
		expect(resolveAvatarCropRect(1000, 1000, 1, 1, 0, 0)).toEqual({ x: 0, y: 0, width: 1000, height: 1000 });
		expect(resolveAvatarCropRect(1000, 1000, 1, 2, 10, 10)).toEqual({ x: 0, y: 0, width: 500, height: 500 });
		// 缩放倍率限制在 1x–4x
		expect(resolveAvatarCropRect(1000, 1000, 1, 99).width).toBe(1000 / AVATAR_CROP_MAX_ZOOM);
		expect(resolveAvatarCropRect(1000, 1000, 1, 0.1).width).toBe(1000);
	});
});

describe("裁切输出 cropAvatarImageToDataUrl", () => {
	it("按裁切区域绘制并保留高清分辨率，仅超出长边上限时等比缩小", () => {
		const fillRect = vi.fn();
		const drawImage = vi.fn();
		const context = { fillStyle: "", fillRect, drawImage };
		const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
			.mockReturnValue(context as unknown as CanvasRenderingContext2D);
		const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
			.mockReturnValue("data:image/jpeg;base64,CROPPED");
		const source = {} as CanvasImageSource;

		const result = cropAvatarImageToDataUrl(source, { x: 100.4, y: 50.2, width: 1200, height: 800 });
		expect(result).toBe("data:image/jpeg;base64,CROPPED");
		const canvas = getContext.mock.instances[0] as HTMLCanvasElement;
		expect(canvas.width).toBe(1200);
		expect(canvas.height).toBe(800);
		expect(fillRect).toHaveBeenCalledWith(0, 0, 1200, 800);
		expect(drawImage).toHaveBeenCalledWith(source, 100, 50, 1200, 800, 0, 0, 1200, 800);
		expect(toDataURL).toHaveBeenCalledWith("image/jpeg", 0.92);

		// 4000×3000 超出 2048 长边上限 → 等比缩至 2048×1536
		cropAvatarImageToDataUrl(source, { x: 0, y: 0, width: 4000, height: 3000 }, { maxSide: 2048 });
		const scaled = getContext.mock.instances[1] as HTMLCanvasElement;
		expect(scaled.width).toBe(2048);
		expect(scaled.height).toBe(1536);
		expect(drawImage).toHaveBeenLastCalledWith(source, 0, 0, 4000, 3000, 0, 0, 2048, 1536);
	});

	it("编码结果无效时抛出错误", () => {
		vi.spyOn(HTMLCanvasElement.prototype, "getContext")
			.mockReturnValue({ fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
		vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,NO");
		expect(() => cropAvatarImageToDataUrl({} as CanvasImageSource, { x: 0, y: 0, width: 10, height: 10 }))
			.toThrow("图片编码失败");
	});
});

describe("读取待裁切图片源 readAvatarImportSource", () => {
	it("返回原始 data URL 与原始像素尺寸", async () => {
		vi.stubGlobal("Image", class extends FakeImage {
			constructor() {
				super(1536, 1024);
			}
		});
		const source = await readAvatarImportSource(makeFile("image/png"));
		expect(source.width).toBe(1536);
		expect(source.height).toBe(1024);
		expect(source.dataUrl).toContain("data:image/png;base64,");
	});
});
