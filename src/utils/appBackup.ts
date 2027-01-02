// ============================================================
// App 全量备份：收集浏览器数据与书籍文件，调用原生 ZIP 备份与恢复
// ============================================================
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
	BaseDirectory,
	exists,
	mkdir,
	readDir,
	readFile,
	readTextFile,
	remove,
	writeFile,
	writeTextFile,
} from "@tauri-apps/plugin-fs";
import { getBuildTarget } from "../lib/backend/runtime";
import { authHeaders, withAuthQuery } from "../lib/backend/auth";
import { cancelPendingSave, useNovelStore } from "../stores/novelStore";
import { CHARACTER_IMAGE_FILE_NAMES, EVENT_IMAGE_FILE_PREFIX } from "./characterImageStorage";
import {
	ensureTxtFilename,
	flushNovelStorageWrites,
	getNovelStoragePath,
	loadNovelContent,
	sanitizeNovelFilename,
	saveNovelToStorage,
} from "./fileExport";
import { logger } from "./logger";
import { isDiskPersistenceEnabled } from "./diskPersistence";
import {
	deleteNovelText,
	flushNovelTextWrites,
	getNovelStorageKey,
	listNovelKeys,
	loadNovelText,
	saveNovelText,
} from "./novelStorage";
import {
	preloadSecureStorage,
	secureStorageGet,
	secureStorageSetAsync,
} from "./secureStorage";
import { getCurrentVersion } from "./version";

const BACKUP_FORMAT = "novel-proofreader-full-backup";
const BACKUP_VERSION = 1;
const DOCUMENT_OPTIONS = { baseDir: BaseDirectory.Document };

type StringRecord = Record<string, string>;

export interface AppBackupData {
	format: typeof BACKUP_FORMAT;
	version: typeof BACKUP_VERSION;
	createdAt: string;
	appVersion: string;
	localStorage: StringRecord;
	secureStorage: StringRecord;
	novelTexts: StringRecord;
	documents: StringRecord;
}

