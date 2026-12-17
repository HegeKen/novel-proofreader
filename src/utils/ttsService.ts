import type { TTSConfig } from "../types";
import { logger } from "./logger";
import { useAppMetaStore } from "../stores/appMetaStore";
import { applyWordReplacements, getWordReplacementFingerprint } from "./textReplace";
import { Queue } from "./concurrent";
import { localPlaybackRate, synthesizeExternalSpeech, synthesizeLocalSpeech } from "./localTts";
import { MIMO_VALID_VOICES } from "./ttsVoice";

function getValidVoice(voice: string): string {
	if (MIMO_VALID_VOICES.includes(voice)) {
		return voice;
	}
	logger.warn("无效的语音角色，使用默认语音", { voice });
	return "冰糖";
}

interface AudioCacheEntry {
	audioBuffer: ArrayBuffer;
	timestamp: number;
}

class AudioCacheManager {
	private cache: Map<string, AudioCacheEntry> = new Map();
	private maxCacheSize: number = 50;
	private maxCacheAge: number = 30 * 60 * 1000; // 30分钟

	constructor() {
		this.clearLegacyStorage();
	}

	private clearLegacyStorage(): void {
		try {
			localStorage.removeItem("novel-proofreader-audio-cache");
			localStorage.removeItem("novel-proofreader-audio-cache-meta");
		} catch (e) {
			logger.errorGeneric("Failed to clear legacy audio cache", { error: e });
		}
	}

	setPersistent(enabled: boolean): void {
		logger.tts(`Audio cache persistence is disabled for security. Requested: ${enabled}`);
	}

	getPersistent(): boolean {
		return false;
	}

	generateKey(text: string, config: TTSConfig, voice?: string, voiceDesignPrompt?: string): string {
		const effectiveVoice = voice || config.voice || "";
		// 本地模型：音色由参考音频决定，且模型/语言变化后缓存不可复用
		const localKey = config.provider === "local"
			? (config.localEngine === "qwen3-voicedesign"
				? `:local:vd:${config.voiceDesignModelPath}:${config.voiceDesignCodecPath}:${config.voiceDesignInstruct}`
				: `:local:base:${config.localModelPath}:${config.localSpeakerRefPath}:${config.localLanguage}`)
			: config.provider === "external"
				? `:external:${config.externalTtsBaseUrl}:${config.externalTtsModel}:${config.externalTtsVoice}:${config.externalTtsMaleVoice}:${config.externalTtsFemaleVoice}:${config.externalTtsEmotionTags}:${config.externalTtsInstructions}:${config.externalTtsLanguage}`
				: config.cloudVoiceMode === "voicedesign"
					? `:cloud:vd:${config.voiceDesignInstruct}`
					: config.cloudVoiceMode === "voiceclone"
						? `:cloud:vc:${config.cloudCloneRefPath}:${config.localSpeakerRefPath}`
						: "";
		const replaceKey = getWordReplacementFingerprint();
		return `${text}:${effectiveVoice}:${config.speed}:${config.volume}:${voiceDesignPrompt || ""}:dialect:${config.dialect || ""}:replace:${replaceKey}${localKey}`;
	}

	get(key: string, config: TTSConfig): ArrayBuffer | undefined {
		if (!config.audioCacheEnabled) return undefined;

		const entry = this.cache.get(key);
		if (!entry) return undefined;

		if (Date.now() - entry.timestamp > this.maxCacheAge) {
			this.cache.delete(key);
			return undefined;
		}

		return entry.audioBuffer;
	}

	set(key: string, audioBuffer: ArrayBuffer, config: TTSConfig): void {
		if (!config.audioCacheEnabled) {
			logger.tts("Audio cache disabled, skipping cache set", { key: key.slice(0, 30) });
			return;
		}

		logger.tts("Setting audio cache", { 
			key: key.slice(0, 50), 
			bufferSize: audioBuffer.byteLength,
			currentCacheSize: this.cache.size 
		});

		if (this.cache.size >= this.maxCacheSize) {
			const oldestKey = Array.from(this.cache.entries())
				.sort((a, b) => a[1].timestamp - b[1].timestamp)[0]?.[0];
			if (oldestKey) {
				logger.tts("Cache full, removing oldest entry", { key: oldestKey.slice(0, 30) });
				this.cache.delete(oldestKey);
			}
		}

		this.cache.set(key, {
			audioBuffer,
			timestamp: Date.now(),
		});
	}

	clear(): void {
		this.cache.clear();
	}

	getSize(): number {
		return this.cache.size;
	}
}

const audioCache = new AudioCacheManager();

export { audioCache };

export interface TTSSentence {
	index: number;
	paragraphIndex: number;
	text: string;
	audioUrl?: string;
	audioBuffer?: ArrayBuffer;
	isPlaying: boolean;
	isCompleted: boolean;
	speed?: number;
}

const MIMO_TTS_MODEL = "mimo-v2.5-tts";
const MIMO_VOICEDESIGN_MODEL = "mimo-v2.5-tts-voicedesign";
const MIMO_VOICECLONE_MODEL = "mimo-v2.5-tts-voiceclone";

/** 音色复刻参考音频读取缓存（同一路径只读取一次） */
const cloneSampleCache = new Map<string, Promise<string>>();

/**
 * MiMo-V2.5-TTS-VoiceClone 官方限制 RPM 100（约 600ms/次），
 * 这里留出余量按 700ms 串行排队，避免批量配音时触发 429。
 */
const VOICE_CLONE_MIN_INTERVAL_MS = 700;
let voiceCloneGate: Promise<void> = Promise.resolve();
let lastVoiceCloneRequestAt = 0;

/** 可被取消的延时 */
function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException("请求已取消", "AbortError"));
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			reject(new DOMException("请求已取消", "AbortError"));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/** 音色复刻请求串行限速（所有调用共享同一队列） */
function throttleVoiceCloneRequest(signal?: AbortSignal): Promise<void> {
	const task = voiceCloneGate.then(async () => {
		const wait = lastVoiceCloneRequestAt + VOICE_CLONE_MIN_INTERVAL_MS - Date.now();
		if (wait > 0) await abortableDelay(wait, signal);
		lastVoiceCloneRequestAt = Date.now();
	});
	// 取消或失败也要推进队列，避免后续请求被卡死
	voiceCloneGate = task.catch(() => {});
	return task;
}

/** 根据文件头识别参考音频的 MIME 类型 */
function detectSampleMime(bytes: Uint8Array, path: string): string {
	if (bytes.length >= 12) {
		const riff = String.fromCharCode(...bytes.subarray(0, 4));
		const wave = String.fromCharCode(...bytes.subarray(8, 12));
		if (riff === "RIFF" && wave === "WAVE") return "audio/wav";
	}
	if (bytes.length >= 4) {
		if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) return "audio/flac";
		if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return "audio/ogg";
		if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return "audio/mpeg";
		if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "audio/mpeg";
		if (
			bytes.length >= 8 &&
			bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
		) {
			return "audio/mp4";
		}
	}
	const ext = path.toLowerCase().split(".").pop() || "";
	if (ext === "wav") return "audio/wav";
	if (ext === "flac") return "audio/flac";
	if (ext === "ogg" || ext === "opus") return "audio/ogg";
	if (ext === "m4a" || ext === "mp4") return "audio/mp4";
	return "audio/mpeg";
}

/**
 * 读取参考音频并转为 data URL（MiMo 音色复刻要求 voice 为 datastream URL，且不超过 10MB）。
 * 原始文件按 7.5MB 限制，保证 Base64 后不超过 10MB。
 */
