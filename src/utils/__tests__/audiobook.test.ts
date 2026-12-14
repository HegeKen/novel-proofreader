// ============================================================
// 有声书工具函数单元测试
// ============================================================
import { describe, expect, it } from "vitest";
import type { CharacterInfo } from "../../types";
import {
	applyDialectLabel,
	applyEmotionAnalysis,
	applyEmotionTag,
	buildAudiobookSegments,
	buildSceneAssignments,
	buildSegmentsFromAnalysis,
	buildSegmentsFromAnalysisDetailed,
	canonicalSpeaker,
	chunkParagraphsForAI,
	encodeWav,
	formatClock,
	hasSpeakableContent,
	layoutAudiobookTimeline,
	mergeAdjacentSegments,
	normalizeSfxCandidates,
	paragraphTextCoverage,
	resolveSceneTracks,
	sceneParagraphRanges,
	shiftAnalysisIndexes,
	type AmbienceTrack,
	type AudiobookSegment,
} from "../audiobook";

const characters: CharacterInfo[] = [
	{ id: "1", name: "张三", gender: "male", aliases: ["三哥"] },
	{ id: "2", name: "李四", gender: "female" },
];

describe("buildAudiobookSegments", () => {
	it("按段落切分并区分旁白与对白", () => {
		const content = [
			"夜色渐深，雨下得很大。",
			"张三说道：“李四，你在吗？”",
			"李四答道：“我在。”",
		].join("\n");
		const segments = buildAudiobookSegments(content, characters);
		expect(segments.length).toBeGreaterThanOrEqual(3);
		expect(segments[0].paragraphIndex).toBe(0);
		expect(segments[0].type).toBe("narration");
		expect(segments[0].speaker).toBe("旁白");
		expect(segments.some((s) => s.type === "dialogue")).toBe(true);
		expect(segments.map((s) => s.order)).toEqual(segments.map((_, i) => i));
	});

	it("空章节返回空列表", () => {
		expect(buildAudiobookSegments("   \n\n ", characters)).toEqual([]);
	});
});

describe("hasSpeakableContent", () => {
	it("纯标点与空白不可朗读", () => {
		expect(hasSpeakableContent("……")).toBe(false);
		expect(hasSpeakableContent("——！？")).toBe(false);
		expect(hasSpeakableContent("(平静)……")).toBe(false);
		expect(hasSpeakableContent("   ")).toBe(false);
		expect(hasSpeakableContent("")).toBe(false);
	});

	it("含文字或数字时可朗读", () => {
		expect(hasSpeakableContent("夜色渐深。")).toBe(true);
		expect(hasSpeakableContent("(平静)第 3 章")).toBe(true);
	});
});

describe("canonicalSpeaker", () => {
	it("别名归一为角色本名", () => {
		expect(canonicalSpeaker("三哥", characters)).toBe("张三");
		expect(canonicalSpeaker("旁白", characters)).toBe("旁白");
		expect(canonicalSpeaker("路人", characters)).toBe("路人");
	});
});

describe("encodeWav", () => {
	it("生成标准 WAV 头与数据长度", () => {
		const left = new Float32Array([0, 0.5, -0.5, 1]);
		const right = new Float32Array([0, -0.5, 0.5, -1]);
		const buffer = encodeWav(left, right, 24000);
		const view = new DataView(buffer);
		const readString = (offset: number, length: number) =>
			String.fromCharCode(...new Uint8Array(buffer, offset, length));
		expect(readString(0, 4)).toBe("RIFF");
		expect(readString(8, 4)).toBe("WAVE");
		expect(readString(36, 4)).toBe("data");
		expect(view.getUint16(22, true)).toBe(2);
		expect(view.getUint32(24, true)).toBe(24000);
		expect(view.getUint32(40, true)).toBe(left.length * 4);
		expect(buffer.byteLength).toBe(44 + left.length * 4);
	});
});

