import { logger } from './logger';

export interface GitHubRelease {
	name: string;
	tag_name: string;
	body: string;
	html_url: string;
	assets: Array<{
		name: string;
		browser_download_url: string;
		size: number;
	}>;
	published_at: string;
}

export interface MirrorSource {
	name: string;
	url: string;
	description: string;
}

// 镜像源可用性会随时间变化，维护前请先用浏览器 fetch（HEAD）实测：
// 需同时满足「HTTP 200/206」与「返回 access-control-allow-origin」才能在前端 fetch 下载。
// 实测已失效（移除）：ghproxy.net、ghproxy.com、gh.api.99988866.xyz、mirror.ghproxy.com
export const GITHUB_MIRRORS: MirrorSource[] = [
	{ name: "官方源", url: "", description: "GitHub 官方下载（国内可能较慢）" },
	{ name: "镜像 1", url: "https://gh-proxy.com", description: "gh-proxy.com 镜像加速" },
	{ name: "镜像 2", url: "https://gh-proxy.org", description: "gh-proxy.org 镜像加速" },
];

/** CORS 代理源（用于 GitHub API 请求，这些代理会正确设置 CORS 头） */
export const CORS_PROXIES: MirrorSource[] = [
	{ name: "直连", url: "", description: "直接请求 GitHub API（推荐）" },
	{ name: "代理 1", url: "https://api.allorigins.win/raw?url=", description: "allorigins.win CORS 代理（⚠️ 第三方代理，可能看到你的请求内容）" },
	{ name: "代理 2", url: "https://corsproxy.io/?", description: "corsproxy.io CORS 代理（⚠️ 第三方代理，可能看到你的请求内容）" },
];

/**
 * 拼接镜像下载 URL。
 * 按 gh-proxy 官方文档（https://gh-proxy.com/docs/github-accelerator）：
 *   在代理域名后直接拼接「完整的 GitHub 原始 URL」，即 `${base}/${originalUrl}`，
 *   例如：https://gh-proxy.com/https://github.com/owner/repo/releases/download/tag/file
 * 历史实现误用 url.pathname（丢了 https://github.com 前缀），导致镜像返回 404。
 */
function buildMirrorUrl(originalUrl: string, mirrorBase: string): string {
	if (!mirrorBase) return originalUrl;
	const base = mirrorBase.replace(/\/+$/, "");
	return `${base}/${originalUrl}`;
}

function getMirrorUrls(originalUrl: string): string[] {
	const urls: string[] = [originalUrl];
	for (const mirror of GITHUB_MIRRORS) {
		if (!mirror.url) continue;
		urls.push(buildMirrorUrl(originalUrl, mirror.url));
	}
	return urls;
}

/** 为 GitHub 下载链接生成镜像 URL（完整 URL 前缀方式，与官方文档一致） */
export function getMirrorUrl(originalUrl: string, mirror: MirrorSource): string {
	return buildMirrorUrl(originalUrl, mirror.url);
}

/** 为任意完整 URL 生成 CORS 代理 URL */
function getCorsProxyUrl(originalUrl: string, proxy: MirrorSource): string {
	if (!proxy.url) return originalUrl;
	return `${proxy.url}${encodeURIComponent(originalUrl)}`;
}

/**
 * 带 CORS 代理回退的 API 请求
 * 1. 尝试选中的代理源
 * 2. 如果失败，依次尝试其他 CORS 代理
 * 3. 全部失败则抛出错误
 */
async function fetchApiWithFallback(
	url: string,
	selectedProxy?: MirrorSource,
): Promise<Response> {
	const proxyList: MirrorSource[] = [];
	if (selectedProxy) {
		proxyList.push(selectedProxy);
	}
	// 添加其他代理作为回退（去重）
	for (const p of CORS_PROXIES) {
		if (!proxyList.some(existing => existing.name === p.name)) {
			proxyList.push(p);
		}
	}

	let lastError: Error | null = null;
	for (const proxy of proxyList) {
		try {
			const proxyUrl = getCorsProxyUrl(url, proxy);
			const response = await fetch(proxyUrl);
			if (!response.ok) {
				throw new Error(`HTTP ${response.status}`);
			}
			return response;
		} catch (error) {
			lastError = error as Error;
			logger.warn(`githubApi - API request failed via ${proxy.name}:`, error);
		}
	}

	throw lastError || new Error("All API request attempts failed");
}

const MAX_DOWNLOAD_SIZE = 500 * 1024 * 1024; // 500 MB

/** 触发浏览器原生下载：直接用 <a> 导航到目标 URL，不经过 fetch，因此不受 CORS 限制。
 *  跨域时 download 属性会被忽略，但 GitHub/镜像均返回 Content-Disposition，文件名仍正确。 */
function triggerNativeDownload(url: string, fileName: string): void {
	const a = document.createElement("a");
	a.href = url;
	a.download = fileName;
	a.rel = "noopener";
	a.target = "_blank";
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
}