function loadCloneSampleDataUrl(path: string): Promise<string> {
	const cached = cloneSampleCache.get(path);
	if (cached) return cached;
	const promise = (async () => {
		const { readFile } = await import("@tauri-apps/plugin-fs");
		const bytes = await readFile(path);
		if (bytes.byteLength > 7.5 * 1024 * 1024) {
			throw new Error("参考音频过大（需小于 7.5MB），请更换更短的 mp3/wav 样本");
		}
		let binary = "";
		const chunkSize = 0x8000;
		for (let i = 0; i < bytes.length; i += chunkSize) {
			binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
		}
		const mime = detectSampleMime(bytes, path);
		return `data:${mime};base64,${btoa(binary)}`;
	})().catch((error) => {
		cloneSampleCache.delete(path);
		throw error;
	});
	cloneSampleCache.set(path, promise);
	return promise;
}

interface MiMoAudioObject {
	id: string;
	data: string;
	expires_at: string | null;
	transcript: string | null;
}

interface MiMoMessage {
	content: string;
	role: string;
	audio: MiMoAudioObject;
}

interface MiMoChoice {
	finish_reason: string;
	index: number;
	message: MiMoMessage;
	tool_calls: unknown;
}

interface MiMoTTSResponse {
	id: string;
	choices: MiMoChoice[];
	created: number;
	model: string;
	object: string;
	usage: unknown;
	error?: {
		message: string;
		type: string;
		code: string;
	};
}

/** 去掉本地 TTS 不需要的表演标签，例如开头连续的 (轻声)（粤语|语速3） */
function stripLocalTtsTags(text: string): string {
	let result = text.trim();
	const leadingTag = /^[（(][^）)]{0,60}[）)]\s*/;
	for (let i = 0; i < 3; i++) {
		const next = result.replace(leadingTag, "");
		if (next === result) break;
		result = next;
	}
	return result.trim();
}

async function _synthesizeSpeech(
	text: string,
	config: TTSConfig,
	voice: string,
	voiceDesignPrompt?: string,
	logTag: string = "发起 TTS 请求",
	speedOverride?: number,
	signal?: AbortSignal,
	deliveryHint?: string,
	skippedWordReplacements?: ReadonlyArray<string>,
): Promise<ArrayBuffer> {
	// skippedWordReplacements 中的敏感词按原文朗读，其余规则仍正常替换
	let processedText = applyWordReplacements(
		text,
		skippedWordReplacements && skippedWordReplacements.length > 0
			? new Set(skippedWordReplacements)
			: undefined,
	);

	// 本地 Qwen3-TTS：只朗读正文，去掉开头的（情绪/方言/语速）表演标签；
	// 音色由参考音频控制，方言标签对 Base 模型无效。
	if (config.provider === "local") {
		const localText = stripLocalTtsTags(processedText);
		if (!localText) {
			throw new Error("待朗读文本为空");
		}
		logger.tts(logTag, {
			provider: "local",
			engine: config.localEngine,
			text: localText.slice(0, 50) + "...",
		});
		return synthesizeLocalSpeech(localText, config, signal, voiceDesignPrompt, { skipWordReplacements: true });
	}

	if (config.provider === "external") {
		const externalText = stripLocalTtsTags(processedText);
		if (!externalText) {
			throw new Error("待朗读文本为空");
		}
		logger.tts(logTag, { provider: "external", text: externalText.slice(0, 50) + "..." });
		return synthesizeExternalSpeech(externalText, config, signal, voiceDesignPrompt, {
			skipWordReplacements: true,
			voice,
		});
	}

	if (config.dialect && !processedText.startsWith('(')) {
		processedText = `(${config.dialect})${processedText}`;
	}

	const apiKey = config.apiKey;
	const validatedVoice = getValidVoice(voice);
	const effectiveSpeed = (speedOverride !== undefined && speedOverride >= 1 && speedOverride <= 10) ? speedOverride : config.speed;
	const speed = effectiveSpeed;
	const volume = config.volume;

	if (!apiKey) {
		throw new Error("TTS API Key 未配置，请在 TTS 设置中配置 MiMo API Key");
	}

	const baseUrl = config.baseUrl.replace(/\/$/, "");
	const url = `${baseUrl}/chat/completions`;

	// 音色复刻模式：优先全局参考音频，其次角色/调用方传入的参考音频
	const useVoiceClone = config.cloudVoiceMode === "voiceclone";
	const cloneRefPath = useVoiceClone
		? (config.cloudCloneRefPath?.trim() || config.localSpeakerRefPath?.trim() || "")
		: "";
	let cloneSampleDataUrl = "";
	if (useVoiceClone) {
		if (!cloneRefPath) {
			throw new Error("音色复刻需要参考音频，请在 TTS 设置中选择，或在角色设置中生成参考音频");
		}
		cloneSampleDataUrl = await loadCloneSampleDataUrl(cloneRefPath);
		// MiMo 音色复刻 RPM 限制 100，请求前按最小间隔排队限速
		await throttleVoiceCloneRequest(signal);
	}

	// 角色级音色设计优先；未提供时按 MiMo 云端「音色设计」模式使用全局描述
	const characterDesignPrompt = voiceDesignPrompt?.trim();
	const globalDesignPrompt = config.cloudVoiceMode === "voicedesign"
		? [config.voiceDesignInstruct.trim(), config.dialect ? `使用${config.dialect}发音` : ""]
			.filter(Boolean)
			.join("，")
		: "";
	const designPrompt = useVoiceClone ? "" : characterDesignPrompt || globalDesignPrompt;
	const useVoiceDesign = !!designPrompt;
	const model = useVoiceClone
		? MIMO_VOICECLONE_MODEL
		: useVoiceDesign
			? MIMO_VOICEDESIGN_MODEL
			: MIMO_TTS_MODEL;

	if (logTag.includes("角色")) {
		logger.tts("synthesizeSpeechWithVoice: 模型选择", {
			useVoiceClone,
			cloneRefPath,
			useVoiceDesign,
			model,
			voice: validatedVoice,
			voiceDesignPrompt: !!characterDesignPrompt,
			globalVoiceDesign: !!globalDesignPrompt,
			voiceDesignPreview: designPrompt?.slice(0, 100),
		});
	}

	const messages: Array<{ role: string; content: string }> = [];

	// 语速贴近现实说明：5 为正常对话语速（约每分钟 220 字），3 偏慢（抒情/叙述），7 偏快（激动/紧急）
	// 避免极端值（1/10）导致不自然的效果
	const realisticSpeedHint = `语速：${speed}（参考：5=日常对话自然语速约220字/分钟，3=舒缓叙述，7=激动急切；避免过快或过慢，保持自然流畅）`;
	const volumeHint = `音量：${volume}（1最低，10最高）`;
	const naturalDeliveryHint = `要求：像真人在日常生活里说话，情感克制内敛，自然真实，避免舞台腔/播音腔/过度戏剧化。`;
	// 语气情感提示：来自文本中括号内的神态/动作描写（如（轻声地说）），指导朗读情绪但不朗读出来
	const deliveryHintLine = deliveryHint
		? `语气与情感：${deliveryHint}（来自原文括号内的神态/动作描写，朗读时请体现相应的语气与情绪，但不要读出括号内容本身）\n`
		: "";

	if (useVoiceDesign) {
		const processedPrompt = applyWordReplacements(designPrompt);
		messages.push({
			role: "user",
			content: `${processedPrompt}\n\n${deliveryHintLine}${realisticSpeedHint}\n${volumeHint}\n${naturalDeliveryHint}`
		});
		messages.push({ role: "assistant", content: processedText.replace(/^\([^)]+\)\s*/, '') });
	} else {
		messages.push({ role: "assistant", content: processedText.replace(/^\(([^,，]+)[,，][^)]*\)\s*/, '($1) ') });
		messages.push({
			role: "user",
			content: `${realisticSpeedHint}\n${volumeHint}\n${naturalDeliveryHint}\n${deliveryHintLine}照读以下文本，一字不改，包括标点。`,
		});
	}

	const requestBody: Record<string, unknown> = {
		model,
		messages,
		max_completion_tokens: 1024,
		audio: useVoiceClone
			? { voice: cloneSampleDataUrl }
			: useVoiceDesign
				? { optimize_text_preview: false }
				: { voice: validatedVoice },
	};

	logger.tts(logTag, { text: text.slice(0, 50) + "...", voice: validatedVoice, speed, volume });
	const startTime = Date.now();

	// 组合外部取消信号与 60s 超时，防止网络挂起时取消机制失效
	const timeoutSignal = AbortSignal.timeout(60000);
	const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

	const response = await fetch(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			// MiMo 新版接口使用 api-key 请求头
			"api-key": apiKey,
		},
		body: JSON.stringify(requestBody),
		signal: combinedSignal,
	});

	const elapsed = Date.now() - startTime;

	if (!response.ok) {
		const errorText = await response.text();
		logger.errorGeneric("TTS API 请求失败", { status: response.status, error: errorText, elapsed });
		useAppMetaStore.getState().incrementAPIUsage("mimo", false);
		throw new Error(`TTS API 错误: ${response.status} - ${errorText}`);
	}

	const data: MiMoTTSResponse = await response.json();
	logger.tts("TTS 请求成功", {
		status: response.status,
		elapsed,
		response: {
			id: data.id,
			model: data.model,
			choicesCount: data.choices?.length,
			hasAudio: !!data.choices?.[0]?.message?.audio?.data,
			audioDataLength: data.choices?.[0]?.message?.audio?.data?.length,
			audioExpiresAt: data.choices?.[0]?.message?.audio?.expires_at,
			transcript: data.choices?.[0]?.message?.audio?.transcript,
			error: data.error,
		},
	});

	if (data.error) {
		logger.errorGeneric("TTS 错误", { error: data.error });
		useAppMetaStore.getState().incrementAPIUsage("mimo", false);
		throw new Error(`TTS 错误: ${data.error.message}`);
	}

	const audioData = data.choices?.[0]?.message?.audio?.data;
	if (!audioData) {
		logger.warn("TTS 响应缺少 audio 字段");
		useAppMetaStore.getState().incrementAPIUsage("mimo", false);
		throw new Error("TTS 响应中缺少 audio 字段");
	}

	useAppMetaStore.getState().incrementAPIUsage("mimo", true);

	logger.tts("TTS 音频数据", { audioDataLength: audioData.length });
	const binaryString = atob(audioData);
	const bytes = new Uint8Array(binaryString.length);
	for (let i = 0; i < binaryString.length; i++) {
		bytes[i] = binaryString.charCodeAt(i);
	}
	return bytes.buffer;
}

