// ============================================================
// 有声书编排草稿 — IndexedDB 持久化、数据校验与版本兼容
// ============================================================
import { logger } from "./logger";
import {
	deleteDiskFileNow,
	isDiskPersistenceEnabled,
	readDiskDirEntries,
	readDiskFile,
	writeDiskFileNow,
} from "./diskPersistence";
import type {
	AmbiencePosition,
	AudiobookParagraphScenes,
	AudiobookProject,
	AudiobookScene,
	AudiobookSegment,
	AudiobookSegmentStatus,
} from "./audiobook";

/** 草稿数据版本号，结构变更时递增并在 validate 中做迁移 */
export const AUDIOBOOK_DRAFT_SCHEMA_VERSION = 2;

const DB_NAME = "novel-proofreader-audiobook-drafts";
const DB_VERSION = 1;
const STORE_NAME = "drafts";

/** 草稿保存方式：手动 / 定时自动 */
export type AudiobookDraftMode = "manual" | "auto";

export interface AudiobookDraft {
	id: string;
	novelId: string;
	chapterIndex: number;
	chapterTitle: string;
	/** 草稿预览文本 */
	preview: string;
	segmentCount: number;
	doneCount: number;
	mode: AudiobookDraftMode;
	/** 保存时所在的编排步骤，便于恢复编辑位置 */
	step: 1 | 2 | 3;
	schemaVersion: number;
	createdAt: number;
	updatedAt: number;
	project: AudiobookProject;
}

/** 保存草稿时的输入（项目 + 元信息） */
export interface AudiobookDraftInput {
	id: string;
	novelId: string;
	chapterIndex: number;
	chapterTitle: string;
	mode: AudiobookDraftMode;
	step?: number;
	createdAt?: number;
	project: AudiobookProject;
}

export type AudiobookProjectValidation =
	| { ok: true; project: AudiobookProject }
	| { ok: false; error: string };

const SEGMENT_STATUSES: AudiobookSegmentStatus[] = ["pending", "generating", "done", "error"];
const POSITIONS: AmbiencePosition[] = ["chapter", "before", "during", "after"];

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
					db.createObjectStore(STORE_NAME, { keyPath: "id" });
				}
			};
		});
	}
	return dbPromise;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function asFiniteNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

/** 截断文本，避免草稿预览过长 */
export function truncateDraftPreview(text: string, max = 120): string {
	const compact = text.replace(/\s+/g, " ").trim();
	return compact.length > max ? `${compact.slice(0, max)}…` : compact;
}

/** 从编排项目提取预览文本（取前若干个片段） */
export function buildDraftPreview(project: AudiobookProject, max = 120): string {
	const text = project.segments
		.slice(0, 3)
		.map((segment) => segment.text.trim())
		.filter(Boolean)
		.join(" ");
	return truncateDraftPreview(text || project.chapterTitle, max);
}

/**
 * 校验并清洗编排项目：
 * - 结构不完整时返回错误，避免半损坏数据覆盖现有编辑
 * - 数值统一 clamp，字符串去除首尾空白
 * - 中断的 generating 状态恢复为 pending
 */
