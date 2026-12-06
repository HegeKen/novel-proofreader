import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getBuildTarget, getBuildTargetLabel } from "../runtime";

/**
 * getBuildTarget 的判定优先级：
 *   1. __PROOFREADER_WEB__ 为 true → web（编译期常量，web 构建恒定成立）
 *   2. 不在真实 Tauri 运行时 → web（普通浏览器跑 dev 的场景，本次回归的根因）
 *   3. 真实 Tauri 运行时 → 按 userAgent 判宿主 OS
 *
 * 注意：vitest 未注入 vite.config 里的 define 常量，故 __PROOFREADER_WEB__ 默认 undefined。
 * runtime.ts 已用 typeof 防护回退为 false，所以这里通过操控 window/navigator 覆盖 2、3 分支；
 * 第 1 分支用 vi.resetModules + 动态导入 + vi.stubGlobal 模拟。
 */

describe("getBuildTarget", () => {
	const originalUA = navigator.userAgent;
	const win = window as unknown as {
		__TAURI_INTERNALS__?: unknown;
		__TAURI__?: unknown;
	};

	function setUA(ua: string) {
		vi.stubGlobal("navigator", { ...navigator, userAgent: ua });
	}

	beforeEach(() => {
		// 默认：无任何 Tauri 注入（模拟普通浏览器）
		delete win.__TAURI_INTERNALS__;
		delete win.__TAURI__;
	});

	afterEach(() => {
		delete win.__TAURI_INTERNALS__;
		delete win.__TAURI__;
		vi.unstubAllGlobals();
		vi.resetModules();
		// 还原 navigator，避免污染同 worker 的其它测试文件
		vi.stubGlobal("navigator", { ...navigator, userAgent: originalUA });
	});

	it("普通浏览器（无 Tauri 注入）即使在 macOS 上也判为 web", () => {
		setUA("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36");
		expect(getBuildTarget()).toBe("web");
	});

	it("Web 构建注入的空壳 __TAURI_INTERNALS__={} 不被当成真实桌面端", () => {
		win.__TAURI_INTERNALS__ = {};
		setUA("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
		expect(getBuildTarget()).toBe("web");
	});

	it("真实 Tauri 运行时（带 invoke）在 macOS 上判为 macos", () => {
		win.__TAURI_INTERNALS__ = { invoke: () => {} };
		setUA("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15");
		expect(getBuildTarget()).toBe("macos");
	});

	it("真实 Tauri 运行时在 Windows 上判为 windows", () => {
		win.__TAURI_INTERNALS__ = { invoke: () => {} };
		setUA("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
		expect(getBuildTarget()).toBe("windows");
	});

	it("真实 Tauri 运行时在 Linux 上判为 linux", () => {
		win.__TAURI_INTERNALS__ = { invoke: () => {} };
		setUA("Mozilla/5.0 (X11; Linux x86_64)");
		expect(getBuildTarget()).toBe("linux");
	});

	it("Android 的 UA 含 Linux，仍优先判为 android", () => {
		win.__TAURI_INTERNALS__ = { invoke: () => {} };
		setUA("Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36");
		expect(getBuildTarget()).toBe("android");
	});

	it("旧版 Tauri 的 __TAURI__ 标记也判为桌面端", () => {
		win.__TAURI__ = {};
		setUA("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
		expect(getBuildTarget()).toBe("macos");
	});

	it("__PROOFREADER_WEB__ 为 true 时恒定判为 web（即使在 Tauri 运行时 + macOS UA 下）", async () => {
		// WEB_BUILD 在模块加载时捕获，需先 stub 再重置模块并动态导入
		vi.stubGlobal("__PROOFREADER_WEB__", true);
		vi.resetModules();
		win.__TAURI_INTERNALS__ = { invoke: () => {} };
		setUA("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
		const mod = await import("../runtime");
		expect(mod.getBuildTarget()).toBe("web");
	});

	it("getBuildTargetLabel 为不同目标返回对应文案", () => {
		expect(getBuildTargetLabel("web")).toEqual({ app: "网页版", edition: "网页版" });
		expect(getBuildTargetLabel("macos")).toEqual({ app: "macOS App", edition: "macOS 版" });
		expect(getBuildTargetLabel("windows")).toEqual({ app: "Windows App", edition: "Windows 版" });
		expect(getBuildTargetLabel("linux")).toEqual({ app: "Linux App", edition: "Linux 版" });
		expect(getBuildTargetLabel("android")).toEqual({ app: "Android App", edition: "Android 版" });
		expect(getBuildTargetLabel("unknown")).toEqual({ app: "桌面 App", edition: "桌面版" });
	});
});