export async function synthesizeSpeech(
	text: string,
	config: TTSConfig,
	voiceDesignPrompt?: string,
	speedOverride?: number,
	signal?: AbortSignal,
	deliveryHint?: string,
): Promise<ArrayBuffer> {
	// 外部服务没有 MiMo 音色概念，普通朗读使用默认/旁白音色
	const voice = config.provider === "external"
		? (config.externalTtsVoice || config.externalTtsMaleVoice || "长乐")
		: config.voice;
	return _synthesizeSpeech(text, config, voice, voiceDesignPrompt, "发起 TTS 请求", speedOverride, signal, deliveryHint);
}

export async function synthesizeSpeechWithVoice(
	text: string,
	config: TTSConfig,
	voice: string,
	voiceDesignPrompt?: string,
	speedOverride?: number,
	signal?: AbortSignal,
	deliveryHint?: string,
	skippedWordReplacements?: ReadonlyArray<string>,
): Promise<ArrayBuffer> {
	return _synthesizeSpeech(
		text,
		config,
		voice,
		voiceDesignPrompt,
		"发起 TTS 请求（角色配音）",
		speedOverride,
		signal,
		deliveryHint,
		skippedWordReplacements,
	);
}

export interface AudioPlayOptions {
	/** 播放倍率（本地 TTS 用倍率实现语速，1 = 原始速度） */
	playbackRate?: number;
	/** 音量 0-1 */
	volume?: number;
}

/** 根据文件头识别音频格式（MiMo 返回 mp3，本地 llama-server 返回 wav） */
function detectAudioMime(arrayBuffer: ArrayBuffer): string {
	if (arrayBuffer.byteLength < 4) return "audio/mpeg";
	const h = new Uint8Array(arrayBuffer, 0, 4);
	if (h[0] === 0x52 && h[1] === 0x49 && h[2] === 0x46 && h[3] === 0x46) return "audio/wav";
	if (h[0] === 0x4f && h[1] === 0x67 && h[2] === 0x67 && h[3] === 0x53) return "audio/ogg";
	if (h[0] === 0x66 && h[1] === 0x4c && h[2] === 0x61 && h[3] === 0x43) return "audio/flac";
	return "audio/mpeg";
}

export function playAudio(
	arrayBuffer: ArrayBuffer,
	signal?: AbortSignal,
	options?: AudioPlayOptions,
): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException("Aborted", "AbortError"));
			return;
		}

		const blob = new Blob([arrayBuffer], { type: detectAudioMime(arrayBuffer) });
		const url = URL.createObjectURL(blob);
		const audio = new Audio();
		if (options?.playbackRate !== undefined) {
			audio.playbackRate = Math.min(4, Math.max(0.25, options.playbackRate));
			(audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
		}
		if (options?.volume !== undefined) {
			audio.volume = Math.min(1, Math.max(0, options.volume));
		}
		let cleaned = false;

		const cleanup = () => {
			if (!cleaned) {
				cleaned = true;
				URL.revokeObjectURL(url);
			}
		};

		const onAbort = () => {
			audio.pause();
			audio.src = "";
			cleanup();
			reject(new DOMException("Aborted", "AbortError"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		const startPlayback = () => {
			if (signal?.aborted) {
				cleanup();
				signal?.removeEventListener("abort", onAbort);
				reject(new DOMException("Aborted", "AbortError"));
				return;
			}
			audio.currentTime = 0;
			audio.play().catch((error) => {
				cleanup();
				signal?.removeEventListener("abort", onAbort);
				reject(error);
			});
		};

		audio.onloadedmetadata = () => {
			startPlayback();
		};

		audio.oncanplay = () => {
			if (audio.currentTime > 0) {
				audio.currentTime = 0;
			}
		};

		audio.onended = () => {
			cleanup();
			signal?.removeEventListener("abort", onAbort);
			resolve();
		};

		audio.onerror = (e) => {
			cleanup();
			signal?.removeEventListener("abort", onAbort);
			reject(new Error(`音频播放失败: ${e}`));
		};

		audio.src = url;
		audio.load();
	});
}

/**
 * 从带语速建议的文本中解析出语速和清理后的文本
 * AI 情感增强输出的格式为：(标签|语速N)文本
 * 本函数提取语速值，并将文本恢复为 (标签)文本 格式
 * @returns { text: 清理后的文本, speed: 语速值（1-10）或 undefined }
 */
function parseSpeedFromText(text: string): { text: string; speed?: number } {
	const match = text.match(/^\(([^)]+?)\|(\d+)\)/);
	if (!match) {
		return { text };
	}
	const label = match[1];
	const speed = parseInt(match[2], 10);
	if (isNaN(speed) || speed < 1 || speed > 10) {
		return { text };
	}
	const cleanedText = text.replace(/^\(([^)]+?)\|\d+\)/, `(${label})`);
	return { text: cleanedText, speed };
}