export type BackupExportResult = "success" | "started" | "cancelled";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is StringRecord {
	return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

function isAppStorageKey(key: string): boolean {
	return key === "proofreader_has_visited"
		|| key.startsWith("novel-proofreader-")
		|| key.startsWith("novel-proofreader:");
}

const CHARACTER_IMAGE_EXTENSIONS = /\.(?:jpe?g|png|webp)$/i;
const CHARACTER_IMAGE_BASENAMES = Object.values(CHARACTER_IMAGE_FILE_NAMES);

/**
 * 分类图片采用 base64 编码写入既有 documents 清单，同时兼容新旧两种路径：
 * - 新格式：characters/<novelId>/<角色名>-<类别>.<ext>
 * - 旧格式：characters/<novelId>/<角色名>/<类别>.<ext>
 */
export function isCharacterImageDocumentPath(path: string): boolean {
	const parts = path.split("/");
	if ((parts.length !== 3 && parts.length !== 4) || parts[0] !== "characters") return false;
	const novelDir = parts[1];
	if (!novelDir || sanitizeNovelFilename(novelDir) !== novelDir) return false;
	const fileName = parts[parts.length - 1];
	if (!CHARACTER_IMAGE_EXTENSIONS.test(fileName)) return false;
	const baseName = fileName.replace(CHARACTER_IMAGE_EXTENSIONS, "");
	if (parts.length === 3) {
		const suffix = CHARACTER_IMAGE_BASENAMES.find((name) => baseName.endsWith(`-${name}`));
		if (!suffix) return false;
		const characterName = baseName.slice(0, -(suffix.length + 1));
		return !!characterName && sanitizeNovelFilename(characterName) === characterName;
	}
	const characterDir = parts[2];
	return !!characterDir
		&& sanitizeNovelFilename(characterDir) === characterDir
		&& CHARACTER_IMAGE_BASENAMES.includes(baseName);
}

/** 小说封面图片路径：characters/<novelId>/封面.<ext> */
export function isCharacterCoverDocumentPath(path: string): boolean {
	const parts = path.split("/");
	if (parts.length !== 3 || parts[0] !== "characters") return false;
	const novelDir = parts[1];
	return !!novelDir && sanitizeNovelFilename(novelDir) === novelDir
		&& parts[2].replace(CHARACTER_IMAGE_EXTENSIONS, "") === "封面";
}

/** 事件配图路径：characters/<novelId>/大事记-<eventId>.<ext> */
export function isCharacterEventImageDocumentPath(path: string): boolean {
	const parts = path.split("/");
	if (parts.length !== 3 || parts[0] !== "characters") return false;
	const novelDir = parts[1];
	if (!novelDir || sanitizeNovelFilename(novelDir) !== novelDir) return false;
	const fileName = parts[2];
	if (!CHARACTER_IMAGE_EXTENSIONS.test(fileName)) return false;
	const baseName = fileName.replace(CHARACTER_IMAGE_EXTENSIONS, "");
	if (!baseName.startsWith(EVENT_IMAGE_FILE_PREFIX)) return false;
	const eventId = baseName.slice(EVENT_IMAGE_FILE_PREFIX.length);
	return !!eventId && sanitizeNovelFilename(eventId) === eventId;
}

function isCharacterImageOrCoverPath(path: string): boolean {
	return isCharacterImageDocumentPath(path)
		|| isCharacterCoverDocumentPath(path)
		|| isCharacterEventImageDocumentPath(path);
}

function isSafeDocumentPath(path: string): boolean {
	if (isCharacterImageOrCoverPath(path)) return true;
	const parts = path.split("/");
	if (parts.length !== 2 && parts.length !== 3) return false;
	const [directory, ...rest] = parts;
	const fileName = rest[rest.length - 1];
	if (!fileName || sanitizeNovelFilename(fileName) !== fileName) return false;
	if (rest.length === 2) {
		const novelDir = rest[0];
		if (!novelDir || sanitizeNovelFilename(novelDir) !== novelDir) return false;
	}
	return (directory === "novels" && fileName.toLowerCase().endsWith(".txt"))
		|| (directory === "characters" && fileName.toLowerCase().endsWith(".json"));
}

/** 解析并严格校验数据清单，拒绝非本应用或结构异常的备份。 */
export function parseAppBackupData(raw: string): AppBackupData {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new Error("备份中的应用数据不是有效 JSON");
	}
	if (!isRecord(value)
		|| value.format !== BACKUP_FORMAT
		|| value.version !== BACKUP_VERSION
		|| typeof value.createdAt !== "string"
		|| typeof value.appVersion !== "string"
		|| !isStringRecord(value.localStorage)
		|| !isStringRecord(value.secureStorage)
		|| !isStringRecord(value.novelTexts)
		|| !isStringRecord(value.documents)
	) {
		throw new Error("备份数据格式不正确或版本不受支持");
	}
	if (Object.keys(value.localStorage).some((key) => !isAppStorageKey(key))) {
		throw new Error("备份包含不属于本应用的本地设置");
	}
	if (Object.keys(value.secureStorage).some((key) => !key || key.includes("/") || key.includes("\\"))) {
		throw new Error("备份包含无效的安全存储键");
	}
	if (Object.keys(value.novelTexts).some((key) => !key.startsWith("novel:") || key.length <= 6)) {
		throw new Error("备份包含无效的小说存储键");
	}
	if (Object.keys(value.documents).some((key) => !isSafeDocumentPath(key))) {
		throw new Error("备份包含不安全的书籍或角色文件路径");
	}
	return {
		format: BACKUP_FORMAT,
		version: BACKUP_VERSION,
		createdAt: value.createdAt,
		appVersion: value.appVersion,
		localStorage: value.localStorage,
		secureStorage: value.secureStorage,
		novelTexts: value.novelTexts,
		documents: value.documents,
	};
}