describe("applyDialectLabel", () => {
	it("为文本补充方言标签", () => {
		expect(applyDialectLabel("你好", "四川话")).toBe("(四川话)你好");
		expect(applyDialectLabel("(小声)你快走", "四川话")).toBe("(四川话,小声)你快走");
		expect(applyDialectLabel("(四川话)你好", "四川话")).toBe("(四川话)你好");
	});
});

describe("applyEmotionTag", () => {
	it("为文本补充情绪与语调标签", () => {
		expect(applyEmotionTag("你好", "温柔", "舒缓")).toBe("(温柔,舒缓)你好");
		expect(applyEmotionTag("你好", "温柔")).toBe("(温柔)你好");
		expect(applyEmotionTag("你好", undefined)).toBe("你好");
		expect(applyEmotionTag("(平静)你好", "温柔", "舒缓")).toBe("(平静)你好");
	});

	it("可与方言标签叠加", () => {
		const tagged = applyDialectLabel(applyEmotionTag("你快走", "焦急", "急促"), "四川话");
		expect(tagged).toBe("(四川话,焦急,急促)你快走");
	});
});

describe("applyEmotionAnalysis", () => {
	const segment = (id: string, paragraphIndex: number, text: string): AudiobookSegment => ({
		id,
		paragraphIndex,
		order: paragraphIndex,
		type: "narration",
		text,
		speaker: "旁白",
		status: "done",
		duration: 1,
	});

	it("按文本匹配回填情绪并记录变更", () => {
		const segments = [segment("a", 0, "夜色渐深。"), segment("b", 1, "他笑了。")];
		const results = new Map([
			[0, { segments: [{ text: "(悲伤,低沉)夜色渐深。", emotion: "悲伤", tone: "低沉", speed: 4 }] }],
			[1, { segments: [{ text: "他笑了。", emotion: "开心", tone: "轻快", speed: 6 }] }],
		]);
		const { segments: next, changedIds } = applyEmotionAnalysis(segments, results);
		expect(next[0].emotion).toBe("悲伤");
		expect(next[0].tone).toBe("低沉");
		expect(next[0].speed).toBe(4);
		expect(next[0].emotionSource).toBe("ai");
		expect(next[1].emotion).toBe("开心");
		expect(changedIds).toEqual(["a", "b"]);
	});

	it("无 AI 结果时保持原样", () => {
		const segments = [segment("a", 0, "夜色渐深。")];
		const { segments: next, changedIds } = applyEmotionAnalysis(segments, new Map());
		expect(next[0].emotion).toBeUndefined();
		expect(changedIds).toEqual([]);
	});
});

