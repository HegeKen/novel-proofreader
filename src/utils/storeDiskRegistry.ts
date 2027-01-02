// ============================================================
// Store 磁盘持久化注册表 — 汇集各 Store 以便启动时从磁盘恢复
// ============================================================
import {
	flushDiskPersistenceWrites,
	isDiskPersistenceEnabled,
	restorePersistedStoresFromDisk,
	safeLocalRemove,
	STORE_DISK_PATHS,
	writePersistedStateNow,
	type PersistedStoreRef,
} from "./diskPersistence";
import {
	NOVEL_SCOPED_ADAPTERS,
	registerNovelNameLookup,
	restoreNovelScopedStoresFromDisk,
	syncNovelScopedStateToDisk,
} from "./novelScopedPersistence";

// 角色数据按 characters/<novelId>/<小说名称>.json 落盘，注入小说名查询器
registerNovelNameLookup((novelId) => useNovelStore.getState().novels.find((n) => n.id === novelId)?.name);
import { useAIConfigStore } from "../stores/aiConfigStore";
import { useNovelStore } from "../stores/novelStore";
import { useCharacterStore } from "../stores/characterStore";
import { useAudiobookStore } from "../stores/audiobookStore";
import { useConfigStore } from "../stores/configStore";
import { useUIStore } from "../stores/uiStore";
import { useAppMetaStore } from "../stores/appMetaStore";
import { useProofreadStore } from "../stores/proofreadStore";
import { useProofreadMetaStore } from "../stores/proofreadMetaStore";
import { useReadingProgressStore } from "../stores/readingProgressStore";
import { useRoleplayStore } from "../stores/roleplayStore";
import { useWordReplacementStore } from "../stores/wordReplacementStore";
import { useLocalModelStore } from "../stores/localModelStore";
import { useAvatarConfigStore } from "../stores/avatarConfigStore";
import { migrateIndexedDbToDisk } from "./idbDiskMigration";
import {
	persistCharacterImages,
	persistEventImage,
	persistGeneratedNovelCover,
	removeLegacyCharacterImageDir,
} from "./characterImageStorage";
import { logger } from "./logger";

/** 全局配置类 Store（单文件） */
const PERSISTED_STORES: Record<string, PersistedStoreRef> = {
	"novel-proofreader-app-config": useConfigStore,
	"novel-proofreader-ai-config": useAIConfigStore,
	"novel-proofreader-word-replacement": useWordReplacementStore,
	"novel-proofreader-ui": useUIStore,
	"novel-proofreader-meta": useAppMetaStore,
	"novel-proofreader-local-model": useLocalModelStore,
	"novel-proofreader-avatar-config": useAvatarConfigStore,
};

/** 按小说隔离落盘的业务 Store（每个小说独立文件） */
const NOVEL_SCOPED_STORES: Record<string, PersistedStoreRef> = {
	"novel-proofreader-novels": useNovelStore,
	"novel-proofreader-characters": useCharacterStore,
	"novel-proofreader-audiobook": useAudiobookStore,
	"novel-proofreader-proofread-results": useProofreadStore,
	"novel-proofreader-proofread-meta": useProofreadMetaStore,
	"novel-proofreader-reading": useReadingProgressStore,
	"novel-proofreader-roleplay": useRoleplayStore,
};

let restorePromise: Promise<void> | null = null;

/**
 * 启动时从 Documents 下各分类文件恢复 Store 状态（仅原生端生效）。
 * 同一启动周期内重复调用复用同一次恢复结果，避免重复读取磁盘。
 * IndexedDB 残留数据迁移耗时较长，改为首屏渲染后由 scheduleIdbMigrationInBackground 后台执行，
 * 不再阻塞启动（否则大量段落音频逐条写盘会导致重启后长时间白屏/无响应）。
 */
export function restoreAllStoresFromDisk(): Promise<void> {
	if (!restorePromise) {
		restorePromise = Promise.all([
			restorePersistedStoresFromDisk(PERSISTED_STORES),
			restoreNovelScopedStoresFromDisk(NOVEL_SCOPED_STORES),
		])
			// 原生端 persist 水合早于磁盘恢复，磁盘中的 apiKey 已被脱敏清空，
			// 需在恢复完成后再从安全存储回填各提供商 API Key
			.then(() => useAIConfigStore.getState().restoreApiKeysFromSecureStorage())
			.then(() => undefined)
			.catch((error) => {
				restorePromise = null;
				throw error;
			});
	}
	return restorePromise;
}

