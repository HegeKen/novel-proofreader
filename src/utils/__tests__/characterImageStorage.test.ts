// ============================================================
// 角色图片路径与图片副本落盘测试
// ============================================================
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	CHARACTER_IMAGE_FILE_NAMES,
	getCharacterImagePath,
	getEventImagePath,
	getNovelCoverImagePath,
	persistCharacterImages,
	persistEventImage,
	removeCharacterImageFiles,
	removeEventImage,
	removeLegacyCharacterImageDir,
} from "../characterImageStorage";

const fsMocks = vi.hoisted(() => ({
	exists: vi.fn(),
	mkdir: vi.fn(),
	writeFile: vi.fn(),
	remove: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
	BaseDirectory: { Document: 6 },
	...fsMocks,
}));
vi.mock("../../lib/backend/runtime", () => ({ getBuildTarget: () => "android" }));
vi.mock("../logger", () => ({ logger: { warn: vi.fn() } }));

const image = (payload: string) => `data:image/jpeg;base64,${btoa(payload)}`;

describe("角色图片文件存储", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		fsMocks.exists.mockResolvedValue(false);
		fsMocks.mkdir.mockResolvedValue(undefined);
		fsMocks.writeFile.mockResolvedValue(undefined);
		fsMocks.remove.mockResolvedValue(undefined);
	});

	it("按 novelId 目录与「角色名-类别」建立路径并清理非法字符", () => {
		expect(getCharacterImagePath("novel-1", "林雪", "portrait", "jpg"))
			.toBe(`characters/novel-1/林雪-${CHARACTER_IMAGE_FILE_NAMES.portrait}.jpg`);
		expect(getCharacterImagePath("novel:1/2", "林雪/甲", "threeView", "png"))
			.toBe("characters/novel%3A1%2F2/林雪_甲-三视图.png");
		expect(getNovelCoverImagePath("novel-1", "jpg"))
			.toBe("characters/novel-1/封面.jpg");
	});

	it("保存当前头像和所有画面类型副本，不重复写入未修改图片", async () => {
		await persistCharacterImages("novel-1", {
			name: "林雪",
			avatar: image("current"),
			avatarShots: { portrait: image("portrait"), fullBody: image("full") },
		}, { name: "林雪", avatar: image("current"), avatarShots: { portrait: image("portrait") } });

		expect(fsMocks.mkdir).toHaveBeenCalledWith("characters/novel-1", {
			baseDir: 6,
			recursive: true,
		});
		expect(fsMocks.writeFile).toHaveBeenCalledTimes(1);
		expect(fsMocks.writeFile).toHaveBeenCalledWith(
			"characters/novel-1/林雪-全身照.jpg",
			expect.any(Uint8Array),
			{ baseDir: 6 },
		);
	});

	it("不传 previous 时强制覆盖写入全部图片，确保替换后磁盘无旧照片", async () => {
		await persistCharacterImages("novel-1", {
			name: "林雪",
			avatar: image("new-current"),
			avatarShots: { portrait: image("new-portrait"), fullBody: image("old-full") },
		});
		expect(fsMocks.writeFile).toHaveBeenCalledTimes(3);
		const bytesOf = (path: string) => {
			const call = fsMocks.writeFile.mock.calls.find(([target]) => target === path);
			return new TextDecoder().decode(call?.[1] as Uint8Array);
		};
		expect(bytesOf("characters/novel-1/林雪-当前头像.jpg")).toBe("new-current");
		expect(bytesOf("characters/novel-1/林雪-头像.jpg")).toBe("new-portrait");
		expect(bytesOf("characters/novel-1/林雪-全身照.jpg")).toBe("old-full");
	});

	it("移除头像时同步删除该角色保存的图片文件", async () => {
		fsMocks.exists.mockResolvedValue(true);
		await removeCharacterImageFiles("novel-1", "林雪");
		expect(fsMocks.remove).toHaveBeenCalledWith("characters/novel-1/林雪-当前头像.jpg", { baseDir: 6 });
		expect(fsMocks.remove).toHaveBeenCalledWith("characters/novel-1/林雪-三视图.webp", { baseDir: 6 });
	});

	it("按 novelId 与事件 ID 生成事件配图路径并清理非法字符", () => {
		expect(getEventImagePath("novel-1", "evt-abc", "jpg"))
			.toBe("characters/novel-1/大事记-evt-abc.jpg");
		expect(getEventImagePath("novel:1", "evt/../x", "png"))
			.toBe("characters/novel%3A1/大事记-evt_._x.png");
	});

	it("事件配图双写为独立图片文件，并清理旧扩展名副本", async () => {
		fsMocks.exists.mockResolvedValue(false);
		const ok = await persistEventImage("novel-1", "evt-abc", image("event"));
		expect(ok).toBe(true);
		expect(fsMocks.mkdir).toHaveBeenCalledWith("characters/novel-1", {
			baseDir: 6,
			recursive: true,
		});
		const writeCall = fsMocks.writeFile.mock.calls.find(
			([path]) => path === "characters/novel-1/大事记-evt-abc.jpg",
		);
		expect(writeCall).toBeTruthy();
		expect(new TextDecoder().decode(writeCall?.[1] as Uint8Array)).toBe("event");

		vi.clearAllMocks();
		fsMocks.exists.mockResolvedValue(true);
		await persistEventImage("novel-1", "evt-abc", `data:image/png;base64,${btoa("png")}`);
		expect(fsMocks.remove).toHaveBeenCalledWith("characters/novel-1/大事记-evt-abc.jpg", { baseDir: 6 });
		expect(fsMocks.remove).toHaveBeenCalledWith("characters/novel-1/大事记-evt-abc.webp", { baseDir: 6 });
		expect(fsMocks.writeFile).toHaveBeenCalledWith(
			"characters/novel-1/大事记-evt-abc.png",
			expect.any(Uint8Array),
			{ baseDir: 6 },
		);
	});

	it("清除事件配图时删除全部扩展名文件，写入失败返回 false", async () => {
		fsMocks.exists.mockResolvedValue(true);
		await expect(removeEventImage("novel-1", "evt-abc")).resolves.toBe(true);
		expect(fsMocks.remove).toHaveBeenCalledWith("characters/novel-1/大事记-evt-abc.jpg", { baseDir: 6 });
		expect(fsMocks.remove).toHaveBeenCalledWith("characters/novel-1/大事记-evt-abc.png", { baseDir: 6 });
		expect(fsMocks.remove).toHaveBeenCalledWith("characters/novel-1/大事记-evt-abc.webp", { baseDir: 6 });

		fsMocks.writeFile.mockRejectedValueOnce(new Error("disk full"));
		await expect(persistEventImage("novel-1", "evt-abc", image("event"))).resolves.toBe(false);
		await expect(persistEventImage("novel-1", "evt-abc", "not-a-data-url")).resolves.toBe(false);
	});

	it("手动落盘时清理旧版按小说名分目录的照片残留", async () => {
		fsMocks.exists.mockResolvedValue(true);
		await removeLegacyCharacterImageDir("novel-1", "星河");
		expect(fsMocks.remove).toHaveBeenCalledWith("characters/星河", {
			baseDir: 6,
			recursive: true,
		});
		vi.clearAllMocks();
		fsMocks.exists.mockResolvedValue(true);
		await removeLegacyCharacterImageDir("abc", "abc");
		expect(fsMocks.remove).not.toHaveBeenCalled();
	});
});
