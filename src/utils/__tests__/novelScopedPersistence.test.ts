// ============================================================
// 按小说隔离落盘测试 — 角色数据按 characters/<novelId>/<小说名称>.json 存储与旧文件迁移
// ============================================================
import { beforeEach, describe, expect, it, vi } from "vitest";

const fsMocks = vi.hoisted(() => ({
	exists: vi.fn(),
	mkdir: vi.fn(),
	readDir: vi.fn(),
	readTextFile: vi.fn(),
	writeTextFile: vi.fn(),
	remove: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
	BaseDirectory: { Document: 6 },
	...fsMocks,
}));
vi.mock("../../lib/backend/runtime", () => ({ getBuildTarget: () => "android" }));
vi.mock("../logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), errorGeneric: vi.fn() } }));

import {
	charactersAdapter,
	novelsAdapter,
	registerNovelNameLookup,
	restoreNovelScopedStoresFromDisk,
	syncNovelScopedStateToDisk,
} from "../novelScopedPersistence";

const files = new Map<string, string>();

function dirsOf(path: string): string[] {
	const parts = path.split("/");
	const result: string[] = [];
	for (let i = 1; i <= parts.length; i++) result.push(parts.slice(0, i).join("/"));
	return result;
}

describe("角色数据按小说名称落盘", () => {
	beforeEach(() => {
		files.clear();
		vi.clearAllMocks();
		registerNovelNameLookup((id) => ({ "novel-1": "星河", "novel-2": "孤城" })[id]);
		fsMocks.exists.mockImplementation(async (path: string) =>
			files.has(path) || [...files.keys()].some((file) => dirsOf(file).includes(path)));
		fsMocks.mkdir.mockResolvedValue(undefined);
		fsMocks.readDir.mockImplementation(async (dir: string) => {
			const entries = new Map<string, boolean>();
			for (const file of files.keys()) {
				const parts = file.split("/");
				if (parts.slice(0, -1).join("/") === dir) entries.set(parts[parts.length - 1], false);
				else if (dirsOf(file).includes(dir) && file !== dir) {
					const index = dirsOf(file).indexOf(dir);
					entries.set(parts[index + 1], true);
				}
			}
			return [...entries].map(([name, isDirectory]) => ({ name, isDirectory }));
		});
		fsMocks.readTextFile.mockImplementation(async (path: string) => files.get(path) ?? "");
		fsMocks.writeTextFile.mockImplementation(async (path: string, content: string) => {
			files.set(path, content);
		});
		fsMocks.remove.mockImplementation(async (path: string) => {
			files.delete(path);
		});
	});

	it("每本小说写入独立的 <小说名称>.json 文件", async () => {
		const ok = await syncNovelScopedStateToDisk(charactersAdapter, JSON.stringify({
			state: {
				novelCharacters: {
					"novel-1": [{ id: "c1", name: "林雪" }],
					"novel-2": [{ id: "c2", name: "阿瑶" }],
				},
			},
		}));
		expect(ok).toBe(true);
		expect(files.has("characters/novel-1/星河.json")).toBe(true);
		expect(files.has("characters/novel-2/孤城.json")).toBe(true);
		expect(files.has("characters/novel-1/characters.json")).toBe(false);
		expect(JSON.parse(files.get("characters/novel-1/星河.json")!).novelCharacters[0].name).toBe("林雪");
	});

	it("小说改名或删除时清理旧文件名，避免残留", async () => {
		const state = { novelCharacters: { "novel-1": [{ id: "c1", name: "林雪" }] } };
		await syncNovelScopedStateToDisk(charactersAdapter, JSON.stringify({ state }));
		expect(files.has("characters/novel-1/星河.json")).toBe(true);

		registerNovelNameLookup((id) => (id === "novel-1" ? "银河" : undefined));
		await syncNovelScopedStateToDisk(charactersAdapter, JSON.stringify({ state }));
		expect(files.has("characters/novel-1/银河.json")).toBe(true);
		expect(files.has("characters/novel-1/星河.json")).toBe(false);

		await syncNovelScopedStateToDisk(charactersAdapter, JSON.stringify({ state: { novelCharacters: {} } }));
		expect(files.has("characters/novel-1/银河.json")).toBe(false);
	});

	it("启动恢复先恢复小说列表，角色文件不会被误判为旧文件删除", async () => {
		files.set("novels/novel-1/meta.json", JSON.stringify({
			novel: { id: "novel-1", name: "星河", fullText: "", chapters: [] },
			updateMark: null,
		}));
		files.set("characters/novel-1/星河.json", JSON.stringify({
			novelCharacters: [{ id: "c1", name: "林雪" }],
		}));
		// 模拟小说文件读取较慢，旧实现并发恢复时角色数据会先于小说名可用读取
		const originalReadTextFile = fsMocks.readTextFile.getMockImplementation();
		fsMocks.readTextFile.mockImplementation(async (path: string) => {
			if (path === "novels/novel-1/meta.json") await new Promise((resolve) => setTimeout(resolve, 10));
			return originalReadTextFile!(path);
		});

		const novelState: Record<string, unknown> = {};
		const characterState: Record<string, unknown> = {};
		const novelStore = {
			getState: () => novelState,
			setState(partial: unknown) {
				Object.assign(novelState, partial as Record<string, unknown>);
			},
		};
		const characterStore = {
			getState: () => characterState,
			setState(partial: unknown) {
				Object.assign(characterState, partial as Record<string, unknown>);
			},
		};
		registerNovelNameLookup((id) => {
			const novels = (novelState.novels as Array<{ id: string; name: string }> | undefined) ?? [];
			return novels.find((novel) => novel.id === id)?.name;
		});

		await restoreNovelScopedStoresFromDisk({
			[novelsAdapter.name]: novelStore,
			[charactersAdapter.name]: characterStore,
		});

		expect(files.has("characters/novel-1/星河.json")).toBe(true);
		expect(files.has("characters/novel-1/characters.json")).toBe(false);
		expect(
			JSON.parse(files.get("characters/novel-1/星河.json")!).novelCharacters[0].name,
		).toBe("林雪");
	});

	it("小说名暂时无法解析时不删除已读取的角色数据文件", async () => {
		files.set("characters/novel-1/星河.json", JSON.stringify({
			novelCharacters: [{ id: "c1", name: "林雪" }],
		}));
		let lookupCount = 0;
		registerNovelNameLookup((id) => {
			if (id !== "novel-1") return undefined;
			lookupCount++;
			// 首次（读取磁盘时）小说名尚未就绪，后续写入时已可解析
			return lookupCount === 1 ? undefined : "星河";
		});

		const state: Record<string, unknown> = {};
		const store = {
			getState: () => state,
			setState(partial: unknown) {
				Object.assign(state, partial as Record<string, unknown>);
			},
		};
		await restoreNovelScopedStoresFromDisk({ [charactersAdapter.name]: store });

		expect(files.has("characters/novel-1/星河.json")).toBe(true);
		expect(files.has("characters/novel-1/characters.json")).toBe(false);
		expect((state.novelCharacters as Record<string, unknown[]>)["novel-1"]).toHaveLength(1);
	});

	it("启动时从旧 characters.json 恢复并迁移为 <小说名称>.json", async () => {
		files.set("characters/novel-1/characters.json", JSON.stringify({
			novelCharacters: { "novel-1": [{ id: "c1", name: "林雪" }] },
		}));
		const state: Record<string, unknown> = {};
		const store = {
			getState: () => state,
			setState(partial: unknown) {
				Object.assign(state, partial as Record<string, unknown>);
			},
		};
		await restoreNovelScopedStoresFromDisk({ [charactersAdapter.name]: store });
		expect(files.has("characters/novel-1/星河.json")).toBe(true);
		expect(files.has("characters/novel-1/characters.json")).toBe(false);
		expect((state.novelCharacters as Record<string, unknown>)["novel-1"]).toBeDefined();
	});
});
