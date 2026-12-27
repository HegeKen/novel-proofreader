// ============================================================
// 角色头像外部导入 — 读取本地图片并转为可持久化的 JPEG data URL
// 与 AI 生成头像输出格式一致，可直接复用落盘与图生图参考链路
// 注意：保留原始分辨率（支持超分后的高清图），仅超出安全上限才等比缩小
// ============================================================

/** 允许导入的图片 MIME 类型 */
const ALLOWED_IMAGE_TYPES = new Set([
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/gif",
	"image/bmp",
]);

/** 原始文件最大体积：超出直接提示，避免误选超大图 */
export const MAX_AVATAR_IMPORT_FILE_SIZE = 12 * 1024 * 1024;
/** 导入图长边安全上限：不主动缩小高清/超分图，仅在超出该上限时等比缩放 */
export const AVATAR_IMPORT_MAX_SIDE = 2048;
/** 直接沿用原始 JPEG 字节的最大文件体积（保留超分细节且避免重新编码膨胀） */
const RAW_JPEG_PASSTHROUGH_MAX_SIZE = 2 * 1024 * 1024;
/** 需重编码时的 JPEG 质量（尽量保留超分后的细节） */
const AVATAR_IMPORT_JPEG_QUALITY = 0.92;
/** 头像裁切缩放范围：1x 为按目标比例的最大居中裁切框，4x 为放大查看局部 */
export const AVATAR_CROP_MIN_ZOOM = 1;
export const AVATAR_CROP_MAX_ZOOM = 4;

/** 图片原始像素尺寸 */
export interface ImageDimensions {
	width: number;
	height: number;
}

/** 待裁切的本地图片源：原始 data URL 与像素尺寸 */
export interface AvatarImportSource extends ImageDimensions {
	dataUrl: string;
}

/** 头像裁切区域（源图像素坐标） */
export interface AvatarCropRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** 校验待导入图片文件，返回错误文案；通过时返回 null */
export function validateAvatarImportFile(file: File): string | null {
	if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
		return "请选择 JPG / PNG / WebP / GIF / BMP 图片";
	}
	if (file.size > MAX_AVATAR_IMPORT_FILE_SIZE) {
		return "图片过大（不超过 12MB）";
	}
	return null;
}

/** 读取本地图片并按原始比例转为 JPEG data URL（透明底铺白；保留原始分辨率） */
export async function readAvatarFromFile(
	file: File,
	maxSide = AVATAR_IMPORT_MAX_SIDE,
): Promise<string> {
	const validationError = validateAvatarImportFile(file);
	if (validationError) throw new Error(validationError);

	const objectUrl = URL.createObjectURL(file);
	try {
		const image = await loadImage(objectUrl);
		const width = image.naturalWidth;
		const height = image.naturalHeight;
		if (width <= 0 || height <= 0) throw new Error("图片尺寸无效");

		// 未超出上限的原始 JPEG 直接沿用原始字节：完整保留超分图细节，避免二次压缩
		if (
			file.type === "image/jpeg"
			&& file.size <= RAW_JPEG_PASSTHROUGH_MAX_SIZE
			&& Math.max(width, height) <= maxSide
		) {
			const raw = await readFileAsDataUrl(file);
			if (/^data:image\/jpeg;base64,/.test(raw)) return raw;
		}

		const scale = Math.min(1, maxSide / Math.max(width, height));
		const targetWidth = Math.max(1, Math.round(width * scale));
		const targetHeight = Math.max(1, Math.round(height * scale));
		const canvas = document.createElement("canvas");
		canvas.width = targetWidth;
		canvas.height = targetHeight;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("当前环境不支持图片处理");
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, targetWidth, targetHeight);
		ctx.drawImage(image, 0, 0, width, height, 0, 0, targetWidth, targetHeight);

		const dataUrl = canvas.toDataURL("image/jpeg", AVATAR_IMPORT_JPEG_QUALITY);
		if (!/^data:image\/jpeg;base64,/.test(dataUrl)) throw new Error("图片编码失败");
		return dataUrl;
	} finally {
		URL.revokeObjectURL(objectUrl);
	}
}

/** 读取本地图片供裁切预览：返回原始 data URL 与像素尺寸（不压缩，保留高清原图） */
export async function readAvatarImportSource(file: File): Promise<AvatarImportSource> {
	const validationError = validateAvatarImportFile(file);
	if (validationError) throw new Error(validationError);
	const dataUrl = await readFileAsDataUrl(file);
	const image = await loadImage(dataUrl);
	const width = image.naturalWidth;
	const height = image.naturalHeight;
	if (width <= 0 || height <= 0) throw new Error("图片尺寸无效");
	return { dataUrl, width, height };
}

/** 按目标宽高比计算最大居中裁切框基准尺寸（未应用缩放） */
export function getAvatarCropBaseSize(
	imageWidth: number,
	imageHeight: number,
	aspectRatio: number,
): { width: number; height: number } {
	if (!(imageWidth > 0) || !(imageHeight > 0) || !(aspectRatio > 0)) {
		throw new Error("图片尺寸或裁切比例无效");
	}
	const width = Math.min(imageWidth, imageHeight * aspectRatio);
	return { width, height: width / aspectRatio };
}

/**
 * 计算最终裁切区域（源图像素坐标）：
 * 以图片中心（或指定中心点）为基准，按缩放倍率缩小裁切框，并约束在图片范围内。
 */