export function validateAudiobookProject(value: unknown): AudiobookProjectValidation {
	if (!isRecord(value)) {
		return { ok: false, error: "草稿内容格式异常" };
	}

	const novelId = asString(value.novelId);
	if (!novelId) return { ok: false, error: "草稿缺少小说标识" };

	const chapterIndex = asFiniteNumber(value.chapterIndex);
	if (chapterIndex === null || chapterIndex < 0) {
		return { ok: false, error: "草稿章节序号无效" };
	}

	const chapterTitle = asString(value.chapterTitle);
	if (chapterTitle === null) return { ok: false, error: "草稿缺少章节标题" };

	if (!Array.isArray(value.segments)) {
		return { ok: false, error: "草稿配音片段数据缺失" };
	}

	const segments: AudiobookSegment[] = [];
	for (const raw of value.segments) {
		if (!isRecord(raw)) return { ok: false, error: "草稿配音片段格式异常" };
		const id = asString(raw.id);
		const text = asString(raw.text);
		const speaker = asString(raw.speaker);
		const paragraphIndex = asFiniteNumber(raw.paragraphIndex);
		const order = asFiniteNumber(raw.order);
		const type = raw.type === "narration" || raw.type === "dialogue" ? raw.type : null;
		if (!id || text === null || !speaker || paragraphIndex === null || order === null || !type) {
			return { ok: false, error: "草稿配音片段缺少必要字段" };
		}

		const status = SEGMENT_STATUSES.includes(raw.status as AudiobookSegmentStatus)
			? (raw.status as AudiobookSegmentStatus)
			: "pending";
		const segment: AudiobookSegment = {
			id,
			paragraphIndex: Math.max(0, Math.round(paragraphIndex)),
			order: Math.max(0, Math.round(order)),
			type,
			text,
			speaker,
			// 上次保存时仍在生成中的片段，恢复后需要重新生成
			status: status === "generating" ? "pending" : status,
		};

		const error = asString(raw.error);
		if (error) segment.error = error;
		const duration = asFiniteNumber(raw.duration);
		if (duration !== null && duration >= 0) segment.duration = duration;
		const emotion = asString(raw.emotion);
		if (emotion) segment.emotion = emotion;
		const tone = asString(raw.tone);
		if (tone) segment.tone = tone;
		const speed = asFiniteNumber(raw.speed);
		if (speed !== null) segment.speed = Math.round(clamp(speed, 1, 10));
		if (raw.emotionSource === "ai" || raw.emotionSource === "manual") {
			segment.emotionSource = raw.emotionSource;
		}
		segments.push(segment);
	}

	if (!Array.isArray(value.ambience)) {
		return { ok: false, error: "草稿环境音数据缺失" };
	}

	// 场景（二级状态）：缺失时按空处理，兼容 v1 草稿
	const scenes: AudiobookScene[] = [];
	const sceneIds = new Set<string>();
	if (Array.isArray(value.scenes)) {
		for (const raw of value.scenes) {
			if (!isRecord(raw)) continue;
			const id = asString(raw.id);
			const name = asString(raw.name)?.trim();
			if (!id || !name || sceneIds.has(id)) continue;
			sceneIds.add(id);
			const scene: AudiobookScene = { id, name };
			const note = asString(raw.note)?.trim();
			if (note) scene.note = note;
			scenes.push(scene);
		}
	}

	const paragraphScenes: AudiobookParagraphScenes = {};
	if (isRecord(value.paragraphScenes)) {
		for (const [rawIndex, rawSceneId] of Object.entries(value.paragraphScenes)) {
			const index = Number(rawIndex);
			const sceneId = asString(rawSceneId);
			if (!Number.isFinite(index) || index < 0 || !sceneId || !sceneIds.has(sceneId)) continue;
			paragraphScenes[Math.round(index)] = sceneId;
		}
	}

	const ambience: AudiobookProject["ambience"] = [];
	for (const raw of value.ambience) {
		if (!isRecord(raw)) return { ok: false, error: "草稿环境音数据格式异常" };
		const id = asString(raw.id);
		const presetId = asString(raw.presetId);
		if (!id || !presetId) {
			return { ok: false, error: "草稿环境音缺少必要字段" };
		}
		const track: AudiobookProject["ambience"][number] = {
			id,
			presetId,
			volume: clamp(asFiniteNumber(raw.volume) ?? 0.22, 0, 1),
			fadeIn: clamp(asFiniteNumber(raw.fadeIn) ?? 2, 0, 30),
			fadeOut: clamp(asFiniteNumber(raw.fadeOut) ?? 3, 0, 30),
		};
		if (POSITIONS.includes(raw.position as AmbiencePosition)) {
			track.position = raw.position as AmbiencePosition;
		}
		const paragraphIndex = asFiniteNumber(raw.paragraphIndex);
		if (paragraphIndex !== null && paragraphIndex >= 0) {
			track.paragraphIndex = Math.round(paragraphIndex);
		}
		const paragraphSpan = asFiniteNumber(raw.paragraphSpan);
		if (paragraphSpan !== null && paragraphSpan >= 1) {
			track.paragraphSpan = Math.round(paragraphSpan);
		}
		const duration = asFiniteNumber(raw.duration);
		if (duration !== null && duration > 0) track.duration = duration;
		const note = asString(raw.note);
		if (note) track.note = note;
		if (raw.source === "ai" || raw.source === "manual") track.source = raw.source;
		const sceneId = asString(raw.sceneId);
		if (sceneId && sceneIds.has(sceneId)) track.sceneId = sceneId;
		ambience.push(track);
	}

	const gapMs = clamp(asFiniteNumber(value.gapMs) ?? 300, 0, 5000);

	return {
		ok: true,
		project: {
			novelId,
			chapterIndex: Math.round(chapterIndex),
			chapterTitle,
			segments,
			ambience,
			...(scenes.length > 0 ? { scenes } : {}),
			...(Object.keys(paragraphScenes).length > 0 ? { paragraphScenes } : {}),
			gapMs: Math.round(gapMs),
			confirmed: value.confirmed === true,
			updatedAt: asFiniteNumber(value.updatedAt) ?? Date.now(),
		},
	};
}

