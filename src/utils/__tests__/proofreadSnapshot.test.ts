// ============================================================
// 整章校对快照测试 — 覆盖保存、列表排序、上限淘汰与删除
// ============================================================
import { describe, it, expect, beforeEach, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";

async function freshModule() {
	vi.resetModules();
	return await import("../proofreadSnapshot");
}

describe("proofreadSnapshot", () => {
	let mod: Awaited<ReturnType<typeof freshModule>>;

	beforeEach(async () => {
		// 每个用例使用全新的 IDBFactory 与模块缓存，彻底隔离数据库状态
		Object.defineProperty(globalThis, "indexedDB", {
			configurable: true,
			writable: true,
			value: new IDBFactory(),
		});
		mod = await freshModule();
	});

	it("快照 id 由小说、章节与时间组成", () => {
		expect(mod.buildSnapshotId("n1", 3, 1700000000000)).toBe("n1:3:1700000000000");
	});

	it("保存后可列出并按时间倒序", async () => {
		await mod.saveChapterSnapshot("n1", 0, "第一章", "内容A", 1);
		await new Promise((r) => setTimeout(r, 2));
		await mod.saveChapterSnapshot("n1", 0, "第一章", "内容B", 2);

		const list = await mod.listChapterSnapshots("n1", 0);
		expect(list).toHaveLength(2);
		expect(list[0].content).toBe("内容B");
		expect(list[1].content).toBe("内容A");
	});

	it("空内容不生成快照", async () => {
		expect(await mod.saveChapterSnapshot("n1", 0, "第一章", "")).toBe(null);
		expect(await mod.listChapterSnapshots("n1", 0)).toHaveLength(0);
	});

	it("不同章节的快照互相隔离", async () => {
		await mod.saveChapterSnapshot("n1", 0, "第一章", "内容A");
		await mod.saveChapterSnapshot("n1", 1, "第二章", "内容B");
		expect(await mod.listChapterSnapshots("n1", 0)).toHaveLength(1);
		expect(await mod.listChapterSnapshots("n1", 1)).toHaveLength(1);
	});

	it("不同小说的快照互相隔离", async () => {
		await mod.saveChapterSnapshot("n1", 0, "第一章", "内容A");
		await mod.saveChapterSnapshot("n2", 0, "第一章", "内容B");
		expect(await mod.listNovelSnapshots("n1")).toHaveLength(1);
		expect(await mod.listNovelSnapshots("n2")).toHaveLength(1);
	});

	it("超出保留上限时淘汰最旧的快照", async () => {
		// 逐条写入并等待时间戳前进，确保排序稳定（IndexedDB 回调依赖真实定时器）
		for (let i = 0; i < 12; i++) {
			await mod.saveChapterSnapshot("n1", 0, "第一章", `内容${i}`);
			await new Promise((r) => setTimeout(r, 8));
		}
		const list = await mod.listChapterSnapshots("n1", 0);
		expect(list).toHaveLength(10);
		// 最新的 10 条被保留，最旧的 2 条被淘汰
		expect(list[0].content).toBe("内容11");
		expect(list[9].content).toBe("内容2");
	}, 15000);

	it("删除单条快照", async () => {
		const snapshot = await mod.saveChapterSnapshot("n1", 0, "第一章", "内容A");
		expect(snapshot).not.toBe(null);
		expect(await mod.deleteSnapshot(snapshot!.id)).toBe(true);
		expect(await mod.listChapterSnapshots("n1", 0)).toHaveLength(0);
	});

	it("删除不存在的快照返回 true（幂等）", async () => {
		expect(await mod.deleteSnapshot("不存在")).toBe(true);
	});

	it("清空某小说的全部快照", async () => {
		await mod.saveChapterSnapshot("n1", 0, "第一章", "内容A");
		await mod.saveChapterSnapshot("n1", 1, "第二章", "内容B");
		await mod.saveChapterSnapshot("n2", 0, "第一章", "内容C");

		await mod.clearNovelSnapshots("n1");
		expect(await mod.listNovelSnapshots("n1")).toHaveLength(0);
		expect(await mod.listNovelSnapshots("n2")).toHaveLength(1);
	});

	it("清空全部快照", async () => {
		await mod.saveChapterSnapshot("n1", 0, "第一章", "内容A");
		await mod.saveChapterSnapshot("n2", 0, "第一章", "内容B");
		await mod.clearAllSnapshots();
		expect(await mod.listNovelSnapshots("n1")).toHaveLength(0);
		expect(await mod.listNovelSnapshots("n2")).toHaveLength(0);
	});
});