describe("buildSegmentsFromAnalysis", () => {
	const content = [
		"夜色渐深，张三推开门：“李四，你在吗？”李四抬头：“我在。”",
		"雨还在下。",
	].join("\n");
	const fallback = buildAudiobookSegments(content, characters);

	it("同一段落按 AI 结果拆分为多角色对白", () => {
		const results = new Map([
			[0, {
				segments: [
					{ type: "narration" as const, speaker: "旁白", text: "(平静,温柔)夜色渐深，张三推开门：", emotion: "平静", tone: "温柔", speed: 5 },
					{ type: "dialogue" as const, speaker: "三哥", text: "(疑惑)李四，你在吗？", emotion: "疑惑", tone: "轻声", speed: 5 },
					{ type: "narration" as const, speaker: "旁白", text: "(平静,自然)李四抬头：", emotion: "平静", tone: "自然", speed: 5 },
					{ type: "dialogue" as const, speaker: "李四", text: "(平静)我在。", emotion: "平静", tone: "温柔", speed: 5 },
				],
			}],
		]);
		const rebuilt = buildSegmentsFromAnalysis(results, fallback, characters);
		const firstParagraph = rebuilt.filter((s) => s.paragraphIndex === 0);
		expect(firstParagraph).toHaveLength(4);
		expect(firstParagraph[0].type).toBe("narration");
		expect(firstParagraph[1].speaker).toBe("张三");
		expect(firstParagraph[1].text).toBe("李四，你在吗？");
		expect(firstParagraph[3].speaker).toBe("李四");
		expect(rebuilt.map((s) => s.order)).toEqual(rebuilt.map((_, i) => i));
	});

	it("AI 丢句时该段落回退本地切分", () => {
		const results = new Map([
			[0, {
				segments: [
					{ type: "narration" as const, speaker: "旁白", text: "(平静)夜色渐深，张三推开门：", emotion: "平静" },
					{ type: "dialogue" as const, speaker: "张三", text: "(疑惑)李四，你在吗？", emotion: "疑惑" },
				],
			}],
		]);
		const report = buildSegmentsFromAnalysisDetailed(results, fallback, characters);
		expect(report.restoredParagraphs).toBe(1);
		expect(report.segments.filter((s) => s.paragraphIndex === 0).map((s) => s.id))
			.toEqual(fallback.filter((s) => s.paragraphIndex === 0).map((s) => s.id));
	});

	it("过滤 AI 返回的纯标点片段", () => {
		const localFallback = buildAudiobookSegments("夜色渐深。", characters);
		const results = new Map([
			[0, {
				segments: [
					{ type: "narration" as const, speaker: "旁白", text: "……", emotion: "平静" },
					{ type: "narration" as const, speaker: "旁白", text: "——", emotion: "平静" },
					{ type: "narration" as const, speaker: "旁白", text: "夜色渐深。", emotion: "平静" },
				],
			}],
		]);
		const rebuilt = buildSegmentsFromAnalysis(results, localFallback, characters);
		expect(rebuilt.every((segment) => hasSpeakableContent(segment.text))).toBe(true);
		expect(rebuilt.some((segment) => segment.text === "……" || segment.text === "——")).toBe(false);
	});

	it("带入情绪置信度与音效候选", () => {
		const localFallback = buildAudiobookSegments("夜色渐深。", characters);
		const results = new Map([
			[0, {
				segments: [
					{
						type: "narration" as const,
						speaker: "旁白",
						text: "(平静)夜色渐深。",
						emotion: "平静",
						emotionConfidence: 0.83,
						tone: "温柔",
						speed: 5,
						sfx: [{ category: "nature", query: "雨声", confidence: 0.9, position: "during", duration: 8, reason: "雨夜" }],
					},
				],
			}],
		]);
		const rebuilt = buildSegmentsFromAnalysis(results, localFallback, characters);
		const first = rebuilt.find((s) => s.paragraphIndex === 0);
		expect(first?.emotionConfidence).toBe(0.83);
		expect(first?.sfxCandidates?.[0]).toMatchObject({
			category: "nature",
			query: "雨声",
			confidence: 0.9,
			position: "during",
			duration: 8,
			reason: "雨夜",
		});
	});

	it("无 AI 结果的段落回退本地切分", () => {
		const rebuilt = buildSegmentsFromAnalysis(new Map(), fallback, characters);
		expect(rebuilt.map((s) => s.id)).toEqual(fallback.map((s) => s.id));
	});
});

describe("chunkParagraphsForAI", () => {
	it("按段落数上限分批且保持段落完整", () => {
		const paragraphs = Array.from({ length: 10 }, (_, i) => `第${i}段。`);
		const ranges = chunkParagraphsForAI(paragraphs, 10000, 4);
		expect(ranges).toEqual([
			{ start: 0, end: 4 },
			{ start: 4, end: 8 },
			{ start: 8, end: 10 },
		]);
	});

	it("按字数上限分批，单段超限时独立成批", () => {
		const paragraphs = ["一".repeat(30), "二".repeat(10), "三".repeat(5)];
		const ranges = chunkParagraphsForAI(paragraphs, 20, 10);
		expect(ranges).toEqual([
			{ start: 0, end: 1 },
			{ start: 1, end: 3 },
		]);
	});

	it("空章节返回空数组", () => {
		expect(chunkParagraphsForAI([])).toEqual([]);
	});
});

