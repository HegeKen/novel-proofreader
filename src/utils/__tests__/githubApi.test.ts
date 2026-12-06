import { describe, it, expect, vi, afterEach } from "vitest";
import { getMirrorUrl, GITHUB_MIRRORS, downloadFromMirror } from "../githubApi";
import type { MirrorSource } from "../githubApi";

// 一个真实的 GitHub release 资产 URL，用于断言拼接结果
const ASSET_URL =
	"https://github.com/HegeKen/novel-proofreader/releases/download/v0.21.0/Proof.Reader_0.21.0_aarch64.dmg";

describe("getMirrorUrl 镜像 URL 拼接", () => {
	it("官方源（空 url）返回原始链接不变", () => {
		const official = GITHUB_MIRRORS.find((m) => m.name === "官方源");
		expect(official).toBeDefined();
		expect(getMirrorUrl(ASSET_URL, official!)).toBe(ASSET_URL);
	});

	it("镜像源按官方文档拼接完整 GitHub URL 前缀（保留 https://github.com）", () => {
		const mirror: MirrorSource = { name: "镜像 1", url: "https://gh-proxy.com", description: "" };
		expect(getMirrorUrl(ASSET_URL, mirror)).toBe(`https://gh-proxy.com/${ASSET_URL}`);
	});

	it("回归：不得使用 pathname 格式（旧实现会丢前缀导致 404）", () => {
		const mirror: MirrorSource = { name: "镜像 1", url: "https://gh-proxy.com", description: "" };
		const result = getMirrorUrl(ASSET_URL, mirror);
		// 必须包含完整的 github.com 前缀
		expect(result).toContain("https://github.com");
		// 旧的错误格式（仅 pathname）必须不再出现
		expect(result).not.toBe(
			"https://gh-proxy.com/HegeKen/novel-proofreader/releases/download/v0.21.0/Proof.Reader_0.21.0_aarch64.dmg",
		);
	});

	it("镜像 base 末尾的斜杠会被规范化，不产生双斜杠", () => {
		const mirror: MirrorSource = { name: "镜像 1", url: "https://gh-proxy.com/", description: "" };
		expect(getMirrorUrl(ASSET_URL, mirror)).toBe(`https://gh-proxy.com/${ASSET_URL}`);
	});

	it("所有非官方镜像都应产生带 https://github.com 前缀的 URL", () => {
		for (const mirror of GITHUB_MIRRORS) {
			if (!mirror.url) continue;
			expect(getMirrorUrl(ASSET_URL, mirror)).toContain("https://github.com");
		}
	});
});

describe("GITHUB_MIRRORS 列表", () => {
	it("不包含已实测失效的镜像域名", () => {
		const deadDomains = ["ghproxy.net", "ghproxy.com", "99988866", "mirror.ghproxy.com"];
		for (const mirror of GITHUB_MIRRORS) {
			for (const dead of deadDomains) {
				expect(mirror.url).not.toContain(dead);
			}
		}
	});

	it("官方源 + 至少 1 个可用镜像", () => {
		expect(GITHUB_MIRRORS.some((m) => !m.url)).toBe(true);
		expect(GITHUB_MIRRORS.filter((m) => m.url).length).toBeGreaterThanOrEqual(1);
	});
});

describe("downloadFromMirror 下载兜底", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("fetch 因 CORS/网络失败时，不抛错而是回退浏览器原生下载", async () => {
		// 模拟 fetch 被 CORS 拦截（直接 reject）
		vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("Failed to fetch"))));
		const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

		// 不应抛错：兜底触发原生下载后视为已发起
		await expect(
			downloadFromMirror(`https://gh-proxy.com/${ASSET_URL}`, "Proof.Reader_0.21.0_aarch64.dmg"),
		).resolves.toBeUndefined();

		// 兜底用 <a> 原生下载，click 应被调用
		expect(clickSpy).toHaveBeenCalled();
	});

	it("fetch 返回非 ok 状态时，同样回退原生下载且不抛错", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(() =>
				Promise.resolve({
					ok: false,
					status: 404,
					headers: { get: () => null },
				} as unknown as Response),
			),
		);
		const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

		await expect(
			downloadFromMirror(`https://gh-proxy.com/${ASSET_URL}`, "Proof.Reader_0.21.0_aarch64.dmg"),
		).resolves.toBeUndefined();

		expect(clickSpy).toHaveBeenCalled();
	});
});
