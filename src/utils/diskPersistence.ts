// ============================================================
// 原生端磁盘持久化 — 将各 Store 状态按类别独立写入 Documents 目录
// 桌面端 / Android 端写入 BaseDirectory.Document（Android 为
// .../Android/data/cn.helilab.proofreader/files/Documents/），
// 网页端维持 localStorage / IndexedDB 行为不变。
// ============================================================
import { createJSONStorage, type PersistStorage, type StateStorage } from "zustand/middleware";
import {
	BaseDirectory,
	exists,
	mkdir,
	readDir,
	type DirEntry,
	readTextFile,
	remove,
	writeTextFile,
} from "@tauri-apps/plugin-fs";
import { getBuildTarget } from "../lib/backend/runtime";
import { logger } from "./logger";

const BASE_DIR = BaseDirectory.Document;

/**
 * 全局 Store 持久化键 → Documents 下的独立文件路径（按小项分类存放）。
 * 按小说隔离的 Store（小说、角色、配音、校对、阅读、角色扮演）见 novelScopedPersistence.ts。
 */
export const STORE_DISK_PATHS: Record<string, string> = {
	// 配置与偏好
	"novel-proofreader-app-config": "config/app-config.json",
	"novel-proofreader-ai-config": "config/ai-config.json",
	"novel-proofreader-word-replacement": "config/word-replacement.json",
	"novel-proofreader-ui": "config/ui.json",
	"novel-proofreader-meta": "config/app-meta.json",
	"novel-proofreader-local-model": "config/local-model.json",
	"novel-proofreader-avatar-config": "config/avatar-config.json",
};

/** 仅原生端（桌面 / Android）启用磁盘落盘；网页端不启用 */
export function isDiskPersistenceEnabled(): boolean {
	return getBuildTarget() !== "web";
}

/** 串行写队列：按文件路径排队，避免并发写乱序导致旧内容覆盖新内容 */
const writeChains = new Map<string, Promise<unknown>>();

function enqueueDiskTask(path: string, task: () => Promise<void>): void {
	const prev = writeChains.get(path) ?? Promise.resolve();
	const next = prev.catch(() => undefined).then(task);
	writeChains.set(path, next);
	void next.finally(() => {
		if (writeChains.get(path) === next) writeChains.delete(path);
	});
}

async function ensureParentDir(path: string): Promise<void> {
	const slash = path.lastIndexOf("/");
	if (slash <= 0) return;
	const dir = path.slice(0, slash);
	if (!(await exists(dir, { baseDir: BASE_DIR }))) {
		await mkdir(dir, { baseDir: BASE_DIR, recursive: true });
	}
}

/** 将文本内容排队写入磁盘指定路径（网页端为空操作） */
export function enqueueDiskWrite(path: string, content: string): void {
	if (!isDiskPersistenceEnabled()) return;
	enqueueDiskTask(path, async () => {
		try {
			await ensureParentDir(path);
			await writeTextFile(path, content, { baseDir: BASE_DIR });
		} catch (e) {
			logger.warn("[diskPersistence]", `写入磁盘失败: ${path}`, e);
		}
	});
}

/** 将磁盘指定文件加入删除队列（网页端为空操作） */
export function enqueueDiskDelete(path: string): void {
	if (!isDiskPersistenceEnabled()) return;
	enqueueDiskTask(path, async () => {
		try {
			if (await exists(path, { baseDir: BASE_DIR })) {
				await remove(path, { baseDir: BASE_DIR });
			}
		} catch (e) {
			logger.warn("[diskPersistence]", `删除磁盘文件失败: ${path}`, e);
		}
	});
}

/** 将某个 Store 的序列化状态镜像到磁盘（网页端为空操作） */
export function mirrorPersistedStateToDisk(name: string, value: string): void {
	if (!isDiskPersistenceEnabled()) return;
	const path = STORE_DISK_PATHS[name];
	if (!path) return;
	enqueueDiskWrite(path, value);
}

/** 删除某个 Store 对应的磁盘文件（网页端为空操作） */
export function removePersistedStateFromDisk(name: string): void {
	if (!isDiskPersistenceEnabled()) return;
	const path = STORE_DISK_PATHS[name];
	if (!path) return;
	enqueueDiskDelete(path);
}

/** 读取磁盘文件内容，文件不存在或读取失败返回 null */
export async function readDiskFile(path: string): Promise<string | null> {
	try {
		if (!(await exists(path, { baseDir: BASE_DIR }))) return null;
		return await readTextFile(path, { baseDir: BASE_DIR });
	} catch (e) {
		logger.warn("[diskPersistence]", `读取磁盘失败: ${path}`, e);
		return null;
	}
}

/** 判断磁盘文件/目录是否存在 */
export async function diskEntryExists(path: string): Promise<boolean> {
	try {
		return await exists(path, { baseDir: BASE_DIR });
	} catch {
		return false;
	}
}

/** 读取 Documents 下指定目录的条目列表，目录不存在或失败返回空数组 */
export async function readDiskDirEntries(dir: string): Promise<DirEntry[]> {
	try {
		if (!(await exists(dir, { baseDir: BASE_DIR }))) return [];
		return await readDir(dir, { baseDir: BASE_DIR });
	} catch (e) {
		logger.warn("[diskPersistence]", `读取磁盘目录失败: ${dir}`, e);
		return [];
	}
}

export function safeLocalGet(name: string): string | null {
	try {
		return localStorage.getItem(name);
	} catch {
		return null;
	}
}

