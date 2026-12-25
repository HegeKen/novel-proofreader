// ============================================================
// 整章校对快照 — 在采纳修订前保存章节正文，支持整章回滚
// 原生端落盘到 Documents/proofread/snapshots/<novelId>/snapshots.json，
// 网页端存放在独立的 IndexedDB 库中，避免与正文的批量写入互相覆盖
// ============================================================
import { logger } from "./logger";
import {
	deleteDiskDirNow,
	deleteDiskFileNow,
	isDiskPersistenceEnabled,
	readDiskDirEntries,
	readDiskFile,
	writeDiskFileNow,
} from "./diskPersistence";

const SNAPSHOT_DB = "novel-proofreader-snapshots";
const SNAPSHOT_STORE = "chapterSnapshots";
const SNAPSHOT_DB_VERSION = 1;
/** 每个章节保留的快照数量上限，避免长期使用后无限增长 */
const MAX_SNAPSHOTS_PER_CHAPTER = 10;
const SNAPSHOT_DIR = "proofread/snapshots";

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

// ── 原生端磁盘存储：proofread/snapshots/<novelId>/snapshots.json

function snapshotsFilePath(novelId: string): string {
	return `${SNAPSHOT_DIR}/${encodeURIComponent(novelId).replace(/\.\./g, ".")}/snapshots.json`;
}

let snapshotDiskChain: Promise<unknown> = Promise.resolve();

function enqueueSnapshotDisk<T>(task: () => Promise<T>): Promise<T> {
	const run = snapshotDiskChain.then(task);
	snapshotDiskChain = run.catch(() => undefined);
	return run;
}

function isSnapshotRecord(value: unknown): value is ProofreadSnapshot {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Partial<ProofreadSnapshot>;
	return typeof record.id === "string" && typeof record.novelId === "string" && typeof record.content === "string";
}

async function readSnapshotsFileByNovel(novelId: string): Promise<ProofreadSnapshot[]> {
	const raw = await readDiskFile(snapshotsFilePath(novelId));
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed) ? parsed.filter(isSnapshotRecord) : [];
	} catch (error) {
		logger.warn("[ProofreadSnapshot]", `解析快照文件失败: ${snapshotsFilePath(novelId)}`, error);
		return [];
	}
}

// ── IndexedDB 原始操作（网页端读写与原生端迁移共用）

async function idbGetAllSnapshots(): Promise<ProofreadSnapshot[]> {
	if (typeof indexedDB === "undefined") return [];
	const db = await openSnapshotDB();
	const tx = db.transaction(SNAPSHOT_STORE, "readonly");
	const rows = await requestToPromise(tx.objectStore(SNAPSHOT_STORE).getAll());
	return (rows as ProofreadSnapshot[]) ?? [];
}

async function idbDeleteSnapshots(ids: string[]): Promise<boolean> {
	if (typeof indexedDB === "undefined" || ids.length === 0) return false;
	try {
		const db = await openSnapshotDB();
		const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
		const store = tx.objectStore(SNAPSHOT_STORE);
		for (const id of ids) store.delete(id);
		await txDone(tx);
		return true;
	} catch (error) {
		logger.warn("[ProofreadSnapshot]", "清理 IndexedDB 快照失败:", error);
		return false;
	}
}