function splitTextIntoSentences(text: string): string[] {
	const sentenceEndings = /([。！？；\n]+)/;
	const sentences: string[] = [];

	const parts = text.split(sentenceEndings);

	for (let i = 0; i < parts.length; i += 2) {
		const content = parts[i] || "";
		const punctuation = parts[i + 1] || "";

		if (content.trim()) {
			sentences.push(content.trim() + punctuation);
		}
	}

	return sentences.filter((s) => s.trim().length > 0);
}

export class TTSPlayer {
	private config: TTSConfig;
	private sentences: TTSSentence[] = [];
	private currentIndex: number = 0;
	private isPlaying: boolean = false;
	private isPaused: boolean = false;
	/** 播放循环是否在运行（防止 resume/play 重入启动第二个循环） */
	private playLoopRunning: boolean = false;

	getPaused(): boolean {
		return this.isPaused;
	}
	private onUpdate?: (sentences: TTSSentence[]) => void;
	private onComplete?: () => void;
	private cancelCurrentAudio: (() => void) | null = null;
	private abortController: AbortController | null = null;

	constructor(config: TTSConfig) {
		this.config = config;
	}

	updateConfig(config: TTSConfig) {
		this.config = config;
	}

	setOnUpdate(callback: (sentences: TTSSentence[]) => void) {
		this.onUpdate = callback;
	}

	setOnComplete(callback: () => void) {
		this.onComplete = callback;
	}

