// ============================================================
// 按小说隔离的原生端磁盘持久化
// 每个小说在 Documents/<类别>/<novelId>/ 下独立存放一个 JSON 文件，
// 更新时只写入发生变化的小说文件；旧版单文件（如 characters/characters.json）
// 会在启动时自动迁移并按小说拆分。
// ============================================================
import { createJSONStorage, type PersistStorage, type StateStorage } from "zustand/middleware";
import {
	deleteDiskFileNow,
	diskEntryExists,
	enqueueDiskDelete,
	enqueueDiskWrite,
	flushDiskPersistenceWrites,
	isDiskPersistenceEnabled,
	parsePersistedState,
	readDiskDirEntries,
	readDiskFile,
	safeLocalGet,
	safeLocalRemove,
	writeDiskFileNow,
	type PersistedStoreRef,
} from "./diskPersistence";
import { logger } from "./logger";
import { sanitizeNovelFilename } from "./fileExport";

/** 小说 ID → 小说名称查询器，由 storeDiskRegistry 在初始化时注入，避免与 novelStore 循环依赖 */
let novelNameLookup: (novelId: string) => string | undefined = () => undefined;

export function registerNovelNameLookup(lookup: (novelId: string) => string | undefined): void {
	novelNameLookup = lookup;
}

export interface NovelScopedSplit {
	/** 与小说无关的全局数据 */
	global?: Record<string, unknown>;
	/** 小说 ID → 该小说独立数据 */
	novels: Record<string, Record<string, unknown>>;
}

export interface NovelScopedAdapter {
	/** Store 持久化键 */
	name: string;
	/** Documents 下的类别目录 */
	dir: string;
	/** 每个小说目录下的默认文件名 */
	novelFile: string;
	/** 动态文件名（如角色数据按小说名称命名），返回 null 表示小说名未知，沿用已有路径或 novelFile */
	resolveNovelFile?: (novelId: string) => string | null;
	/** 是否存在全局配置文件（默认 true，文件名为 _settings.json） */
	hasGlobal?: boolean;
	/** 旧版单文件路径，用于启动时迁移 */
	legacyPath?: string;
	split: (state: Record<string, unknown>) => NovelScopedSplit;
	merge: (
		global: Record<string, unknown>,
		novels: Record<string, Record<string, unknown>>,
	) => Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
	return isRecord(value) ? value : {};
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(obj, key);
}

/** 递归排序对象键，便于稳定比较快照、避免无意义重写 */
function sortValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortValue);
	if (isRecord(value)) {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort()) {
			const child = value[key];
			if (child !== undefined) out[key] = sortValue(child);
		}
		return out;
	}
	return value;
}

function stableStringify(value: unknown): string {
	return JSON.stringify(sortValue(value));
}

function prettyStringify(value: unknown): string {
	return JSON.stringify(sortValue(value), null, 2);
}

// ------------------------------------------------------------
// 各 Store 适配器
// ------------------------------------------------------------

/** 小说列表：每个小说元数据 + 更新标记存 novels/<novelId>/meta.json */
const novelsAdapter: NovelScopedAdapter = {
	name: "novel-proofreader-novels",
	dir: "novels",
	novelFile: "meta.json",
	hasGlobal: true,
	legacyPath: "novels/novels.json",
	split(state) {
		const novels = Array.isArray(state.novels) ? state.novels.filter(isRecord) : [];
		const marks = asRecord(state.novelUpdateMarks);
		const slices: Record<string, Record<string, unknown>> = {};
		const order: string[] = [];
		for (const novel of novels) {
			const id = typeof novel.id === "string" ? novel.id : "";
			if (!id) continue;
			order.push(id);
			slices[id] = { novel, updateMark: marks[id] ?? null };
		}
		const rest: Record<string, unknown> = { ...state };
		delete rest.novels;
		delete rest.novelUpdateMarks;
		return { global: { ...rest, novelOrder: order }, novels: slices };
	},
	merge(global, novels) {
		const order = Array.isArray(global.novelOrder)
			? global.novelOrder.filter((id): id is string => typeof id === "string")
			: [];
		const ids = [
			...order.filter((id) => !!novels[id]),
			...Object.keys(novels).filter((id) => !order.includes(id)),
		];
		const list = ids
			.map((id) => novels[id]?.novel)
			.filter((novel): novel is Record<string, unknown> => isRecord(novel));
		const marks: Record<string, unknown> = {};
		for (const [id, data] of Object.entries(novels)) {
			if (data.updateMark) marks[id] = data.updateMark;
		}
		const rest: Record<string, unknown> = { ...global };
		delete rest.novelOrder;
		return { ...rest, novels: list, novelUpdateMarks: marks };
	},
};

