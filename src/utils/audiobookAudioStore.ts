// ============================================================
// 有声书中间音频存储 — 原生端落盘到 Documents/audio，网页端使用 IndexedDB
// 音频文件格式：前 8 字节为 Float64 时长（秒，小端），其后为原始音频字节
// ============================================================
import {
	BaseDirectory,
	exists,
	mkdir,
	readFile,
	remove,
	writeFile,
} from "@tauri-apps/plugin-fs";
import { isDiskPersistenceEnabled } from "./diskPersistence";
import { logger } from "./logger";

const DB_NAME = "novel-proofreader-audiobook-db";
const DB_VERSION = 1;
const STORE_NAME = "segment-audio";
const AUDIO_DIR = "audio";
const BASE_DIR = BaseDirectory.Document;
const DURATION_HEADER_BYTES = 8;

interface AudioRecord {
	key: string;
	data: ArrayBuffer;
	duration: number;
	updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;
const audioDirsReady = new Set<string>();

function openDB(): Promise<IDBDatabase> {
	if (!dbPromise) {
		dbPromise = new Promise((resolve, reject) => {
			const request = indexedDB.open(DB_NAME, DB_VERSION);
			request.onerror = () => {
				dbPromise = null;
				reject(request.error);
			};
			request.onsuccess = () => resolve(request.result);
			request.onupgradeneeded = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains(STORE_NAME)) {
					db.createObjectStore(STORE_NAME, { keyPath: "key" });
				}
			};
		});
	}
	return dbPromise;
}

// ── 原生端磁盘读写（Documents/audio）──────────────────────────

/** 音频键形如 `${novelId}:${chapterIndex}:${segmentId}`，按小说拆分到独立目录 */
function audioNovelDir(key: string): string {
	const sep = key.indexOf(":");
	const novelId = sep > 0 ? key.slice(0, sep) : "_misc";
	return `${AUDIO_DIR}/${encodeURIComponent(novelId)}`;
}

function audioFilePath(key: string): string {
	return `${audioNovelDir(key)}/${encodeURIComponent(key)}.bin`;
}

/** 旧版扁平存放路径，用于读取迁移前的音频文件 */
function legacyAudioFilePath(key: string): string {
	return `${AUDIO_DIR}/${encodeURIComponent(key)}.bin`;
}

async function ensureAudioDir(key: string): Promise<void> {
	const dir = audioNovelDir(key);
	if (audioDirsReady.has(dir)) return;
	if (!(await exists(dir, { baseDir: BASE_DIR }))) {
		await mkdir(dir, { baseDir: BASE_DIR, recursive: true });
	}
	audioDirsReady.add(dir);
}

function encodeAudioFile(data: ArrayBuffer, duration: number): Uint8Array {
	const bytes = new Uint8Array(DURATION_HEADER_BYTES + data.byteLength);
	new DataView(bytes.buffer).setFloat64(0, duration, true);
	bytes.set(new Uint8Array(data), DURATION_HEADER_BYTES);
	return bytes;
}

function decodeAudioFile(bytes: Uint8Array): { data: ArrayBuffer; duration: number } | null {
	if (bytes.byteLength < DURATION_HEADER_BYTES) return null;
	const duration = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0, true);
	const audio = bytes.slice(DURATION_HEADER_BYTES);
	return { data: audio.buffer as ArrayBuffer, duration };
}

async function saveAudioToDisk(
	key: string,
	data: ArrayBuffer,
	duration: number,
	cleanupLegacy = true,
): Promise<boolean> {
	try {
		await ensureAudioDir(key);
		await writeFile(audioFilePath(key), encodeAudioFile(data, duration), { baseDir: BASE_DIR });
		// 写入新路径后清理旧版扁平文件（迁移场景下旧版扁平文件不存在，跳过以省去额外 IPC）
		if (cleanupLegacy) {
			const legacyPath = legacyAudioFilePath(key);
			if (await exists(legacyPath, { baseDir: BASE_DIR })) {
				await remove(legacyPath, { baseDir: BASE_DIR });
			}
		}
		return true;
	} catch (error) {
		audioDirsReady.delete(audioNovelDir(key));
		logger.warn("[audiobookStorage]", "音频落盘失败:", error);
		return false;
	}
}