	async loadText(text: string, startParaIndex?: number): Promise<void>;
	async loadText(paragraphs: string[], startParaIndex?: number): Promise<void>;
	async loadText(textOrParagraphs: string | string[], startParaIndex: number = 0): Promise<void> {
		if (typeof textOrParagraphs === "string") {
			const rawSentences = splitTextIntoSentences(textOrParagraphs);
			this.sentences = rawSentences.map((text, index) => ({
				index,
				paragraphIndex: 0,
				text,
				isPlaying: false,
				isCompleted: false,
			}));
			this.currentIndex = startParaIndex === 0 ? 0 : Math.min(startParaIndex, this.sentences.length - 1);
		} else {
			const paragraphs = textOrParagraphs;
			const sentences: TTSSentence[] = [];
			let sentenceIndex = 0;
			for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
				const para = paragraphs[pIdx];
				const rawSentences = splitTextIntoSentences(para);
				for (const text of rawSentences) {
					sentences.push({
						index: sentenceIndex++,
						paragraphIndex: pIdx,
						text,
						isPlaying: false,
						isCompleted: false,
					});
				}
			}
			this.sentences = sentences;
			if (startParaIndex > 0) {
				this.currentIndex = sentences.findIndex(s => s.paragraphIndex >= startParaIndex);
				if (this.currentIndex < 0) this.currentIndex = 0;
			} else {
				this.currentIndex = 0;
			}
		}
		this.isPlaying = false;
		this.isPaused = false;
		logger.tts("加载文本", { sentenceCount: this.sentences.length, type: typeof textOrParagraphs === "string" ? "string" : "paragraphs" });
		this.notifyUpdate();
	}

	async play() {
		// 重入保护：已有循环在运行时直接返回，避免 resume 等路径启动第二个播放循环
		if (this.playLoopRunning) {
			logger.tts("play() 重入保护：播放循环已在运行，忽略本次调用");
			return;
		}
		if (this.sentences.length === 0) {
			logger.warn("TTS 播放失败: 句子列表为空");
			return;
		}

		logger.tts("开始播放", { currentIndex: this.currentIndex, totalSentences: this.sentences.length });
		this.isPlaying = true;
		this.isPaused = false;
		this.playLoopRunning = true;

		try {
			while (this.currentIndex < this.sentences.length && this.isPlaying) {
				if (this.isPaused) {
					await this.waitForResume();
					continue;
				}

				if (!this.isPlaying) break;

				try {
					// playSentence 返回 true 表示该句正常完成（可前进），
					// false 表示被取消/跳过（跳过时 currentIndex 已被外部修改，不能自增）
					const completed = await this.playSentence(this.currentIndex);
					if (completed && this.isPlaying) {
						this.currentIndex++;
					}
				} catch (error) {
					logger.errorGeneric("播放句子失败", { index: this.currentIndex, error });
					// 遇到错误时继续播放下一句，而不是中断整个播放
					if (this.isPlaying) {
						this.currentIndex++;
					}
				}
			}
		} finally {
			this.playLoopRunning = false;
		}

		if (this.currentIndex >= this.sentences.length) {
			logger.tts("播放完成", { finalIndex: this.currentIndex });
			this.isPlaying = false;
			this.onComplete?.();
		}

		this.notifyUpdate();
	}

	pause() {
		logger.tts("暂停播放", { pausedAtIndex: this.currentIndex });
		// 保持 isPlaying = true，让播放循环挂起在 waitForResume，由 resume() 唤醒同一循环
		this.isPaused = true;
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = null;
		}
		if (this.cancelCurrentAudio) {
			this.cancelCurrentAudio();
			this.cancelCurrentAudio = null;
		}
		this.notifyUpdate();
	}

	resume() {
		if (this.isPaused) {
			logger.tts("恢复播放", { resumeFromIndex: this.currentIndex });
			this.isPaused = false;
			this.resumeResolve?.();
			this.resumeResolve = undefined;
			// 不再调用 play()：唤醒的是原循环，避免启动第二个循环导致双音频并发
			if (!this.playLoopRunning) {
				// 循环已退出（例如在 playSentence 的 await 间隙被暂停），重新启动
				this.play();
			}
		}
	}

	stop() {
		logger.tts("停止播放", { stoppedAtIndex: this.currentIndex });
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = null;
		}
		if (this.cancelCurrentAudio) {
			this.cancelCurrentAudio();
			this.cancelCurrentAudio = null;
		}
		this.resumeResolve?.();
		this.resumeResolve = undefined;
		this.isPlaying = false;
		this.isPaused = false;
		this.currentIndex = 0;
		this.sentences = this.sentences.map((s) => ({
			...s,
			isPlaying: false,
			isCompleted: false,
		}));
		this.notifyUpdate();
	}

	skipTo(index: number) {
		if (index >= 0 && index < this.sentences.length) {
			if (this.abortController) {
				this.abortController.abort();
				this.abortController = null;
			}
			if (this.cancelCurrentAudio) {
				this.cancelCurrentAudio();
				this.cancelCurrentAudio = null;
			}
			this.currentIndex = index;
			this.sentences = this.sentences.map((s, i) => ({
				...s,
				isPlaying: i === index,
				isCompleted: i < index,
			}));
			logger.tts("跳转到句子", { index, paragraphIndex: this.sentences[index]?.paragraphIndex });
			this.notifyUpdate();
		}
	}

	skipToPrevParagraph() {
		if (this.sentences.length === 0) return;
		const currentParaIdx = this.getCurrentParagraphIndex();
		const firstSentenceOfCurrentPara = this.sentences.findIndex(
			(s) => s.paragraphIndex === currentParaIdx,
		);
		if (firstSentenceOfCurrentPara > 0) {
			const prevParaFirstSentence = this.sentences.findLastIndex(
				(s) => s.paragraphIndex === currentParaIdx - 1,
			);
			if (prevParaFirstSentence >= 0) {
				logger.tts("跳转到上一段", { fromParagraph: currentParaIdx, toParagraph: currentParaIdx - 1 });
				this.skipTo(prevParaFirstSentence);
			}
		}
	}

	skipToNextParagraph() {
		if (this.sentences.length === 0) return;
		const currentParaIdx = this.getCurrentParagraphIndex();
		const nextParaFirstSentence = this.sentences.findIndex(
			(s) => s.paragraphIndex === currentParaIdx + 1,
		);
		if (nextParaFirstSentence >= 0) {
			logger.tts("跳转到下一段", { fromParagraph: currentParaIdx, toParagraph: currentParaIdx + 1 });
			this.skipTo(nextParaFirstSentence);
		}
	}

	skipToPrev() {
		if (this.sentences.length === 0) return;
		if (this.currentIndex > 0) {
			logger.tts("跳转到上一条", { fromIndex: this.currentIndex, toIndex: this.currentIndex - 1 });
			this.skipTo(this.currentIndex - 1);
		}
	}

	skipToNext() {
		if (this.sentences.length === 0) return;
		if (this.currentIndex < this.sentences.length - 1) {
			logger.tts("跳转到下一条", { fromIndex: this.currentIndex, toIndex: this.currentIndex + 1 });
			this.skipTo(this.currentIndex + 1);
		}
	}

	findSentenceIndexByParagraph(paragraphIndex: number): number {
		return this.sentences.findIndex((s) => s.paragraphIndex === paragraphIndex);
	}

	getSentences() {
		return this.sentences;
	}

	getCurrentIndex() {
		return this.currentIndex;
	}

	getIsPlaying() {
		return this.isPlaying;
	}

	getIsPaused() {
		return this.isPaused;
	}

	getCurrentParagraphIndex(): number {
		if (this.currentIndex >= 0 && this.currentIndex < this.sentences.length) {
			return this.sentences[this.currentIndex].paragraphIndex;
		}
		return -1;
	}

	/** 本地模型用播放倍率/音量实现设置里的语速和音量 */
	private playbackOptions(): AudioPlayOptions | undefined {
		if (this.config.provider === "cloud") return undefined;
		return {
			playbackRate: localPlaybackRate(this.config.speed),
			volume: Math.min(1, Math.max(0.05, this.config.volume / 10)),
		};
	}

	/**
	 * 播放单句。返回 true 表示正常完成（播放循环应前进到下一句），
	 * 返回 false 表示被取消/跳过（播放循环不应自增 currentIndex）。
	 */
	private async playSentence(index: number): Promise<boolean> {
		const sentence = this.sentences[index];
		if (!sentence) {
			logger.warn("播放句子失败: 句子不存在", { index });
			return false;
		}

		logger.tts("播放句子", { index, paragraphIndex: sentence.paragraphIndex, text: sentence.text.slice(0, 30) + "..." });

		// 创建新的 AbortController 用于取消本次播放
		this.abortController = new AbortController();

		let cancelled = false;
		const audioRef: { current: HTMLAudioElement | null } = { current: null };
		const cancelFn = () => {
			cancelled = true;
			if (audioRef.current) {
				audioRef.current.pause();
				audioRef.current.src = "";
			}
		};
		this.cancelCurrentAudio = cancelFn;

		this.sentences = this.sentences.map((s, i) => ({
			...s,
			isPlaying: i === index,
		}));
		this.notifyUpdate();

		for (let attempt = 0; attempt < 2; attempt++) {
			// 使用 this.abortController.signal 而不是缓存的 signal，确保检查最新的中止状态
			if (cancelled || !this.isPlaying || this.abortController?.signal.aborted) {
				logger.tts("句子播放被取消或停止", { index, cancelled, isPlaying: this.isPlaying });
				return false;
			}

			try {
				let audioBuffer = sentence.audioBuffer;
				const { text: cleanText, speed: speedHint } = parseSpeedFromText(sentence.text);
				const effectiveSpeed = speedHint ?? sentence.speed;
				const signal = this.abortController?.signal;

				if (!audioBuffer && this.config.audioCacheEnabled) {
					// 尝试从全局缓存获取
					const cacheKey = audioCache.generateKey(sentence.text, this.config);
					audioBuffer = audioCache.get(cacheKey, this.config);

					if (!audioBuffer) {
						// 需要生成音频
						logger.tts("生成句子音频", { index, fromCache: false, speedHint: effectiveSpeed });
						audioBuffer = await synthesizeSpeech(cleanText, this.config, undefined, effectiveSpeed, signal);
						// 缓存到全局和本地
						audioCache.set(cacheKey, audioBuffer, this.config);
						this.sentences[index] = { ...this.sentences[index], audioBuffer };
					} else {
						logger.tts("使用缓存音频", { index, fromCache: true, cacheSize: audioCache.getSize() });
						// 更新本地缓存
						this.sentences[index] = { ...this.sentences[index], audioBuffer };
					}
				} else if (!audioBuffer) {
					// 缓存未启用，直接生成音频
					logger.tts("生成句子音频（缓存未启用）", { index, fromCache: false, speedHint: effectiveSpeed });
					audioBuffer = await synthesizeSpeech(cleanText, this.config, undefined, effectiveSpeed, signal);
				} else {
					logger.tts("使用本地缓存音频", { index, fromCache: true });
				}

				if (cancelled || !this.isPlaying || this.abortController?.signal.aborted) {
					logger.tts("句子播放被取消或停止（音频合成后）", { index, cancelled, isPlaying: this.isPlaying });
					return false;
				}

				await playAudio(audioBuffer, this.abortController?.signal, this.playbackOptions());

				if (cancelled || !this.isPlaying || this.abortController?.signal.aborted) {
					logger.tts("句子播放被取消或停止（音频播放后）", { index, cancelled, isPlaying: this.isPlaying });
					return false;
				}

				this.sentences = this.sentences.map((s, i) => ({
					...s,
					isCompleted: i <= index && i !== index ? s.isCompleted : i === index,
				}));
				logger.tts("句子播放完成", { index, paragraphIndex: sentence.paragraphIndex });
				this.notifyUpdate();
				this.cancelCurrentAudio = null;
				this.abortController = null;
				return true;
			} catch (error) {
				if (error instanceof DOMException && error.name === "AbortError") {
					logger.tts("句子播放被中断（AbortError）", { index });
					return false;
				}
				if (cancelled || !this.isPlaying) {
					logger.tts("句子播放被取消或停止（异常捕获）", { index, cancelled, isPlaying: this.isPlaying });
					return false;
				}

				const errorMsg = error instanceof Error ? error.message : String(error);

				if (errorMsg.includes("TTS 响应中缺少 audio 字段")) {
					if (attempt === 0) {
						logger.warn("句子音频获取失败，准备重试", { index, attempt, error: errorMsg });
						await new Promise((resolve) => setTimeout(resolve, 100));
						continue;
					}
				}

				logger.errorGeneric("句子播放失败", { index, attempt, error: errorMsg });
				break;
			}
		}

		this.cancelCurrentAudio = null;
		this.abortController = null;
		this.sentences = this.sentences.map((s) => ({
			...s,
			isPlaying: false,
		}));
		this.notifyUpdate();
		return false;
	}

	private resumeResolve?: () => void;

	private waitForResume(): Promise<void> {
		return new Promise((resolve) => {
			this.resumeResolve = resolve;
		});
	}

	private notifyUpdate() {
		this.onUpdate?.([...this.sentences]);
	}
}

interface ScriptDialogue {
	index: number;
	character: string;
	text: string;
	voice: string;
	voiceDesignPrompt?: string; // 音色设计描述，用于 mimo-v2.5-tts-voicedesign 模型
	localSpeakerRefPath?: string; // 角色专属 Base TTS 参考音频，优先于全局配置
	audioBuffer?: ArrayBuffer;
	isPlaying: boolean;
	isCompleted: boolean;
	paragraphIndex?: number;
	speed?: number;
}

