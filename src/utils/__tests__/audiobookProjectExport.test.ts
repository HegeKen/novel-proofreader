// ============================================================
// 剪辑工程导出（FCP 7 XML）单元测试
// ============================================================
import { describe, expect, it } from "vitest";
import { layoutAudiobookTimeline, type AmbienceTrack } from "../audiobook";
import { buildXmeml, detectAudioExtension, type XmemlMedia } from "../audiobookProjectExport";

const RATE = 24000;

function makeMedia(fileName: string, durationSeconds: number): XmemlMedia {
	return {
		fileName,
		pathUrl: `file:///tmp/media/${fileName}`,
		durationSeconds,
		sampleRate: RATE,
		channels: 1,
	};
}

function makeChapterTrack(): AmbienceTrack {
	return {
		id: "amb1",
		volume: 0.5,
		fadeIn: 1,
		fadeOut: 2,
		position: "chapter",
		remote: { id: "r1", name: "雨声", url: "https://example.com/rain.mp3", duration: 5 },
	};
}

function makeTimeline() {
	// 2 段配音（2s + 3s），段间 0.1s，片尾 0.6s → 总长 5.7s
	return layoutAudiobookTimeline(
		[2 * RATE, 3 * RATE],
		[0, 1],
		0.1 * RATE,
		[makeChapterTrack()],
		0.6 * RATE,
		RATE,
	);
}

function buildTestXml() {
	return buildXmeml({
		sequenceName: "第一章 & 雨夜",
		speech: [
			{ media: makeMedia("V001_旁白.wav", 2), speaker: "旁白", narration: true },
			{ media: makeMedia("V002_张三.wav", 3), speaker: "张三", narration: false },
		],
		ambienceMedia: { amb1: makeMedia("S01_雨声.mp3", 5) },
		ambienceNames: { amb1: "雨声" },
		timeline: makeTimeline(),
	});
}

describe("buildXmeml", () => {
	it("生成合法的 xmeml 骨架与序列信息", () => {
		const xml = buildTestXml();
		expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
		expect(xml).toContain("<!DOCTYPE xmeml>");
		expect(xml).toContain('<xmeml version="5">');
		expect(xml).toContain("<timebase>25</timebase>");
		expect(xml).toContain("<ntsc>FALSE</ntsc>");
		// 5.7s × 25fps = 142.5 → 143 帧
		expect(xml).toContain("<duration>143</duration>");
		// 序列名中的 & 必须转义
		expect(xml).toContain("<name>第一章 &amp; 雨夜</name>");
		// Resolve 兼容性：补空视频轨，且 FCP 7 的 track 不允许 name 子元素
		expect(xml).toContain("<video>");
		expect(xml).toContain("<width>1920</width>");
		expect(xml).not.toMatch(/<track>\s*<name>/);
	});

	it("旁白与对白分轨，clip 位置与源时长一致", () => {
		const xml = buildTestXml();
		// 轨道语义通过 clipitem 名称体现
		expect(xml).toContain("<name>001 旁白</name>");
		expect(xml).toContain("<name>002 张三</name>");
		// 共 4 条轨：1 空视频轨 + 3 音频轨（旁白、对白、环境音）
		expect(xml.match(/<track>/g)).toHaveLength(4);
		// 段 1：0 → 50 帧（2s）
		expect(xml).toMatch(/<start>0<\/start>\s*<end>50<\/end>\s*<in>0<\/in>\s*<out>50<\/out>/);
		// 段 2：2.1s → 53 帧，5.1s → 127 帧（帧率换算的浮点量化），out 74 帧
		expect(xml).toMatch(/<start>53<\/start>\s*<end>127<\/end>\s*<in>0<\/in>\s*<out>74<\/out>/);
		expect(xml).toContain("<pathurl>file:///tmp/media/V001_旁白.wav</pathurl>");
	});

	it("环境音独立轨道，超长区间按源时长循环切分并引用同一 file", () => {
		const xml = buildTestXml();
		expect(xml).toContain("<name>雨声</name>");
		// 整章 143 帧，源音效 5s=125 帧 → 两段 clip：125 + 18
		expect(xml).toMatch(/<start>0<\/start>\s*<end>125<\/end>/);
		expect(xml).toMatch(/<start>125<\/start>\s*<end>143<\/end>/);
		// 第二次引用同一媒体时使用自闭合 file 标签
		expect(xml).toMatch(/<file id="file-3"\/>/);
		// 完整定义的 file 只出现一次
		expect(xml.match(/<file id="file-3">/g)).toHaveLength(1);
	});

	it("环境音带音量与淡入淡出关键帧", () => {
		const xml = buildTestXml();
		expect(xml).toContain("<effectid>audiolevels</effectid>");
		// 首个环境音 clip：0 → 0，25 帧（1s 淡入）→ 0.5
		expect(xml).toMatch(/<when>0<\/when>\s*<value>0<\/value>/);
		expect(xml).toMatch(/<when>25<\/when>\s*<value>0.5<\/value>/);
		// 末尾 clip：淡出区间比 clip 还短时退化为整段淡出，末帧归零
		expect(xml).toMatch(/<when>18<\/when>\s*<value>0<\/value>/);
	});
});

describe("detectAudioExtension", () => {
	it("按文件头识别常见容器", () => {
		const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
		expect(detectAudioExtension(wav.buffer)).toBe("wav");
		const id3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0, 0]);
		expect(detectAudioExtension(id3.buffer)).toBe("mp3");
		const mp3Frame = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 0, 0, 0, 0]);
		expect(detectAudioExtension(mp3Frame.buffer)).toBe("mp3");
		const m4a = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
		expect(detectAudioExtension(m4a.buffer)).toBe("m4a");
		expect(detectAudioExtension(new Uint8Array(16).buffer)).toBe("wav");
	});
});