async function loadAudioFromDisk(
	key: string,
): Promise<{ data: ArrayBuffer; duration: number } | null> {
	try {
		const path = audioFilePath(key);
		if (await exists(path, { baseDir: BASE_DIR })) {
			const bytes = await readFile(path, { baseDir: BASE_DIR });
			const decoded = decodeAudioFile(bytes);
			if (decoded) return decoded;
		}
		// 兼容旧版扁平音频文件：读取后迁移到按小说目录
		const legacyPath = legacyAudioFilePath(key);
		if (!(await exists(legacyPath, { baseDir: BASE_DIR }))) return null;
		const bytes = await readFile(legacyPath, { baseDir: BASE_DIR });
		const decoded = decodeAudioFile(bytes);
		if (decoded) {
			try {
				await ensureAudioDir(key);
				await writeFile(path, bytes, { baseDir: BASE_DIR });
				await remove(legacyPath, { baseDir: BASE_DIR });
			} catch (error) {
				logger.warn("[audiobookStorage]", "旧版音频迁移失败:", error);
			}
		}
		return decoded;
	} catch (error) {
		logger.warn("[audiobookStorage]", "读取磁盘音频失败:", error);
		return null;
	}
}

async function deleteAudioFromDisk(key: string): Promise<void> {
	try {
		for (const path of [audioFilePath(key), legacyAudioFilePath(key)]) {
			if (await exists(path, { baseDir: BASE_DIR })) {
				await remove(path, { baseDir: BASE_DIR });
			}
		}
	} catch (error) {
		logger.warn("[audiobookStorage]", "删除磁盘音频失败:", error);
	}
}

// ── IndexedDB 读写（网页端与磁盘失败降级）────────────────────

async function saveAudioToIDB(key: string, data: ArrayBuffer, duration: number): Promise<boolean> {
	if (typeof indexedDB === "undefined") return false;
	try {
		const db = await openDB();
		return await new Promise<boolean>((resolve) => {
			const tx = db.transaction(STORE_NAME, "readwrite");
			tx.objectStore(STORE_NAME).put({ key, data, duration, updatedAt: Date.now() } satisfies AudioRecord);
			tx.oncomplete = () => resolve(true);
			tx.onerror = () => {
				logger.errorGeneric("[audiobookStorage]", "保存段落音频失败:", tx.error);
				resolve(false);
			};
		});
	} catch (error) {
		logger.errorGeneric("[audiobookStorage]", "保存段落音频异常:", error);
		return false;
	}
}

async function loadAudioFromIDB(
	key: string,
): Promise<{ data: ArrayBuffer; duration: number } | null> {
	if (typeof indexedDB === "undefined") return null;
	try {
		const db = await openDB();
		return await new Promise((resolve) => {
			const tx = db.transaction(STORE_NAME, "readonly");
			const request = tx.objectStore(STORE_NAME).get(key);
			request.onsuccess = () => {
				const record = request.result as AudioRecord | undefined;
				resolve(record ? { data: record.data, duration: record.duration } : null);
			};
			request.onerror = () => resolve(null);
		});
	} catch (error) {
		logger.errorGeneric("[audiobookStorage]", "读取段落音频异常:", error);
		return null;
	}
}

async function deleteAudioFromIDB(key: string): Promise<void> {
	if (typeof indexedDB === "undefined") return;
	try {
		const db = await openDB();
		await new Promise<void>((resolve) => {
			const tx = db.transaction(STORE_NAME, "readwrite");
			tx.objectStore(STORE_NAME).delete(key);
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
		});
	} catch (error) {
		logger.errorGeneric("[audiobookStorage]", "删除段落音频异常:", error);
	}
}

/** 列出 IndexedDB 中全部音频键（仅用于原生端迁移前清点） */
async function listAudioKeysFromIDB(): Promise<string[]> {
	if (typeof indexedDB === "undefined") return [];
	try {
		const db = await openDB();
		return await new Promise<string[]>((resolve) => {
			const tx = db.transaction(STORE_NAME, "readonly");
			const request = tx.objectStore(STORE_NAME).getAllKeys();
			request.onsuccess = () => resolve((request.result ?? []).map(String));
			request.onerror = () => resolve([]);
		});
	} catch (error) {
		logger.errorGeneric("[audiobookStorage]", "列出段落音频键异常:", error);
		return [];
	}
}

