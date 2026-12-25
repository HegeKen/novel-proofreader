// ============================================================
// 原生端 IndexedDB 落盘迁移 — 将旧 IndexedDB 业务数据写入 Documents 并清零
// 保留加密密钥库 novel-proofreader-keys（清空会导致已加密数据无法解密）
// ============================================================
import {
	diskEntryExists,
	isDiskPersistenceEnabled,
	parsePersistedState,
	writeDiskFileNow,
} from "./diskPersistence";
import { ensureTxtFilename, getNovelScriptPath, getNovelStoragePath } from "./fileExport";
import { deleteNovelText, listNovelKeys, loadNovelText } from "./novelStorage";
import { migrateAudiobookAudioIdbToDisk } from "./audiobookAudioStore";
import { migrateAudiobookDraftsIdbToDisk } from "./audiobookDraftStore";
import { migrateProofreadSnapshotsIdbToDisk } from "./proofreadSnapshot";
import { deleteCharacterBackup, loadCharacterBackup } from "./characterBackupStorage";
import { hasNovelScopedStateOnDisk } from "./novelScopedPersistence";
import { logger } from "./logger";

export interface IdbMigrationResult {
	/** 成功落盘并清零的 IndexedDB 记录数 */
	migrated: number;
	/** 写入磁盘失败（记录已保留在 IndexedDB） */
	failed: number;
	/** 无法归属到小说的孤儿记录（已保留，未计入失败） */
	skipped: number;
}

let inFlight: Promise<IdbMigrationResult> | null = null;

/**
 * 将原生端 IndexedDB 中的业务数据迁移到 Documents 并删除对应记录：
 * - 小说正文 novel:<name> → novels/<novelId>/<name>.txt（磁盘已存在则跳过写入）
 * - 剧本结果 script:<novelId>:<chapterId> → novels/<novelId>/scripts/<chapterId>.json
 * - 段落音频 → audio/<novelId>/<key>.bin
 * - 有声书草稿 → dubbing/<novelId>/drafts.json
 * - 整章校对快照 → proofread/snapshots/<novelId>/snapshots.json
 * - 角色配额备份 → characters/<novelId>/characters.json（磁盘已有角色数据时仅清理备份）
 * 加密密钥库 novel-proofreader-keys 不参与迁移与清理。
 */
export function migrateIndexedDbToDisk(
	novels: Array<{ id: string; name: string }> = [],
): Promise<IdbMigrationResult> {
	if (!isDiskPersistenceEnabled() || typeof indexedDB === "undefined") {
		return Promise.resolve({ migrated: 0, failed: 0, skipped: 0 });
	}
	if (!inFlight) {
		inFlight = runMigration(novels)
			.catch((error) => {
				logger.errorGeneric("[IdbMigration]", "IndexedDB 落盘迁移失败:", error);
				return { migrated: 0, failed: 1, skipped: 0 };
			})
			.finally(() => {
				inFlight = null;
			});
	}
	return inFlight;
}

async function runMigration(novels: Array<{ id: string; name: string }>): Promise<IdbMigrationResult> {
	const result: IdbMigrationResult = { migrated: 0, failed: 0, skipped: 0 };
	const novelByName = new Map(novels.map((item) => [item.name, item.id]));

	// 1. 小说正文与剧本结果
	try {
		const keys = await listNovelKeys();
		for (const key of keys) {
			if (key.startsWith("novel:")) {
				const name = key.slice("novel:".length);
				const novelId = novelByName.get(name);
				if (!name || !novelId) {
					result.skipped++;
					logger.warn("[IdbMigration]", `跳过无法归属到小说的旧正文记录: ${key}`);
					continue;
				}
				const path = getNovelStoragePath(novelId, ensureTxtFilename(name));
				// 磁盘已存在正文时以磁盘为准，直接清理旧 IndexedDB 记录
				if (!(await diskEntryExists(path))) {
					const text = await loadNovelText(key);
					if (text !== null && !(await writeDiskFileNow(path, text))) {
						result.failed++;
						continue;
					}
				}
				if (await deleteNovelText(key)) result.migrated++;
				else result.failed++;
			} else if (key.startsWith("script:")) {
				const rest = key.slice("script:".length);
				const separator = rest.lastIndexOf(":");
				if (separator <= 0) {
					result.skipped++;
					continue;
				}
				const novelId = rest.slice(0, separator);
				const chapterId = Number(rest.slice(separator + 1));
				if (!Number.isFinite(chapterId)) {
					result.skipped++;
					continue;
				}
				const path = getNovelScriptPath(novelId, chapterId);
				const raw = await loadNovelText(key);
				if (raw !== null && !(await writeDiskFileNow(path, raw))) {
					result.failed++;
					continue;
				}
				if (await deleteNovelText(key)) result.migrated++;
				else result.failed++;
			}
		}
	} catch (error) {
		result.failed++;
		logger.errorGeneric("[IdbMigration]", "迁移小说正文/剧本失败:", error);
	}

	// 2. 段落音频
	try {
		result.migrated += await migrateAudiobookAudioIdbToDisk();
	} catch (error) {
		result.failed++;
		logger.errorGeneric("[IdbMigration]", "迁移段落音频失败:", error);
	}

	// 3. 有声书草稿
	try {
		result.migrated += await migrateAudiobookDraftsIdbToDisk();
	} catch (error) {
		result.failed++;
		logger.errorGeneric("[IdbMigration]", "迁移有声书草稿失败:", error);
	}

	// 4. 整章校对快照
	try {
		result.migrated += await migrateProofreadSnapshotsIdbToDisk();
	} catch (error) {
		result.failed++;
		logger.errorGeneric("[IdbMigration]", "迁移校对快照失败:", error);
	}

	// 5. 角色配额备份（IndexedDB 仅作降级兜底）
	try {
		const backup = await loadCharacterBackup();
		if (backup) {
			const hasDisk = await hasNovelScopedStateOnDisk("novel-proofreader-characters");
			if (hasDisk) {
				// 磁盘已有更新后的角色数据，旧备份直接清理
				await deleteCharacterBackup();
				result.migrated++;
			} else if (!parsePersistedState(backup)?.state) {
				// 备份内容无法解析，清理损坏记录
				await deleteCharacterBackup();
			}
			// 磁盘尚无角色数据时保留备份，由 App 启动流程恢复到 Store 并写入磁盘后清理
		}
	} catch (error) {
		result.failed++;
		logger.errorGeneric("[IdbMigration]", "迁移角色备份失败:", error);
	}

	if (result.migrated > 0 || result.failed > 0 || result.skipped > 0) {
		logger.info(
			"[IdbMigration]",
			`IndexedDB 落盘完成: 成功=${result.migrated}, 失败=${result.failed}, 跳过=${result.skipped}`,
		);
	}
	return result;
}
