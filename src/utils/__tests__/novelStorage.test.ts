// ============================================================
// 小说文本存储（IndexedDB 分块）测试 — 使用 fake-indexeddb
// ============================================================
import { describe, it, expect, beforeEach, vi } from "vitest";
import "fake-indexeddb/auto";
import { saveNovelText, loadNovelText, deleteNovelText, listNovelKeys, getNovelStorageKey } from "../novelStorage";

// fake-indexeddb 的 auto 导出会覆写全局 indexedDB，vi.spyOn 无法拦截，
// 因此对 db 打开失败场景使用模块重载 + 全局桩替换
async function withBrokenDb<T>(run: () => Promise<T>): Promise<T> {
	const original = globalThis.indexedDB;
	Object.defineProperty(globalThis, "indexedDB", {
		configurable: true,
		value: {
			open: () => {
				throw new Error("模拟打开失败");
			},
		},
	});
	try {
		return await run();
	} finally {
		Object.defineProperty(globalThis, "indexedDB", {
			configurable: true,
			value: original,
		});
	}
}

describe("novelStorage", () => {
	beforeEach(async () => {
		for (const key of await listNovelKeys()) {
			await deleteNovelText(key);
		}
	});

	it("存储键统一带 novel: 前缀", () => {
		expect(getNovelStorageKey("测试小说")).toBe("novel:测试小说");
	});

	it("保存后可完整读回", async () => {
		const text = "第一章\n这是正文内容。\n第二章\n第二段正文。";
		expect(await saveNovelText("novel:测试小说", text)).toBe(true);
		expect(await loadNovelText("novel:测试小说")).toBe(text);
	});

	it("读取不存在的键返回 null", async () => {
		expect(await loadNovelText("novel:不存在")).toBe(null);
	});

	it("删除后读取返回 null，列表不再包含该键", async () => {
		await saveNovelText("novel:待删除", "内容");
		expect(await deleteNovelText("novel:待删除")).toBe(true);
		expect(await loadNovelText("novel:待删除")).toBe(null);
		expect(await listNovelKeys()).not.toContain("novel:待删除");
	});

	it("超过单块上限的长文本分块存储并完整拼接", async () => {
		// 1,000,001 字符会跨过 CHUNK_SIZE=1,000,000，形成两块
		const longText = "字".repeat(1_000_001);
		expect(await saveNovelText("novel:长文本", longText)).toBe(true);
		const loaded = await loadNovelText("novel:长文本");
		expect(loaded).not.toBe(null);
		expect(loaded!.length).toBe(longText.length);
		expect(loaded).toBe(longText);
	});

	it("同名键覆盖写入，不产生重复记录", async () => {
		await saveNovelText("novel:覆盖", "旧内容");
		await saveNovelText("novel:覆盖", "新内容");
		expect(await loadNovelText("novel:覆盖")).toBe("新内容");
		expect((await listNovelKeys()).filter((k) => k === "novel:覆盖")).toHaveLength(1);
	});

	it("并发写入按顺序落盘，后写不会被先写覆盖", async () => {
		const writes = [
			saveNovelText("novel:顺序", "第一次"),
			saveNovelText("novel:顺序", "第二次"),
			saveNovelText("novel:顺序", "第三次"),
		];
		await Promise.all(writes);
		expect(await loadNovelText("novel:顺序")).toBe("第三次");
	});

	it("列举键时返回全部已存储键", async () => {
		await saveNovelText("novel:A", "a");
		await saveNovelText("novel:B", "b");
		const keys = await listNovelKeys();
		expect(keys).toContain("novel:A");
		expect(keys).toContain("novel:B");
	});

	it("存储异常时返回 false 而不是抛出", async () => {
		// 模块内 dbPromise 可能已缓存成功连接，重置模块以让打开路径重新执行
		await withBrokenDb(async () => {
			vi.resetModules();
			const fresh = await import("../novelStorage");
			await expect(fresh.saveNovelText("novel:异常", "x")).resolves.toBe(false);
		});
	});
});