/** 角色相关数据：角色、关系、节点坐标、忽略名单、世界观、大事记 */
const CHARACTER_FIELDS = [
	"novelCharacters",
	"characterRelationships",
	"nodePositions",
	"ignoredCharacterNames",
	"worldbuilding",
	"novelEvents",
] as const;

const charactersAdapter: NovelScopedAdapter = {
	name: "novel-proofreader-characters",
	dir: "characters",
	novelFile: "characters.json",
	// 角色数据按 characters/<novelId>/<小说名称>.json 存放；未知小说名时返回 null，避免误切回旧文件名
	resolveNovelFile: (novelId) => {
		const name = novelNameLookup(novelId);
		return name ? `${sanitizeNovelFilename(name)}.json` : null;
	},
	hasGlobal: false,
	legacyPath: "characters/characters.json",
	split(state) {
		const maps: Record<string, Record<string, unknown>> = {};
		const ids = new Set<string>();
		for (const field of CHARACTER_FIELDS) {
			const map = asRecord(state[field]);
			maps[field] = map;
			for (const id of Object.keys(map)) ids.add(id);
		}
		const slices: Record<string, Record<string, unknown>> = {};
		for (const id of ids) {
			const slice: Record<string, unknown> = {};
			for (const field of CHARACTER_FIELDS) {
				const map = maps[field];
				if (hasOwn(map, id)) slice[field] = map[id];
			}
			slices[id] = slice;
		}
		return { novels: slices };
	},
	merge(_global, novels) {
		const result: Record<string, Record<string, unknown>> = {};
		for (const field of CHARACTER_FIELDS) result[field] = {};
		for (const [id, data] of Object.entries(novels)) {
			for (const field of CHARACTER_FIELDS) {
				if (hasOwn(data, field)) result[field][id] = data[field];
			}
		}
		return result;
	},
};

/** 配音编排：dubbing/<novelId>/projects.json，全局设置存 dubbing/_settings.json */
const audiobookAdapter: NovelScopedAdapter = {
	name: "novel-proofreader-audiobook",
	dir: "dubbing",
	novelFile: "projects.json",
	hasGlobal: true,
	legacyPath: "dubbing/audiobook-projects.json",
	split(state) {
		const projects = asRecord(state.projects);
		const slices: Record<string, Record<string, unknown>> = {};
		for (const [key, project] of Object.entries(projects)) {
			const sep = key.indexOf(":");
			const novelId = sep > 0 ? key.slice(0, sep) : key || "_unknown";
			const slice = slices[novelId] ?? (slices[novelId] = { projects: {} });
			(slice.projects as Record<string, unknown>)[key] = project;
		}
		const rest: Record<string, unknown> = { ...state };
		delete rest.projects;
		return { global: rest, novels: slices };
	},
	merge(global, novels) {
		const projects: Record<string, unknown> = {};
		for (const data of Object.values(novels)) {
			Object.assign(projects, asRecord(data.projects));
		}
		return { ...global, projects };
	},
};

/** 阅读进度：reading/<novelId>/progress.json，提醒设置存 reading/_settings.json */
const readingAdapter: NovelScopedAdapter = {
	name: "novel-proofreader-reading",
	dir: "reading",
	novelFile: "progress.json",
	hasGlobal: true,
	legacyPath: "reading/progress.json",
	split(state) {
		const progress = asRecord(state.readingProgress);
		const slices: Record<string, Record<string, unknown>> = {};
		for (const [id, entry] of Object.entries(progress)) {
			slices[id] = { progress: entry };
		}
		const rest: Record<string, unknown> = { ...state };
		delete rest.readingProgress;
		return { global: rest, novels: slices };
	},
	merge(global, novels) {
		const readingProgress: Record<string, unknown> = {};
		for (const [id, data] of Object.entries(novels)) {
			if (hasOwn(data, "progress")) readingProgress[id] = data.progress;
		}
		return { ...global, readingProgress };
	},
};

