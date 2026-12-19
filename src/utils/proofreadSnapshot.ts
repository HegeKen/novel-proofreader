// ============================================================
// 整章校对快照 — 在采纳修订前保存章节正文，支持整章回滚
// 快照存放在独立的 IndexedDB 库中，避免与正文的批量写入互相覆盖
// ============================================================
import { logger } from "./logger";

const SNAPSHOT_DB = "novel-proofreader-snapshots";
const SNAPSHOT_STORE = "chapterSnapshots";
const SNAPSHOT_DB_VERSION = 1;
/** 每个章节保留的快照数量上限，避免长期使用后无限增长 */
const MAX_SNAPSHOTS_PER_CHAPTER = 10;

export interface ProofreadSnapshot {
	/** `${novelId}:${chapterId}:${timestamp}` */
	id: string;
	novelId: string;
	chapterId: number;
	createdAt: number;
	/** 快照对应的章节标题，便于在列表中识别 */
	chapterTitle: string;
	/** 快照覆盖的错误数量，用于在列表中展示变更规模 */
	errorCount: number;
	/** 章节正文快照 */
	content: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openSnapshotDB(): Promise<IDBDatabase> {
	if (dbPromise) return dbPromise;
	dbPromise = new Promise((resolve, reject) => {
		const request = indexedDB.open(SNAPSHOT_DB, SNAPSHOT_DB_VERSION);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => resolve(request.result);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
				const store = db.createObjectStore(SNAPSHOT_STORE, { keyPath: "id" });
				store.createIndex("byNovelChapter", ["novelId", "chapterId"]);
				store.createIndex("byNovel", "novelId");
			}
		};
	});
	return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
		tx.onabort = () => reject(tx.error);
	});
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

/** 生成快照 id */
export function buildSnapshotId(novelId: string, chapterId: number, createdAt: number): string {
	return `${novelId}:${chapterId}:${createdAt}`;
}

/**
 * 保存章节快照。
 * @param content 回滚时应恢复的章节正文（通常取采纳修订前的内容）
 */
export async function saveChapterSnapshot(
	novelId: string,
	chapterId: number,
	chapterTitle: string,
	content: string,
	errorCount = 0,
): Promise<ProofreadSnapshot | null> {
	if (!content) return null;
	const createdAt = Date.now();
	const snapshot: ProofreadSnapshot = {
		id: buildSnapshotId(novelId, chapterId, createdAt),
		novelId,
		chapterId,
		createdAt,
		chapterTitle,
		errorCount,
		content,
	};
	try {
		const db = await openSnapshotDB();
		const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
		tx.objectStore(SNAPSHOT_STORE).put(snapshot);
		await txDone(tx);
		await pruneSnapshots(novelId, chapterId);
		return snapshot;
	} catch (e) {
		logger.errorGeneric("[ProofreadSnapshot]", "保存章节快照失败:", e);
		return null;
	}
}

/** 列出某章节的全部快照，按时间倒序 */
export async function listChapterSnapshots(
	novelId: string,
	chapterId: number,
): Promise<ProofreadSnapshot[]> {
	try {
		const db = await openSnapshotDB();
		const tx = db.transaction(SNAPSHOT_STORE, "readonly");
		const index = tx.objectStore(SNAPSHOT_STORE).index("byNovelChapter");
		const rows = await requestToPromise(index.getAll([novelId, chapterId]));
		return (rows as ProofreadSnapshot[]).sort((a, b) => b.createdAt - a.createdAt);
	} catch (e) {
		logger.errorGeneric("[ProofreadSnapshot]", "读取章节快照失败:", e);
		return [];
	}
}

/** 列出某小说的全部快照，按时间倒序 */
export async function listNovelSnapshots(novelId: string): Promise<ProofreadSnapshot[]> {
	try {
		const db = await openSnapshotDB();
		const tx = db.transaction(SNAPSHOT_STORE, "readonly");
		const index = tx.objectStore(SNAPSHOT_STORE).index("byNovel");
		const rows = await requestToPromise(index.getAll(novelId));
		return (rows as ProofreadSnapshot[]).sort((a, b) => b.createdAt - a.createdAt);
	} catch (e) {
		logger.errorGeneric("[ProofreadSnapshot]", "读取小说快照失败:", e);
		return [];
	}
}

/** 删除单条快照 */
export async function deleteSnapshot(snapshotId: string): Promise<boolean> {
	try {
		const db = await openSnapshotDB();
		const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
		tx.objectStore(SNAPSHOT_STORE).delete(snapshotId);
		await txDone(tx);
		return true;
	} catch (e) {
		logger.errorGeneric("[ProofreadSnapshot]", "删除快照失败:", e);
		return false;
	}
}

/** 删除某小说的全部快照（删除小说时调用） */
export async function clearNovelSnapshots(novelId: string): Promise<void> {
	try {
		const db = await openSnapshotDB();
		const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
		const index = tx.objectStore(SNAPSHOT_STORE).index("byNovel");
		const keys = (await requestToPromise(index.getAllKeys(novelId))) as IDBValidKey[];
		const store = tx.objectStore(SNAPSHOT_STORE);
		for (const key of keys) {
			store.delete(key);
		}
		await txDone(tx);
	} catch (e) {
		logger.errorGeneric("[ProofreadSnapshot]", "清空小说快照失败:", e);
	}
}

/** 清空全部快照（清空缓存时调用） */
export async function clearAllSnapshots(): Promise<void> {
	try {
		const db = await openSnapshotDB();
		const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
		tx.objectStore(SNAPSHOT_STORE).clear();
		await txDone(tx);
	} catch (e) {
		logger.errorGeneric("[ProofreadSnapshot]", "清空全部快照失败:", e);
	}
}

/** 超出保留上限时删除最旧的快照 */
async function pruneSnapshots(novelId: string, chapterId: number): Promise<void> {
	const snapshots = await listChapterSnapshots(novelId, chapterId);
	const overflow = snapshots.slice(MAX_SNAPSHOTS_PER_CHAPTER);
	for (const snapshot of overflow) {
		await deleteSnapshot(snapshot.id);
	}
}