describe("shiftAnalysisIndexes", () => {
	it("相对编号换算为绝对编号", () => {
		const shifted = shiftAnalysisIndexes(new Map([[0, "a"], [1, "b"]]), 5, 2);
		expect([...shifted.entries()]).toEqual([[5, "a"], [6, "b"]]);
	});

	it("绝对编号保持不变，超出批次范围的结果丢弃", () => {
		const shifted = shiftAnalysisIndexes(new Map([[5, "a"], [9, "x"]]), 5, 2);
		expect([...shifted.entries()]).toEqual([[5, "a"]]);
	});
});

describe("paragraphTextCoverage", () => {
	it("文本一致时覆盖率约为 1", () => {
		expect(paragraphTextCoverage("夜色渐深。", ["夜色渐深。"])).toBe(1);
		expect(paragraphTextCoverage("夜色渐深：“走吧。”", ["(平静)夜色渐深：", "(平静)走吧。"])).toBe(1);
	});

	it("丢句覆盖率低于下限，重复输出高于上限", () => {
		expect(paragraphTextCoverage("张三抬头看了一眼窗外。", ["张三抬头。"])).toBeLessThan(0.9);
		expect(paragraphTextCoverage("夜色渐深。", ["夜色渐深。", "夜色渐深。"])).toBeGreaterThan(1.15);
	});
});

describe("mergeAdjacentSegments", () => {
	const makeSegment = (overrides: Partial<AudiobookSegment>): AudiobookSegment => ({
		id: "s",
		paragraphIndex: 0,
		order: 0,
		type: "narration",
		text: "文本。",
		speaker: "旁白",
		status: "pending",
		emotion: "平静",
		tone: "自然",
		speed: 5,
		...overrides,
	});

	it("合并同段落内同角色同标注的相邻片段", () => {
		const merged = mergeAdjacentSegments([
			makeSegment({ id: "a", text: "第一句。" }),
			makeSegment({ id: "b", text: "第二句。" }),
		]);
		expect(merged).toHaveLength(1);
		expect(merged[0].id).toBe("a");
		expect(merged[0].text).toBe("第一句。第二句。");
	});

	it("跨段落、标注不同或超出长度上限时不合并", () => {
		const acrossParagraph = mergeAdjacentSegments([
			makeSegment({ id: "a" }),
			makeSegment({ id: "b", paragraphIndex: 1 }),
		]);
		expect(acrossParagraph).toHaveLength(2);

		const differentEmotion = mergeAdjacentSegments([
			makeSegment({ id: "a" }),
			makeSegment({ id: "b", emotion: "愤怒" }),
		]);
		expect(differentEmotion).toHaveLength(2);

		const tooLong = mergeAdjacentSegments([
			makeSegment({ id: "a", text: "一".repeat(300) }),
			makeSegment({ id: "b", text: "二".repeat(300) }),
		], 500);
		expect(tooLong).toHaveLength(2);
	});
});

describe("normalizeSfxCandidates", () => {
	it("过滤无检索词的候选、去重、按置信度降序并限制 3 项", () => {
		const result = normalizeSfxCandidates([
			{ category: "nature", confidence: 0.99 },
			{ category: "nature", query: "雨声", confidence: 0.72 },
			{ category: "nature", query: "雷声", confidence: "0.9" },
			{ category: "nature", query: "雨声", confidence: 0.85 },
			{ category: "nature", query: "风声", confidence: 0.4 },
			{ category: "stuff", query: "篝火", confidence: 0.3 },
		]);
		expect(result.map((c) => c.query)).toEqual(["雷声", "雨声", "风声"]);
		expect(result[1].confidence).toBe(0.85);
	});

	it("非法位置回退 during，百分制置信度归一化，时长限制在 1-30 秒", () => {
		const [candidate] = normalizeSfxCandidates([
			{ category: "nature", query: "雨声", confidence: 88, position: "chapter", duration: 99 },
		]);
		expect(candidate.confidence).toBe(0.88);
		expect(candidate.position).toBe("during");
		expect(candidate.duration).toBe(30);
	});

	it("非数组或无有效字段时返回空数组", () => {
		expect(normalizeSfxCandidates(undefined)).toEqual([]);
		expect(normalizeSfxCandidates([{ category: "nature", query: "雨声" }])).toEqual([]);
	});
});


