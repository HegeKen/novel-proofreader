// ============================================================
// sounddino 音效库：按需抓取到本地、分类目录懒加载、远程音频拉取与解码
// 目录文件不再随仓库分发，由用户点击「获取音效库」后抓取并保存到本地数据目录
// ============================================================
import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { logger } from "./logger";

/** 音效最短可用时长（秒）：不足 1 秒的音频在试听/循环时会频繁重复，统一过滤并拒绝加入音轨 */
export const MIN_SFX_DURATION = 1;

/** 音效分类元信息 */
export interface SfxCategoryMeta {
	id: string;
	name: string;
	file: string;
	count: number;
}

/** sounddino 音效分类的中文说明，帮助模型选择 category 与检索词 */
export const SFX_CATEGORY_GUIDES: Record<string, string> = {
	effects: "综合效果音、转场与氛围",
	human: "脚步、心跳、呼吸、哭喊、人群等人声与人体动作",
	"musical-instruments": "乐器与氛围音乐",
	stuff: "门窗、钟表、纸张、日常物品",
	firearms: "枪声、上膛、爆炸",
	transport: "火车、轮船、飞机等载具",
	construction: "施工、敲击、机械",
	"wild-birds": "鸟鸣",
	nature: "雨、雷、风、雪、海、河流、瀑布、森林等自然声",
	"wild-animals": "兽吼、虫鸣等野生动物",
	viral: "网络热门与梗音效",
	sports: "球类、场馆、赛事",
	scary: "恐怖、悬疑、惊悚氛围",
	indoors: "室内环境与家电杂音",
	electronics: "电器、设备、提示音",
	cars: "引擎、车门、行驶",
	"domestic-animals": "猫狗、家禽、牲畜",
	interior: "房间氛围与起居声",
	edible: "咀嚼、倒水、烹饪",
	smartphones: "铃声、震动、消息提醒",
	games: "游戏界面与技能音",
	"natural-phenomena": "天气与地质等自然现象",
	"cold-weapon": "刀剑、弓箭、兵器碰撞",
	buttons: "点击、开关、界面音",
};

/** 单条音效 */
export interface SfxSound {
	id: string;
	name: string;
	/** 音频地址：在线为 https，本地导入为 sfx-local://<file> */
	url: string;
	/** 时长（秒） */
	duration: number;
	/** 比特率 kb/s */
	bitrate: number;
	/** 下载量，用于排序参考 */
	downloads: number;
	/** 音效来源（sounddino 的旧数据没有该字段，视为 sounddino） */
	source?: "sounddino" | "freesound" | "local";
	/** 许可协议缩写（CC0 / CC-BY 等），第三方来源才有 */
	license?: string;
	/** 作者 / 上传者署名 */
	author?: string;
	/** 原站详情页地址，便于核对授权与出处 */
	pageUrl?: string;
	/** 是否已下载到本地缓存 */
	downloaded?: boolean;
	/** 已下载音效的本地存储地址 */
	storagePath?: string;
}

/** 已下载音效的缓存条目 */
export interface SfxCacheEntry {
	url: string;
	file: string;
	/** 本地存储地址（绝对路径） */
	path: string;
	size: number;
	downloadedAt: number;
}

/** 已下载音效缓存索引：URL → 缓存条目 */
const downloadInfo = new Map<string, SfxCacheEntry>();
let downloadIndexPromise: Promise<void> | null = null;
let downloadVersion = 0;
const downloadListeners = new Set<() => void>();

async function ensureDownloadIndex(force = false): Promise<void> {
	if (force) downloadIndexPromise = null;
	if (!downloadIndexPromise) {
		downloadIndexPromise = invoke<SfxCacheEntry[]>("sfx_cache_list")
			.then((entries) => {
				downloadInfo.clear();
				entries.forEach((entry) => downloadInfo.set(entry.url, entry));
			})
			.catch((error) => {
				logger.warn("[SFX]", "读取已下载音效索引失败:", error);
				downloadIndexPromise = null;
			});
	}
	await downloadIndexPromise;
}

function applyDownloadInfo(sound: SfxSound): void {
	const entry = downloadInfo.get(sound.url);
	sound.downloaded = Boolean(entry);
	sound.storagePath = entry?.path;
}