let backgroundMigrationStarted = false;

/** 首屏渲染后在后台迁移 IndexedDB 残留业务数据并清零（仅原生端生效，单次启动只执行一次） */
export function scheduleIdbMigrationInBackground(): void {
	if (!isDiskPersistenceEnabled() || backgroundMigrationStarted) return;
	backgroundMigrationStarted = true;
	// 延迟一小段时间错开首屏渲染与初始磁盘写入，避免争抢主线程与 IO
	const timer = setTimeout(() => {
		void migrateIndexedDbToDisk(
			useNovelStore.getState().novels.map((novel) => ({ id: novel.id, name: novel.name })),
		).catch((error) => {
			logger.errorGeneric("[IdbMigration]", "后台迁移 IndexedDB 数据失败:", error);
		});
	}, 1500);
	// 非浏览器环境兜底，避免定时器句柄阻止进程退出
	(timer as unknown as { unref?: () => void }).unref?.();
}

/**
 * 将所有小说的角色照片、封面与事件配图按当前规范同步写入 Documents：
 * characters/<novelId>/<角色名>-<类别>.<ext>、封面.<ext> 与 大事记-<eventId>.<ext>。
 * 返回同步的角色/封面/事件配图条目数，用于手动「落盘到内置存储」补齐之前漏写的图片副本。
 */
export async function syncAllCharacterImagesToDisk(): Promise<number> {
	if (!isDiskPersistenceEnabled()) return 0;
	const novels = useNovelStore.getState().novels;
	const { novelCharacters, novelEvents } = useCharacterStore.getState();
	let count = 0;
	for (const novel of novels) {
		if (novel.cover) {
			await persistGeneratedNovelCover(novel.id, novel.cover);
			count++;
		}
		for (const character of novelCharacters[novel.id] ?? []) {
			if (!character.avatar && Object.keys(character.avatarShots ?? {}).length === 0) continue;
			await persistCharacterImages(novel.id, character);
			count++;
		}
		for (const event of novelEvents?.[novel.id] ?? []) {
			if (!event.image) continue;
			if (await persistEventImage(novel.id, event.id, event.image)) count++;
		}
		await removeLegacyCharacterImageDir(novel.id, novel.name);
	}
	return count;
}

/**
 * 手动把当前 localStorage 中所有已有 Store 数据落盘：
 * 磁盘缺失的文件直接写入，已存在的同名文件覆盖写入，等待全部写入成功后
 * 清空已落盘的 localStorage 项；此后读写均由磁盘承载。
 * 返回实际落盘的 Store 数量。
 */
export async function flushLocalStorageToDisk(): Promise<number> {
	if (!isDiskPersistenceEnabled()) return 0;
	await flushDiskPersistenceWrites();
	let count = 0;
	let failed = false;
	const readLocal = (name: string): string | null => {
		try {
			return localStorage.getItem(name);
		} catch {
			return null;
		}
	};
	for (const name of Object.keys(STORE_DISK_PATHS)) {
		const raw = readLocal(name);
		if (raw === null) continue;
		if (!raw) {
			safeLocalRemove(name);
			continue;
		}
		const ok = await writePersistedStateNow(name, raw);
		if (ok) {
			safeLocalRemove(name);
			count++;
		} else {
			failed = true;
		}
	}
	for (const [name, adapter] of Object.entries(NOVEL_SCOPED_ADAPTERS)) {
		const raw = readLocal(name);
		if (raw === null) continue;
		if (!raw) {
			safeLocalRemove(name);
			continue;
		}
		const ok = await syncNovelScopedStateToDisk(adapter, raw);
		if (ok) {
			safeLocalRemove(name);
			count++;
		} else {
			failed = true;
		}
	}
	await flushDiskPersistenceWrites();
	// 同步将 IndexedDB 中的业务数据落盘并清零
	const idbResult = await migrateIndexedDbToDisk(
		useNovelStore.getState().novels.map((novel) => ({ id: novel.id, name: novel.name })),
	);
	count += idbResult.migrated;
	if (idbResult.failed > 0) failed = true;
	// 同步所有小说的角色照片与封面副本，补齐此前仅在编辑单个角色时写入的遗漏
	await syncAllCharacterImagesToDisk();
	if (failed) {
		throw new Error("部分数据写入磁盘失败，已保留对应本地缓存");
	}
	return count;
}