async function collectDocuments(): Promise<StringRecord> {
	const documents: StringRecord = {};
	for (const [directory, extension] of [["novels", ".txt"], ["characters", ".json"]] as const) {
		if (!(await exists(directory, DOCUMENT_OPTIONS))) continue;
		const entries = await readDir(directory, DOCUMENT_OPTIONS);
		for (const entry of entries) {
			if (!entry.name) continue;
			if (entry.isDirectory) {
				// 按小说拆分的子目录（如 novels/<novelId>/<name>.txt、characters/<novelId>/<小说名称>.json）
				const subDir = `${directory}/${entry.name}`;
				if (!isSafeDocumentPath(`${subDir}/placeholder${extension}`)) continue;
				const subEntries = await readDir(subDir, DOCUMENT_OPTIONS);
				for (const subEntry of subEntries) {
					if (!subEntry.name) continue;
					if (subEntry.isDirectory) {
						if (directory !== "characters" || !isSafeDocumentPath(`${subDir}/${subEntry.name}/placeholder.json`)) continue;
						const characterDir = `${subDir}/${subEntry.name}`;
						for (const imageEntry of await readDir(characterDir, DOCUMENT_OPTIONS)) {
							if (!imageEntry.name || imageEntry.isDirectory) continue;
							const imagePath = `${characterDir}/${imageEntry.name}`;
							if (!isCharacterImageDocumentPath(imagePath)) continue;
							const bytes = await readFile(imagePath, DOCUMENT_OPTIONS);
							documents[imagePath] = bytesToBase64(bytes);
						}
						continue;
					}
					const path = `${subDir}/${subEntry.name}`;
					if (isCharacterImageOrCoverPath(path)) {
						const bytes = await readFile(path, DOCUMENT_OPTIONS);
						documents[path] = bytesToBase64(bytes);
						continue;
					}
					if (!subEntry.name.toLowerCase().endsWith(extension)) continue;
					if (!isSafeDocumentPath(path)) continue;
					documents[path] = await readTextFile(path, DOCUMENT_OPTIONS);
				}
				continue;
			}
			if (!entry.name.toLowerCase().endsWith(extension)) continue;
			const path = `${directory}/${entry.name}`;
			if (!isSafeDocumentPath(path)) continue;
			documents[path] = await readTextFile(path, DOCUMENT_OPTIONS);
		}
	}
	return documents;
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let index = 0; index < bytes.length; index += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
	}
	return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
	const binary = atob(base64);
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function collectNovelTexts(documents: StringRecord): Promise<StringRecord> {
	const texts: StringRecord = {};
	// 原生端小说正文已全部落盘到 documents，不再从 IndexedDB 收集
	if (!isDiskPersistenceEnabled()) {
		for (const key of await listNovelKeys()) {
			const text = await loadNovelText(key);
			if (text !== null) texts[key] = text;
		}
	}

	const novelState = useNovelStore.getState();
	for (const novel of novelState.novels) {
		const key = getNovelStorageKey(novel.name);
		const documentPath = getNovelStoragePath(novel.id, ensureTxtFilename(novel.name));
		let text = novel.id === novelState.currentNovelId && novel.fullText
			? novel.fullText
			: texts[key] ?? documents[documentPath] ?? novel.fullText;
		if (!text) {
			text = await loadNovelContent(novel.id, ensureTxtFilename(novel.name)) ?? text ?? "";
		}
		texts[key] = text;
		documents[documentPath] = text;
	}
	return texts;
}

async function collectAppBackupData(): Promise<AppBackupData> {
	await preloadSecureStorage();
	const localStorageData: StringRecord = {};
	const secureStorageData: StringRecord = {};
	const storageKeys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
		.filter((key): key is string => key !== null);
	for (const key of storageKeys) {
		if (!isAppStorageKey(key)) continue;
		const value = localStorage.getItem(key);
		if (value !== null) localStorageData[key] = value;
	}
	for (const rawKey of storageKeys) {
		if (!rawKey.startsWith("secure-")) continue;
		const key = rawKey.slice("secure-".length);
		const value = secureStorageGet(key);
		if (value === null) {
			throw new Error(`安全设置「${key}」无法解密，请重新填写后再备份`);
		}
		secureStorageData[key] = value;
	}

	const documents = await collectDocuments();
	return {
		format: BACKUP_FORMAT,
		version: BACKUP_VERSION,
		createdAt: new Date().toISOString(),
		appVersion: await getCurrentVersion(),
		localStorage: localStorageData,
		secureStorage: secureStorageData,
		novelTexts: await collectNovelTexts(documents),
		documents,
	};
}

function backupFileName(): string {
	const now = new Date();
	const pad = (value: number) => String(value).padStart(2, "0");
	const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
	return `novel-proofreader-backup-${timestamp}.zip`;
}

function startWebDownload(data: string, fileName: string): void {
	const frameName = "proofreader-backup-download";
	let frame = document.querySelector<HTMLIFrameElement>(`iframe[name="${frameName}"]`);
	if (!frame) {
		frame = document.createElement("iframe");
		frame.name = frameName;
		frame.hidden = true;
		frame.setAttribute("aria-hidden", "true");
		document.body.appendChild(frame);
	}
	const form = document.createElement("form");
	form.method = "POST";
	form.action = withAuthQuery("/api/backup/export");
	form.enctype = "application/x-www-form-urlencoded";
	form.target = frameName;
	form.hidden = true;
	for (const [name, value] of [["data", data], ["fileName", fileName]] as const) {
		const input = document.createElement("input");
		input.type = "hidden";
		input.name = name;
		input.value = value;
		form.appendChild(input);
	}
	document.body.appendChild(form);
	form.submit();
	form.remove();
}