/** 校验整条草稿记录，读取时使用，避免版本差异导致渲染崩溃 */
export function validateAudiobookDraft(
	value: unknown,
): { ok: true; draft: AudiobookDraft } | { ok: false; error: string } {
	if (!isRecord(value)) return { ok: false, error: "草稿文件已损坏" };

	const id = asString(value.id);
	if (!id) return { ok: false, error: "草稿缺少标识" };

	const schemaVersion = asFiniteNumber(value.schemaVersion) ?? 0;
	if (schemaVersion > AUDIOBOOK_DRAFT_SCHEMA_VERSION) {
		return {
			ok: false,
			error: `草稿版本（v${schemaVersion}）高于当前应用支持的 v${AUDIOBOOK_DRAFT_SCHEMA_VERSION}，请升级应用后再载入`,
		};
	}
	if (schemaVersion < 1) {
		return { ok: false, error: "草稿版本过旧，无法载入" };
	}

	const novelId = asString(value.novelId);
	if (!novelId) return { ok: false, error: "草稿缺少小说标识" };

	const validation = validateAudiobookProject(value.project);
	if ("error" in validation) return { ok: false, error: validation.error };

	const project = validation.project;
	const chapterIndex = asFiniteNumber(value.chapterIndex) ?? project.chapterIndex;
	if (chapterIndex !== project.chapterIndex) {
		return { ok: false, error: "草稿章节信息不一致" };
	}

	const createdAt = asFiniteNumber(value.createdAt) ?? Date.now();
	const updatedAt = asFiniteNumber(value.updatedAt) ?? createdAt;
	const mode = value.mode === "auto" ? "auto" : "manual";
	const step = Math.round(clamp(asFiniteNumber(value.step) ?? 1, 1, 3)) as 1 | 2 | 3;
	const doneCount = project.segments.filter((segment) => segment.status === "done").length;

	return {
		ok: true,
		draft: {
			id,
			novelId,
			chapterIndex: project.chapterIndex,
			chapterTitle: asString(value.chapterTitle) || project.chapterTitle,
			preview: asString(value.preview) || buildDraftPreview(project),
			segmentCount: project.segments.length,
			doneCount,
			mode,
			step,
			schemaVersion: AUDIOBOOK_DRAFT_SCHEMA_VERSION,
			createdAt,
			updatedAt,
			project,
		},
	};
}

// ── 原生端磁盘存储：dubbing/<novelId>/drafts.json ────────────

const DUBBING_DIR = "dubbing";

function draftsFilePath(novelId: string): string {
	return `${DUBBING_DIR}/${encodeURIComponent(novelId).replace(/\.\./g, ".")}/drafts.json`;
}

let draftDiskChain: Promise<unknown> = Promise.resolve();

function enqueueDraftDisk<T>(task: () => Promise<T>): Promise<T> {
	const run = draftDiskChain.then(task);
	draftDiskChain = run.catch(() => undefined);
	return run;
}