export function resolveAvatarCropRect(
	imageWidth: number,
	imageHeight: number,
	aspectRatio: number,
	zoom = 1,
	centerX = imageWidth / 2,
	centerY = imageHeight / 2,
): AvatarCropRect {
	const base = getAvatarCropBaseSize(imageWidth, imageHeight, aspectRatio);
	const safeZoom = Number.isFinite(zoom)
		? Math.min(AVATAR_CROP_MAX_ZOOM, Math.max(AVATAR_CROP_MIN_ZOOM, zoom))
		: AVATAR_CROP_MIN_ZOOM;
	const cropWidth = base.width / safeZoom;
	const cropHeight = cropWidth / aspectRatio;
	const targetCenterX = Number.isFinite(centerX) ? centerX : imageWidth / 2;
	const targetCenterY = Number.isFinite(centerY) ? centerY : imageHeight / 2;
	const clampedCenterX = Math.min(imageWidth - cropWidth / 2, Math.max(cropWidth / 2, targetCenterX));
	const clampedCenterY = Math.min(imageHeight - cropHeight / 2, Math.max(cropHeight / 2, targetCenterY));
	let width = Math.max(1, Math.round(cropWidth));
	let height = Math.max(1, Math.round(cropHeight));
	let x = Math.round(clampedCenterX - width / 2);
	let y = Math.round(clampedCenterY - height / 2);
	x = Math.min(Math.max(0, x), Math.max(0, imageWidth - width));
	y = Math.min(Math.max(0, y), Math.max(0, imageHeight - height));
	// 取整后若超出源图边界，收缩到边界内
	width = Math.min(width, imageWidth - x);
	height = Math.min(height, imageHeight - y);
	return { x, y, width: Math.max(1, width), height: Math.max(1, height) };
}

/** 将源图的指定裁切区域编码为 JPEG data URL（保留高清分辨率，仅超出 maxSide 时等比缩小） */
export function cropAvatarImageToDataUrl(
	source: CanvasImageSource,
	rect: AvatarCropRect,
	options: { maxSide?: number; jpegQuality?: number } = {},
): string {
	const sourceX = Math.max(0, Math.round(rect.x));
	const sourceY = Math.max(0, Math.round(rect.y));
	const sourceWidth = Math.max(1, Math.round(rect.width));
	const sourceHeight = Math.max(1, Math.round(rect.height));
	const maxSide = options.maxSide ?? AVATAR_IMPORT_MAX_SIDE;
	const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
	const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
	const targetHeight = Math.max(1, Math.round(sourceHeight * scale));
	const canvas = document.createElement("canvas");
	canvas.width = targetWidth;
	canvas.height = targetHeight;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("当前环境不支持图片处理");
	ctx.fillStyle = "#ffffff";
	ctx.fillRect(0, 0, targetWidth, targetHeight);
	ctx.drawImage(
		source,
		sourceX,
		sourceY,
		sourceWidth,
		sourceHeight,
		0,
		0,
		targetWidth,
		targetHeight,
	);
	const dataUrl = canvas.toDataURL("image/jpeg", options.jpegQuality ?? AVATAR_IMPORT_JPEG_QUALITY);
	if (!/^data:image\/jpeg;base64,/.test(dataUrl)) throw new Error("图片编码失败");
	return dataUrl;
}

/** 从图片字节头解析原始尺寸（JPEG / PNG / GIF / BMP / WebP），无法识别时返回 null */
export function detectImageDimensions(bytes: Uint8Array): ImageDimensions | null {
	if (bytes.length < 10) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	// PNG：IHDR 块宽高（大端）
	if (
		bytes.length >= 24 &&
		bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
		bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
	) {
		return { width: view.getUint32(16), height: view.getUint32(20) };
	}
	// GIF：逻辑屏幕宽高（小端）
	if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes.length >= 10) {
		return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
	}
	// BMP：DIB 头宽高（小端，高度可为负）
	if (bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.length >= 26) {
		const width = view.getInt32(18, true);
		const height = Math.abs(view.getInt32(22, true));
		return width > 0 && height > 0 ? { width, height } : null;
	}
	// WebP：RIFF 容器
	if (
		bytes.length >= 30 &&
		bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
		bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
	) {
		const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
		if (chunk === "VP8X") {
			const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
			const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
			return { width, height };
		}
		if (chunk === "VP8L") {
			const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
			return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
		}
		if (
			chunk === "VP8 " &&
			bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a
		) {
			const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
			const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
			return width > 0 && height > 0 ? { width, height } : null;
		}
		return null;
	}
	// JPEG：扫描 SOF 段读取宽高（大端）
	if (bytes[0] === 0xff && bytes[1] === 0xd8) {
		let offset = 2;
		while (offset + 1 < bytes.length) {
			if (bytes[offset] !== 0xff) {
				offset += 1;
				continue;
			}
			while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
			if (offset >= bytes.length) break;
			const marker = bytes[offset];
			offset += 1;
			// 无长度字段的标记
			if (marker === 0x01 || marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
				continue;
			}
			if (offset + 1 >= bytes.length) break;
			const length = (bytes[offset] << 8) | bytes[offset + 1];
			if (length < 2) break;
			const isSof =
				marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
			if (isSof) {
				if (offset + 6 >= bytes.length) break;
				const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
				const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
				return width > 0 && height > 0 ? { width, height } : null;
			}
			offset += length;
		}
	}
	return null;
}

function readFileAsDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (typeof reader.result === "string") resolve(reader.result);
			else reject(new Error("图片读取失败"));
		};
		reader.onerror = () => reject(new Error("图片读取失败"));
		reader.readAsDataURL(file);
	});
}

function loadImage(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const image = new Image();
		image.onload = () => resolve(image);
		image.onerror = () => reject(new Error("图片加载失败"));
		image.src = src;
	});
}