export function parseScriptContent(content: string): { characters: string[]; dialogues: ScriptDialogue[] } {
	const characters = new Set<string>();
	const dialogues: ScriptDialogue[] = [];

	const lines = content.split("\n");
	let dialogueIndex = 0;

	for (const line of lines) {
		const trimmedLine = line.trim();
		if (!trimmedLine) continue;

		const characterMatch = trimmedLine.match(/^【?(.*?)】?：/);
		if (characterMatch) {
			const character = characterMatch[1];
			const text = trimmedLine.substring(characterMatch[0].length).trim();

			if (character && text && !["动作", "场景", "转场", "内心独白"].includes(character)) {
				characters.add(character);
				dialogues.push({
					index: dialogueIndex++,
					character,
					text,
					voice: "",
					isPlaying: false,
					isCompleted: false,
				});
			}
		}
	}

	return {
		characters: Array.from(characters).sort(),
		dialogues,
	};
}

export class ScriptTTSPlayer {
	private config: TTSConfig;
	private dialogues: ScriptDialogue[] = [];
	private currentIndex: number = 0;
	private isPlaying: boolean = false;
	private isPaused: boolean = false;
	/** 播放循环是否在运行（防止 resume/play 重入启动第二个循环） */
	private playLoopRunning: boolean = false;
	private onUpdate?: (dialogues: ScriptDialogue[]) => void;
	private onComplete?: () => void;
	private cancelCurrentAudio: (() => void) | null = null;
	private abortController: AbortController | null = null;
	// buffer 为 null 表示该句音频生成失败，入队仅用于推进播放队列，避免卡死
	private audioQueue = new Queue<{ buffer: ArrayBuffer | null; dialogueIndex: number }>();
	private isProcessingQueue: boolean = false;
	private isStreamComplete: boolean = false;
	private resumeResolve?: () => void;

	constructor(config: TTSConfig) {
		this.config = config;
	}

	updateConfig(config: TTSConfig) {
		this.config = config;
	}

	setOnUpdate(callback: (dialogues: ScriptDialogue[]) => void) {
		this.onUpdate = callback;
	}

	setOnComplete(callback: () => void) {
		this.onComplete = callback;
	}

	loadScript(
		content: string,
		getVoiceDesignPrompt?: (character: string) => string | undefined,
		getLocalSpeakerRefPath?: (character: string) => string | undefined,
	) {
		const { characters, dialogues } = parseScriptContent(content);

		const voiceMap: Record<string, string> = this.config.characterVoices || {};
		const defaultVoice = this.config.voice || "冰糖";

		this.dialogues = dialogues.map((d) => ({
			...d,
			voice: voiceMap[d.character] || defaultVoice,
			voiceDesignPrompt: getVoiceDesignPrompt?.(d.character),
			localSpeakerRefPath: getLocalSpeakerRefPath?.(d.character),
		}));

		this.currentIndex = 0;
		this.isPlaying = false;
		this.isPaused = false;
		logger.tts("加载剧本", { characterCount: characters.length, dialogueCount: this.dialogues.length, characters });
		this.notifyUpdate();
	}

	async play() {
		// 重入保护：已有循环在运行时直接返回，避免 resume 等路径启动第二个播放循环
		if (this.playLoopRunning) {
			logger.tts("play() 重入保护：播放循环已在运行，忽略本次调用");
			return;
		}
		if (this.dialogues.length === 0) {
			logger.warn("剧本播放失败: 对话列表为空");
			return;
		}

		logger.tts("开始播放剧本", { currentIndex: this.currentIndex, totalDialogues: this.dialogues.length });
		this.isPlaying = true;
		this.isPaused = false;
		this.playLoopRunning = true;

		try {
			while (this.currentIndex < this.dialogues.length && this.isPlaying) {
				if (this.isPaused) {
					await this.waitForResume();
					continue;
				}

				if (!this.isPlaying) break;

				try {
					const completed = await this.playDialogue(this.currentIndex);
					if (this.isPaused) continue; // 暂停：不前进，回到循环顶部挂起等待恢复
					if (!this.isPlaying) break;
					if (completed) {
						this.currentIndex++;
					}
				} catch (error) {
					logger.errorGeneric("播放对话失败", { index: this.currentIndex, error });
					if (!this.isPlaying) break;
					this.currentIndex++;
				}
			}
		} finally {
			this.playLoopRunning = false;
		}

		if (this.currentIndex >= this.dialogues.length) {
			logger.tts("剧本播放完成", { finalIndex: this.currentIndex });
			this.isPlaying = false;
			this.onComplete?.();
		}

		this.notifyUpdate();
	}