async function readDraftsFileByNovel(novelId: string): Promise<AudiobookDraft[]> {
	const raw = await readDiskFile(draftsFilePath(novelId));
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((item): item is AudiobookDraft => isRecord(item) && typeof item.id === "string");
	} catch (error) {
		logger.warn("[AudiobookDraft]", `解析草稿文件失败: ${draftsFilePath(novelId)}`, error);
		return [];
	}
}

/** 列出磁盘上全部小说的草稿（遍历 dubbing 下各小说目录的 drafts.json） */
async function listAllDraftsFromDisk(): Promise<AudiobookDraft[]> {
	const entries = await readDiskDirEntries(DUBBING_DIR);
	const all: AudiobookDraft[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory) continue;
		let novelId = entry.name;
		try {
			novelId = decodeURIComponent(entry.name);
		} catch {
			// 保留原目录名
		}
		all.push(...(await readDraftsFileByNovel(novelId)));
	}
	return all;
}

/** 生成草稿记录（保存时复用同章节已有记录的 id 与创建时间） */
function buildDraftRecord(
	input: AudiobookDraftInput,
	target?: { id: string; createdAt: number },
): AudiobookDraft {
	const project = { ...input.project };
	const now = Date.now();
	return {
		id: target?.id ?? input.id,
		novelId: input.novelId,
		chapterIndex: input.chapterIndex,
		chapterTitle: input.chapterTitle,
		preview: buildDraftPreview(project),
		segmentCount: project.segments.length,
		doneCount: project.segments.filter((segment) => segment.status === "done").length,
		mode: input.mode,
		step: Math.round(clamp(input.step ?? 1, 1, 3)) as 1 | 2 | 3,
		schemaVersion: AUDIOBOOK_DRAFT_SCHEMA_VERSION,
		createdAt: target?.createdAt ?? input.createdAt ?? now,
		updatedAt: now,
		project,
	};
}

function summarizeDrafts(records: AudiobookDraft[]): AudiobookDraft[] {
	return records
		.filter((item) => item && typeof item.id === "string" && item.id)
		.map((item) => ({
			...item,
			chapterTitle: typeof item.chapterTitle === "string" ? item.chapterTitle : "",
			preview: typeof item.preview === "string" ? item.preview : "",
			segmentCount: asFiniteNumber(item.segmentCount) ?? 0,
			doneCount: asFiniteNumber(item.doneCount) ?? 0,
			mode: item.mode === "auto" ? ("auto" as const) : ("manual" as const),
			createdAt: asFiniteNumber(item.createdAt) ?? 0,
			updatedAt: asFiniteNumber(item.updatedAt) ?? 0,
		}))
		.sort((a, b) => b.updatedAt - a.updatedAt);
}

// ── IndexedDB 原始操作（网页端读写与原生端迁移共用）──────────

async function idbGetAllDrafts(): Promise<AudiobookDraft[]> {
	if (typeof indexedDB === "undefined") return [];
	const db = await openDB();
	return await new Promise<AudiobookDraft[]>((resolve) => {
		const tx = db.transaction(STORE_NAME, "readonly");
		const request = tx.objectStore(STORE_NAME).getAll();
		request.onsuccess = () => resolve((request.result as AudiobookDraft[] | undefined) ?? []);
		request.onerror = () => resolve([]);
	});
}

async function idbDeleteDrafts(ids: string[]): Promise<boolean> {
	if (typeof indexedDB === "undefined" || ids.length === 0) return false;
	try {
		const db = await openDB();
		return await new Promise<boolean>((resolve) => {
			const tx = db.transaction(STORE_NAME, "readwrite");
			const store = tx.objectStore(STORE_NAME);
			for (const id of ids) store.delete(id);
			tx.oncomplete = () => resolve(true);
			tx.onerror = () => resolve(false);
		});
	} catch (error) {
		logger.warn("[AudiobookDraft]", "清理 IndexedDB 草稿失败:", error);
		return false;
	}
}

