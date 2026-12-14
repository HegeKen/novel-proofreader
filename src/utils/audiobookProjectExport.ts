// ============================================================
// 有声书剪辑工程导出 — 生成 FCP 7 XML（xmeml v5）多轨时间轴
// Premiere Pro / DaVinci Resolve 均可直接导入，配音与环境音分轨，
// 保留音量与淡入淡出关键帧；媒体文件随工程一起落盘（Web 端打包 ZIP）
// ============================================================
import { save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { strToU8, zipSync } from "fflate";
import {
	AUDIOBOOK_SAMPLE_RATE,
	AUDIOBOOK_SAME_SPEAKER_GAP_RATIO,
	layoutAudiobookTimeline,
	type AmbienceTrack,
	type AudiobookSegment,
	type AudiobookTimeline,
} from "./audiobook";
import { logger } from "./logger";

/** 工程时间轴帧率（PR / 达芬奇通用，非 NTSC） */
const PROJECT_FPS = 25;
/** 与混音一致的片尾留白 */
const TAIL_SECONDS = 0.6;

/** 单个媒体文件在工程中的描述 */
export interface XmemlMedia {
	/** 磁盘文件名（含扩展名） */
	fileName: string;
	/** file:// URL（桌面端为绝对路径，ZIP 内为相对路径） */
	pathUrl: string;
	/** 源媒体时长（秒） */
	durationSeconds: number;
	sampleRate: number;
	channels: number;
}

export interface BuildXmemlOptions {
	sequenceName: string;
	/** 与 timeline.segments 一一对应的配音媒体 */
	speech: Array<{ media: XmemlMedia; speaker: string; narration: boolean }>;
	/** 环境音轨道 id → 媒体（下载失败的轨道不出现在表中） */
	ambienceMedia: Record<string, XmemlMedia>;
	/** 环境音轨道 id → 显示名称 */
	ambienceNames: Record<string, string>;
	timeline: AudiobookTimeline;
	fps?: number;
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function rateXml(fps: number, indent: string): string {
	return `${indent}<rate>\n${indent}\t<timebase>${fps}</timebase>\n${indent}\t<ntsc>FALSE</ntsc>\n${indent}</rate>\n`;
}

/** 把基于采样率的帧位置换算为工程帧 */
function toProjectFrame(frames: number, fps: number): number {
	return Math.round((frames / AUDIOBOOK_SAMPLE_RATE) * fps);
}

interface ClipFrameRange {
	start: number;
	end: number;
	inPoint: number;
	outPoint: number;
}

/** 音量关键帧点（when 为 clip 内相对帧） */
interface LevelKey {
	when: number;
	value: number;
}

/**
 * 计算单个环境音 clip 的音量关键帧。
 * 淡入只作用于区间首个 clip，淡出只作用于末尾 clip，中间 clip 保持恒定音量。
 */
function buildLevelKeys(options: {
	clipLength: number;
	isFirst: boolean;
	isLast: boolean;
	volume: number;
	fadeInFrames: number;
	fadeOutFrames: number;
}): LevelKey[] {
	const { clipLength, isFirst, isLast, volume, fadeInFrames, fadeOutFrames } = options;
	const keys: LevelKey[] = [];
	if (isFirst && fadeInFrames > 0) {
		keys.push({ when: 0, value: 0 });
		keys.push({ when: Math.min(fadeInFrames, clipLength), value: volume });
	} else {
		keys.push({ when: 0, value: volume });
	}
	if (isLast && fadeOutFrames > 0) {
		keys.push({ when: Math.max(0, clipLength - fadeOutFrames), value: volume });
		keys.push({ when: clipLength, value: 0 });
	} else {
		keys.push({ when: clipLength, value: volume });
	}
	// when 去重（淡入淡出极短或 clip 极短时可能重叠），同帧保留后写的值
	const deduped = new Map<number, number>();
	for (const key of keys) {
		deduped.set(Math.max(0, Math.min(clipLength, key.when)), key.value);
	}
	return [...deduped.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([when, value]) => ({ when, value }));
}

function audioLevelsFilterXml(keys: LevelKey[], indent: string): string {
	let xml = `${indent}<filter>\n${indent}\t<effect>\n`;
	xml += `${indent}\t\t<name>Audio Levels</name>\n`;
	xml += `${indent}\t\t<effectid>audiolevels</effectid>\n`;
	xml += `${indent}\t\t<effectcategory>audiolevels</effectcategory>\n`;
	xml += `${indent}\t\t<effecttype>audiolevels</effecttype>\n`;
	xml += `${indent}\t\t<mediatype>audio</mediatype>\n`;
	xml += `${indent}\t\t<parameter>\n`;
	xml += `${indent}\t\t\t<name>Level</name>\n`;
	xml += `${indent}\t\t\t<parameterid>level</parameterid>\n`;
	xml += `${indent}\t\t\t<valuemin>0</valuemin>\n`;
	xml += `${indent}\t\t\t<valuemax>3.98109</valuemax>\n`;
	for (const key of keys) {
		xml += `${indent}\t\t\t<keyframe>\n`;
		xml += `${indent}\t\t\t\t<when>${key.when}</when>\n`;
		xml += `${indent}\t\t\t\t<value>${Number(key.value.toFixed(4))}</value>\n`;
		xml += `${indent}\t\t\t\t<interpolation>linear</interpolation>\n`;
		xml += `${indent}\t\t\t</keyframe>\n`;
	}
	xml += `${indent}\t\t</parameter>\n${indent}\t</effect>\n${indent}</filter>\n`;
	return xml;
}

interface FileRegistry {
	/** fileName → file 元素 id */
	ids: Map<string, string>;
	/** 已完整定义过 file 元素的 fileName */
	defined: Set<string>;
}

function fileXml(media: XmemlMedia, fileId: string, fps: number, full: boolean, indent: string): string {
	if (!full) return `${indent}<file id="${fileId}"/>\n`;
	const duration = Math.max(1, Math.round(media.durationSeconds * fps));
	let xml = `${indent}<file id="${fileId}">\n`;
	xml += `${indent}\t<name>${escapeXml(media.fileName)}</name>\n`;
	xml += `${indent}\t<pathurl>${escapeXml(media.pathUrl)}</pathurl>\n`;
	xml += rateXml(fps, `${indent}\t`);
	xml += `${indent}\t<duration>${duration}</duration>\n`;
	xml += `${indent}\t<media>\n${indent}\t\t<audio>\n`;
	xml += `${indent}\t\t\t<samplecharacteristics>\n`;
	xml += `${indent}\t\t\t\t<depth>16</depth>\n`;
	xml += `${indent}\t\t\t\t<samplerate>${media.sampleRate}</samplerate>\n`;
	xml += `${indent}\t\t\t</samplecharacteristics>\n`;
	xml += `${indent}\t\t\t<channelcount>${media.channels}</channelcount>\n`;
	xml += `${indent}\t\t</audio>\n${indent}\t</media>\n`;
	xml += `${indent}</file>\n`;
	return xml;
}

function clipitemXml(options: {
	clipId: string;
	name: string;
	media: XmemlMedia;
	range: ClipFrameRange;
	fps: number;
	registry: FileRegistry;
	levelKeys?: LevelKey[];
}): string {
	const { clipId, name, media, range, fps, registry, levelKeys } = options;
	let fileId = registry.ids.get(media.fileName);
	if (!fileId) {
		fileId = `file-${registry.ids.size + 1}`;
		registry.ids.set(media.fileName, fileId);
	}
	const full = !registry.defined.has(media.fileName);
	registry.defined.add(media.fileName);
	const sourceDuration = Math.max(1, Math.round(media.durationSeconds * fps));

	let xml = `\t\t\t\t<clipitem id="${clipId}">\n`;
	xml += `\t\t\t\t\t<name>${escapeXml(name)}</name>\n`;
	xml += `\t\t\t\t\t<enabled>TRUE</enabled>\n`;
	xml += `\t\t\t\t\t<duration>${sourceDuration}</duration>\n`;
	xml += rateXml(fps, "\t\t\t\t\t");
	xml += `\t\t\t\t\t<start>${range.start}</start>\n`;
	xml += `\t\t\t\t\t<end>${range.end}</end>\n`;
	xml += `\t\t\t\t\t<in>${range.inPoint}</in>\n`;
	xml += `\t\t\t\t\t<out>${range.outPoint}</out>\n`;
	xml += fileXml(media, fileId, fps, full, "\t\t\t\t\t");
	xml += `\t\t\t\t\t<sourcetrack>\n\t\t\t\t\t\t<mediatype>audio</mediatype>\n\t\t\t\t\t\t<trackindex>1</trackindex>\n\t\t\t\t\t</sourcetrack>\n`;
	if (levelKeys && levelKeys.length > 0) xml += audioLevelsFilterXml(levelKeys, "\t\t\t\t\t");
	xml += `\t\t\t\t</clipitem>\n`;
	return xml;
}

/**
 * 生成 FCP 7 XML（xmeml v5）。
 * 轨道布局：A1 旁白、A2 对白、A3+ 每条环境音独立一轨；
 * 环境音超出源时长时按源时长循环切分为多个 clip，与混音的循环行为一致。
 */
export function buildXmeml(options: BuildXmemlOptions): string {
	const { sequenceName, speech, ambienceMedia, ambienceNames, timeline } = options;
	const fps = options.fps ?? PROJECT_FPS;
	const registry: FileRegistry = { ids: new Map(), defined: new Set() };
	let clipCounter = 0;
	const nextClipId = () => {
		clipCounter += 1;
		return `clip-${clipCounter}`;
	};

	const narrationClips: string[] = [];
	const dialogueClips: string[] = [];
	// 同轨相邻 clip 防重叠：跟踪两条配音轨各自的末尾帧
	let narrationEnd = 0;
	let dialogueEnd = 0;
	timeline.segments.forEach((segment, index) => {
		const item = speech[index];
		if (!item || segment.length <= 0) return;
		let start = toProjectFrame(segment.start, fps);
		let end = Math.max(start + 1, toProjectFrame(segment.start + segment.length, fps));
		const sourceDuration = Math.max(1, Math.round(item.media.durationSeconds * fps));
		const outPoint = Math.min(end - start, sourceDuration);
		end = start + outPoint;
		const clips = item.narration ? narrationClips : dialogueClips;
		// 同轨相邻 clip 防重叠（帧率换算的取整误差最多 1 帧）
		const prevEnd = item.narration ? narrationEnd : dialogueEnd;
		if (start < prevEnd) {
			start = prevEnd;
			end = start + outPoint;
		}
		if (item.narration) narrationEnd = end;
		else dialogueEnd = end;
		clips.push(
			clipitemXml({
				clipId: nextClipId(),
				name: `${String(index + 1).padStart(3, "0")} ${item.speaker}`,
				media: item.media,
				range: { start, end, inPoint: 0, outPoint },
				fps,
				registry,
			}),
		);
	});

	let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5">\n`;
	xml += `\t<sequence id="audiobook-sequence">\n`;
	xml += `\t\t<name>${escapeXml(sequenceName)}</name>\n`;
	xml += `\t\t<duration>${Math.max(1, toProjectFrame(timeline.totalFrames, fps))}</duration>\n`;
	xml += rateXml(fps, "\t\t");
	xml += `\t\t<in>-1</in>\n\t\t<out>-1</out>\n`;
	xml += `\t\t<timecode>\n${rateXml(fps, "\t\t\t")}\t\t\t<string>00:00:00:00</string>\n\t\t\t<frame>0</frame>\n\t\t\t<displayformat>NDF</displayformat>\n\t\t</timecode>\n`;
	xml += `\t\t<media>\n`;
	// Resolve 对纯音频 xmeml 会报「No valid sequences」，补一个空视频轨保证可导入
	xml += `\t\t\t<video>\n`;
	xml += `\t\t\t\t<format>\n\t\t\t\t\t<samplecharacteristics>\n`;
	xml += rateXml(fps, "\t\t\t\t\t\t");
	xml += `\t\t\t\t\t\t<width>1920</width>\n\t\t\t\t\t\t<height>1080</height>\n`;
	xml += `\t\t\t\t\t\t<pixelaspectratio>square</pixelaspectratio>\n`;
	xml += `\t\t\t\t\t\t<anamorphic>FALSE</anamorphic>\n`;
	xml += `\t\t\t\t\t\t<fielddominance>none</fielddominance>\n`;
	xml += `\t\t\t\t\t</samplecharacteristics>\n\t\t\t\t</format>\n`;
	xml += `\t\t\t\t<track>\n\t\t\t\t\t<enabled>TRUE</enabled>\n\t\t\t\t\t<locked>FALSE</locked>\n\t\t\t\t</track>\n`;
	xml += `\t\t\t</video>\n`;
	xml += `\t\t\t<audio>\n`;
	xml += `\t\t\t\t<numChannels>2</numChannels>\n`;
	xml += `\t\t\t\t<format>\n\t\t\t\t\t<samplecharacteristics>\n\t\t\t\t\t\t<depth>16</depth>\n\t\t\t\t\t\t<samplerate>${AUDIOBOOK_SAMPLE_RATE}</samplerate>\n\t\t\t\t\t</samplecharacteristics>\n\t\t\t\t</format>\n`;

	// 注意：FCP 7 的 track 不允许 <name> 子元素，轨道语义通过 clipitem 名称体现
	const appendTrack = (clips: string[]) => {
		if (clips.length === 0) return;
		xml += `\t\t\t\t<track>\n`;
		xml += clips.join("");
		xml += `\t\t\t\t\t<enabled>TRUE</enabled>\n\t\t\t\t\t<locked>FALSE</locked>\n`;
		xml += `\t\t\t\t</track>\n`;
	};
	appendTrack(narrationClips);
	appendTrack(dialogueClips);

	// 环境音：同一轨道 id 的多个 placement 共享一条时间轴轨道，按起点排序
	const ambienceTrackIds: string[] = [];
	for (const placement of timeline.ambiences) {
		if (!ambienceMedia[placement.track.id]) continue;
		if (!ambienceTrackIds.includes(placement.track.id)) ambienceTrackIds.push(placement.track.id);
	}
	for (const trackId of ambienceTrackIds) {
		const placements = timeline.ambiences
			.filter((p) => p.track.id === trackId && p.end > p.start)
			.sort((a, b) => a.start - b.start);
		const clips: string[] = [];
		for (const placement of placements) {
			const media = ambienceMedia[trackId];
			const track = placement.track;
			const seqStart = toProjectFrame(placement.start, fps);
			const seqEnd = Math.max(seqStart + 1, toProjectFrame(placement.end, fps));
			const sourceFrames = Math.max(1, Math.round(media.durationSeconds * fps));
			const totalLength = seqEnd - seqStart;
			const volume = Math.min(1, Math.max(0, track.volume));
			const fadeInFrames = Math.round(Math.max(0, track.fadeIn) * fps);
			const fadeOutFrames = Math.round(Math.max(0, track.fadeOut) * fps);
			let cursor = seqStart;
			let pieceIndex = 0;
			const pieceCount = Math.ceil(totalLength / sourceFrames);
			while (cursor < seqEnd) {
				const length = Math.min(sourceFrames, seqEnd - cursor);
				const levelKeys = buildLevelKeys({
					clipLength: length,
					isFirst: pieceIndex === 0,
					isLast: pieceIndex === pieceCount - 1,
					volume,
					fadeInFrames,
					fadeOutFrames,
				});
				clips.push(
					clipitemXml({
						clipId: nextClipId(),
						name: ambienceNames[trackId] ?? media.fileName,
						media,
						range: { start: cursor, end: cursor + length, inPoint: 0, outPoint: length },
						fps,
						registry,
						levelKeys,
					}),
				);
				cursor += length;
				pieceIndex += 1;
			}
		}
		appendTrack(clips);
	}

	xml += `\t\t\t</audio>\n\t\t</media>\n\t</sequence>\n</xmeml>\n`;
	return xml;
}

/** 根据文件头识别音频容器格式，决定导出扩展名 */
export function detectAudioExtension(buffer: ArrayBuffer): "wav" | "mp3" | "m4a" | "ogg" {
	const bytes = new Uint8Array(buffer.slice(0, 16));
	if (bytes.length >= 12) {
		const ascii = (from: number, to: number) =>
			String.fromCharCode(...bytes.slice(from, to));
		if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
		if (ascii(4, 8) === "ftyp") return "m4a";
		if (ascii(0, 4) === "OggS") return "ogg";
		if (ascii(0, 3) === "ID3") return "mp3";
		if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "mp3";
	}
	return "wav";
}

function sanitizeFilePart(value: string): string {
	return value.replace(/[\\/:*?"<>|]/g, "_").trim() || "音频";
}

/** 大字节数组转 base64（分块避免展开运算符撑爆调用栈） */
function uint8ToBase64(bytes: Uint8Array): string {
	const chunkSize = 0x8000;
	let binary = "";
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

function isTauriRuntime(): boolean {
	return (
		typeof window !== "undefined" &&
		"__TAURI_INTERNALS__" in window &&
		typeof (window as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__?.invoke ===
			"function"
	);
}

export interface ExportAudiobookProjectOptions {
	/** 工程名（不含扩展名） */
	projectName: string;
	segments: AudiobookSegment[];
	/** 已展开场景轨道的环境音列表（与混音输入一致） */
	ambience: AmbienceTrack[];
	gapMs: number;
	getAudio: (segment: AudiobookSegment) => Promise<ArrayBuffer | null>;
	onProgress?: (label: string) => void;
}

export interface ExportAudiobookProjectResult {
	status: "success" | "fallback" | "cancelled";
	/** 因下载失败而跳过的环境音轨道数 */
	skippedAmbience: number;
	/** 导出目标描述（文件路径或 ZIP 文件名） */
	target: string;
}

interface PendingMedia {
	fileName: string;
	data: Uint8Array;
	sampleRate: number;
	channels: number;
	durationSeconds: number;
}

/**
 * 导出 PR / 达芬奇可导入的剪辑工程，统一产出单个 ZIP（XML + media/ 全部媒体）。
 * 桌面 / Android：保存对话框选 ZIP 位置后由 Rust 命令写出（Android 的 SAF content://
 * 无法创建目录写多文件，必须单文件写出）；Web 端直接下载 ZIP。
 * XML 内媒体使用相对路径，解压后若显示离线，重新链接到 media 目录即可。
 */
export async function exportAudiobookProject(
	options: ExportAudiobookProjectOptions,
): Promise<ExportAudiobookProjectResult> {
	const { projectName, segments, ambience, gapMs, getAudio, onProgress } = options;
	if (segments.length === 0) throw new Error("没有可导出的配音片段");
	const missing = segments.filter((s) => s.status !== "done");
	if (missing.length > 0) throw new Error(`还有 ${missing.length} 段未生成，请先完成逐段生成`);
	if (typeof OfflineAudioContext === "undefined") throw new Error("当前运行环境不支持音频解码");

	// ── 1. 解码配音，拿到与混音一致的精确帧数 ──
	const decoder = new OfflineAudioContext(1, 1, AUDIOBOOK_SAMPLE_RATE);
	const speechMedia: PendingMedia[] = [];
	for (let i = 0; i < segments.length; i += 1) {
		onProgress?.(`读取配音 ${i + 1}/${segments.length}`);
		const buffer = await getAudio(segments[i]);
		if (!buffer) throw new Error(`第 ${i + 1} 段音频缺失，请重新生成`);
		let decoded: AudioBuffer;
		try {
			decoded = await decoder.decodeAudioData(buffer.slice(0));
		} catch {
			throw new Error(`第 ${i + 1} 段音频解码失败，请重新生成该段`);
		}
		const extension = detectAudioExtension(buffer);
		const fileName = `V${String(i + 1).padStart(3, "0")}_${sanitizeFilePart(segments[i].speaker)}.${extension}`;
		speechMedia.push({
			fileName,
			data: new Uint8Array(buffer),
			sampleRate: decoded.sampleRate,
			channels: decoded.numberOfChannels,
			durationSeconds: decoded.duration,
		});
	}

	// ── 2. 拉取环境音原始 MP3（保留源文件，不重编码） ──
	const ambienceMediaPending = new Map<string, PendingMedia>();
	const ambienceNames: Record<string, string> = {};
	let skippedAmbience = 0;
	const seenTrackIds = new Set<string>();
	for (const track of ambience) {
		if (seenTrackIds.has(track.id)) continue;
		seenTrackIds.add(track.id);
		const remote = track.remote;
		if (!remote?.url) continue;
		ambienceNames[track.id] = remote.name || "环境音";
		try {
			onProgress?.(`下载音效「${remote.name}」`);
			const base64 = await invoke<string>("audiobook_fetch_sfx", { url: remote.url });
			const binary = atob(base64);
			const bytes = new Uint8Array(binary.length);
			for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
			const index = ambienceMediaPending.size + 1;
			ambienceMediaPending.set(track.id, {
				fileName: `S${String(index).padStart(2, "0")}_${sanitizeFilePart(remote.name)}.mp3`,
				data: bytes,
				sampleRate: 44100,
				channels: 2,
				durationSeconds: Math.max(0.1, remote.duration),
			});
		} catch (error) {
			skippedAmbience += 1;
			logger.errorGeneric("[Audiobook]", `导出工程：音效「${remote.name}」下载失败:`, error);
		}
	}

	// ── 3. 用混音同款时间轴布局计算 clip 位置（含同角色更短停顿） ──
	const gapFrames = Math.round((Math.max(0, gapMs) / 1000) * AUDIOBOOK_SAMPLE_RATE);
	const timeline = layoutAudiobookTimeline(
		speechMedia.map((m) => Math.round(m.durationSeconds * AUDIOBOOK_SAMPLE_RATE)),
		segments.map((s) => s.paragraphIndex),
		gapFrames,
		ambience,
		Math.round(AUDIOBOOK_SAMPLE_RATE * TAIL_SECONDS),
		AUDIOBOOK_SAMPLE_RATE,
		{
			speakers: segments.map((s) => s.speaker),
			sameSpeakerGapFrames: Math.round(gapFrames * AUDIOBOOK_SAME_SPEAKER_GAP_RATIO),
		},
	);

	const buildXml = (): string => {
		const toMedia = (m: PendingMedia): XmemlMedia => ({
			fileName: m.fileName,
			pathUrl: `file:///media/${encodeURI(m.fileName)}`,
			durationSeconds: m.durationSeconds,
			sampleRate: m.sampleRate,
			channels: m.channels,
		});
		const ambienceMedia: Record<string, XmemlMedia> = {};
		ambienceMediaPending.forEach((m, trackId) => {
			ambienceMedia[trackId] = toMedia(m);
		});
		return buildXmeml({
			sequenceName: projectName,
			speech: segments.map((s, i) => ({
				media: toMedia(speechMedia[i]),
				speaker: s.speaker,
				narration: s.type === "narration",
			})),
			ambienceMedia,
			ambienceNames,
			timeline,
		});
	};

	const allMedia = [...speechMedia, ...ambienceMediaPending.values()];

	// ── 4. 统一打 ZIP：桌面 / Android 由 Rust 写出，Web 直接下载 ──
	onProgress?.("打包 ZIP");
	const zipEntries: Record<string, Uint8Array> = {};
	for (const media of allMedia) zipEntries[`media/${media.fileName}`] = media.data;
	zipEntries[`${sanitizeFilePart(projectName)}.xml`] = strToU8(buildXml());
	const zipped = zipSync(zipEntries);
	const zipName = `${sanitizeFilePart(projectName)}_剪辑工程.zip`;

	if (isTauriRuntime()) {
		const filePath = await save({
			defaultPath: zipName,
			filters: [{ name: "剪辑工程 ZIP（PR / 达芬奇）", extensions: ["zip"] }],
		});
		if (!filePath) return { status: "cancelled", skippedAmbience, target: "" };
		onProgress?.("写入工程 ZIP");
		await invoke("audiobook_export_project", { path: filePath, dataBase64: uint8ToBase64(zipped) });
		logger.info("[Audiobook]", `剪辑工程已导出: ${filePath}`);
		return { status: "success", skippedAmbience, target: filePath };
	}

	const blob = new Blob([zipped as unknown as BlobPart], { type: "application/zip" });
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = zipName;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	URL.revokeObjectURL(url);
	return { status: "fallback", skippedAmbience, target: zipName };
}
