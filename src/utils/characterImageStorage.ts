// ============================================================
// 角色图片文件存储 — 按 novelId 目录实时保存角色照片副本
// 目录：Documents/characters/<novelId>/<角色名>-<类别>.<扩展名>
// 封面：Documents/characters/<novelId>/封面.<扩展名>
// ============================================================
import { BaseDirectory, exists, mkdir, remove, writeFile } from "@tauri-apps/plugin-fs";
import type { AvatarShotType, CharacterInfo } from "../types";
import { getBuildTarget } from "../lib/backend/runtime";
import { encodeNovelIdSegment, sanitizeNovelFilename } from "./fileExport";
import { logger } from "./logger";

export type CharacterImageKind = AvatarShotType | "avatar";

const DOCUMENT_OPTIONS = { baseDir: BaseDirectory.Document };
const IMAGE_KINDS: CharacterImageKind[] = ["avatar", "portrait", "halfBody", "fullBody", "threeView"];
const DATA_URL_PATTERN = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/;

/** 图片类别对应的文件名（与界面中的画面类型一致） */
export const CHARACTER_IMAGE_FILE_NAMES: Record<CharacterImageKind, string> = {
	avatar: "当前头像",
	portrait: "头像",
	halfBody: "半身照",
	fullBody: "全身照",
	threeView: "三视图",
};

/** 角色图片文件路径：characters/<novelId>/<角色名>-<类别>.<扩展名> */
export function getCharacterImagePath(
	novelId: string,
	characterName: string,
	kind: CharacterImageKind,
	extension: string,
): string {
	return `characters/${encodeNovelIdSegment(novelId)}/${sanitizeNovelFilename(characterName)}-${CHARACTER_IMAGE_FILE_NAMES[kind]}.${extension}`;
}

/** 已生成的小说封面也按 novelId 保存到 characters/<novelId>/封面.<扩展名> */
export function getNovelCoverImagePath(novelId: string, extension: string): string {
	return `characters/${encodeNovelIdSegment(novelId)}/封面.${extension}`;
}

/** 事件配图文件名前缀：characters/<novelId>/大事记-<eventId>.<扩展名> */
export const EVENT_IMAGE_FILE_PREFIX = "大事记-";

export function getEventImagePath(novelId: string, eventId: string, extension: string): string {
	return `characters/${encodeNovelIdSegment(novelId)}/${EVENT_IMAGE_FILE_PREFIX}${sanitizeNovelFilename(eventId)}.${extension}`;
}

/** 将生成的小说封面同步保存为应用 Documents 内的图片文件 */
export async function persistGeneratedNovelCover(novelId: string, dataUrl: string): Promise<void> {
	if (getBuildTarget() === "web" || !novelId.trim()) return;
	const decoded = decodeImageDataUrl(dataUrl);
	if (!decoded) return;
	const novelDir = `characters/${encodeNovelIdSegment(novelId)}`;
	try {
		if (!(await exists(novelDir, DOCUMENT_OPTIONS))) {
			await mkdir(novelDir, { ...DOCUMENT_OPTIONS, recursive: true });
		}
		for (const extension of ["jpg", "png", "webp"] as const) {
			if (extension === decoded.extension) continue;
			const oldPath = getNovelCoverImagePath(novelId, extension);
			if (await exists(oldPath, DOCUMENT_OPTIONS)) await remove(oldPath, DOCUMENT_OPTIONS);
		}
		await writeFile(getNovelCoverImagePath(novelId, decoded.extension), decoded.bytes, DOCUMENT_OPTIONS);
	} catch (error) {
		logger.warn("[characterImageStorage]", "保存小说封面失败:", error);
	}
}

function decodeImageDataUrl(dataUrl: string): { bytes: Uint8Array; extension: string } | null {
	const match = DATA_URL_PATTERN.exec(dataUrl.trim());
	if (!match) return null;
	try {
		const binary = atob(match[2].replace(/\s/g, ""));
		const bytes = new Uint8Array(binary.length);
		for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
		const mime = match[1].toLowerCase();
		const extension = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
		return { bytes, extension };
	} catch {
		return null;
	}
}

async function writeCharacterImage(
	novelId: string,
	characterName: string,
	kind: CharacterImageKind,
	dataUrl: string,
): Promise<void> {
	if (getBuildTarget() === "web") return;
	const decoded = decodeImageDataUrl(dataUrl);
	if (!decoded) return;
	const novelDir = `characters/${encodeNovelIdSegment(novelId)}`;
	try {
		if (!(await exists(novelDir, DOCUMENT_OPTIONS))) {
			await mkdir(novelDir, { ...DOCUMENT_OPTIONS, recursive: true });
		}
		// 清除同类别的旧格式，避免重新生成或更换编码后留下重复文件
		for (const extension of ["jpg", "png", "webp"] as const) {
			if (extension === decoded.extension) continue;
			const oldPath = getCharacterImagePath(novelId, characterName, kind, extension);
			if (await exists(oldPath, DOCUMENT_OPTIONS)) await remove(oldPath, DOCUMENT_OPTIONS);
		}
		await writeFile(
			getCharacterImagePath(novelId, characterName, kind, decoded.extension),
			decoded.bytes,
			DOCUMENT_OPTIONS,
		);
	} catch (error) {
		logger.warn("[characterImageStorage]", `保存角色图片失败: ${characterName}/${kind}`, error);
	}
}

