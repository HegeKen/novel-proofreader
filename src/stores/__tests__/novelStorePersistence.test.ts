import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// 隔离文件写入：只验证「何时写、写什么」，不真正落盘
const { saveNovelToStorage, saveNovelText } = vi.hoisted(() => ({
	saveNovelToStorage: vi.fn().mockResolvedValue(true),
	saveNovelText: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../utils/fileExport", () => ({
	saveNovelToStorage,
	loadNovelsFromStorage: vi.fn().mockResolvedValue([]),
	loadNovelContent: vi.fn().mockResolvedValue(null),
	ensureTxtFilename: (name: string) => `${name}.txt`,
}));

vi.mock("../../utils/novelStorage", () => ({
	saveNovelText,
	loadNovelText: vi.fn().mockResolvedValue(null),
	getNovelStorageKey: (name: string) => `novel:${name}`,
	listNovelKeys: vi.fn().mockResolvedValue([]),
}));

import { useNovelStore } from "../novelStore";

function seedStore(): void {
	useNovelStore.setState({
		novels: [
			{
				id: "novel-1",
				name: "测试小说",
				fullText: "她说道。",
				importedAt: 0,
				chapters: [],
			},
		],
		currentNovelId: "novel-1",
		chapters: [
			{ id: 1, title: "第一章", startIndex: 0, endIndex: 8, content: "她说道。" },
		],
		currentChapterIndex: 0,
	});
}

describe("novelStore 落盘策略", () => {
	beforeEach(() => {
		saveNovelToStorage.mockClear();
		saveNovelText.mockClear();
		seedStore();
	});

	afterEach(() => {
		// 清空状态并丢弃未触发的防抖定时器
		useNovelStore.getState().clearAllCache();
	});

	it("接受修订后不会立即重写整本小说", () => {
		useNovelStore.getState().replaceParagraphText(1, 0, "说道", "喊道", 1, 3);

		expect(useNovelStore.getState().chapters[0].content).toBe("她喊道。");
		expect(saveNovelToStorage).not.toHaveBeenCalled();
	});

	it("切换小说时会把待写入内容立即落盘", () => {
		useNovelStore.getState().replaceParagraphText(1, 0, "说道", "喊道", 1, 3);
		useNovelStore.getState().selectNovel("novel-2");

		expect(saveNovelToStorage).toHaveBeenCalledTimes(1);
		expect(saveNovelToStorage).toHaveBeenCalledWith("novel-1", "测试小说.txt", "她喊道。");
		// 同步写入 IndexedDB 备份
		expect(saveNovelText).toHaveBeenCalledWith("novel:测试小说", "她喊道。");
	});

	it("删除小说时丢弃待写入内容，避免已删除的文件被写回", () => {
		useNovelStore.getState().replaceParagraphText(1, 0, "说道", "喊道", 1, 3);
		useNovelStore.getState().removeNovel("novel-1");

		expect(saveNovelToStorage).not.toHaveBeenCalled();
	});
});