/** 校对结果：proofread/results/<novelId>/results.json */
const proofreadResultsAdapter: NovelScopedAdapter = {
	name: "novel-proofreader-proofread-results",
	dir: "proofread/results",
	novelFile: "results.json",
	hasGlobal: false,
	legacyPath: "proofread/results.json",
	split(state) {
		const results = asRecord(state.results);
		const slices: Record<string, Record<string, unknown>> = {};
		for (const [key, value] of Object.entries(results)) {
			const sep = key.indexOf(":");
			const novelId = sep > 0 ? key.slice(0, sep) : "none";
			const slice = slices[novelId] ?? (slices[novelId] = { results: {} });
			(slice.results as Record<string, unknown>)[key] = value;
		}
		return { novels: slices };
	},
	merge(_global, novels) {
		const results: Record<string, unknown> = {};
		for (const data of Object.values(novels)) {
			Object.assign(results, asRecord(data.results));
		}
		return { results };
	},
};

/** 校对词典与进度：proofread/meta/<novelId>/meta.json */
const proofreadMetaAdapter: NovelScopedAdapter = {
	name: "novel-proofreader-proofread-meta",
	dir: "proofread/meta",
	novelFile: "meta.json",
	hasGlobal: false,
	legacyPath: "proofread/meta.json",
	split(state) {
		const dictionary = asRecord(state.dictionary);
		const progress = asRecord(state.proofreadProgress);
		const ids = new Set<string>([...Object.keys(dictionary), ...Object.keys(progress)]);
		const slices: Record<string, Record<string, unknown>> = {};
		for (const id of ids) {
			const slice: Record<string, unknown> = {};
			if (hasOwn(dictionary, id)) slice.dictionary = dictionary[id];
			if (hasOwn(progress, id)) slice.proofreadProgress = progress[id];
			slices[id] = slice;
		}
		return { novels: slices };
	},
	merge(_global, novels) {
		const dictionary: Record<string, unknown> = {};
		const proofreadProgress: Record<string, unknown> = {};
		for (const [id, data] of Object.entries(novels)) {
			if (hasOwn(data, "dictionary")) dictionary[id] = data.dictionary;
			if (hasOwn(data, "proofreadProgress")) proofreadProgress[id] = data.proofreadProgress;
		}
		return { dictionary, proofreadProgress };
	},
};

/** 角色扮演会话：roleplay/<novelId>/sessions.json */
const roleplayAdapter: NovelScopedAdapter = {
	name: "novel-proofreader-roleplay",
	dir: "roleplay",
	novelFile: "sessions.json",
	hasGlobal: false,
	legacyPath: "roleplay/sessions.json",
	split(state) {
		const sessions = asRecord(state.sessions);
		const activeSessionId = asRecord(state.activeSessionId);
		const ids = new Set<string>([...Object.keys(sessions), ...Object.keys(activeSessionId)]);
		const slices: Record<string, Record<string, unknown>> = {};
		for (const id of ids) {
			const slice: Record<string, unknown> = {};
			if (hasOwn(sessions, id)) slice.sessions = sessions[id];
			if (hasOwn(activeSessionId, id)) slice.activeSessionId = activeSessionId[id];
			slices[id] = slice;
		}
		return { novels: slices };
	},
	merge(_global, novels) {
		const sessions: Record<string, unknown> = {};
		const activeSessionId: Record<string, unknown> = {};
		for (const [id, data] of Object.entries(novels)) {
			if (hasOwn(data, "sessions")) sessions[id] = data.sessions;
			if (hasOwn(data, "activeSessionId")) activeSessionId[id] = data.activeSessionId;
		}
		return { sessions, activeSessionId };
	},
};

