// ============================================================
// Web 模式访问令牌：从 URL / localStorage 读取并附加到请求
// 与后端 PROOFREADER_AUTH_TOKEN 对应；未配置令牌时所有函数均为空操作
// ============================================================

const TOKEN_STORAGE_KEY = "proofreader-auth-token";

/**
 * 读取访问令牌：优先使用 URL 上的 `?token=`，并持久化以便下次直接访问；
 * 没有 URL 参数时回退到 localStorage
 */
export function getAuthToken(): string {
	if (typeof window === "undefined") return "";
	try {
		const fromUrl = new URL(window.location.href).searchParams.get("token");
		if (fromUrl) {
			localStorage.setItem(TOKEN_STORAGE_KEY, fromUrl);
			return fromUrl;
		}
		return localStorage.getItem(TOKEN_STORAGE_KEY) ?? "";
	} catch {
		return "";
	}
}

/** 请求头：配置了令牌时附加 X-Auth-Token */
export function authHeaders(): Record<string, string> {
	const token = getAuthToken();
	return token ? { "x-auth-token": token } : {};
}

/** SSE 的 EventSource 无法自定义请求头，只能通过查询参数携带令牌 */
export function withAuthQuery(path: string): string {
	const token = getAuthToken();
	if (!token) return path;
	return `${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
}
