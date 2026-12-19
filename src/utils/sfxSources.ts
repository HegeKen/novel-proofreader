// ============================================================
// 音效素材来源 —— 统一各来源的能力差异与检索入口
// sounddino：本地目录库（离线可查）；Freesound：官方 API（用户自备 Key）；
// 淘声网 / 爱给网：站内有反爬与播放鉴权，仅支持用浏览器打开搜索页；
// 本地导入：把任意音频复制进数据目录，用 sfx-local:// 伪协议引用
// ============================================================
import { invoke } from "@tauri-apps/api/core";
import { MIN_SFX_DURATION } from "./sfxLibrary";
import type { SfxSound } from "./sfxLibrary";
import { openExternalLink } from "./openExternalLink";

/** 音效来源 id */
export type SfxSourceId = "sounddino" | "freesound" | "tosound" | "aigei" | "local";

/** 来源能力：本地目录库 / 官方 API / 外链搜索 / 本地文件 */
export type SfxSourceKind = "library" | "api" | "external" | "local";

export interface SfxSourceMeta {
	id: SfxSourceId;
	label: string;
	kind: SfxSourceKind;
	/** 来源说明 */
	description: string;
	/** 授权说明 */
	license: string;
	/** 站点首页 */
	home: string;
}

/** 素材库来源清单（顺序即标签页顺序） */
export const SFX_SOURCES: SfxSourceMeta[] = [
	{
		id: "sounddino",
		label: "sounddino",
		kind: "library",
		description: "一次性抓取全站分类到本地，可离线按分类浏览与检索，AI 自动匹配也使用这里的音效",
		license: "站点免费音效，可直接用于创作",
		home: "https://sounddino.com/zh/effects/",
	},
	{
		id: "freesound",
		label: "Freesound",
		kind: "api",
		description: "全球最大的社区音效库，填入免费申请的 API Key 即可站内检索与试听高清预览",
		license: "以 CC0 / CC-BY 为主，署名要求见每条音效的许可标签",
		home: "https://freesound.org/",
	},
	{
		id: "tosound",
		label: "淘声网",
		kind: "external",
		description: "聚合耳聆网、Freesound 等平台的百万级声音资源，站内播放有鉴权，请到浏览器中搜索下载后再导入",
		license: "CC0 / CC-BY / Royalty-Free，按条目查看授权",
		home: "https://www.tosound.com/",
	},
	{
		id: "aigei",
		label: "爱给网",
		kind: "external",
		description: "国内老牌素材站，音效数量大但下载多需站点账号或铜币，浏览器中下载后可导入本地",
		license: "站点自有授权，商用前请查看条目页说明",
		home: "https://www.aigei.com/",
	},
	{
		id: "local",
		label: "本地导入",
		kind: "local",
		description: "把本机或从其他站点下载的音频导入音效库，之后可像内置音效一样试听、添加与随工程导出",
		license: "由导入者自行确认版权",
		home: "",
	},
];

/** 本地音效的伪协议前缀，与 Rust 侧保持一致 */
export const LOCAL_SFX_SCHEME = "sfx-local://";

/** Freesound API Key 申请地址 */
export const FREESOUND_KEY_URL = "https://freesound.org/apiv2/apply/";

/** 是否运行在桌面 / 移动端 Tauri 环境 */
export function isTauriRuntime(): boolean {
	return (
		typeof window !== "undefined" &&
		"__TAURI_INTERNALS__" in window &&
		typeof (window as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__
			?.invoke === "function"
	);
}

/** 生成外部站点的搜索页地址（仅 external 来源有效） */
export function buildSourceSearchUrl(source: SfxSourceId, query: string): string {
	const keyword = encodeURIComponent(query.trim());
	if (!keyword) return "";
	if (source === "aigei") return `https://www.aigei.com/s?q=${keyword}&type=sound`;
	if (source === "tosound") return `https://www.tosound.com/search/${keyword}`;
	return "";
}

/**
 * 打开外部链接：桌面端调起系统默认浏览器，
 * Web 端或无法调起时退化为新标签页。
 */
export async function openExternalUrl(url: string): Promise<void> {
	if (!url) return;
	if (isTauriRuntime()) {
		try {
			await invoke("sfx_open_source_page", { url });
			return;
		} catch {
			// 移动端没有 open / xdg-open，改走统一外链命令（系统浏览器）
		}
	}
	await openExternalLink(url);
}

/** Freesound 站内检索（结果直接指向官方 CDN 的高清预览） */
export async function searchFreesound(
	apiKey: string,
	query: string,
	page = 1,
): Promise<SfxSound[]> {
	const items = await invoke<SfxSound[]>("sfx_remote_search", {
		source: "freesound",
		query,
		token: apiKey,
		page,
	});
	return items.filter((sound) => sound.duration >= MIN_SFX_DURATION);
}

/** 本地导入音效的索引条目 */
export interface LocalSfxItem {
	id: string;
	name: string;
	file: string;
	/** 文件体积（字节） */
	size: number;
}

/** 本地条目转成统一音效结构 */
export function localSfxToSound(item: LocalSfxItem): SfxSound {
	return {
		id: `local:${item.id}`,
		name: item.name,
		url: `${LOCAL_SFX_SCHEME}${item.file}`,
		duration: 0,
		bitrate: 0,
		downloads: 0,
		source: "local",
	};
}

/** 列出已导入的本地音效 */
export async function listLocalSfx(): Promise<LocalSfxItem[]> {
	return invoke<LocalSfxItem[]>("sfx_local_list");
}

/** 导入本地音频文件（路径来自系统文件选择框） */
export async function importLocalSfxFiles(paths: string[]): Promise<LocalSfxItem[]> {
	return invoke<LocalSfxItem[]>("sfx_local_import", { paths });
}

/** 弹出系统文件选择框并导入选中的音频（仅桌面端可用） */
export async function pickLocalSfxFiles(): Promise<LocalSfxItem[]> {
	const { open } = await import("@tauri-apps/plugin-dialog");
	const picked = await open({
		multiple: true,
		filters: [
			{
				name: "音频文件",
				extensions: ["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus", "webm"],
			},
		],
	});
	if (!picked) return [];
	const paths = Array.isArray(picked) ? picked : [picked];
	if (paths.length === 0) return [];
	return importLocalSfxFiles(paths);
}

/** 删除已导入的本地音效 */
export async function removeLocalSfx(file: string): Promise<void> {
	await invoke("sfx_local_remove", { file });
}

/** 文件体积格式化 */
export function formatFileSize(size: number): string {
	if (size <= 0) return "";
	if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
	return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