describe("formatClock", () => {
	it("格式化为 mm:ss", () => {
		expect(formatClock(0)).toBe("00:00");
		expect(formatClock(65)).toBe("01:05");
		expect(formatClock(3599)).toBe("59:59");
	});
});

describe("layoutAudiobookTimeline", () => {
	const rate = 1000;
	const speechLengths = [1000, 2000];
	const paragraphs = [0, 1];
	const gapFrames = 100;
	const tailFrames = 50;

	function makeTrack(overrides: Partial<AmbienceTrack>): AmbienceTrack {
		return {
			id: "track",
			presetId: "rain",
			volume: 0.22,
			fadeIn: 1,
			fadeOut: 2,
			...overrides,
		};
	}

	it("无位置信息时按整章铺底并保持原有时间轴", () => {
		const timeline = layoutAudiobookTimeline(
			speechLengths,
			paragraphs,
			gapFrames,
			[makeTrack({ presetId: "wind" })],
			tailFrames,
			rate,
		);
		expect(timeline.totalFrames).toBe(3150);
		expect(timeline.segments).toEqual([
			{ start: 0, length: 1000 },
			{ start: 1100, length: 2000 },
		]);
		expect(timeline.ambiences).toHaveLength(1);
		expect(timeline.ambiences[0].start).toBe(0);
		expect(timeline.ambiences[0].end).toBe(3150);
	});

	it("段首插入会先占一段独立时长，再开始该段朗读", () => {
		const timeline = layoutAudiobookTimeline(
			speechLengths,
			paragraphs,
			gapFrames,
			[makeTrack({ position: "before", paragraphIndex: 1, duration: 4 })],
			tailFrames,
			rate,
		);
		expect(timeline.segments[1].start).toBe(5100);
		expect(timeline.totalFrames).toBe(7150);
		const placement = timeline.ambiences[0];
		expect(placement.standalone).toBe(true);
		expect(placement.start).toBe(1100);
		expect(placement.end).toBe(5100);
	});

	it("段尾插入在段落朗读结束后展开", () => {
		const timeline = layoutAudiobookTimeline(
			speechLengths,
			paragraphs,
			gapFrames,
			[makeTrack({ position: "after", paragraphIndex: 0, duration: 2 })],
			tailFrames,
			rate,
		);
		expect(timeline.ambiences[0].start).toBe(1000);
		expect(timeline.ambiences[0].end).toBe(3000);
		expect(timeline.segments[1].start).toBe(3100);
	});

	it("段中叠加覆盖锚定段落（含跨段）的朗读区间", () => {
		const timeline = layoutAudiobookTimeline(
			speechLengths,
			paragraphs,
			gapFrames,
			[makeTrack({ position: "during", paragraphIndex: 0, paragraphSpan: 2 })],
			tailFrames,
			rate,
		);
		const placement = timeline.ambiences[0];
		expect(placement.standalone).toBe(false);
		expect(placement.start).toBe(0);
		expect(placement.end).toBe(3100);
		expect(timeline.totalFrames).toBe(3150);
	});

	it("无效锚定段落不会影响时间轴", () => {
		const timeline = layoutAudiobookTimeline(
			speechLengths,
			paragraphs,
			gapFrames,
			[makeTrack({ position: "before", paragraphIndex: 99, duration: 4 })],
			tailFrames,
			rate,
		);
		expect(timeline.totalFrames).toBe(3150);
		expect(timeline.ambiences).toHaveLength(0);
	});

	it("同一角色连续朗读使用更短停顿，换角色恢复完整停顿", () => {
		const timeline = layoutAudiobookTimeline(
			[1000, 1000, 1000],
			[0, 1, 2],
			400,
			[],
			0,
			rate,
			{ speakers: ["旁白", "旁白", "张三"], sameSpeakerGapFrames: 200 },
		);
		expect(timeline.segments.map((segment) => segment.start)).toEqual([0, 1200, 2600]);
	});
});