/** 所有按小说隔离的 Store 适配器 */
export const NOVEL_SCOPED_ADAPTERS: Record<string, NovelScopedAdapter> = {
	[novelsAdapter.name]: novelsAdapter,
	[charactersAdapter.name]: charactersAdapter,
	[audiobookAdapter.name]: audiobookAdapter,
	[readingAdapter.name]: readingAdapter,
	[proofreadResultsAdapter.name]: proofreadResultsAdapter,
	[proofreadMetaAdapter.name]: proofreadMetaAdapter,
	[roleplayAdapter.name]: roleplayAdapter,
};

export { novelsAdapter, charactersAdapter, audiobookAdapter, readingAdapter, proofreadResultsAdapter, proofreadMetaAdapter, roleplayAdapter };

// ------------------------------------------------------------
// 写入状态缓存：只写发生变化的小说文件
// ------------------------------------------------------------

interface ScopedRuntime {
	/** 已写入（或已从磁盘读入）的每个小说文件快照 */
	novelSnapshots: Map<string, string>;
	/** 每个小说实际对应的磁盘文件路径，用于改名或删除时清理旧文件 */
	novelFiles: Map<string, string>;
	/** 全局文件快照 */
	globalSnapshot: string | null;
}

const runtimes = new Map<string, ScopedRuntime>();

function getRuntime(adapter: NovelScopedAdapter): ScopedRuntime {
	let runtime = runtimes.get(adapter.name);
	if (!runtime) {
		runtime = { novelSnapshots: new Map(), novelFiles: new Map(), globalSnapshot: null };
		runtimes.set(adapter.name, runtime);
	}
	return runtime;
}

function getNovelDirPath(adapter: NovelScopedAdapter, novelId: string): string {
	return `${adapter.dir}/${encodeURIComponent(novelId).replace(/\.\./g, ".")}`;
}

function getNovelFilePath(adapter: NovelScopedAdapter, novelId: string): string {
	const dirPath = getNovelDirPath(adapter, novelId);
	const fileName = adapter.resolveNovelFile?.(novelId) ?? null;
	if (fileName) return `${dirPath}/${fileName}`;
	// 小说名未知时沿用已读取/已写入的实际路径，避免文件名来回切换导致旧文件被误删
	const existing = runtimes.get(adapter.name)?.novelFiles.get(novelId);
	if (existing) return existing;
	return `${dirPath}/${adapter.novelFile}`;
}

function getGlobalFilePath(adapter: NovelScopedAdapter): string {
	return `${adapter.dir}/_settings.json`;
}

function writeSplitToDisk(adapter: NovelScopedAdapter, split: NovelScopedSplit): void {
	const runtime = getRuntime(adapter);
	const nextIds = new Set<string>();
	for (const [novelId, data] of Object.entries(split.novels)) {
		nextIds.add(novelId);
		const snapshot = stableStringify(data);
		const path = getNovelFilePath(adapter, novelId);
		const previousPath = runtime.novelFiles.get(novelId);
		if (previousPath && previousPath !== path) enqueueDiskDelete(previousPath);
		runtime.novelFiles.set(novelId, path);
		if (runtime.novelSnapshots.get(novelId) === snapshot) continue;
		runtime.novelSnapshots.set(novelId, snapshot);
		enqueueDiskWrite(path, prettyStringify(data));
	}
	for (const novelId of [...runtime.novelSnapshots.keys()]) {
		if (nextIds.has(novelId)) continue;
		runtime.novelSnapshots.delete(novelId);
		enqueueDiskDelete(runtime.novelFiles.get(novelId) ?? getNovelFilePath(adapter, novelId));
		runtime.novelFiles.delete(novelId);
	}
	if (adapter.hasGlobal === false) return;
	const globalData = split.global ?? {};
	const globalSnapshot = stableStringify(globalData);
	if (runtime.globalSnapshot === globalSnapshot) return;
	runtime.globalSnapshot = globalSnapshot;
	enqueueDiskWrite(getGlobalFilePath(adapter), prettyStringify(globalData));
}

/** 将序列化后的 Store 状态按小说拆分镜像到磁盘（网页端为空操作） */
export function mirrorNovelScopedStateToDisk(adapter: NovelScopedAdapter, value: string): void {
	if (!isDiskPersistenceEnabled()) return;
	const parsed = parsePersistedState(value);
	if (!parsed?.state) return;
	writeSplitToDisk(adapter, adapter.split(parsed.state));
}

