// ============================================================
// 多端同步：把单本小说的角色与音色、Base TTS 参考音频、配音编排与音频、
// 角色扮演聊天记录在 macOS / Android 之间通过局域网直连同步
//
// 母本（提供端）：收集数据 → 暂存资产 → 开启局域网服务 → 显示地址与配对码
// 从端（接收端）：输入地址与配对码 → 拉取整包 → 手动选择本地书籍 → 整体覆盖
// ============================================================
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { BaseDirectory, readFile, writeFile } from "@tauri-apps/plugin-fs";
import type {
	CharacterInfo,
	CharacterRelationship,
	NovelEvent,
	NovelWorldbuilding,
	RoleplaySession,
} from "../types";
import { audiobookProjectKey, audiobookAudioKey } from "./audiobook";
import type { AudiobookProject } from "./audiobook";
import { loadSegmentAudio, saveSegmentAudio } from "./audiobookAudioStore";
import { useAudiobookStore } from "../stores/audiobookStore";
import { useCharacterStore } from "../stores/characterStore";
import { useNovelStore } from "../stores/novelStore";
import { useRoleplayStore } from "../stores/roleplayStore";
import { getBuildTarget } from "../lib/backend/runtime";
import { getCurrentVersion } from "./version";
import { logger } from "./logger";

const SYNC_FORMAT = "novel-proofreader-sync";
const SYNC_VERSION = 1;
/** 暂存目录与收件目录（相对 appDataDir；Rust 侧 data_dir() 会再拼一层 novel-proofreader） */
const STAGE_ROOT = "novel-proofreader/sync-out";
const INBOX_ROOT = "novel-proofreader/sync-in";
const PULL_PROGRESS_EVENT = "sync:pull-progress";
const APP_DATA = { baseDir: BaseDirectory.AppData };

export interface SyncHostInfo {
	port: number;
	token: string;
	addresses: string[];
}

export interface SyncStageInfo {
	files: number;
	bytes: number;
}

export interface SyncAsset {
	name: string;
	kind: "reference" | "audio";
	characterId?: string;
	chapterIndex?: number;
	segmentId?: string;
	duration?: number;
	size: number;
}

export interface SyncPayload {
	characters: CharacterInfo[];
	relationships: CharacterRelationship[];
	worldbuilding: NovelWorldbuilding | null;
	events: NovelEvent[];
	nodePositions: Record<string, { x: number; y: number }>;
	ignoredCharacterNames: string[];
	/** key 为章节序号的字符串形式 */
	audiobookProjects: Record<string, AudiobookProject>;
	roleplay: {
		sessions: RoleplaySession[];
		activeSessionId: string | null;
	};
}

export interface SyncManifest {
	format: string;
	version: number;
	createdAt: string;
	appVersion: string;
	novel: {
		name: string;
		charCount: number;
		chapterCount: number;
	};
	payload: SyncPayload;
	assets: SyncAsset[];
}

export interface SyncPullProgress {
	done: number;
	total: number;
	name: string;
}

export interface SyncSummary {
	characterCount: number;
	relationshipCount: number;
	projectCount: number;
	sessionCount: number;
	audioCount: number;
	referenceCount: number;
	totalBytes: number;
}

interface StagedReference {
	characterId: string;
	size: number;
}

interface InstalledReference {
	characterId: string;
	path: string;
}

/** 当前构建是否支持局域网同步（仅原生端有本地服务与文件系统权限） */
export function isLocalSyncAvailable(): boolean {
	return getBuildTarget() !== "web";
}

function assertManifest(raw: unknown): SyncManifest {
	if (!raw || typeof raw !== "object") {
		throw new Error("同步清单格式不正确");
	}
	const manifest = raw as SyncManifest;
	if (manifest.format !== SYNC_FORMAT) {
		throw new Error("数据包格式不正确，不是 Proof Reader 小说同步数据");
	}
	if (manifest.version !== SYNC_VERSION) {
		throw new Error("同步数据版本不受支持，请升级应用");
	}
	if (!manifest.payload || !Array.isArray(manifest.assets)) {
		throw new Error("同步清单缺少数据内容");
	}
	return manifest;
}

