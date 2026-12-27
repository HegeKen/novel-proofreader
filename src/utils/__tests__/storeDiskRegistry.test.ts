// ============================================================
// 落盘到内置存储测试 — 批量同步所有小说的角色照片与封面
// ============================================================
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	persistCharacterImages: vi.fn(),
	persistGeneratedNovelCover: vi.fn(),
	removeLegacyCharacterImageDir: vi.fn(),
	migrateIndexedDbToDisk: vi.fn(),
	writePersistedStateNow: vi.fn(),
	syncNovelScopedStateToDisk: vi.fn(),
	flushDiskPersistenceWrites: vi.fn(),
	novels: [
		{ id: "novel-1", name: "星河", cover: "data:image/jpeg;base64,AAAA" },
		{ id: "novel-2", name: "孤城", cover: "" },
	],
	novelCharacters: {
		"novel-1": [
			{ id: "c1", name: "林雪", avatar: "data:image/jpeg;base64,BBBB" },
			{ id: "c2", name: "尼克", avatar: "data:image/jpeg;base64,CCCC" },
		],
		"novel-2": [
			{ id: "c3", name: "阿瑶", avatarShots: { portrait: "data:image/jpeg;base64,DDDD" } },
		],
	},
}));

vi.mock("../characterImageStorage", () => ({
	persistCharacterImages: mocks.persistCharacterImages,
	persistGeneratedNovelCover: mocks.persistGeneratedNovelCover,
	removeLegacyCharacterImageDir: mocks.removeLegacyCharacterImageDir,
}));
vi.mock("../idbDiskMigration", () => ({ migrateIndexedDbToDisk: mocks.migrateIndexedDbToDisk }));
vi.mock("../diskPersistence", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../diskPersistence")>();
	return {
		...actual,
		isDiskPersistenceEnabled: () => true,
		flushDiskPersistenceWrites: mocks.flushDiskPersistenceWrites,
		writePersistedStateNow: mocks.writePersistedStateNow,
	};
});
vi.mock("../novelScopedPersistence", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../novelScopedPersistence")>();
	return {
		...actual,
		syncNovelScopedStateToDisk: mocks.syncNovelScopedStateToDisk,
	};
});
vi.mock("../secureStorage", () => ({
	preloadSecureStorage: vi.fn().mockResolvedValue(undefined),
	secureStorageGet: vi.fn(),
	secureStorageSetAsync: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../stores/novelStore", () => ({
	useNovelStore: { getState: () => ({ novels: mocks.novels }) },
}));
vi.mock("../../stores/characterStore", () => ({
	useCharacterStore: { getState: () => ({ novelCharacters: mocks.novelCharacters }) },
}));

import { flushLocalStorageToDisk, syncAllCharacterImagesToDisk } from "../storeDiskRegistry";

describe("手动落盘到内置存储", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		mocks.flushDiskPersistenceWrites.mockResolvedValue(undefined);
		mocks.writePersistedStateNow.mockResolvedValue(true);
		mocks.syncNovelScopedStateToDisk.mockResolvedValue(true);
		mocks.migrateIndexedDbToDisk.mockResolvedValue({ migrated: 0, failed: 0, skipped: 0 });
		mocks.persistCharacterImages.mockResolvedValue(undefined);
		mocks.persistGeneratedNovelCover.mockResolvedValue(undefined);
		mocks.removeLegacyCharacterImageDir.mockResolvedValue(undefined);
	});

	it("同步所有小说的所有角色照片与封面，并清理旧目录残留", async () => {
		const count = await syncAllCharacterImagesToDisk();
		expect(count).toBe(4);
		expect(mocks.persistCharacterImages).toHaveBeenCalledTimes(3);
		expect(mocks.persistCharacterImages).toHaveBeenCalledWith("novel-1", mocks.novelCharacters["novel-1"][0]);
		expect(mocks.persistCharacterImages).toHaveBeenCalledWith("novel-1", mocks.novelCharacters["novel-1"][1]);
		expect(mocks.persistCharacterImages).toHaveBeenCalledWith("novel-2", mocks.novelCharacters["novel-2"][0]);
		expect(mocks.persistGeneratedNovelCover).toHaveBeenCalledTimes(1);
		expect(mocks.persistGeneratedNovelCover).toHaveBeenCalledWith("novel-1", mocks.novels[0].cover);
		expect(mocks.removeLegacyCharacterImageDir).toHaveBeenCalledWith("novel-1", "星河");
		expect(mocks.removeLegacyCharacterImageDir).toHaveBeenCalledWith("novel-2", "孤城");
	});

	it("落盘到内置存储流程会执行照片批量同步", async () => {
		await flushLocalStorageToDisk();
		expect(mocks.persistCharacterImages).toHaveBeenCalledTimes(3);
		expect(mocks.persistGeneratedNovelCover).toHaveBeenCalledTimes(1);
	});
});