/** 原生端迁移：将 IndexedDB 草稿按小说合并写入磁盘，成功后删除对应 IndexedDB 记录 */
export async function migrateAudiobookDraftsIdbToDisk(): Promise<number> {
	if (!isDiskPersistenceEnabled() || typeof indexedDB === "undefined") return 0;
	try {
		const records = await idbGetAllDrafts();
		if (records.length === 0) return 0;
		const groups = new Map<string, AudiobookDraft[]>();
		for (const record of records) {
			if (!isRecord(record) || typeof record.id !== "string" || typeof record.novelId !== "string") continue;
			const list = groups.get(record.novelId) ?? [];
			list.push(record);
			groups.set(record.novelId, list);
		}
		let migrated = 0;
		const migratedIds: string[] = [];
		for (const [novelId, list] of groups) {
			const diskList = await readDraftsFileByNovel(novelId);
			const byId = new Map<string, AudiobookDraft>();
			for (const item of diskList) byId.set(item.id, item);
			for (const item of list) {
				const existing = byId.get(item.id);
				if (!existing || (item.updatedAt ?? 0) > (existing.updatedAt ?? 0)) byId.set(item.id, item);
			}
			const ok = await writeDiskFileNow(draftsFilePath(novelId), JSON.stringify([...byId.values()], null, 2));
			if (!ok) continue;
			migrated += list.length;
			for (const item of list) migratedIds.push(item.id);
		}
		if (migratedIds.length > 0) await idbDeleteDrafts(migratedIds);
		return migrated;
	} catch (error) {
		logger.warn("[AudiobookDraft]", "迁移 IndexedDB 草稿失败:", error);
		return 0;
	}
}

/**
 * 保存草稿。
 * 同一本书同一章节只保留一条记录：手动保存与自动保存都会覆盖该记录，
 * 若历史数据中已存在同章节的多条草稿，则复用最近更新的一条并清理其余重复项。
 * 原生端写入 dubbing/<novelId>/drafts.json，网页端写入 IndexedDB。
 */
export async function saveAudiobookDraft(input: AudiobookDraftInput): Promise<AudiobookDraft | null> {
	if (isDiskPersistenceEnabled()) {
		return enqueueDraftDisk(async () => {
			try {
				const existing = await readDraftsFileByNovel(input.novelId);
				const sameChapter = existing
					.filter((item) => item
						&& typeof item.id === "string"
						&& item.novelId === input.novelId
						&& item.chapterIndex === input.chapterIndex)
					.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
				const target = sameChapter[0];
				const duplicateIds = new Set(sameChapter.slice(1).map((item) => item.id));
				const draft = buildDraftRecord(input, target ? { id: target.id, createdAt: target.createdAt } : undefined);
				const next = existing.filter((item) => item.id !== draft.id && !duplicateIds.has(item.id));
				next.push(draft);
				const ok = await writeDiskFileNow(draftsFilePath(input.novelId), JSON.stringify(next, null, 2));
				return ok ? draft : null;
			} catch (error) {
				logger.errorGeneric("[AudiobookDraft]", "保存磁盘草稿异常:", error);
				return null;
			}
		});
	}
	if (typeof indexedDB === "undefined") return null;
	try {
		const existing = await idbGetAllDrafts();
		const sameChapter = existing
			.filter((item) => item
				&& typeof item.id === "string"
				&& item.novelId === input.novelId
				&& item.chapterIndex === input.chapterIndex)
			.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
		const target = sameChapter[0];
		const duplicateIds = sameChapter.slice(1).map((item) => item.id);
		const draft = buildDraftRecord(input, target ? { id: target.id, createdAt: target.createdAt } : undefined);
		const db = await openDB();
		const ok = await new Promise<boolean>((resolve) => {
			const tx = db.transaction(STORE_NAME, "readwrite");
			const store = tx.objectStore(STORE_NAME);
			store.put(draft);
			for (const duplicateId of duplicateIds) {
				store.delete(duplicateId);
			}
			tx.oncomplete = () => resolve(true);
			tx.onerror = () => {
				logger.errorGeneric("[AudiobookDraft]", "保存草稿失败:", tx.error);
				resolve(false);
			};
		});
		return ok ? draft : null;
	} catch (error) {
		logger.errorGeneric("[AudiobookDraft]", "保存草稿异常:", error);
		return null;
	}
}