function stageAssetName(prefix: "audio" | "ref", fileName: string): string {
	return `${prefix}/${fileName}`;
}

/** 收集指定小说的同步载荷（只读取本地已落库数据） */
function collectPayload(novelId: string): {
	payload: SyncPayload;
	projects: Array<{ key: string; project: AudiobookProject }>;
	novelName: string;
	charCount: number;
	chapterCount: number;
} {
	const novel = useNovelStore.getState().novels.find((item) => item.id === novelId);
	if (!novel) {
		throw new Error("未找到要同步的书籍");
	}
	const characters = useCharacterStore.getState();
	const roleplay = useRoleplayStore.getState();

	const prefix = `${novelId}:`;
	const projects: Array<{ key: string; project: AudiobookProject }> = [];
	const audiobookProjects: Record<string, AudiobookProject> = {};
	for (const [key, project] of Object.entries(useAudiobookStore.getState().projects)) {
		if (!key.startsWith(prefix) && project.novelId !== novelId) continue;
		projects.push({ key, project });
		audiobookProjects[String(project.chapterIndex)] = project;
	}

	return {
		payload: {
			characters: characters.novelCharacters[novelId] ?? [],
			relationships: characters.characterRelationships[novelId] ?? [],
			worldbuilding: characters.worldbuilding[novelId] ?? null,
			events: characters.novelEvents[novelId] ?? [],
			nodePositions: characters.nodePositions[novelId] ?? {},
			ignoredCharacterNames: characters.ignoredCharacterNames[novelId] ?? [],
			audiobookProjects,
			roleplay: {
				sessions: roleplay.sessions[novelId] ?? [],
				activeSessionId: roleplay.activeSessionId[novelId] ?? null,
			},
		},
		projects,
		novelName: novel.name,
		charCount: novel.fullText?.length ?? 0,
		chapterCount: novel.chapters?.length ?? 0,
	};
}

/** 汇总同步包内容，用于从端确认前展示 */
export function summarizeManifest(manifest: SyncManifest): SyncSummary {
	const assets = manifest.assets;
	return {
		characterCount: manifest.payload.characters.length,
		relationshipCount: manifest.payload.relationships.length,
		projectCount: Object.keys(manifest.payload.audiobookProjects).length,
		sessionCount: manifest.payload.roleplay.sessions.length,
		audioCount: assets.filter((asset) => asset.kind === "audio").length,
		referenceCount: assets.filter((asset) => asset.kind === "reference").length,
		totalBytes: assets.reduce((total, asset) => total + (asset.size ?? 0), 0),
	};
}

/** 把配音编排的段落音频写入暂存目录，返回资产索引 */
async function stageAudiobookAudio(
	novelId: string,
	projects: Array<{ key: string; project: AudiobookProject }>,
): Promise<SyncAsset[]> {
	const assets: SyncAsset[] = [];
	let index = 0;
	for (const { key, project } of projects) {
		const projectKey = key.startsWith(`${novelId}:`)
			? key
			: audiobookProjectKey(novelId, project.chapterIndex);
		for (const segment of project.segments) {
			const audio = await loadSegmentAudio(audiobookAudioKey(projectKey, segment.id));
			if (!audio) continue;
			const name = stageAssetName("audio", `a${index}.bin`);
			index += 1;
			await writeFile(`${STAGE_ROOT}/${name}`, new Uint8Array(audio.data), APP_DATA);
			assets.push({
				name,
				kind: "audio",
				chapterIndex: project.chapterIndex,
				segmentId: segment.id,
				duration: audio.duration,
				size: audio.data.byteLength,
			});
		}
	}
	return assets;
}

/**
 * 收集该书数据并写入暂存目录（局域网提供与 ZIP 导出共用）
 */