/** 通过 fetch 把文件读成 blob 再下载（可显示进度/状态，但要求目标允许 CORS）。失败时抛错。 */
async function fetchDownload(mirrorUrl: string, fileName: string): Promise<void> {
	const response = await fetch(mirrorUrl);
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}`);
	}
	const contentLength = Number(response.headers.get("content-length"));
	if (contentLength > MAX_DOWNLOAD_SIZE) {
		throw new Error(`文件过大 (${(contentLength / 1024 / 1024).toFixed(0)}MB)，超过 500MB 限制`);
	}
	const blob = await response.blob();
	if (blob.size > MAX_DOWNLOAD_SIZE) {
		throw new Error(`文件过大 (${(blob.size / 1024 / 1024).toFixed(0)}MB)，超过 500MB 限制`);
	}
	const downloadUrl = URL.createObjectURL(blob);
	triggerNativeDownload(downloadUrl, fileName);
	URL.revokeObjectURL(downloadUrl);
}

/** 从单个镜像源下载：优先 fetch（带状态反馈），fetch 失败（CORS/网络）时回退浏览器原生下载。 */
export async function downloadFromMirror(mirrorUrl: string, fileName: string): Promise<void> {
	try {
		await fetchDownload(mirrorUrl, fileName);
	} catch (error) {
		logger.warn(`githubApi - fetch 下载失败，回退浏览器原生下载: ${mirrorUrl}`, error);
		// 原生下载一旦触发即交给浏览器处理，视为已发起，不再抛错
		triggerNativeDownload(mirrorUrl, fileName);
	}
}

/** 依次尝试官方源 + 各镜像源 fetch 下载，任一成功即返回；全部失败时用最后一个源兜底原生下载。 */
export async function tryDownloadWithMirrors(url: string, fileName: string): Promise<void> {
	const urls = getMirrorUrls(url);
	let lastError: Error | null = null;

	for (let i = 0; i < urls.length; i++) {
		try {
			await fetchDownload(urls[i], fileName);
			return;
		} catch (error) {
			lastError = error as Error;
			logger.warn(`githubApi - Download failed from ${urls[i]} (${i + 1}/${urls.length}):`, error);
		}
	}

	// 全部 fetch 失败：用最后一个源的 URL 触发一次浏览器原生下载，避开 CORS 限制。
	// 原生下载已交给浏览器处理，视为已发起，不再向上抛错（避免误导性的「下载失败」提示）。
	if (urls.length > 0) {
		triggerNativeDownload(urls[urls.length - 1], fileName);
		return;
	}
	throw lastError || new Error("All download attempts failed");
}

export async function fetchLatestReleaseWithAssets(
	repo: string = "HegeKen/novel-proofreader",
	proxy?: MirrorSource,
): Promise<GitHubRelease | null> {
	try {
		const url = `https://api.github.com/repos/${repo}/releases`;
		const response = await fetchApiWithFallback(url, proxy);
		const releases: GitHubRelease[] = await response.json();
		const releaseWithAssets = releases.find(r => r.assets && r.assets.length > 0);
		return releaseWithAssets || null;
	} catch (error) {
		logger.errorGeneric('githubApi - Error fetching releases:', error);
		return null;
	}
}

/** 通过 CORS 代理获取 Releases 列表 */
export async function fetchAllReleases(
	repo: string = "HegeKen/novel-proofreader",
	proxy?: MirrorSource,
): Promise<GitHubRelease[]> {
	try {
		const url = `https://api.github.com/repos/${repo}/releases`;
		const response = await fetchApiWithFallback(url, proxy);
		return await response.json();
	} catch (error) {
		logger.errorGeneric('githubApi - Error fetching releases:', error);
		return [];
	}
}

export function getAllAssetsByPlatform(assets: GitHubRelease["assets"], platform: "macos" | "windows" | "linux" | "android"): typeof assets {
	const platformPatterns: Record<string, string[]> = {
		macos: ["macos", "darwin", "mac", ".dmg", ".pkg"],
		windows: ["windows", "win", "msi", "exe", ".zip"],
		linux: ["linux", "deb", "rpm", "appimage", "snap", ".tar.gz"],
		android: ["android", "android", ".apk", ".aab"],
	};

	const matchingAssets = assets.filter(asset => {
		const lowerName = asset.name.toLowerCase();
		if (platform === "android") {
			return lowerName.includes("android") || lowerName.includes(".apk") || lowerName.includes(".aab");
		}
		return platformPatterns[platform].some(pattern => lowerName.includes(pattern));
	});

	const prioritizedPatterns: Record<string, string[]> = {
		macos: [".dmg", ".pkg", "-arm64", "-x64"],
		windows: [".exe", ".msi", "-x64", "-ia32"],
		linux: [".deb", ".rpm", "appimage", ".tar.gz"],
		android: [".apk", ".aab"],
	};

	matchingAssets.sort((a, b) => {
		const aName = a.name.toLowerCase();
		const bName = b.name.toLowerCase();
		for (const pattern of prioritizedPatterns[platform]) {
			const aMatch = aName.includes(pattern);
			const bMatch = bName.includes(pattern);
			if (aMatch && !bMatch) return -1;
			if (!aMatch && bMatch) return 1;
		}
		return 0;
	});

	return matchingAssets;
}

export function compareVersions(current: string, latest: string): -1 | 0 | 1 {
	const normalize = (v: string) => {
		return v.replace(/^v/, "").split(".").map(n => parseInt(n, 10) || 0);
	};

	const currentParts = normalize(current);
	const latestParts = normalize(latest);

	for (let i = 0; i < Math.max(currentParts.length, latestParts.length); i++) {
		const a = currentParts[i] || 0;
		const b = latestParts[i] || 0;
		if (a < b) return -1;
		if (a > b) return 1;
	}

	return 0;
}
