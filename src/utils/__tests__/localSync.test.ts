// ============================================================
// 多端同步工具测试 — 覆盖清单校验、摘要统计与文件名清洗
// ============================================================
import { describe, it, expect, vi } from "vitest";
import {
	buildSyncZipFileName,
	summarizeManifest,
	isLocalSyncAvailable,
	type SyncManifest,
} from "../localSync";

// localSync 顶层依赖 Tauri IPC 与多个 store，测试只触碰纯函数，但模块加载会执行导入链，
// 这里对运行时依赖做最小桩替换，避免原生 API 在 jsdom 中缺失导致加载失败
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({
	BaseDirectory: { AppData: "AppData" },
	readFile: vi.fn(),
	writeFile: vi.fn(),
}));

function makeManifest(overrides: Partial<SyncManifest> = {}): SyncManifest {
	return {
		format: "novel-proofreader-sync",
		version: 1,
		createdAt: "2026-01-01T00:00:00.000Z",
		appVersion: "0.25.1",
		novel: { name: "测试小说", charCount: 100, chapterCount: 2 },
		payload: {
			characters: [],
			relationships: [],
			worldbuilding: null,
			events: [],
			nodePositions: {},
			ignoredCharacterNames: [],
			audiobookProjects: {},
			roleplay: { sessions: [], activeSessionId: null },
		},
		assets: [],
		...overrides,
	};
}

describe("localSync", () => {
	it("摘要统计各类资产与字节数", () => {
		const manifest = makeManifest({
			payload: {
				characters: [{ id: "c1" } as never, { id: "c2" } as never],
				relationships: [{ id: "r1" } as never],
				worldbuilding: null,
				events: [],
				nodePositions: {},
				ignoredCharacterNames: [],
				audiobookProjects: { "0": {} as never, "1": {} as never },
				roleplay: { sessions: [{} as never], activeSessionId: null },
			},
			assets: [
				{ name: "audio/a0.bin", kind: "audio", size: 100 },
				{ name: "audio/a1.bin", kind: "audio", size: 200 },
				{ name: "ref/c1.wav", kind: "reference", characterId: "c1", size: 50 },
			],
		});

		const summary = summarizeManifest(manifest);
		expect(summary.characterCount).toBe(2);
		expect(summary.relationshipCount).toBe(1);
		expect(summary.projectCount).toBe(2);
		expect(summary.sessionCount).toBe(1);
		expect(summary.audioCount).toBe(2);
		expect(summary.referenceCount).toBe(1);
		expect(summary.totalBytes).toBe(350);
	});

	it("空清单的摘要全为 0", () => {
		const summary = summarizeManifest(makeManifest());
		expect(summary).toEqual({
			characterCount: 0,
			relationshipCount: 0,
			projectCount: 0,
			sessionCount: 0,
			audioCount: 0,
			referenceCount: 0,
			totalBytes: 0,
		});
	});

	it("资产缺少 size 字段时按 0 计入总字节", () => {
		const summary = summarizeManifest(
			makeManifest({ assets: [{ name: "audio/a0.bin", kind: "audio", size: undefined as unknown as number }] }),
		);
		expect(summary.totalBytes).toBe(0);
	});

	it("文件名清洗非法字符并附带时间戳", () => {
		const name = buildSyncZipFileName("我的/小说:测试", new Date(2026, 0, 2, 3, 4, 5));
		expect(name).toBe("proofreader-novel-我的_小说_测试-2026-01-02_03-04-05.zip");
	});

	it("文件名中的空白与重复分隔符合并", () => {
		const name = buildSyncZipFileName("  小说   标题  ", new Date(2026, 0, 2, 3, 4, 5));
		expect(name).toBe("proofreader-novel-小说_标题-2026-01-02_03-04-05.zip");
	});

	it("清洗后为空时回退到 novel 占位名", () => {
		const name = buildSyncZipFileName("///:::", new Date(2026, 0, 2, 3, 4, 5));
		expect(name).toBe("proofreader-novel-novel-2026-01-02_03-04-05.zip");
	});

	it("超长书名被截断到 40 字符", () => {
		const longName = "书".repeat(80);
		const name = buildSyncZipFileName(longName, new Date(2026, 0, 2, 3, 4, 5));
		expect(name).toContain("书".repeat(40));
		expect(name).not.toContain("书".repeat(41));
	});

	it("补零到两位的时间戳格式稳定", () => {
		const name = buildSyncZipFileName("x", new Date(2026, 8, 9, 1, 2, 3));
		expect(name).toBe("proofreader-novel-x-2026-09-09_01-02-03.zip");
	});

	it("同步能力判定返回布尔值且不抛错", () => {
		expect(typeof isLocalSyncAvailable()).toBe("boolean");
	});
});
