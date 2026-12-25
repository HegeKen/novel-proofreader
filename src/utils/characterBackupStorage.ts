// ============================================================
// 角色/大事记数据 IndexedDB 备份 — localStorage 配额不足时的降级存储
// ============================================================
import { logger } from "./logger";

const DB_NAME = "novel-proofreader-characters-db";
const DB_VERSION = 1;
const STORE_NAME = "backup";
const BACKUP_KEY = "state";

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

/** 保存完整角色数据备份（覆盖旧备份） */
export async function saveCharacterBackup(value: string): Promise<boolean> {
	if (typeof indexedDB === "undefined") return false;
	try {
		const db = await openDB();
		const tx = db.transaction(STORE_NAME, "readwrite");
		tx.objectStore(STORE_NAME).put({ key: BACKUP_KEY, value, savedAt: Date.now() });
		return await new Promise((resolve) => {
			tx.oncomplete = () => resolve(true);
			tx.onerror = () => {
				logger.warn("[characterBackupStorage]", "保存角色数据备份失败:", tx.error);
				resolve(false);
			};
		});
	} catch (e) {
		logger.warn("[characterBackupStorage]", "保存角色数据备份异常:", e);
		return false;
	}
}

/** 读取角色数据备份，无备份时返回 null */
export async function loadCharacterBackup(): Promise<string | null> {
	if (typeof indexedDB === "undefined") return null;
	try {
		const db = await openDB();
		const tx = db.transaction(STORE_NAME, "readonly");
		const request = tx.objectStore(STORE_NAME).get(BACKUP_KEY);
		return await new Promise((resolve) => {
			request.onsuccess = () => {
				const result = request.result as { value?: string } | undefined;
				resolve(typeof result?.value === "string" ? result.value : null);
			};
			request.onerror = () => resolve(null);
		});
	} catch (e) {
		logger.warn("[characterBackupStorage]", "读取角色数据备份异常:", e);
		return null;
	}
}

/** 删除角色数据备份（localStorage 写入成功后清理，避免旧备份覆盖新数据） */
export async function deleteCharacterBackup(): Promise<void> {
	if (typeof indexedDB === "undefined") return;
	try {
		const db = await openDB();
		const tx = db.transaction(STORE_NAME, "readwrite");
		tx.objectStore(STORE_NAME).delete(BACKUP_KEY);
		await new Promise<void>((resolve) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
		});
	} catch (e) {
		logger.warn("[characterBackupStorage]", "删除角色数据备份异常:", e);
	}
}
