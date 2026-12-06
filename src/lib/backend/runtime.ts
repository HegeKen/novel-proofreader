// ============================================================
// Web 版运行时标记：让现有 isTauri 能力检测走后端适配层
// 该模块必须在其它模块之前求值（main.tsx 首行 import）
// ============================================================

/**
 * 读取编译期常量 __PROOFREADER_WEB__。
 * 用 typeof 防护：Vite 构建时会把它替换成 true/false 字面量；
 * 但在未注入该常量的环境（vitest、SSR）下直接引用会抛 ReferenceError，这里回退为 false。
 */
function readWebBuildFlag(): boolean {
	return typeof __PROOFREADER_WEB__ !== "undefined" && __PROOFREADER_WEB__ === true;
}

const WEB_BUILD = readWebBuildFlag();

if (WEB_BUILD && typeof window !== "undefined") {
	const target = window as unknown as { __TAURI_INTERNALS__?: unknown };
	if (!target.__TAURI_INTERNALS__) {
		target.__TAURI_INTERNALS__ = {};
	}
}

/** 构建/运行目标平台：Web 用编译期常量判断，桌面端按宿主 OS 归类 */
export type BuildTarget = "web" | "macos" | "windows" | "linux" | "android" | "unknown";

/**
 * 是否运行在真实的 Tauri 桌面运行时中。
 * 区别于两种"假阳性"：
 *  - Web 构建：runtime.ts 会注入空壳 `__TAURI_INTERNALS__ = {}`（无 invoke 等方法），
 *    但 getBuildTarget 在调用本函数前已按 `__PROOFREADER_WEB__` 短路，这里只需拒绝空壳；
 *  - 普通浏览器跑 dev（非 web 构建）：根本没有注入，`__TAURI_INTERNALS__` 为 undefined。
 */
function isRealTauriRuntime(): boolean {
	if (typeof window === "undefined") return false;
	const w = window as unknown as {
		__TAURI_INTERNALS__?: { invoke?: unknown } | null;
		__TAURI__?: unknown;
	};
	const internals = w.__TAURI_INTERNALS__;
	// Tauri 2.x 真实运行时带有 invoke 等方法；空壳 {} 没有任何键
	if (internals && typeof internals === "object" && "invoke" in internals) return true;
	// 兼容旧版 Tauri 的全局标记
	return typeof w.__TAURI__ !== "undefined";
}

export function getBuildTarget(): BuildTarget {
	// 1. Web 构建：恒定为 web（编译期常量最可靠）
	if (WEB_BUILD) return "web";
	// 2. 非 web 构建但不在真实 Tauri 运行时中（如普通浏览器里跑 dev）：按 web 处理，
	//    不能仅凭 userAgent 里的 "Mac"/"Windows" 就当成桌面端
	if (typeof navigator === "undefined" || !isRealTauriRuntime()) return "web";
	// 3. 真实桌面端：按宿主 OS 归类
	const ua = (navigator.userAgent || "").toLowerCase();
	// 注意：Android 的 UA 也包含 "Linux"，必须先判定
	if (ua.includes("android")) return "android";
	if (ua.includes("mac")) return "macos";
	if (ua.includes("win")) return "windows";
	if (ua.includes("linux")) return "linux";
	return "unknown";
}

/** 首页按钮文案：app 用于 CTA（如「立即体验 macOS App」），edition 用于入口（如「使用 macOS 版」） */
export function getBuildTargetLabel(target: BuildTarget = getBuildTarget()): { app: string; edition: string } {
	switch (target) {
		case "web":
			return { app: "网页版", edition: "网页版" };
		case "macos":
			return { app: "macOS App", edition: "macOS 版" };
		case "windows":
			return { app: "Windows App", edition: "Windows 版" };
		case "linux":
			return { app: "Linux App", edition: "Linux 版" };
		case "android":
			return { app: "Android App", edition: "Android 版" };
		default:
			return { app: "桌面 App", edition: "桌面版" };
	}
}