/** 原生端迁移：将 IndexedDB 快照按小说合并写入磁盘，成功后删除对应 IndexedDB 记录 */
export async function migrateProofreadSnapshotsIdbToDisk(): Promise<number> {
	if (!isDiskPersistenceEnabled() || typeof indexedDB === "undefined") return 0;
	try {
		const records = await idbGetAllSnapshots();
		if (records.length === 0) return 0;
		const groups = new Map<string, ProofreadSnapshot[]>();
		for (const record of records) {
			if (!isSnapshotRecord(record)) continue;
			const list = groups.get(record.novelId) ?? [];
			list.push(record);
			groups.set(record.novelId, list);
		}
		let migrated = 0;
		const migratedIds: string[] = [];
		for (const [novelId, list] of groups) {
			const diskList = await readSnapshotsFileByNovel(novelId);
			const byId = new Map<string, ProofreadSnapshot>();
			for (const item of diskList) byId.set(item.id, item);
			for (const item of list) {
				const existing = byId.get(item.id);
				if (!existing || (item.createdAt ?? 0) > (existing.createdAt ?? 0)) byId.set(item.id, item);
			}
			const ok = await writeDiskFileNow(
				snapshotsFilePath(novelId),
				JSON.stringify([...byId.values()], null, 2),
			);
			if (!ok) continue;
			migrated += list.length;
			for (const item of list) migratedIds.push(item.id);
		}
		if (migratedIds.length > 0) await idbDeleteSnapshots(migratedIds);
		return migrated;
	} catch (error) {
		logger.warn("[ProofreadSnapshot]", "迁移 IndexedDB 快照失败:", error);
		return 0;
	}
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
	if (isDiskPersistenceEnabled()) {
		return enqueueSnapshotDisk(async () => {
			try {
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
				const existing = await readSnapshotsFileByNovel(novelId);
				const merged = [...existing.filter((item) => item.id !== snapshot.id), snapshot];
				// 每个章节只保留最新的若干条快照
				const byChapter = new Map<number, ProofreadSnapshot[]>();
				for (const item of merged) {
					const list = byChapter.get(item.chapterId) ?? [];
					list.push(item);
					byChapter.set(item.chapterId, list);
				}
				const next: ProofreadSnapshot[] = [];
				for (const list of byChapter.values()) {
					list.sort((a, b) => b.createdAt - a.createdAt);
					next.push(...list.slice(0, MAX_SNAPSHOTS_PER_CHAPTER));
				}
				const ok = await writeDiskFileNow(snapshotsFilePath(novelId), JSON.stringify(next, null, 2));
				return ok ? snapshot : null;
			} catch (e) {
				logger.errorGeneric("[ProofreadSnapshot]", "保存磁盘章节快照失败:", e);
				return null;
			}
		});
	}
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
	if (isDiskPersistenceEnabled()) {
		try {
			const rows = await readSnapshotsFileByNovel(novelId);
			return rows
				.filter((item) => item.novelId === novelId && item.chapterId === chapterId)
				.sort((a, b) => b.createdAt - a.createdAt);
		} catch (e) {
			logger.errorGeneric("[ProofreadSnapshot]", "读取磁盘章节快照失败:", e);
			return [];
		}
	}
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
	if (isDiskPersistenceEnabled()) {
		try {
			const rows = await readSnapshotsFileByNovel(novelId);
			return rows.filter((item) => item.novelId === novelId).sort((a, b) => b.createdAt - a.createdAt);
		} catch (e) {
			logger.errorGeneric("[ProofreadSnapshot]", "读取磁盘小说快照失败:", e);
			return [];
		}
	}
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
	if (isDiskPersistenceEnabled()) {
		return enqueueSnapshotDisk(async () => {
			try {
				const entries = await readDiskDirEntries(SNAPSHOT_DIR);
				for (const entry of entries) {
					if (!entry.isDirectory) continue;
					let novelId = entry.name;
					try {
						novelId = decodeURIComponent(entry.name);
					} catch {
						// 保留原目录名
					}
					const list = await readSnapshotsFileByNovel(novelId);
					if (!list.some((item) => item.id === snapshotId)) continue;
					const next = list.filter((item) => item.id !== snapshotId);
					if (next.length === 0) {
						await deleteDiskFileNow(snapshotsFilePath(novelId));
					} else if (!(await writeDiskFileNow(snapshotsFilePath(novelId), JSON.stringify(next, null, 2)))) {
						return false;
					}
					return true;
				}
				return true;
			} catch (e) {
				logger.errorGeneric("[ProofreadSnapshot]", "删除磁盘快照失败:", e);
				return false;
			}
		});
	}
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
	if (isDiskPersistenceEnabled()) {
		await enqueueSnapshotDisk(async () => {
			try {
				await deleteDiskFileNow(snapshotsFilePath(novelId));
			} catch (e) {
				logger.errorGeneric("[ProofreadSnapshot]", "清空磁盘小说快照失败:", e);
			}
		});
		return;
	}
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
	if (isDiskPersistenceEnabled()) {
		await enqueueSnapshotDisk(async () => {
			try {
				await deleteDiskDirNow(SNAPSHOT_DIR);
			} catch (e) {
				logger.errorGeneric("[ProofreadSnapshot]", "清空全部磁盘快照失败:", e);
			}
		});
		return;
	}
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