/** 读取草稿列表（按更新时间倒序，可选按小说过滤） */
export async function listAudiobookDrafts(novelId?: string): Promise<AudiobookDraft[]> {
	if (isDiskPersistenceEnabled()) {
		try {
			const records = novelId
				? await readDraftsFileByNovel(novelId)
				: await listAllDraftsFromDisk();
			return summarizeDrafts(records.filter((item) => !novelId || item.novelId === novelId));
		} catch (error) {
			logger.errorGeneric("[AudiobookDraft]", "读取磁盘草稿列表异常:", error);
			return [];
		}
	}
	if (typeof indexedDB === "undefined") return [];
	try {
		const records = await idbGetAllDrafts();
		return summarizeDrafts(records.filter((item) => !novelId || item.novelId === novelId));
	} catch (error) {
		logger.errorGeneric("[AudiobookDraft]", "读取草稿列表异常:", error);
		return [];
	}
}

/** 读取单条草稿并做完整性校验 */
export async function loadAudiobookDraft(
	id: string,
): Promise<{ ok: true; draft: AudiobookDraft } | { ok: false; error: string }> {
	if (isDiskPersistenceEnabled()) {
		try {
			const record = (await listAllDraftsFromDisk()).find((item) => item.id === id);
			if (!record) return { ok: false, error: "草稿不存在或已被删除" };
			return validateAudiobookDraft(record);
		} catch (error) {
			logger.errorGeneric("[AudiobookDraft]", "读取磁盘草稿异常:", error);
			return { ok: false, error: "读取草稿失败，请稍后重试" };
		}
	}
	if (typeof indexedDB === "undefined") {
		return { ok: false, error: "当前环境不支持草稿存储" };
	}
	try {
		const db = await openDB();
		const record = await new Promise<unknown>((resolve) => {
			const tx = db.transaction(STORE_NAME, "readonly");
			const request = tx.objectStore(STORE_NAME).get(id);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => resolve(undefined);
		});
		if (!record) return { ok: false, error: "草稿不存在或已被删除" };
		return validateAudiobookDraft(record);
	} catch (error) {
		logger.errorGeneric("[AudiobookDraft]", "读取草稿异常:", error);
		return { ok: false, error: "读取草稿失败，请稍后重试" };
	}
}

/** 删除草稿 */
export async function deleteAudiobookDraft(id: string): Promise<boolean> {
	if (isDiskPersistenceEnabled()) {
		return enqueueDraftDisk(async () => {
			try {
				const entries = await readDiskDirEntries(DUBBING_DIR);
				for (const entry of entries) {
					if (!entry.isDirectory) continue;
					let novelId = entry.name;
					try {
						novelId = decodeURIComponent(entry.name);
					} catch {
						// 保留原目录名
					}
					const list = await readDraftsFileByNovel(novelId);
					if (!list.some((item) => item.id === id)) continue;
					const next = list.filter((item) => item.id !== id);
					if (next.length === 0) {
						await deleteDiskFileNow(draftsFilePath(novelId));
					} else if (!(await writeDiskFileNow(draftsFilePath(novelId), JSON.stringify(next, null, 2)))) {
						return false;
					}
					return true;
				}
				return true;
			} catch (error) {
				logger.errorGeneric("[AudiobookDraft]", "删除磁盘草稿异常:", error);
				return false;
			}
		});
	}
	if (typeof indexedDB === "undefined") return false;
	try {
		const db = await openDB();
		return await new Promise<boolean>((resolve) => {
			const tx = db.transaction(STORE_NAME, "readwrite");
			tx.objectStore(STORE_NAME).delete(id);
			tx.oncomplete = () => resolve(true);
			tx.onerror = () => {
				logger.errorGeneric("[AudiobookDraft]", "删除草稿失败:", tx.error);
				resolve(false);
			};
		});
	} catch (error) {
		logger.errorGeneric("[AudiobookDraft]", "删除草稿异常:", error);
		return false;
	}
}