/**
 * 将序列化状态按小说拆分并直接覆盖写入磁盘，同时清理本地已不存在的旧小说文件。
 * 与后台镜像不同，会等待每次写盘结果，返回是否全部成功（用于手动落盘与迁移）。
 */
export async function syncNovelScopedStateToDisk(
	adapter: NovelScopedAdapter,
	value: string,
): Promise<boolean> {
	if (!isDiskPersistenceEnabled()) return false;
	const parsed = parsePersistedState(value);
	if (!parsed?.state) return false;
	// 先等待已在排队的写入完成，避免旧的异步写入覆盖本次结果
	await flushDiskPersistenceWrites();
	const split = adapter.split(parsed.state);
	const runtime = getRuntime(adapter);
	const nextIds = new Set(Object.keys(split.novels));
	let allOk = true;

	for (const [novelId, data] of Object.entries(split.novels)) {
		const content = prettyStringify(data);
		const path = getNovelFilePath(adapter, novelId);
		const previousPath = runtime.novelFiles.get(novelId);
		const ok = await writeDiskFileNow(path, content);
		if (ok) {
			runtime.novelSnapshots.set(novelId, stableStringify(data));
			runtime.novelFiles.set(novelId, path);
			if (previousPath && previousPath !== path) await deleteDiskFileNow(previousPath);
		} else {
			allOk = false;
		}
	}
	for (const novelId of [...runtime.novelSnapshots.keys()]) {
		if (nextIds.has(novelId)) continue;
		const ok = await deleteDiskFileNow(runtime.novelFiles.get(novelId) ?? getNovelFilePath(adapter, novelId));
		if (ok) {
			runtime.novelSnapshots.delete(novelId);
			runtime.novelFiles.delete(novelId);
		} else {
			allOk = false;
		}
	}
	if (adapter.hasGlobal !== false) {
		const globalData = split.global ?? {};
		const ok = await writeDiskFileNow(getGlobalFilePath(adapter), prettyStringify(globalData));
		if (ok) {
			runtime.globalSnapshot = stableStringify(globalData);
		} else {
			allOk = false;
		}
	}
	return allOk;
}

/** 删除该 Store 已落盘的所有小说文件与全局文件 */
export function removeNovelScopedStateFromDisk(adapter: NovelScopedAdapter): void {
	if (!isDiskPersistenceEnabled()) return;
	const runtime = getRuntime(adapter);
	for (const novelId of [...runtime.novelSnapshots.keys()]) {
		enqueueDiskDelete(runtime.novelFiles.get(novelId) ?? getNovelFilePath(adapter, novelId));
	}
	runtime.novelSnapshots.clear();
	runtime.novelFiles.clear();
	if (adapter.hasGlobal !== false) {
		runtime.globalSnapshot = null;
		enqueueDiskDelete(getGlobalFilePath(adapter));
	}
}

/**
 * 创建按小说隔离落盘的 Zustand persist 存储适配器：
 * 网页端使用 localStorage；原生端只读写磁盘，不再使用 localStorage。
 */
export function createNovelScopedDiskStorage<S>(adapter: NovelScopedAdapter): PersistStorage<S> {
	const stateStorage: StateStorage = {
		getItem: (name) => (isDiskPersistenceEnabled() ? null : safeLocalGet(name)),
		setItem: (name, value) => {
			if (isDiskPersistenceEnabled()) {
				mirrorNovelScopedStateToDisk(adapter, value);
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
				removeNovelScopedStateFromDisk(adapter);
				return;
			}
			safeLocalRemove(name);
		},
	};
	return createJSONStorage<S>(() => stateStorage) as PersistStorage<S>;
}

// ------------------------------------------------------------
// 启动恢复与旧版单文件迁移
// ------------------------------------------------------------

interface ScopedDiskData {
	novels: Record<string, Record<string, unknown>>;
	global: Record<string, unknown>;
	hasGlobal: boolean;
	/** novelId → 实际读取的文件路径 */
	novelFiles: Map<string, string>;
	/** 文件名不符合当前规范的历史文件路径（恢复后迁移到新文件名并删除） */
	legacyFiles: string[];
}