/** 从 localStorage 移除指定键（失败时忽略） */
export function safeLocalRemove(name: string): void {
	try {
		localStorage.removeItem(name);
	} catch {
		// 忽略
	}
}

/** 直接写入磁盘文件并返回是否成功（用于手动落盘/迁移，失败可由调用方决定是否清理本地缓存） */
export async function writeDiskFileNow(path: string, content: string): Promise<boolean> {
	if (!isDiskPersistenceEnabled()) return false;
	try {
		await ensureParentDir(path);
		await writeTextFile(path, content, { baseDir: BASE_DIR });
		return true;
	} catch (e) {
		logger.warn("[diskPersistence]", `写入磁盘失败: ${path}`, e);
		return false;
	}
}

/** 直接删除磁盘文件并返回是否成功 */
export async function deleteDiskFileNow(path: string): Promise<boolean> {
	if (!isDiskPersistenceEnabled()) return false;
	try {
		if (await exists(path, { baseDir: BASE_DIR })) {
			await remove(path, { baseDir: BASE_DIR });
		}
		return true;
	} catch (e) {
		logger.warn("[diskPersistence]", `删除磁盘文件失败: ${path}`, e);
		return false;
	}
}

/** 递归删除磁盘目录（目录不存在视为成功） */
export async function deleteDiskDirNow(path: string): Promise<boolean> {
	if (!isDiskPersistenceEnabled()) return false;
	try {
		if (await exists(path, { baseDir: BASE_DIR })) {
			await remove(path, { baseDir: BASE_DIR, recursive: true });
		}
		return true;
	} catch (e) {
		logger.warn("[diskPersistence]", `删除磁盘目录失败: ${path}`, e);
		return false;
	}
}

/** 将某个全局 Store 的序列化状态直接写入磁盘并返回是否成功 */
export async function writePersistedStateNow(name: string, value: string): Promise<boolean> {
	if (!isDiskPersistenceEnabled()) return false;
	const path = STORE_DISK_PATHS[name];
	if (!path) return false;
	return writeDiskFileNow(path, value);
}

export function parsePersistedState(raw: string): { state?: Record<string, unknown> } | null {
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object") return null;
		return parsed as { state?: Record<string, unknown> };
	} catch {
		return null;
	}
}

/** 判断某个 Store 的磁盘文件是否已存在（仅原生端有效） */
export async function hasPersistedStateOnDisk(name: string): Promise<boolean> {
	if (!isDiskPersistenceEnabled()) return false;
	const path = STORE_DISK_PATHS[name];
	if (!path) return false;
	try {
		return await exists(path, { baseDir: BASE_DIR });
	} catch {
		return false;
	}
}

/** 等待所有已排队的磁盘写入完成 */
export async function flushDiskPersistenceWrites(): Promise<void> {
	await Promise.all([...writeChains.values()]);
}

/**
 * Store 状态存储：网页端使用 localStorage；
 * 原生端只读写 Documents 独立文件，不再使用 localStorage。
 */
const diskBackedStateStorage: StateStorage = {
	getItem: (name) => (isDiskPersistenceEnabled() ? null : safeLocalGet(name)),
	setItem: (name, value) => {
		if (isDiskPersistenceEnabled()) {
			mirrorPersistedStateToDisk(name, value);
			return;
		}
		try {
			localStorage.setItem(name, value);
		} catch (e) {
			logger.warn("[diskPersistence]", `localStorage 写入失败: ${name}`, e);
		}
	},
	removeItem: (name) => {
		if (isDiskPersistenceEnabled()) {
			removePersistedStateFromDisk(name);
			return;
		}
		safeLocalRemove(name);
	},
};

/** 创建带磁盘镜像的 Zustand persist 存储适配器 */
export function createDiskPersistedStorage<S>(): PersistStorage<S> {
	return createJSONStorage<S>(() => diskBackedStateStorage) as PersistStorage<S>;
}

export interface PersistedStoreRef {
	getState: () => unknown;
	// 使用方法签名以保留参数双变（各 Store 的 setState 参数类型不同）
	setState(partial: unknown, replace?: boolean): unknown;
}

/**
 * 启动时从磁盘恢复各 Store：
 * - localStorage 中存在旧数据时，将其迁移写入磁盘，成功后清空对应 localStorage；
 * - 本地缓存缺失或损坏时以磁盘文件为准恢复。
 */
export async function restorePersistedStoresFromDisk(
	stores: Record<string, PersistedStoreRef>,
): Promise<void> {
	if (!isDiskPersistenceEnabled()) return;
	await Promise.all(
		Object.entries(stores).map(async ([name, store]) => {
			const path = STORE_DISK_PATHS[name];
			if (!path) return;
			const localRaw = safeLocalGet(name);
			const localParsed = localRaw ? parsePersistedState(localRaw) : null;
			const diskRaw = await readDiskFile(path);
			const diskParsed = diskRaw ? parsePersistedState(diskRaw) : null;

			if (localParsed?.state) {
				store.setState(localParsed.state, false);
				// 等待 setState 触发的排队写入完成，再直接覆盖写盘，确保成功后才清理 localStorage
				await flushDiskPersistenceWrites();
				const ok = await writeDiskFileNow(path, localRaw as string);
				if (ok) safeLocalRemove(name);
				return;
			}
			if (diskParsed?.state) {
				store.setState(diskParsed.state, false);
				logger.info("[diskPersistence]", `已从磁盘恢复: ${path}`);
				if (localRaw) safeLocalRemove(name);
				return;
			}
			if (localRaw) {
				const ok = await writeDiskFileNow(path, localRaw);
				if (ok) safeLocalRemove(name);
			}
		}),
	);
}
