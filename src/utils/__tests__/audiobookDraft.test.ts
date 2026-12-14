// ============================================================
// 有声书草稿校验与预览工具测试
// ============================================================
import { describe, expect, it } from "vitest";
import {
	AUDIOBOOK_DRAFT_SCHEMA_VERSION,
	buildDraftPreview,
	truncateDraftPreview,
	validateAudiobookDraft,
	validateAudiobookProject,
} from "../audiobookDraftStore";

function makeProject(overrides: Record<string, unknown> = {}) {
	return {
		novelId: "novel-1",
		chapterIndex: 2,
		chapterTitle: "第三章 夜行",
		segments: [
			{
				id: "seg-1",
				paragraphIndex: 0,
				order: 0,
				type: "narration",
				text: "  夜色沉沉，山道上没有人。 ",
				speaker: "旁白",
				status: "done",
				speed: 99,
				duration: 3.2,
			},
			{
				id: "seg-2",
				paragraphIndex: 0,
				order: 1,
				type: "dialogue",
				text: "谁在那里？",
				speaker: "林三",
				status: "generating",
				emotion: "紧张",
				emotionSource: "ai",
			},
		],
		ambience: [
			{
				id: "amb-1",
				presetId: "night-wind",
				volume: 3,
				fadeIn: -1,
				fadeOut: 2,
				position: "during",
				paragraphIndex: 0,
			},
		],
		gapMs: 9999,
		confirmed: true,
		updatedAt: 1700000000000,
		...overrides,
	};
}

function makeDraft(overrides: Record<string, unknown> = {}) {
	const project = makeProject();
	return {
		id: "draft-1",
		novelId: "novel-1",
		chapterIndex: 2,
		chapterTitle: "第三章 夜行",
		preview: "夜色沉沉",
		segmentCount: 2,
		doneCount: 1,
		mode: "manual",
		schemaVersion: AUDIOBOOK_DRAFT_SCHEMA_VERSION,
		createdAt: 1700000000000,
		updatedAt: 1700000100000,
		project,
		...overrides,
	};
}

describe("validateAudiobookProject", () => {
	it("接受合法项目并清洗数值与中断状态", () => {
		const result = validateAudiobookProject(makeProject());
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.project.segments[0].speed).toBe(10);
		expect(result.project.segments[0].text).toBe("  夜色沉沉，山道上没有人。 ");
		expect(result.project.segments[1].status).toBe("pending");
		expect(result.project.segments[1].emotionSource).toBe("ai");
		expect(result.project.ambience[0].volume).toBe(1);
		expect(result.project.ambience[0].fadeIn).toBe(0);
		expect(result.project.gapMs).toBe(5000);
	});

	it("缺少配音片段时返回错误", () => {
		const result = validateAudiobookProject(makeProject({ segments: undefined }));
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error).toContain("配音片段");
	});

	it("片段缺少必要字段时返回错误", () => {
		const project = makeProject();
		const broken = {
			...project,
			segments: [{ ...project.segments[0], speaker: undefined }],
		};
		const result = validateAudiobookProject(broken);
		expect(result.ok).toBe(false);
	});

	it("环境音缺少预设标识时返回错误", () => {
		const project = makeProject();
		const broken = {
			...project,
			ambience: [{ id: "amb-1", volume: 0.2 }],
		};
		const result = validateAudiobookProject(broken);
		expect(result.ok).toBe(false);
	});

	it("非对象输入返回错误", () => {
		expect(validateAudiobookProject(null).ok).toBe(false);
		expect(validateAudiobookProject("draft").ok).toBe(false);
	});
});

describe("validateAudiobookDraft", () => {
	it("接受合法草稿并重算片段统计", () => {
		const result = validateAudiobookDraft(makeDraft());
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.draft.segmentCount).toBe(2);
		expect(result.draft.doneCount).toBe(1);
		expect(result.draft.schemaVersion).toBe(AUDIOBOOK_DRAFT_SCHEMA_VERSION);
	});

	it("拒绝版本高于当前应用的草稿", () => {
		const result = validateAudiobookDraft(
			makeDraft({ schemaVersion: AUDIOBOOK_DRAFT_SCHEMA_VERSION + 1 }),
		);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error).toContain("高于当前应用");
	});

	it("拒绝章节信息不一致的草稿", () => {
		const result = validateAudiobookDraft(makeDraft({ chapterIndex: 5 }));
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error).toContain("章节");
	});

	it("拒绝缺少项目数据的草稿", () => {
		const result = validateAudiobookDraft(makeDraft({ project: undefined }));
		expect(result.ok).toBe(false);
	});
});

describe("草稿预览", () => {
	it("拼接前几个片段并压缩空白", () => {
		const result = validateAudiobookProject(makeProject());
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(buildDraftPreview(result.project)).toBe(
			"夜色沉沉，山道上没有人。 谁在那里？",
		);
	});

	it("超长文本截断并追加省略号", () => {
		const text = truncateDraftPreview("甲".repeat(30), 10);
		expect(text).toBe(`${"甲".repeat(10)}…`);
	});
});