async function readScopedDiskData(adapter: NovelScopedAdapter): Promise<ScopedDiskData> {
	const novels: Record<string, Record<string, unknown>> = {};
	const novelFiles = new Map<string, string>();
	const legacyFiles: string[] = [];
	const entries = await readDiskDirEntries(adapter.dir);
	for (const entry of entries) {
		if (!entry.isDirectory) continue;
		let novelId = entry.name;
		try {
			novelId = decodeURIComponent(entry.name);
		} catch {
			// 保留原目录名
		}
		const dirPath = `${adapter.dir}/${entry.name}`;
		// 仅在能确定规范文件名时才标记旧文件；小说名未知时不把实际读取的文件当作旧文件删除
		const resolvedFile = adapter.resolveNovelFile?.(novelId) ?? null;
		const preferredFile = resolvedFile ?? adapter.novelFile;
		const jsonEntries = (await readDiskDirEntries(dirPath))
			.filter((file) => !file.isDirectory && file.name.toLowerCase().endsWith(".json"));
		const chosen = jsonEntries.find((file) => file.name === preferredFile) ?? jsonEntries[0];
		if (!chosen) continue;
		const filePath = `${dirPath}/${chosen.name}`;
		const raw = await readDiskFile(filePath);
		if (!raw) continue;
		try {
			const data = JSON.parse(raw) as unknown;
			if (isRecord(data)) {
				novels[novelId] = data;
				novelFiles.set(novelId, filePath);
				if (resolvedFile && chosen.name !== resolvedFile) legacyFiles.push(filePath);
			}
		} catch (e) {
			logger.warn("[diskPersistence]", `解析小说文件失败: ${dirPath}/${chosen.name}`, e);
		}
	}
	let global: Record<string, unknown> = {};
	let hasGlobal = false;
	if (adapter.hasGlobal !== false) {
		const raw = await readDiskFile(getGlobalFilePath(adapter));
		if (raw) {
			try {
				const data = JSON.parse(raw) as unknown;
				if (isRecord(data)) {
					global = data;
					hasGlobal = true;
				}
			} catch (e) {
				logger.warn("[diskPersistence]", `解析全局设置失败: ${getGlobalFilePath(adapter)}`, e);
			}
		}
	}
	return { novels, global, hasGlobal, novelFiles, legacyFiles };
}

/** 将旧文件名迁移到当前规范路径，确保新文件写成功后才删除旧文件 */
async function migrateLegacyNovelFiles(
	adapter: NovelScopedAdapter,
	legacyFiles: string[],
	state: Record<string, unknown>,
	needsSync: boolean,
): Promise<void> {
	if (legacyFiles.length === 0) return;
	if (needsSync) {
		const ok = await syncNovelScopedStateToDisk(adapter, JSON.stringify({ state, version: 0 }));
		if (!ok) return;
	}
	// 同步后实际路径可能仍是原文件（如启动初期小说名尚未解析），当前在用文件不得删除
	const runtime = getRuntime(adapter);
	const activeFiles = new Set(runtime.novelFiles.values());
	const removable = legacyFiles.filter((path) => !activeFiles.has(path));
	for (const path of removable) await deleteDiskFileNow(path);
	if (removable.length > 0) {
		logger.info("[diskPersistence]", `已迁移旧版小说文件: ${removable.join(", ")}`);
	}
}

function seedRuntimeFromDisk(adapter: NovelScopedAdapter, disk: ScopedDiskData): void {
	const runtime = getRuntime(adapter);
	runtime.novelSnapshots.clear();
	runtime.novelFiles.clear();
	for (const [novelId, data] of Object.entries(disk.novels)) {
		runtime.novelSnapshots.set(novelId, stableStringify(data));
		const path = disk.novelFiles.get(novelId);
		if (path) runtime.novelFiles.set(novelId, path);
	}
	runtime.globalSnapshot =
		adapter.hasGlobal !== false && disk.hasGlobal ? stableStringify(disk.global) : null;
}

