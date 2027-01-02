// ============================================================
// App 全量备份数据清单与本地存储恢复测试
// ============================================================
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	isCharacterCoverDocumentPath,
	isCharacterEventImageDocumentPath,
	isCharacterImageDocumentPath,
	parseAppBackupData,
	replaceBackupLocalStorage,
	type AppBackupData,
} from "../appBackup";

vi.mock("../version", () => ({ getCurrentVersion: async () => "0.22.0" }));

function validBackup(): AppBackupData {
	return {
		format: "novel-proofreader-full-backup",
		version: 1,
		createdAt: "2026-12-07T00:00:00.000Z",
		appVersion: "0.22.0",
		localStorage: {
			"novel-proofreader-ui": '{"state":{"theme":"dark"},"version":1}',
			"novel-proofreader-word-replacement": '{"state":{"groups":[]},"version":0}',
			proofreader_has_visited: "true",
		},
		secureStorage: { "apiKey-deepseek": "secret" },
		novelTexts: { "novel:测试小说": "第一章\n正文" },
		documents: {
			"novels/测试小说.txt": "第一章\n正文",
			"characters/测试小说-characters.json": "[]",
		},
	};
}

describe("parseAppBackupData", () => {
	it("接受完整的全量备份数据", () => {
		const result = parseAppBackupData(JSON.stringify(validBackup()));
		expect(result.novelTexts["novel:测试小说"]).toContain("正文");
		expect(result.secureStorage["apiKey-deepseek"]).toBe("secret");
	});

	it("接受按小说目录拆分的正文路径", () => {
		const backup = validBackup();
		backup.documents = {
			"novels/novel-1/测试小说.txt": "第一章\n正文",
			"characters/novel-1/characters.json": "[]",
		};
		expect(parseAppBackupData(JSON.stringify(backup)).documents["novels/novel-1/测试小说.txt"]).toContain("正文");
	});

	it("接受按 novelId 目录与角色名-类别保存的新图片备份", () => {
		const backup = validBackup();
		const imagePath = "characters/novel-1/林雪-半身照.jpg";
		const coverPath = "characters/novel-1/封面.jpg";
		backup.documents[imagePath] = "AAAA";
		backup.documents[coverPath] = "BBBB";
		const parsed = parseAppBackupData(JSON.stringify(backup));
		expect(parsed.documents[imagePath]).toBe("AAAA");
		expect(parsed.documents[coverPath]).toBe("BBBB");
		expect(isCharacterImageDocumentPath(imagePath)).toBe(true);
		expect(isCharacterImageDocumentPath("characters/novel-1/林雪-当前头像.png")).toBe(true);
		expect(isCharacterImageDocumentPath("characters/novel-1/其他文件.jpg")).toBe(false);
		expect(isCharacterCoverDocumentPath(coverPath)).toBe(true);
	});

	it("接受事件配图独立文件备份，并拒绝非法事件文件名", () => {
		const backup = validBackup();
		const eventImagePath = "characters/novel-1/大事记-evt-1.jpg";
		backup.documents[eventImagePath] = "AAAA";
		const parsed = parseAppBackupData(JSON.stringify(backup));
		expect(parsed.documents[eventImagePath]).toBe("AAAA");
		expect(isCharacterEventImageDocumentPath(eventImagePath)).toBe(true);
		expect(isCharacterEventImageDocumentPath("characters/novel-1/大事记-.jpg")).toBe(false);
		expect(isCharacterEventImageDocumentPath("characters/../大事记-evt-1.jpg")).toBe(false);
		expect(isCharacterEventImageDocumentPath("characters/novel-1/大事记-evt-1.txt")).toBe(false);
		expect(isCharacterEventImageDocumentPath("characters/novel-1/其他-照片.jpg")).toBe(false);

		const badBackup = validBackup();
		badBackup.documents["characters/evil/大事记-bad/../../x.jpg"] = "AAAA";
		expect(() => parseAppBackupData(JSON.stringify(badBackup))).toThrow();
	});

	it("兼容旧版按小说与角色分类保存的图片备份", () => {
		const backup = validBackup();
		const imagePath = "characters/星河/林雪/半身照.jpg";
		backup.documents[imagePath] = "AAAA";
		expect(parseAppBackupData(JSON.stringify(backup)).documents[imagePath]).toBe("AAAA");
		expect(isCharacterImageDocumentPath(imagePath)).toBe(true);
		expect(isCharacterImageDocumentPath("characters/星河/林雪/其他文件.jpg")).toBe(false);
	});

	it("拒绝不支持的版本", () => {
		const backup = { ...validBackup(), version: 2 };
		expect(() => parseAppBackupData(JSON.stringify(backup))).toThrow("版本不受支持");
	});

	it("拒绝路径穿越和环境访问令牌", () => {
		const traversal = validBackup();
		traversal.documents["novels/../../outside.txt"] = "bad";
		expect(() => parseAppBackupData(JSON.stringify(traversal))).toThrow("不安全");

		const authToken = validBackup();
		authToken.localStorage["proofreader-auth-token"] = "server-token";
		expect(() => parseAppBackupData(JSON.stringify(authToken))).toThrow("不属于本应用");
	});
});

describe("replaceBackupLocalStorage", () => {
	beforeEach(() => localStorage.clear());

	it("替换应用设置但保留环境数据", () => {
		localStorage.setItem("novel-proofreader-ui", "old");
		localStorage.setItem("novel-proofreader-novels", "old-novels");
		localStorage.setItem("proofreader-auth-token", "server-token");
		localStorage.setItem("secure-apiKey-deepseek", "encrypted");
		localStorage.setItem("unrelated-key", "unrelated");

		replaceBackupLocalStorage({
			"novel-proofreader-ui": "new-ui",
			"novel-proofreader-word-replacement": "new-words",
		});

		expect(localStorage.getItem("novel-proofreader-ui")).toBe("new-ui");
		expect(localStorage.getItem("novel-proofreader-novels")).toBeNull();
		expect(localStorage.getItem("novel-proofreader-word-replacement")).toBe("new-words");
		expect(localStorage.getItem("proofreader-auth-token")).toBe("server-token");
		expect(localStorage.getItem("secure-apiKey-deepseek")).toBe("encrypted");
		expect(localStorage.getItem("unrelated-key")).toBe("unrelated");
	});
});