async function prepareSyncStage(
	novelId: string,
): Promise<{ manifest: SyncManifest; stage: SyncStageInfo }> {
	await invoke<string>("sync_stage_begin");
	const { payload, projects, novelName, charCount, chapterCount } = collectPayload(novelId);

	const assets: SyncAsset[] = [];
	const audioAssets = await stageAudiobookAudio(novelId, projects);
	assets.push(...audioAssets);

	const references = await invoke<StagedReference[]>("sync_stage_reference_audio", { novelId });
	for (const reference of references) {
		assets.push({
			name: stageAssetName("ref", `${reference.characterId}.wav`),
			kind: "reference",
			characterId: reference.characterId,
			size: reference.size,
		});
	}

	const manifest: SyncManifest = {
		format: SYNC_FORMAT,
		version: SYNC_VERSION,
		createdAt: new Date().toISOString(),
		appVersion: await getCurrentVersion(),
		novel: { name: novelName, charCount, chapterCount },
		payload,
		assets,
	};

	const stage = await invoke<SyncStageInfo>("sync_stage_manifest", {
		manifest: JSON.stringify(manifest),
	});
	return { manifest, stage };
}

/**
 * 母本：收集该书数据并开启局域网同步服务
 * 返回服务信息（地址 / 配对码）与暂存统计
 */
export async function startSyncHost(
	novelId: string,
): Promise<{ info: SyncHostInfo; stage: SyncStageInfo; manifest: SyncManifest }> {
	const { manifest, stage } = await prepareSyncStage(novelId);
	const info = await invoke<SyncHostInfo>("sync_host_start");
	logger.info(
		`[LocalSync] 母本已开启: ${manifest.novel.name}，资产 ${stage.files} 个 / ${stage.bytes} 字节`,
	);
	return { info, stage, manifest };
}