/** 读取音效的已下载标记与本地存储地址 */
export function resolveSfxDownload(sound: SfxSound): {
	downloaded: boolean;
	storagePath?: string;
} {
	if (sound.source === "local") {
		return { downloaded: true, storagePath: sound.url };
	}
	const entry = downloadInfo.get(sound.url);
	if (entry) return { downloaded: true, storagePath: entry.path };
	return { downloaded: Boolean(sound.downloaded), storagePath: sound.storagePath };
}

/** 订阅已下载标记变化，返回取消订阅函数 */
export function subscribeSfxDownloads(listener: () => void): () => void {
	downloadListeners.add(listener);
	return () => downloadListeners.delete(listener);
}

/** 已下载标记版本号（组件订阅后，音效下载完成会自动刷新） */
export function useSfxDownloadVersion(): number {
	return useSyncExternalStore(
		(listener) => subscribeSfxDownloads(listener),
		() => downloadVersion,
		() => downloadVersion,
	);
}

async function refreshDownloadInfo(url: string): Promise<void> {
	await ensureDownloadIndex(true);
	for (const sounds of loadedCategorySounds) {
		for (const sound of sounds) {
			if (sound.url === url) applyDownloadInfo(sound);
		}
	}
	downloadVersion += 1;
	downloadListeners.forEach((listener) => listener());
}

/** 本地音效库状态 */
export interface SfxLibraryStatus {
	installed: boolean;
	/** 已获取的分类数 */
	categories: number;
	/** 音效总条数 */
	total: number;
	/** 索引更新时间（秒级时间戳） */
	updatedAt: number | null;
}

/** 音效库抓取阶段 */
export type SfxLibraryPhase =
	| "start"
	| "category-start"
	| "page"
	| "category"
	| "skip"
	| "error"
	| "done";

/** 音效库抓取进度 */
export interface SfxLibraryProgress {
	phase: SfxLibraryPhase;
	/** 当前分类序号（从 1 开始） */
	index: number;
	/** 分类总数 */
	total: number;
	/** 分类名称 */
	name: string;
	/** 当前分页页码（phase 为 page 时有效） */
	page?: number;
	/** 当前分类已获取条数 */
	count?: number;
	/** 全库已获取总条数 */
	totalItems?: number;
	/** 错误信息（phase 为 error 时有效） */
	message?: string;
	/** 失败的分类（phase 为 done 时有效） */
	failures?: string[];
}

/** 音效库抓取进度事件名（桌面走 Tauri 事件、Web 走 SSE） */
export const SFX_LIBRARY_PROGRESS_EVENT = "sfx-library-progress";

/** 音效库缺失时的统一提示 */
export const SFX_LIBRARY_MISSING_MESSAGE = "音效库尚未获取，请先获取音效库";

/** 单条音效的紧凑数组格式（Rust 侧写入） */
type SfxItemTuple = [string, string, string, number, number, number];

/** 读取本地音效库中的 JSON 文件 */
async function readLibraryFile<T>(file: string): Promise<T> {
	const text = await invoke<string>("sfx_library_read", { file });
	return JSON.parse(text) as T;
}

let indexPromise: Promise<SfxCategoryMeta[]> | null = null;

/** 加载分类索引 */
export function loadSfxIndex(): Promise<SfxCategoryMeta[]> {
	if (!indexPromise) {
		indexPromise = readLibraryFile<SfxCategoryMeta[]>("index.json").catch((error) => {
			indexPromise = null;
			throw error;
		});
	}
	return indexPromise;
}

const categoryCache = new Map<string, Promise<SfxSound[]>>();
/** 已解析的分类音效对象引用，下载后同步其已下载标记 */
const loadedCategorySounds: SfxSound[][] = [];

/** 加载指定分类的全部音效（首次加载后缓存） */
export function loadSfxCategory(file: string): Promise<SfxSound[]> {
	const cached = categoryCache.get(file);
	if (cached) return cached;
	const promise = readLibraryFile<{ items: SfxItemTuple[] }>(file)
		.then(async (data) => {
			await ensureDownloadIndex();
			const sounds = data.items
				.map(([id, name, url, duration, bitrate, downloads]) => ({
					id,
					name,
					url,
					duration,
					bitrate,
					downloads,
				}))
				.filter((sound) => sound.duration >= MIN_SFX_DURATION);
			sounds.forEach(applyDownloadInfo);
			loadedCategorySounds.push(sounds);
			return sounds;
		})
		.catch((error) => {
			categoryCache.delete(file);
			throw error;
		});
	categoryCache.set(file, promise);
	return promise;
}

