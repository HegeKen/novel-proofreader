// ============================================================
// sounddino 音效检索单元测试
// ============================================================
import { beforeAll, describe, expect, it, vi } from "vitest";
import { searchSfx } from "../sfxLibrary";

const index = [
	{ id: "nature", name: "自然", file: "nature.json", count: 2 },
	{ id: "human", name: "人类", file: "human.json", count: 1 },
];

const categories: Record<string, { items: [string, string, string, number, number, number][] }> = {
	"nature.json": {
		items: [
			["1", "雨声", "https://sounddino.com/mp3/rain.mp3", 30, 128, 100],
			["2", "暴雨和雷声", "https://sounddino.com/mp3/storm.mp3", 40, 128, 50],
		],
	},
	"human.json": {
		items: [["3", "心跳", "https://sounddino.com/mp3/heart.mp3", 5, 128, 10]],
	},
};

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

describe("searchSfx", () => {
	beforeAll(() => {
		// 本地音效库读取由 Rust 命令返回 JSON 字符串
		invokeMock.mockImplementation(async (command: string, args?: { file?: string }) => {
			if (command !== "sfx_library_read") {
				throw new Error(`未预期的命令: ${command}`);
			}
			const file = args?.file ?? "";
			const data = file === "index.json" ? index : categories[file];
			if (!data) throw "音效库尚未获取，请先获取音效库";
			return JSON.stringify(data);
		});
	});

	it("优先在指定分类中精确命中", async () => {
		const sound = await searchSfx("雨声", { categoryId: "nature" });
		expect(sound?.id).toBe("1");
	});

	it("指定分类未命中时自动全库回退", async () => {
		const sound = await searchSfx("心跳", { categoryId: "nature" });
		expect(sound?.id).toBe("3");
	});

	it("按最短时长过滤候选", async () => {
		const sound = await searchSfx("雨", { categoryId: "nature", minDuration: 35 });
		expect(sound?.id).toBe("2");
	});

	it("没有匹配或检索词为空时返回 null", async () => {
		expect(await searchSfx("不存在的声音")).toBeNull();
		expect(await searchSfx("   ")).toBeNull();
	});
});