/** 生成不含非法字符的 ZIP 导出文件名 */
export function buildSyncZipFileName(novelName: string, now = new Date()): string {
	const safe =
		novelName
			.replace(/[\\/:*?"<>|\s]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.slice(0, 40) || "novel";
	const pad = (value: number) => String(value).padStart(2, "0");
	const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
	return `proofreader-novel-${safe}-${timestamp}.zip`;
}

/**
 * 母本：把该书数据打包导出为单个 ZIP 文件（便于离线拷贝到另一台设备导入）
 * 返回 success 或用户取消
 */
export async function exportSyncZip(novelId: string): Promise<"success" | "cancelled"> {
	if (!isLocalSyncAvailable()) {
		throw new Error("当前环境不支持导出小说数据 ZIP");
	}
	const novel = useNovelStore.getState().novels.find((item) => item.id === novelId);
	if (!novel) {
		throw new Error("未找到要导出的书籍");
	}
	const path = await save({
		title: "导出小说数据 ZIP",
		defaultPath: buildSyncZipFileName(novel.name),
		filters: [{ name: "Proof Reader 小说数据包", extensions: ["zip"] }],
	});
	if (!path) return "cancelled";
	try {
		const { stage } = await prepareSyncStage(novelId);
		await invoke("sync_export_zip", { path });
		logger.info(
			`[LocalSync] 已导出 ZIP: ${novel.name}，资产 ${stage.files} 个 / ${stage.bytes} 字节`,
		);
		return "success";
	} finally {
		try {
			await invoke("sync_stage_clear");
		} catch (error) {
			logger.errorGeneric("[LocalSync]", "清理暂存目录失败:", error);
		}
	}
}

/**
 * 从端：选择本机 ZIP 数据包并解压到收件目录，返回校验后的同步清单
 * 返回 null 表示用户取消选择
 */
export async function importSyncZip(): Promise<SyncManifest | null> {
	if (!isLocalSyncAvailable()) {
		throw new Error("当前环境不支持导入小说数据 ZIP");
	}
	const selected = await open({
		title: "选择小说数据 ZIP",
		multiple: false,
		filters: [{ name: "Proof Reader 小说数据包", extensions: ["zip"] }],
	});
	const path = Array.isArray(selected) ? selected[0] : selected;
	if (!path) return null;
	const raw = await invoke<string>("sync_import_zip", { path });
	const manifest = assertManifest(JSON.parse(raw));
	logger.info(
		`[LocalSync] ZIP 导入完成: ${manifest.novel.name}，资产 ${manifest.assets.length} 个`,
	);
	return manifest;
}

/** 母本：查询正在运行的同步服务（设置面板重新打开时恢复展示） */
export async function getSyncHostInfo(): Promise<SyncHostInfo | null> {
	if (!isLocalSyncAvailable()) return null;
	try {
		return await invoke<SyncHostInfo | null>("sync_host_info");
	} catch (error) {
		logger.errorGeneric("[LocalSync]", "读取同步服务状态失败:", error);
		return null;
	}
}

/** 母本：停止服务并清理暂存文件（大音频不长期占用空间） */
export async function stopSyncHost(): Promise<void> {
	if (!isLocalSyncAvailable()) return;
	try {
		await invoke("sync_host_stop");
		await invoke("sync_stage_clear");
		logger.info("[LocalSync] 母本同步服务已停止");
	} catch (error) {
		logger.errorGeneric("[LocalSync]", "停止同步服务失败:", error);
	}
}

/** 从地址中拆出主机与端口，兼容粘贴带 http:// 或带路径的形式 */
function parseAddress(address: string): { host: string; port: number } {
	const trimmed = address
		.trim()
		.replace(/^https?:\/\//i, "")
		.replace(/\/.*$/, "");
	const [host, portText] = trimmed.split(":");
	if (!host) {
		throw new Error("请填写母本显示的地址，如 192.168.1.5:8765");
	}
	const port = Number(portText);
	if (!portText || !Number.isInteger(port) || port <= 0 || port > 65535) {
		throw new Error("地址需要包含端口，如 192.168.1.5:8765");
	}
	return { host, port };
}

/** 从端：从母本拉取整包数据到收件目录，返回校验后的同步清单 */
export async function pullSyncPackage(
	address: string,
	token: string,
	onProgress?: (progress: SyncPullProgress) => void,
): Promise<SyncManifest> {
	const { host, port } = parseAddress(address);
	const unlisten = onProgress
		? await listen<SyncPullProgress>(PULL_PROGRESS_EVENT, (event) => {
				onProgress(event.payload);
			})
		: null;
	try {
		const raw = await invoke<string>("sync_pull", { host, port, token: token.trim() });
		const manifest = assertManifest(JSON.parse(raw));
		logger.info(
			`[LocalSync] 拉取完成: ${manifest.novel.name}，资产 ${manifest.assets.length} 个`,
		);
		return manifest;
	} finally {
		if (unlisten) unlisten();
	}
}

/** 读取收件目录中的一个资产为 ArrayBuffer */
async function readInboxAsset(name: string): Promise<ArrayBuffer> {
	const bytes = await readFile(`${INBOX_ROOT}/${name}`, APP_DATA);
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy.buffer;
}

/**
 * 从端：用同步包整体覆盖本地指定书籍的数据（母本为准，沿用母本角色 ID）
 * 返回写入统计
 */
export async function applySyncPackage(
	novelId: string,
	manifest: SyncManifest,
): Promise<SyncSummary> {
	const { payload } = manifest;

	// 先给内存状态做快照：任一步失败时回滚，避免留下半新半旧的混合数据
	const characterSnapshot = useCharacterStore.getState();
	const audiobookSnapshot = useAudiobookStore.getState();
	const roleplaySnapshot = useRoleplayStore.getState();

	try {
		const installed = await invoke<InstalledReference[]>("sync_install_reference_audio", {
			novelId,
		});
		const referencePaths = new Map(
			installed.map((item) => [item.characterId, item.path] as const),
		);

		// 角色与音色：参考音频路径换成本机安装后的绝对路径
		const characters = payload.characters.map((character) => ({
			...character,
			localVoiceRefPath: referencePaths.get(character.id),
		}));
		const characterStore = useCharacterStore.getState();
		characterStore.setCharactersForNovel(novelId, characters);
		characterStore.setRelationshipsForNovel(
			novelId,
			payload.relationships.map((relationship) => ({ ...relationship, novelId })),
		);
		characterStore.setNodePositions(novelId, payload.nodePositions ?? {});
		characterStore.setIgnoredCharacterNames(novelId, payload.ignoredCharacterNames ?? []);
		characterStore.setEvents(novelId, payload.events ?? []);
		if (payload.worldbuilding) {
			characterStore.setWorldbuilding(novelId, payload.worldbuilding);
		}

		// 配音编排：先移除该书已有项目，再写入母本项目（章节序号与段落 ID 保持母本一致）
		const audiobookStore = useAudiobookStore.getState();
		const nextProjects: Record<string, AudiobookProject> = {};
		for (const [key, project] of Object.entries(audiobookStore.projects)) {
			if (key.startsWith(`${novelId}:`) || project.novelId === novelId) continue;
			nextProjects[key] = project;
		}
		for (const [chapterIndex, project] of Object.entries(payload.audiobookProjects ?? {})) {
			nextProjects[audiobookProjectKey(novelId, Number(chapterIndex))] = {
				...project,
				novelId,
			};
		}
		useAudiobookStore.setState({ projects: nextProjects });

		// 配音音频：逐段写入 IndexedDB，键按本地小说 ID 重新拼接
		let audioCount = 0;
		for (const asset of manifest.assets) {
			if (asset.kind !== "audio" || asset.chapterIndex === undefined || !asset.segmentId) {
				continue;
			}
			const buffer = await readInboxAsset(asset.name);
			const key = audiobookAudioKey(
				audiobookProjectKey(novelId, asset.chapterIndex),
				asset.segmentId,
			);
			await saveSegmentAudio(key, buffer, asset.duration ?? 0);
			audioCount += 1;
		}

		// 角色扮演：整体替换该书的会话与激活会话
		const roleplayStore = useRoleplayStore.getState();
		useRoleplayStore.setState({
			sessions: {
				...roleplayStore.sessions,
				[novelId]: (payload.roleplay?.sessions ?? []).map((session) => ({
					...session,
					novelId,
				})),
			},
			activeSessionId: {
				...roleplayStore.activeSessionId,
				[novelId]: payload.roleplay?.activeSessionId ?? null,
			},
		});

		await invoke("sync_inbox_clear");
		const summary: SyncSummary = {
			characterCount: characters.length,
			relationshipCount: payload.relationships.length,
			projectCount: Object.keys(payload.audiobookProjects ?? {}).length,
			sessionCount: payload.roleplay?.sessions?.length ?? 0,
			audioCount,
			referenceCount: installed.length,
			totalBytes: manifest.assets.reduce((total, asset) => total + (asset.size ?? 0), 0),
		};
		logger.info(`[LocalSync] 已写入本地书籍 ${novelId}: ${JSON.stringify(summary)}`);
		return summary;
	} catch (error) {
		// 回滚到同步前的内存状态，避免用户看到「部分数据已是母本版本」的混合态
		useCharacterStore.setState({
			novelCharacters: characterSnapshot.novelCharacters,
			characterRelationships: characterSnapshot.characterRelationships,
			nodePositions: characterSnapshot.nodePositions,
			ignoredCharacterNames: characterSnapshot.ignoredCharacterNames,
			worldbuilding: characterSnapshot.worldbuilding,
			novelEvents: characterSnapshot.novelEvents,
		}, false);
		useAudiobookStore.setState({ projects: audiobookSnapshot.projects }, false);
		useRoleplayStore.setState({
			sessions: roleplaySnapshot.sessions,
			activeSessionId: roleplaySnapshot.activeSessionId,
		}, false);
		logger.errorGeneric("[LocalSync]", "同步数据写入失败，已回滚内存状态:", error);
		throw new Error(
			`同步数据写入失败，已回滚到同步前状态：${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}