export async function exportAppBackup(): Promise<BackupExportResult> {
	const data = await collectAppBackupData();
	const serialized = JSON.stringify(data);
	const fileName = backupFileName();
	if (getBuildTarget() === "web") {
		startWebDownload(serialized, fileName);
		return "started";
	}
	const path = await save({
		title: "备份全部 App 数据",
		defaultPath: fileName,
		filters: [{ name: "Proof Reader 全量备份", extensions: ["zip"] }],
	});
	if (!path) return "cancelled";
	await invoke("app_backup_export", { path, data: serialized });
	logger.info("[Backup]", `全量备份已导出: ${path}`);
	return "success";
}

function selectWebBackupFile(): Promise<File | null> {
	return new Promise((resolve) => {
		const input = document.createElement("input");
		input.type = "file";
		input.accept = ".zip,application/zip";
		input.hidden = true;
		const finish = (file: File | null) => {
			input.remove();
			resolve(file);
		};
		input.onchange = () => finish(input.files?.[0] ?? null);
		input.oncancel = () => finish(null);
		document.body.appendChild(input);
		input.click();
	});
}

async function importWebBackup(): Promise<string> {
	const file = await selectWebBackupFile();
	if (!file) return "";
	const response = await fetch("/api/backup/import", {
		method: "POST",
		headers: { "content-type": "application/zip", ...authHeaders() },
		body: file,
	});
	const text = await response.text();
	let payload: { data?: unknown; error?: unknown } = {};
	try {
		payload = JSON.parse(text) as { data?: unknown; error?: unknown };
	} catch {
		if (!response.ok) throw new Error(text || `导入失败: HTTP ${response.status}`);
	}
	if (!response.ok || typeof payload.error === "string") {
		throw new Error(typeof payload.error === "string" ? payload.error : `导入失败: HTTP ${response.status}`);
	}
	if (typeof payload.data !== "string") throw new Error("服务器返回的备份数据格式不正确");
	return payload.data;
}

/** 选择备份 ZIP 并恢复其中的模型文件，返回经过校验的应用数据清单。 */
export async function importAppBackup(): Promise<AppBackupData | null> {
	let raw: string;
	if (getBuildTarget() === "web") {
		raw = await importWebBackup();
	} else {
		const selected = await open({
			title: "选择 App 全量备份",
			multiple: false,
			filters: [{ name: "Proof Reader 全量备份", extensions: ["zip"] }],
		});
		const path = Array.isArray(selected) ? selected[0] : selected;
		if (!path) return null;
		raw = await invoke<string>("app_backup_import", { path });
	}
	return raw ? parseAppBackupData(raw) : null;
}

/** 只替换应用自己的 localStorage 项，保留 Web 部署访问令牌等环境数据。 */
export function replaceBackupLocalStorage(values: StringRecord): void {
	const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
		.filter((key): key is string => key !== null);
	for (const key of keys) {
		if (isAppStorageKey(key) && !(key in values)) localStorage.removeItem(key);
	}
	for (const [key, value] of Object.entries(values)) {
		if (!isAppStorageKey(key)) throw new Error("备份包含不允许恢复的设置键");
		localStorage.setItem(key, value);
	}
}

/** 从备份的 localStorage 中解析小说名对应的 novelId（用于兼容旧版扁平小说文件） */
function findNovelIdFromBackup(data: AppBackupData, name: string): string | null {
	const raw = data.localStorage["novel-proofreader-novels"];
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!isRecord(parsed) || !isRecord(parsed.state)) return null;
		const novels = parsed.state.novels;
		if (!Array.isArray(novels)) return null;
		const found = novels.find((item) => isRecord(item) && item.name === name);
		return found && isRecord(found) && typeof found.id === "string" ? found.id : null;
	} catch {
		return null;
	}
}

async function listDocumentFiles(directory: string, extension: string): Promise<string[]> {
	const result: string[] = [];
	if (!(await exists(directory, DOCUMENT_OPTIONS))) return result;
	for (const entry of await readDir(directory, DOCUMENT_OPTIONS)) {
		if (!entry.name) continue;
		const path = `${directory}/${entry.name}`;
		if (entry.isDirectory) {
			result.push(...(await listDocumentFiles(path, extension)));
			continue;
		}
		if (entry.name.toLowerCase().endsWith(extension)) result.push(path);
	}
	return result;
}