async function restoreNovelScopedAdapter(
	adapter: NovelScopedAdapter,
	store: PersistedStoreRef,
): Promise<void> {
	const localRaw = safeLocalGet(adapter.name);
	const localParsed = localRaw ? parsePersistedState(localRaw) : null;
	const disk = await readScopedDiskData(adapter);
	const hasDiskData = Object.keys(disk.novels).length > 0 || disk.hasGlobal;
	const legacyRaw = adapter.legacyPath ? await readDiskFile(adapter.legacyPath) : null;
	const legacyParsed = legacyRaw ? parsePersistedState(legacyRaw) : null;

	if (localParsed?.state) {
		// localStorage 旧数据优先：恢复到内存并覆盖写入按小说拆分的磁盘文件，
		// 只有全部写盘成功后才清空对应的 localStorage。
		if (hasDiskData) seedRuntimeFromDisk(adapter, disk);
		store.setState(localParsed.state, false);
		const ok = await syncNovelScopedStateToDisk(adapter, localRaw as string);
		if (ok) {
			safeLocalRemove(adapter.name);
			await migrateLegacyNovelFiles(adapter, disk.legacyFiles, localParsed.state, false);
			if (legacyRaw && adapter.legacyPath) await deleteDiskFileNow(adapter.legacyPath);
		}
		return;
	}

	if (hasDiskData) {
		seedRuntimeFromDisk(adapter, disk);
		const merged = adapter.merge(disk.global, disk.novels);
		store.setState(merged, false);
		logger.info("[diskPersistence]", `已从磁盘恢复: ${adapter.dir}/<小说>/...`);
		if (localRaw) safeLocalRemove(adapter.name);
		await migrateLegacyNovelFiles(adapter, disk.legacyFiles, merged, true);
		if (legacyRaw && adapter.legacyPath) await deleteDiskFileNow(adapter.legacyPath);
		return;
	}

	if (legacyParsed?.state) {
		store.setState(legacyParsed.state, false);
		const ok = await syncNovelScopedStateToDisk(
			adapter,
			JSON.stringify({ state: legacyParsed.state, version: 0 }),
		);
		if (ok) {
			await migrateLegacyNovelFiles(adapter, disk.legacyFiles, legacyParsed.state, false);
			// 拆分写入成功后再删除旧版单文件，避免迁移中途失败丢数据
			if (adapter.legacyPath) await deleteDiskFileNow(adapter.legacyPath);
		}
		if (ok) logger.info("[diskPersistence]", `已从磁盘旧版文件恢复并拆分: ${adapter.dir}/<小说>/...`);
		return;
	}

	if (legacyRaw && adapter.legacyPath) {
		// 旧版文件损坏也清理，避免每次启动重复读取
		await deleteDiskFileNow(adapter.legacyPath);
	}
}

/** 判断某个按小说隔离的 Store 是否已有磁盘数据（含旧版单文件） */
export async function hasNovelScopedStateOnDisk(name: string): Promise<boolean> {
	if (!isDiskPersistenceEnabled()) return false;
	const adapter = NOVEL_SCOPED_ADAPTERS[name];
	if (!adapter) return false;
	if (adapter.legacyPath && (await diskEntryExists(adapter.legacyPath))) return true;
	const entries = await readDiskDirEntries(adapter.dir);
	if (entries.some((entry) => entry.isDirectory)) return true;
	if (adapter.hasGlobal !== false && (await diskEntryExists(getGlobalFilePath(adapter)))) return true;
	return false;
}

/** 启动时从磁盘恢复按小说隔离的 Store（仅原生端生效） */
export async function restoreNovelScopedStoresFromDisk(
	stores: Record<string, PersistedStoreRef>,
): Promise<void> {
	if (!isDiskPersistenceEnabled()) return;
	const entries = Object.entries(stores).filter(([name]) => !!NOVEL_SCOPED_ADAPTERS[name]);
	// 先恢复小说列表，保证角色等按小说名称命名的 Store 在恢复和写盘时都能解析到正确的文件名
	const novelEntries = entries.filter(([name]) => name === novelsAdapter.name);
	const otherEntries = entries.filter(([name]) => name !== novelsAdapter.name);
	const restoreEntries = (list: Array<[string, PersistedStoreRef]>) =>
		Promise.all(list.map(([name, store]) => restoreNovelScopedAdapter(NOVEL_SCOPED_ADAPTERS[name], store)));
	await restoreEntries(novelEntries);
	await restoreEntries(otherEntries);
	await flushDiskPersistenceWrites();
}