/** 批量读取一批键对应的音频记录（单事务，减少迁移时的 IndexedDB 开销） */
async function loadAudioBatchFromIDB(keys: string[]): Promise<Map<string, AudioRecord>> {
	const result = new Map<string, AudioRecord>();
	if (keys.length === 0 || typeof indexedDB === "undefined") return result;
	try {
		const db = await openDB();
		await new Promise<void>((resolve) => {
			const tx = db.transaction(STORE_NAME, "readonly");
			const store = tx.objectStore(STORE_NAME);
			for (const key of keys) {
				const request = store.get(key);
				request.onsuccess = () => {
					const record = request.result as AudioRecord | undefined;
					if (record) result.set(key, record);
				};
			}
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
		});
	} catch (error) {
		logger.warn("[audiobookStorage]", "批量读取段落音频失败:", error);
	}
	return result;
}

/** 批量删除一批键对应的音频记录（单事务） */
async function deleteAudioKeysFromIDB(keys: string[]): Promise<void> {
	if (keys.length === 0 || typeof indexedDB === "undefined") return;
	try {
		const db = await openDB();
		await new Promise<void>((resolve) => {
			const tx = db.transaction(STORE_NAME, "readwrite");
			const store = tx.objectStore(STORE_NAME);
			for (const key of keys) store.delete(key);
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
		});
	} catch (error) {
		logger.errorGeneric("[audiobookStorage]", "批量删除段落音频异常:", error);
	}
}

const AUDIO_MIGRATION_BATCH = 16;

/**
 * 原生端迁移：将 IndexedDB 中残留的段落音频分批写入磁盘（单批读/写/删），
 * 每条写盘成功后再从 IndexedDB 删除；失败则保留原记录避免丢数据。
 * 迁移在首屏渲染后后台执行，避免启动时阻塞。
 */
export async function migrateAudiobookAudioIdbToDisk(): Promise<number> {
	if (!isDiskPersistenceEnabled() || typeof indexedDB === "undefined") return 0;
	let migrated = 0;
	try {
		const keys = await listAudioKeysFromIDB();
		for (let i = 0; i < keys.length; i += AUDIO_MIGRATION_BATCH) {
			const batchKeys = keys.slice(i, i + AUDIO_MIGRATION_BATCH);
			const records = await loadAudioBatchFromIDB(batchKeys);
			const removedKeys: string[] = [];
			for (const key of batchKeys) {
				const record = records.get(key);
				if (!record) {
					removedKeys.push(key);
					continue;
				}
				const saved = await saveAudioToDisk(key, record.data, record.duration, false);
				if (!saved) continue;
				removedKeys.push(key);
				migrated++;
			}
			await deleteAudioKeysFromIDB(removedKeys);
		}
	} catch (error) {
		logger.warn("[audiobookStorage]", "迁移 IndexedDB 段落音频失败:", error);
	}
	return migrated;
}

// ── 对外接口 ────────────────────────────────────────────────

/** 保存段落音频：原生端只落盘到 Documents/audio，网页端写入 IndexedDB */
export async function saveSegmentAudio(
	key: string,
	data: ArrayBuffer,
	duration: number,
): Promise<boolean> {
	if (isDiskPersistenceEnabled()) {
		return saveAudioToDisk(key, data, duration);
	}
	return saveAudioToIDB(key, data, duration);
}

/** 读取段落音频：原生端优先读取磁盘文件，缺失时回退 IndexedDB（兼容未迁移数据） */
export async function loadSegmentAudio(
	key: string,
): Promise<{ data: ArrayBuffer; duration: number } | null> {
	if (isDiskPersistenceEnabled()) {
		const fromDisk = await loadAudioFromDisk(key);
		if (fromDisk) return fromDisk;
	}
	return loadAudioFromIDB(key);
}

/** 删除单个段落音频：原生端只删磁盘文件，网页端删 IndexedDB */
export async function deleteSegmentAudio(key: string): Promise<void> {
	if (isDiskPersistenceEnabled()) {
		await deleteAudioFromDisk(key);
		return;
	}
	await deleteAudioFromIDB(key);
}

/** 批量删除某章节的全部段落音频 */
export async function deleteSegmentAudioBatch(keys: string[]): Promise<void> {
	await Promise.all(keys.map((key) => deleteSegmentAudio(key)));
}