/** 清空内存中的音效目录缓存（抓取或清除音效库后调用） */
export function resetSfxLibraryCache(): void {
	indexPromise = null;
	categoryCache.clear();
	loadedCategorySounds.length = 0;
	downloadInfo.clear();
	downloadIndexPromise = null;
}

/** 查询本地音效库状态 */
export async function getSfxLibraryStatus(): Promise<SfxLibraryStatus> {
	return invoke<SfxLibraryStatus>("sfx_library_status");
}

/** 抓取并保存本地音效库（force 为 true 时重新抓取已有分类） */
export async function syncSfxLibrary(force = false): Promise<SfxLibraryStatus> {
	resetSfxLibraryCache();
	try {
		return await invoke<SfxLibraryStatus>("sfx_library_sync", { force });
	} finally {
		resetSfxLibraryCache();
	}
}

/** 清除本地音效库 */
export async function clearSfxLibrary(): Promise<void> {
	try {
		await invoke("sfx_library_clear");
	} finally {
		resetSfxLibraryCache();
	}
}

/** 判断错误是否为音效库尚未获取 */
export function isSfxLibraryMissing(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error ?? "");
	return message.includes("音效库尚未获取");
}

/** 单条音效的匹配打分：主关键词必须命中，其余关键词命中加分 */
function scoreSound(sound: SfxSound, keywords: string[], minDuration: number): number {
	if (sound.duration < minDuration) return 0;
	const primary = keywords[0];
	if (!sound.name.includes(primary)) return 0;
	let score = sound.name === primary ? 100 : sound.name.startsWith(primary) ? 60 : 30;
	for (const keyword of keywords.slice(1)) {
		if (sound.name.includes(keyword)) score += 10;
	}
	// 名称越简洁越贴合，避免「雨声」命中几十字的混合音效
	score -= Math.min(20, Math.max(0, sound.name.length - primary.length) / 2);
	// 铺底环境音偏好较长素材
	score += Math.min(15, sound.duration / 4);
	return score;
}

export interface SfxSearchOptions {
	/** 优先检索的 sounddino 分类 id（非法或未命中时自动全库回退） */
	categoryId?: string;
	/** 最短时长（秒），短于该值的音效不参与匹配 */
	minDuration?: number;
}

/**
 * 按中文名称检索 sounddino 音效。
 * 大模型只输出「分类 + 检索词」，具体音效由这里从全量目录中匹配。
 */
export async function searchSfx(
	query: string,
	options: SfxSearchOptions = {},
): Promise<SfxSound | null> {
	const keywords = query
		.split(/[\s,，、/|]+/)
		.map((keyword) => keyword.trim())
		.filter(Boolean);
	if (keywords.length === 0) return null;

	const index = await loadSfxIndex();
	if (index.length === 0) return null;
	const primary = options.categoryId && index.some((item) => item.id === options.categoryId)
		? options.categoryId
		: undefined;
	const ordered = primary
		? [primary, ...index.filter((item) => item.id !== primary).map((item) => item.id)]
		: index.map((item) => item.id);
	const minDuration = Math.max(MIN_SFX_DURATION, options.minDuration ?? 0);

	let best: { sound: SfxSound; score: number } | null = null;
	for (const categoryId of ordered) {
		const meta = index.find((item) => item.id === categoryId);
		if (!meta) continue;
		const items = await loadSfxCategory(meta.file);
		for (const sound of items) {
			const score = scoreSound(sound, keywords, minDuration);
			if (score <= 0) continue;
			if (!best || score > best.score) best = { sound, score };
		}
		// 指定分类已拿到精确命中时不再全库扫描
		if (primary && best && best.score >= 100) break;
	}
	return best?.sound ?? null;
}

/**
 * 按关键词检索多条 sounddino 音效候选（用于手动替换环境音）。
 * 结果按匹配度与下载量排序，便于在弹窗中挑选。
 */