async function restoreDocuments(data: AppBackupData): Promise<void> {
	await mkdir("novels", { ...DOCUMENT_OPTIONS, recursive: true });
	await mkdir("characters", { ...DOCUMENT_OPTIONS, recursive: true });
	const derivedNovelKeys = new Set<string>();
	for (const [path, content] of Object.entries(data.documents)) {
		if (!isSafeDocumentPath(path)) throw new Error("备份文件路径不安全");
		const parts = path.split("/");
		if (parts[0] === "novels") {
			const fileName = parts[parts.length - 1];
			const name = fileName.replace(/\.txt$/i, "");
			if (parts.length === 3) {
				let novelId = parts[1];
				try {
					novelId = decodeURIComponent(parts[1]);
				} catch {
					// 保留原目录名
				}
				if (!(await saveNovelToStorage(novelId, fileName, content))) throw new Error(`小说文件恢复失败: ${path}`);
			} else {
				// 旧版扁平备份：优先按备份内小说元数据定位 novelId，找不到时才按旧路径恢复
				const novelId = findNovelIdFromBackup(data, name);
				if (novelId) {
					if (!(await saveNovelToStorage(novelId, fileName, content))) throw new Error(`小说文件恢复失败: ${path}`);
				} else {
					await writeTextFile(path, content, DOCUMENT_OPTIONS);
				}
			}
			const key = getNovelStorageKey(name);
			derivedNovelKeys.add(key);
			if (!isDiskPersistenceEnabled() && !(key in data.novelTexts) && !(await saveNovelText(key, content))) {
				throw new Error(`小说正文恢复失败: ${key}`);
			}
		} else if (isCharacterImageOrCoverPath(path)) {
			const encoded = content.replace(/\s/g, "");
			if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
				throw new Error(`角色图片备份格式无效: ${path}`);
			}
			try {
				const bytes = base64ToBytes(encoded);
				if (!bytes.length) throw new Error("图片内容为空");
				const parentDir = parts.length === 3
					? `characters/${parts[1]}`
					: `characters/${parts[1]}/${parts[2]}`;
				await mkdir(parentDir, { ...DOCUMENT_OPTIONS, recursive: true });
				await writeFile(path, bytes, DOCUMENT_OPTIONS);
			} catch {
				throw new Error(`角色图片恢复失败: ${path}`);
			}
		} else {
			if (parts.length === 3) {
				await mkdir(`characters/${parts[1]}`, { ...DOCUMENT_OPTIONS, recursive: true });
			}
			await writeTextFile(path, content, DOCUMENT_OPTIONS);
		}
	}
	// 原生端小说正文通过 documents 直接落盘，不再写入 IndexedDB
	if (!isDiskPersistenceEnabled()) {
		for (const [key, text] of Object.entries(data.novelTexts)) {
			if (!(await saveNovelText(key, text))) throw new Error(`小说正文恢复失败: ${key}`);
		}
	}

	// 新数据全部写入后再清理备份中不存在的旧文件，避免提前删除现有内容。
	for (const path of await listDocumentFiles("novels", ".txt")) {
		if (!(path in data.documents) && isSafeDocumentPath(path)) await remove(path, DOCUMENT_OPTIONS);
	}
	for (const extension of [".json", ".jpg", ".jpeg", ".png", ".webp"]) {
		for (const path of await listDocumentFiles("characters", extension)) {
			if (!(path in data.documents) && isSafeDocumentPath(path)) await remove(path, DOCUMENT_OPTIONS);
		}
	}
	if (!isDiskPersistenceEnabled()) {
		for (const key of await listNovelKeys()) {
			if (!(key in data.novelTexts) && !derivedNovelKeys.has(key)) await deleteNovelText(key);
		}
	}
}

export async function restoreAppBackup(data: AppBackupData): Promise<void> {
	cancelPendingSave();
	await Promise.all([flushNovelStorageWrites(), flushNovelTextWrites()]);
	await restoreDocuments(data);
	replaceBackupLocalStorage(data.localStorage);
	await preloadSecureStorage();
	const secureKeys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
		.filter((key): key is string => key?.startsWith("secure-") ?? false);
	for (const rawKey of secureKeys) localStorage.removeItem(rawKey);
	for (const [key, value] of Object.entries(data.secureStorage)) {
		if (!(await secureStorageSetAsync(key, value))) throw new Error(`安全设置恢复失败: ${key}`);
	}
	logger.info("[Backup]", `应用数据恢复完成：${Object.keys(data.localStorage).length} 项设置，${Object.keys(data.novelTexts).length} 本小说正文`);
}