describe("sceneParagraphRanges", () => {
	it("按连续段落合并为区间", () => {
		const ranges = sceneParagraphRanges("scene-a", {
			1: "scene-a",
			2: "scene-a",
			5: "scene-a",
			6: "scene-a",
			7: "scene-b",
		});
		expect(ranges).toEqual([
			{ start: 1, end: 2 },
			{ start: 5, end: 6 },
		]);
	});

	it("场景没有任何段落时返回空数组", () => {
		expect(sceneParagraphRanges("scene-x", { 0: "scene-a" })).toEqual([]);
	});
});

describe("buildSceneAssignments", () => {
	const makeId = (() => {
		let n = 0;
		return () => `scene-${++n}`;
	})();

	it("同名场景只创建一次，未识别段落跳过", () => {
		const result = buildSceneAssignments(
			[
				{ index: 0, scene: "咖啡厅", sceneNote: "午后，人声低语" },
				{ index: 1, scene: "咖啡厅" },
				{ index: 2, scene: "雨夜小巷", sceneNote: "雨声淅沥" },
				{ index: 3, scene: "" },
			],
			[],
			makeId,
		);
		expect(result).not.toBeNull();
		expect(result!.created).toBe(2);
		expect(result!.scenes.map((scene) => scene.name)).toEqual(["咖啡厅", "雨夜小巷"]);
		expect(result!.scenes[0].note).toBe("午后，人声低语");
		expect(result!.paragraphScenes).toEqual({
			0: result!.scenes[0].id,
			1: result!.scenes[0].id,
			2: result!.scenes[1].id,
		});
	});

	it("复用已有同名场景 id 并保留原场景列表", () => {
		const existing = [{ id: "old-cafe", name: "咖啡厅", note: "旧备注" }];
		const result = buildSceneAssignments(
			[
				{ index: 0, scene: " 咖啡厅 " },
				{ index: 1, scene: "天台" },
			],
			existing,
			makeId,
		);
		expect(result!.scenes[0]).toEqual(existing[0]);
		expect(result!.paragraphScenes[0]).toBe("old-cafe");
		expect(result!.created).toBe(1);
	});

	it("全部段落没有场景名时返回 null", () => {
		expect(
			buildSceneAssignments(
				[{ index: 0, scene: "" }, { index: 1 }],
				[],
				makeId,
			),
		).toBeNull();
	});
});

describe("resolveSceneTracks", () => {
	const baseTrack: AmbienceTrack = {
		id: "t1",
		presetId: "sd-1",
		volume: 0.3,
		fadeIn: 1,
		fadeOut: 1,
		remote: { id: "1", name: "咖啡厅", url: "https://example.com/a.mp3", duration: 30 },
	};

	it("把场景音轨展开为按段落定位的 during 音轨", () => {
		const result = resolveSceneTracks(
			[{ ...baseTrack, sceneId: "scene-a" }],
			{ 2: "scene-a", 3: "scene-a", 4: "scene-a" },
		);
		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({
			id: "t1",
			sceneId: "scene-a",
			position: "during",
			paragraphIndex: 2,
			paragraphSpan: 3,
			volume: 0.3,
		});
	});

	it("不连续的场景段落拆成多条音轨", () => {
		const result = resolveSceneTracks(
			[{ ...baseTrack, sceneId: "scene-a" }],
			{ 1: "scene-a", 2: "scene-a", 5: "scene-a" },
		);
		expect(result.map((track) => [track.id, track.paragraphIndex, track.paragraphSpan])).toEqual([
			["t1", 1, 2],
			["t1:1", 5, 1],
		]);
	});

	it("非场景音轨原样保留，场景无段落时忽略", () => {
		const plain = { ...baseTrack, id: "plain" };
		const orphan = { ...baseTrack, id: "orphan", sceneId: "scene-none" };
		const result = resolveSceneTracks([plain, orphan], { 0: "scene-a" });
		expect(result).toEqual([plain]);
	});
});