export async function searchSfxList(query: string, limit = 40): Promise<SfxSound[]> {
	const keywords = query
		.split(/[\s,，、/|]+/)
		.map((keyword) => keyword.trim())
		.filter(Boolean);
	if (keywords.length === 0) return [];

	const index = await loadSfxIndex();
	const scored: Array<{ sound: SfxSound; score: number }> = [];
	for (const meta of index) {
		try {
			const items = await loadSfxCategory(meta.file);
			for (const sound of items) {
				const score = scoreSound(sound, keywords, 0);
				if (score > 0) scored.push({ sound, score });
			}
		} catch (error) {
			// 单个分类加载失败不影响其余分类的检索结果
			logger.warn("[SFX]", `音效分类「${meta.name}」加载失败:`, error);
		}
	}
	return scored
		.sort((a, b) => b.score - a.score || b.sound.downloads - a.sound.downloads)
		.slice(0, limit)
		.map((item) => item.sound);
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return bytes.buffer;
}

/** 通过 Rust 侧代理拉取远程音频（绕过 WebView CORS） */
async function fetchSfxArrayBuffer(url: string): Promise<ArrayBuffer> {
	const base64 = await invoke<string>("audiobook_fetch_sfx", { url });
	// 远程音效首次拉取后会写入本地缓存，同步已下载标记与存储地址
	if (url.startsWith("http")) {
		await refreshDownloadInfo(url).catch(() => undefined);
	}
	return base64ToArrayBuffer(base64);
}

const bufferCache = new Map<string, Promise<AudioBuffer>>();
let decodeContext: OfflineAudioContext | null = null;

function getDecodeContext(sampleRate: number): OfflineAudioContext {
	if (!decodeContext || decodeContext.sampleRate !== sampleRate) {
		decodeContext = new OfflineAudioContext(1, 1, sampleRate);
	}
	return decodeContext;
}

/** 拉取并解码远程音效（同一地址只解码一次） */
function decodeRemoteSfx(url: string, sampleRate: number): Promise<AudioBuffer> {
	const cacheKey = `${sampleRate}:${url}`;
	const cached = bufferCache.get(cacheKey);
	if (cached) return cached;
	const promise = fetchSfxArrayBuffer(url)
		.then((buffer) => getDecodeContext(sampleRate).decodeAudioData(buffer.slice(0)))
		.catch((error) => {
			bufferCache.delete(cacheKey);
			throw error;
		});
	bufferCache.set(cacheKey, promise);
	return promise;
}

/**
 * 加载远程音效并裁剪 / 循环为指定时长的单声道采样。
 * 循环点做短交叉淡化，避免整章循环播放时出现爆音。
 */
export async function loadRemoteSfxSamples(
	url: string,
	sampleRate: number,
	targetSeconds = 12,
	loop = true,
): Promise<Float32Array> {
	const buffer = await decodeRemoteSfx(url, sampleRate);
	if (buffer.duration < MIN_SFX_DURATION) {
		throw new Error(`音频不足 ${MIN_SFX_DURATION} 秒，已忽略`);
	}
	const channels = buffer.numberOfChannels;
	const source = buffer.getChannelData(0);
	const second = channels > 1 ? buffer.getChannelData(1) : null;
	const target = Math.max(1, Math.round(sampleRate * targetSeconds));
	const length = Math.min(source.length, target);
	if (length <= 0) throw new Error("音效内容为空");

	const mono = new Float32Array(length);
	for (let i = 0; i < length; i += 1) {
		mono[i] = second ? (source[i] + second[i]) * 0.5 : source[i];
	}
	// 试听等不循环场景只播放一遍，不重复填充
	if (!loop) return mono;

	// 循环点交叉淡化：尾段与首段混合
	const fade = Math.min(Math.floor(sampleRate * 0.02), Math.floor(length / 4));
	for (let i = 0; i < fade; i += 1) {
		const ratio = i / fade;
		mono[length - fade + i] = mono[length - fade + i] * (1 - ratio) + mono[i] * ratio;
	}

	const output = new Float32Array(target);
	for (let i = 0; i < target; i += 1) output[i] = mono[i % length];
	return output;
}

/** 清空远程音频缓存（音效地址失效时可调用） */
export function clearSfxAudioCache(): void {
	bufferCache.clear();
}

/** 读取音效真实时长（秒），本地导入的音效同样适用 */
export async function getRemoteSfxDuration(url: string): Promise<number> {
	const buffer = await decodeRemoteSfx(url, 44100);
	return buffer.duration;
}
