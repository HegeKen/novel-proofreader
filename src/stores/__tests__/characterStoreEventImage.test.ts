// ============================================================
// 事件配图双写（更新/清除/删除/批量设置）单元测试
// ============================================================
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	persistEventImage: vi.fn(),
	removeEventImage: vi.fn(),
}));

vi.mock("../../utils/characterImageStorage", () => ({
	persistEventImage: mocks.persistEventImage,
	removeEventImage: mocks.removeEventImage,
}));

import { useCharacterStore } from "../characterStore";
import type { NovelEvent } from "../../types";

const makeEvent = (id: string, image?: string): NovelEvent => ({
	id,
	title: `事件${id}`,
	description: "描述",
	chapter: "第一章",
	chapterOrder: 1,
	timeOrder: 1,
	timeInfo: "",
	involvedCharacterIds: [],
	image,
});

describe("事件配图双写", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.persistEventImage.mockResolvedValue(true);
		mocks.removeEventImage.mockResolvedValue(true);
		useCharacterStore.setState({ novelEvents: {} });
	});

	it("保存或替换图片时写入文件，清除图片时删除文件，同时保持 JSON 数据更新", async () => {
		const store = useCharacterStore.getState();
		store.setEvents("novel-1", [makeEvent("evt-1")]);
		const ok1 = await useCharacterStore
			.getState()
			.updateEvent("novel-1", "evt-1", { image: "data:image/png;base64,AAAA" });
		expect(ok1).toBe(true);
		expect(mocks.persistEventImage).toHaveBeenCalledWith("novel-1", "evt-1", "data:image/png;base64,AAAA");
		expect(useCharacterStore.getState().novelEvents["novel-1"][0].image).toBe(
			"data:image/png;base64,AAAA",
		);

		const ok2 = await useCharacterStore
			.getState()
			.updateEvent("novel-1", "evt-1", { image: undefined });
		expect(ok2).toBe(true);
		expect(mocks.removeEventImage).toHaveBeenCalledWith("novel-1", "evt-1");
		expect(useCharacterStore.getState().novelEvents["novel-1"][0].image).toBeUndefined();
	});

	it("仅修改文字字段不触发图片文件写入，删除事件时清理对应图片", async () => {
		await useCharacterStore
			.getState()
			.setEvents("novel-1", [makeEvent("evt-1", "data:image/png;base64,AAAA")]);
		mocks.persistEventImage.mockClear();

		await useCharacterStore.getState().updateEvent("novel-1", "evt-1", { title: "新标题" });
		expect(mocks.persistEventImage).not.toHaveBeenCalled();

		const ok = await useCharacterStore.getState().removeEvent("novel-1", "evt-1");
		expect(ok).toBe(true);
		expect(mocks.removeEventImage).toHaveBeenCalledWith("novel-1", "evt-1");
		expect(useCharacterStore.getState().novelEvents["novel-1"]).toEqual([]);
	});

	it("批量重排不重写未变化的图片，清空事件或清空小说数据时删除全部图片文件", async () => {
		await useCharacterStore.getState().setEvents("novel-1", [
			makeEvent("evt-1", "data:image/png;base64,AAAA"),
			makeEvent("evt-2", "data:image/png;base64,BBBB"),
		]);
		mocks.persistEventImage.mockClear();
		mocks.removeEventImage.mockClear();

		await useCharacterStore
			.getState()
			.setEvents("novel-1", [makeEvent("evt-1", "data:image/png;base64,AAAA")]);
		expect(mocks.persistEventImage).not.toHaveBeenCalled();
		expect(mocks.removeEventImage).toHaveBeenCalledTimes(1);
		expect(mocks.removeEventImage).toHaveBeenCalledWith("novel-1", "evt-2");

		await useCharacterStore.getState().clearNovelData("novel-1");
		expect(mocks.removeEventImage).toHaveBeenCalledWith("novel-1", "evt-1");
		expect(useCharacterStore.getState().novelEvents["novel-1"]).toEqual([]);
	});
});