/** 将事件配图同步保存为独立图片文件副本（事件数据中仍保留 data URL，双写兼容） */
export async function persistEventImage(
	novelId: string,
	eventId: string,
	dataUrl: string,
): Promise<boolean> {
	if (getBuildTarget() === "web") return true;
	const safeNovelId = novelId.trim();
	const rawEventId = eventId.trim();
	if (!safeNovelId || !rawEventId) return false;
	const decoded = decodeImageDataUrl(dataUrl);
	if (!decoded) {
		logger.warn("[characterImageStorage]", `事件配图格式无效，跳过保存: ${rawEventId}`);
		return false;
	}
	const novelDir = `characters/${encodeNovelIdSegment(safeNovelId)}`;
	try {
		if (!(await exists(novelDir, DOCUMENT_OPTIONS))) {
			await mkdir(novelDir, { ...DOCUMENT_OPTIONS, recursive: true });
		}
		for (const extension of ["jpg", "png", "webp"] as const) {
			if (extension === decoded.extension) continue;
			const oldPath = getEventImagePath(safeNovelId, rawEventId, extension);
			if (await exists(oldPath, DOCUMENT_OPTIONS)) await remove(oldPath, DOCUMENT_OPTIONS);
		}
		await writeFile(
			getEventImagePath(safeNovelId, rawEventId, decoded.extension),
			decoded.bytes,
			DOCUMENT_OPTIONS,
		);
		return true;
	} catch (error) {
		logger.warn("[characterImageStorage]", `保存事件配图失败: ${rawEventId}`, error);
		return false;
	}
}

/** 清除或删除事件时移除对应的事件配图文件 */
export async function removeEventImage(novelId: string, eventId: string): Promise<boolean> {
	if (getBuildTarget() === "web") return true;
	const safeNovelId = novelId.trim();
	const rawEventId = eventId.trim();
	if (!safeNovelId || !rawEventId) return false;
	try {
		for (const extension of ["jpg", "png", "webp"] as const) {
			const path = getEventImagePath(safeNovelId, rawEventId, extension);
			if (await exists(path, DOCUMENT_OPTIONS)) await remove(path, DOCUMENT_OPTIONS);
		}
		return true;
	} catch (error) {
		logger.warn("[characterImageStorage]", `删除事件配图失败: ${rawEventId}`, error);
		return false;
	}
}

/** 写入角色当前的头像及各画面类型图片副本，避免重复覆盖已相同的 data URL */
export async function persistCharacterImages(
	novelId: string,
	character: Pick<CharacterInfo, "name" | "avatar" | "avatarShots">,
	previous?: Pick<CharacterInfo, "name" | "avatar" | "avatarShots">,
): Promise<void> {
	const safeNovelId = novelId.trim();
	const characterName = character.name.trim();
	if (!safeNovelId || !characterName || getBuildTarget() === "web") return;
	const sameCharacterName = previous?.name.trim() === characterName;
	for (const kind of IMAGE_KINDS) {
		const dataUrl = kind === "avatar" ? character.avatar : character.avatarShots?.[kind];
		const previousDataUrl = kind === "avatar" ? previous?.avatar : previous?.avatarShots?.[kind];
		if (!dataUrl || (sameCharacterName && previousDataUrl === dataUrl)) continue;
		await writeCharacterImage(safeNovelId, characterName, kind, dataUrl);
	}
}

/** 从角色表单删除头像时同步移除对应图片文件，避免重新出现旧照片 */
export async function removeCharacterImageFiles(
	novelId: string,
	characterName: string,
): Promise<void> {
	if (getBuildTarget() === "web") return;
	const safeNovelId = novelId.trim();
	const safeCharacterName = characterName.trim();
	if (!safeNovelId || !safeCharacterName) return;
	for (const kind of IMAGE_KINDS) {
		for (const extension of ["jpg", "png", "webp"] as const) {
			const path = getCharacterImagePath(safeNovelId, safeCharacterName, kind, extension);
			try {
				if (await exists(path, DOCUMENT_OPTIONS)) await remove(path, DOCUMENT_OPTIONS);
			} catch (error) {
				logger.warn("[characterImageStorage]", `删除角色图片失败: ${path}`, error);
			}
		}
	}
}

/**
 * 清理旧版按「小说名/角色名/类别」分目录保存的照片残留：
 * characters/<小说名>/ 下的旧照片与新结构 characters/<novelId>/ 并存时，
 * 手动落盘后删除旧目录，避免用户仍看到未替换的旧照片。
 */
export async function removeLegacyCharacterImageDir(
	novelId: string,
	novelName: string,
): Promise<void> {
	if (getBuildTarget() === "web") return;
	const encodedId = encodeNovelIdSegment(novelId.trim());
	const legacyName = sanitizeNovelFilename(novelName.trim());
	if (!encodedId || !legacyName || encodedId === legacyName) return;
	const legacyDir = `characters/${legacyName}`;
	try {
		if (await exists(legacyDir, DOCUMENT_OPTIONS)) {
			await remove(legacyDir, { ...DOCUMENT_OPTIONS, recursive: true });
		}
	} catch (error) {
		logger.warn("[characterImageStorage]", `清理旧版角色图片目录失败: ${legacyDir}`, error);
	}
}