	pause() {
		logger.tts("暂停剧本播放", { pausedAtIndex: this.currentIndex });
		// 保持 isPlaying = true，让播放循环挂起在 waitForResume，由 resume() 唤醒同一循环
		this.isPaused = true;
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = null;
		}
		if (this.cancelCurrentAudio) {
			this.cancelCurrentAudio();
			this.cancelCurrentAudio = null;
		}
		this.notifyUpdate();
	}

	resume() {
		if (this.isPaused) {
			logger.tts("恢复剧本播放", { resumeFromIndex: this.currentIndex });
			this.isPaused = false;
			this.resumeResolve?.();
			this.resumeResolve = undefined;
			// 不再无条件调用 play()：优先唤醒原循环；仅当循环已退出时才重启
			if (!this.playLoopRunning) {
				this.play();
			}
		}
	}

	stop() {
		logger.tts("停止剧本播放", { stoppedAtIndex: this.currentIndex });
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = null;
		}
		if (this.cancelCurrentAudio) {
			this.cancelCurrentAudio();
			this.cancelCurrentAudio = null;
		}
		this.resumeResolve?.();
		this.resumeResolve = undefined;
		this.isPlaying = false;
		this.isPaused = false;
		this.currentIndex = 0;
		this.audioQueue.cancelAll();
		this.isProcessingQueue = false;
		this.isStreamComplete = false;
		this.dialogues = this.dialogues.map((d) => ({
			...d,
			isPlaying: false,
			isCompleted: false,
		}));
		this.notifyUpdate();
	}

	skipTo(index: number) {
		if (index >= 0 && index < this.dialogues.length) {
			if (this.abortController) {
				this.abortController.abort();
				this.abortController = null;
			}
			if (this.cancelCurrentAudio) {
				this.cancelCurrentAudio();
				this.cancelCurrentAudio = null;
			}
			// 清空音频队列，避免播放旧的音频
			this.audioQueue.cancelAll();
			this.currentIndex = index;
			this.dialogues = this.dialogues.map((d, i) => ({
				...d,
				isPlaying: i === index,
				isCompleted: i < index,
			}));
			logger.tts("跳转到对话", { index, character: this.dialogues[index]?.character });
			this.notifyUpdate();
		}
	}

	skipToNext() {
		if (this.currentIndex < this.dialogues.length - 1) {
			this.skipTo(this.currentIndex + 1);
		}
	}

	skipToPrev() {
		if (this.currentIndex > 0) {
			this.skipTo(this.currentIndex - 1);
		}
	}

	getIsPlaying() {
		return this.isPlaying;
	}

	getIsPaused() {
		return this.isPaused;
	}

	getCurrentIndex() {
		return this.currentIndex;
	}

	getCurrentParagraphIndex(): number {
		if (this.currentIndex >= 0 && this.currentIndex < this.dialogues.length) {
			return this.dialogues[this.currentIndex].paragraphIndex ?? this.currentIndex;
		}
		return -1;
	}

	getDialogues() {
		return this.dialogues;
	}

	/**
	 * 流式添加对话并立即开始生成音频
	 * 用于边分析边播放的场景
	 */
	async addDialogueStream(
		character: string,
		text: string,
		paragraphIndex?: number,
		voiceDesignPrompt?: string,
		speed?: number,
		localSpeakerRefPath?: string,
	): Promise<void> {
		const voiceMap: Record<string, string> = this.config.characterVoices || {};
		const defaultVoice = this.config.voice || "冰糖";
		const voice = voiceMap[character] || defaultVoice;

		const newDialogue: ScriptDialogue = {
			index: this.dialogues.length,
			character,
			text,
			voice,
			voiceDesignPrompt,
			localSpeakerRefPath,
			isPlaying: false,
			isCompleted: false,
			paragraphIndex,
			speed,
		};

		this.dialogues.push(newDialogue);
		logger.tts("流式添加对话", { index: newDialogue.index, character, voice, voiceDesign: !!voiceDesignPrompt, paragraphIndex, speed, text: text.slice(0, 30) + "..." });
		this.notifyUpdate();

		await this.generateAndQueueAudio(newDialogue);
	}

	/**
	 * 根据段落索引跳转到对应的对话
	 */
	skipToParagraph(paragraphIndex: number): boolean {
		const dialogueIndex = this.dialogues.findIndex(d => d.paragraphIndex === paragraphIndex);
		if (dialogueIndex >= 0) {
			this.skipTo(dialogueIndex);
			logger.tts("跳转到段落", { paragraphIndex, dialogueIndex });
			return true;
		}
		return false;
	}

	/**
	 * 根据段落索引找到对应的对话索引
	 */
	findDialogueIndexByParagraph(paragraphIndex: number): number {
		return this.dialogues.findIndex(d => d.paragraphIndex === paragraphIndex);
	}

	/**
	 * 标记流式添加完成
	 */
	markStreamComplete(): void {
		this.isStreamComplete = true;
		logger.tts("流式添加完成标记", { totalDialogues: this.dialogues.length });
	}

	/**
	 * 生成音频并加入播放队列
	 */
	private async generateAndQueueAudio(dialogue: ScriptDialogue): Promise<void> {
		logger.tts("开始生成音频", { index: dialogue.index, character: dialogue.character, voiceDesign: !!dialogue.voiceDesignPrompt, characterVoiceRef: !!dialogue.localSpeakerRefPath, speedHint: dialogue.speed });
		const dialogueConfig = {
			...this.config,
			localSpeakerRefPath: dialogue.localSpeakerRefPath || this.config.localSpeakerRefPath,
		};

		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				const { text: cleanText, speed: speedHint } = parseSpeedFromText(dialogue.text);
				const effectiveSpeed = speedHint ?? dialogue.speed;
				const audioBuffer = await synthesizeSpeechWithVoice(cleanText, dialogueConfig, dialogue.voice, dialogue.voiceDesignPrompt, effectiveSpeed, this.abortController?.signal);

				this.audioQueue.enqueue({ buffer: audioBuffer, dialogueIndex: dialogue.index });
				logger.tts("音频生成完成并加入队列", { index: dialogue.index, queueLength: this.audioQueue.size() });

				if (!this.isProcessingQueue) {
					this.processAudioQueue();
				}
				return;
			} catch (error) {
				// 切章/停止导致的中止属于正常取消，不当作失败
				if (error instanceof DOMException && error.name === "AbortError") {
					logger.tts("音频生成被取消", { index: dialogue.index });
					return;
				}

				const message = error instanceof Error ? error.message : String(error);
				if (attempt === 0) {
					logger.warn("音频生成失败，准备重试", { index: dialogue.index, message });
					await new Promise((resolve) => setTimeout(resolve, 200));
					continue;
				}

				logger.errorGeneric("生成音频失败", { index: dialogue.index, message });
				// 入队失败占位项，让播放队列跳过该句继续播放，而不是停在此处
				this.audioQueue.enqueue({ buffer: null, dialogueIndex: dialogue.index });
				if (!this.isProcessingQueue) {
					this.processAudioQueue();
				}
				return;
			}
		}
	}

	/**
	 * 处理音频队列
	 */
	private async processAudioQueue(): Promise<void> {
		if (this.isProcessingQueue) return;
		this.isProcessingQueue = true;

		logger.tts("开始处理音频队列", { queueLength: this.audioQueue.size(), currentIndex: this.currentIndex });

		if (!this.isPlaying) {
			this.isPlaying = true;
			this.isPaused = false;
		}

		this.abortController = new AbortController();
		const signal = this.abortController.signal;

		while (this.isPlaying && !this.isPaused && !signal.aborted) {
			if (this.audioQueue.isEmpty()) {
				if (this.isStreamComplete && this.currentIndex >= this.dialogues.length) {
					logger.tts("所有对话播放完成");
					break;
				}
				const queueItem = await this.audioQueue.dequeue();
				// 队列被 cancelAll（stop/skipTo）唤醒时返回 null，直接结束
				if (!queueItem) break;
				const { buffer: audioBuffer, dialogueIndex } = queueItem;

				// 该句音频生成失败（未入队）时，直接推进到当前可用条目，避免队列卡死
				if (dialogueIndex > this.currentIndex) {
					logger.warn("跳过未生成音频的对话", { from: this.currentIndex, to: dialogueIndex });
					this.currentIndex = dialogueIndex;
				}
				if (dialogueIndex !== this.currentIndex) {
					logger.tts("跳过过期音频", { queueDialogueIndex: dialogueIndex, currentIndex: this.currentIndex });
					continue;
				}
				const currentDialogue = this.dialogues[this.currentIndex];
				if (!currentDialogue) break;

				// 失败占位项：标记完成并前进，不播放
				if (!audioBuffer) {
					this.dialogues = this.dialogues.map((d, i) => ({
						...d,
						isCompleted: i <= this.currentIndex,
						isPlaying: false,
					}));
					this.currentIndex++;
					this.notifyUpdate();
					continue;
				}

				this.dialogues = this.dialogues.map((d, i) => ({
					...d,
					isPlaying: i === this.currentIndex,
					isCompleted: i < this.currentIndex,
				}));
				this.notifyUpdate();

				try {
					logger.tts("播放队列音频", { index: this.currentIndex, character: currentDialogue.character, bufferSize: audioBuffer.byteLength });
					await playAudio(audioBuffer, signal, this.playbackOptions());
					this.currentIndex++;
				} catch (error) {
					logger.errorGeneric("播放音频失败", { index: this.currentIndex, error });
					break;
				}
				continue;
			}

			const queueItem = await this.audioQueue.dequeue();
			// 队列被 cancelAll（stop/skipTo）唤醒时返回 null，直接结束
			if (!queueItem) break;

			const { buffer: audioBuffer, dialogueIndex } = queueItem;

			// 该句音频生成失败（未入队）时，直接推进到当前可用条目，避免队列卡死
			if (dialogueIndex > this.currentIndex) {
				logger.warn("跳过未生成音频的对话", { from: this.currentIndex, to: dialogueIndex });
				this.currentIndex = dialogueIndex;
			}
			// 如果队列中的音频对应的对话索引与当前索引不匹配，跳过这个音频
			if (dialogueIndex !== this.currentIndex) {
				logger.tts("跳过过期音频", { queueDialogueIndex: dialogueIndex, currentIndex: this.currentIndex });
				continue;
			}

			const currentDialogue = this.dialogues[this.currentIndex];
			if (!currentDialogue) break;

			// 失败占位项：标记完成并前进，不播放
			if (!audioBuffer) {
				this.dialogues = this.dialogues.map((d, i) => ({
					...d,
					isCompleted: i <= this.currentIndex,
					isPlaying: false,
				}));
				this.currentIndex++;
				this.notifyUpdate();
				continue;
			}

			this.dialogues = this.dialogues.map((d, i) => ({
				...d,
				isPlaying: i === this.currentIndex,
				isCompleted: i < this.currentIndex,
			}));
			this.notifyUpdate();

			try {
				logger.tts("播放队列音频", { index: this.currentIndex, character: currentDialogue.character, bufferSize: audioBuffer.byteLength });
				await playAudio(audioBuffer, signal, this.playbackOptions());
				
				if (!this.isPlaying || this.isPaused || signal.aborted) break;

				this.dialogues = this.dialogues.map((d, i) => ({
					...d,
					isCompleted: i <= this.currentIndex,
					isPlaying: false,
				}));
				this.currentIndex++;
				this.notifyUpdate();
			} catch (error) {
				if (error instanceof DOMException && error.name === "AbortError") {
					logger.tts("队列音频播放被中断（AbortError）");
					break;
				}
				logger.errorGeneric("播放队列音频失败", { index: this.currentIndex, character: currentDialogue.character, error });
				this.dialogues = this.dialogues.map((d, i) => ({
					...d,
					isCompleted: i <= this.currentIndex,
					isPlaying: false,
				}));
				this.currentIndex++;
				this.notifyUpdate();
			}
		}

		this.isProcessingQueue = false;
		this.abortController = null;
		logger.tts("音频队列处理完成", { currentIndex: this.currentIndex, totalDialogues: this.dialogues.length, streamComplete: this.isStreamComplete });

		if (this.isStreamComplete && this.currentIndex >= this.dialogues.length && this.isPlaying) {
			this.isPlaying = false;
			this.onComplete?.();
		}
	}

	/** 本地模型用播放倍率/音量实现设置里的语速和音量 */
	private playbackOptions(): AudioPlayOptions | undefined {
		if (this.config.provider === "cloud") return undefined;
		return {
			playbackRate: localPlaybackRate(this.config.speed),
			volume: Math.min(1, Math.max(0.05, this.config.volume / 10)),
		};
	}

	/**
	 * 播放单条对话。返回 true 表示正常完成（播放循环应前进），
	 * 返回 false 表示被取消/跳过（播放循环不应自增 currentIndex）。
	 */
	private async playDialogue(index: number): Promise<boolean> {
		const dialogue = this.dialogues[index];
		if (!dialogue) {
			logger.warn("播放对话失败: 对话不存在", { index });
			return false;
		}

		logger.tts("播放对话", { index, character: dialogue.character, voice: dialogue.voice, text: dialogue.text.slice(0, 30) + "..." });

		this.abortController = new AbortController();
		const signal = this.abortController.signal;

		let cancelled = false;
		const cancelFn = () => {
			cancelled = true;
		};
		this.cancelCurrentAudio = cancelFn;

		this.dialogues = this.dialogues.map((d, i) => ({
			...d,
			isPlaying: i === index,
		}));
		this.notifyUpdate();

		for (let attempt = 0; attempt < 2; attempt++) {
			if (cancelled || !this.isPlaying || signal.aborted) {
				logger.tts("对话播放被取消或停止", { index, cancelled, isPlaying: this.isPlaying });
				return false;
			}

			try {
				let audioBuffer = dialogue.audioBuffer;
				const { text: cleanText, speed: speedHint } = parseSpeedFromText(dialogue.text);
				const effectiveSpeed = speedHint ?? dialogue.speed;
				const dialogueConfig = {
					...this.config,
					localSpeakerRefPath: dialogue.localSpeakerRefPath || this.config.localSpeakerRefPath,
				};

				if (!audioBuffer && this.config.audioCacheEnabled) {
					// 尝试从全局缓存获取
					const cacheKey = audioCache.generateKey(dialogue.text, dialogueConfig, dialogue.voice, dialogue.voiceDesignPrompt);
					audioBuffer = audioCache.get(cacheKey, dialogueConfig);

					if (!audioBuffer) {
						// 需要生成音频
						logger.tts("生成对话音频", { index, character: dialogue.character, fromCache: false, voiceDesign: !!dialogue.voiceDesignPrompt, speedHint: effectiveSpeed });
						audioBuffer = await synthesizeSpeechWithVoice(cleanText, dialogueConfig, dialogue.voice, dialogue.voiceDesignPrompt, effectiveSpeed, signal);
						// 缓存到全局和本地
						audioCache.set(cacheKey, audioBuffer, dialogueConfig);
						this.dialogues[index] = { ...this.dialogues[index], audioBuffer };
					} else {
						logger.tts("使用缓存音频", { index, character: dialogue.character, fromCache: true, cacheSize: audioCache.getSize() });
						// 更新本地缓存
						this.dialogues[index] = { ...this.dialogues[index], audioBuffer };
					}
				} else if (!audioBuffer) {
					// 缓存未启用，直接生成音频
					logger.tts("生成对话音频（缓存未启用）", { index, character: dialogue.character, fromCache: false, voiceDesign: !!dialogue.voiceDesignPrompt, speedHint: effectiveSpeed });
					audioBuffer = await synthesizeSpeechWithVoice(cleanText, dialogueConfig, dialogue.voice, dialogue.voiceDesignPrompt, effectiveSpeed, signal);
				} else {
					logger.tts("使用本地缓存音频", { index, character: dialogue.character, fromCache: true });
				}

				if (cancelled || !this.isPlaying || signal.aborted) {
					logger.tts("对话播放被取消或停止（音频合成后）", { index, cancelled, isPlaying: this.isPlaying });
					return false;
				}

				await playAudio(audioBuffer, signal, this.playbackOptions());

				if (cancelled || !this.isPlaying || signal.aborted) {
					logger.tts("对话播放被取消或停止（音频播放后）", { index, cancelled, isPlaying: this.isPlaying });
					return false;
				}

				this.dialogues = this.dialogues.map((d, i) => ({
					...d,
					isCompleted: i <= index && i !== index ? d.isCompleted : i === index,
				}));
				logger.tts("对话播放完成", { index, character: dialogue.character });
				this.notifyUpdate();
				this.cancelCurrentAudio = null;
				this.abortController = null;
				return true;
			} catch (error) {
				if (error instanceof DOMException && error.name === "AbortError") {
					logger.tts("对话播放被中断（AbortError）", { index });
					return false;
				}
				if (cancelled || !this.isPlaying) {
					logger.tts("对话播放被取消或停止（异常捕获）", { index, cancelled, isPlaying: this.isPlaying });
					return false;
				}

				const errorMsg = error instanceof Error ? error.message : String(error);

				if (errorMsg.includes("TTS 响应中缺少 audio 字段")) {
					if (attempt === 0) {
						logger.warn("对话音频获取失败，准备重试", { index, attempt, error: errorMsg });
						await new Promise((resolve) => setTimeout(resolve, 100));
						continue;
					}
				}

				logger.errorGeneric("对话播放失败", { index, character: dialogue.character, attempt, error: errorMsg });
				break;
			}
		}

		this.cancelCurrentAudio = null;
		this.abortController = null;
		this.dialogues = this.dialogues.map((d) => ({
			...d,
			isPlaying: false,
		}));
		this.notifyUpdate();
		return false;
	}

	private waitForResume(): Promise<void> {
		return new Promise((resolve) => {
			this.resumeResolve = resolve;
		});
	}

	private notifyUpdate() {
		this.onUpdate?.([...this.dialogues]);
	}
}
