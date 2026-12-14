// ============================================================
// 有声书中间音频存储 — 使用 IndexedDB 持久化各段生成结果
// ============================================================
import { logger } from "./logger";

const DB_NAME = "novel-proofreader-audiobook-db";
const DB_VERSION = 1;
const STORE_NAME = "segment-audio";

interface AudioRecord {
	key: string;
	data: ArrayBuffer;
	duration: number;
	updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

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

/** 保存段落音频（不存在时静默降级，避免影响生成流程） */
export async function saveSegmentAudio(
	key: string,
	data: ArrayBuffer,
	duration: number,
): Promise<boolean> {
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

/** 读取段落音频 */
export async function loadSegmentAudio(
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

/** 删除单个段落音频 */
export async function deleteSegmentAudio(key: string): Promise<void> {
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

/** 批量删除某章节的全部段落音频 */
export async function deleteSegmentAudioBatch(keys: string[]): Promise<void> {
	await Promise.all(keys.map((key) => deleteSegmentAudio(key)));
}
