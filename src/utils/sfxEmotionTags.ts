// ============================================================
// sounddino 音效情感标注 — 批量调用 AI 为音效打情感标签并落盘
// 音效库获取完成后自动执行，标注结果供环境音候选区域按情绪检索
// ============================================================
import { useAIConfigStore } from "../stores/aiConfigStore";
import {
	SFX_EMOTION_SYSTEM_PROMPT,
	buildSfxEmotionUserPrompt,
	detectProvider,
	parseSfxEmotionResult,
	sendChatCompletion,
	type ChatMessage,
} from "./aiClient";
import { isAbortError } from "./audiobook";
import { AUDIOBOOK_EMOTIONS } from "./emotionLexicon";
import { logger, clipForLog } from "./logger";
import {
	loadSfxCategory,
	loadSfxIndex,
	searchSfxList,
	type SfxSound,
} from "./sfxLibrary";

/** 单次请求标注的音效条数（500 条约 2 万字符输入、8~9k token 输出，兼顾云端与本地模型上下文） */
const BATCH_SIZE = 500;
/** 同时进行的请求数（控制调用频率，避免触发限流） */
const CONCURRENCY = 3;
/** 连续失败达到该批次数后自动停止 */
const MAX_CONSECUTIVE_FAILURES = 5;
/** 标注结果落盘节流间隔（毫秒） */
const PERSIST_INTERVAL_MS = 3000;

const STORAGE_KEY = "novel-proofreader:sfx-emotion-tags";

interface SfxEmotionTagFile {
	/** 数据结构版本，便于后续升级 */
	version: number;
	/** 标注时音效库的更新时间（秒级时间戳），用于判断是否需要重新标注 */
	libraryUpdatedAt: number | null;
	/** 音效 id → 情感标签 */
	tags: Record<string, string>;
}

/** 标注任务进度状态 */
export interface SfxEmotionTagState {
	running: boolean;
	/** 本轮待标注音效总数 */
	total: number;
	/** 本轮已处理数（含失败） */
	done: number;
	/** 本轮成功标注数 */
	tagged: number;
	/** 本轮失败数 */
	failed: number;
	/** 当前进度提示 */
	message: string;
	/** 错误提示 */
	error: string;
}

export interface SfxEmotionTaggingOptions {
	/** 本次标注对应的音效库更新时间 */
	libraryUpdatedAt?: number | null;
	/** 清空已有标签并全部重新标注 */
	restart?: boolean;
}

/** 按情绪检索的结果 */
export interface SfxEmotionSearchResult {
	sounds: SfxSound[];
	/** 该情绪范围内的音效总数 */
	poolSize: number;
	/** 检索词是否在情绪范围内命中 */
	matchedByQuery: boolean;
	/** 情绪范围是否有效（false 表示标签缺失，已降级为全库检索） */
	emotionTagged: boolean;
	/** 情绪范围内没有命中，结果是否已扩大到整个音效库 */
	fellBackToLibrary: boolean;
}

/** 检索范围：限定情绪 / 整个音效库 */
export type SfxSearchScope = "emotion" | "all";

let cachedFile: SfxEmotionTagFile | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function emptyFile(): SfxEmotionTagFile {
	return { version: 1, libraryUpdatedAt: null, tags: {} };
}

/** 读取本地标注结果（带内存缓存） */
function loadTagFile(): SfxEmotionTagFile {
	if (cachedFile) return cachedFile;
	let file = emptyFile();
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw) {
			const parsed = JSON.parse(raw) as Partial<SfxEmotionTagFile>;
			file = {
				version: typeof parsed.version === "number" ? parsed.version : 1,
				libraryUpdatedAt: typeof parsed.libraryUpdatedAt === "number"
					? parsed.libraryUpdatedAt
					: null,
				tags: parsed.tags && typeof parsed.tags === "object" ? parsed.tags : {},
			};
		}
	} catch (error) {
		logger.errorGeneric("[SFX]", "读取音效情感标注失败:", error);
	}
	cachedFile = file;
	return file;
}

/** 立即写入 localStorage */
function persistNow(): void {
	if (persistTimer !== null) {
		clearTimeout(persistTimer);
		persistTimer = null;
	}
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(loadTagFile()));
	} catch (error) {
		logger.errorGeneric("[SFX]", "保存音效情感标注失败:", error);
	}
}

/** 节流写入，避免每批都序列化整份标签 */
function schedulePersist(): void {
	if (persistTimer !== null) return;
	persistTimer = setTimeout(() => {
		persistTimer = null;
		persistNow();
	}, PERSIST_INTERVAL_MS);
}

// ── 进度订阅 ──
let state: SfxEmotionTagState = {
	running: false,
	total: 0,
	done: 0,
	tagged: 0,
	failed: 0,
	message: "",
	error: "",
};
const listeners = new Set<(next: SfxEmotionTagState) => void>();

function updateState(patch: Partial<SfxEmotionTagState>): void {
	state = { ...state, ...patch };
	listeners.forEach((listener) => listener(state));
}

/** 读取当前标注进度 */
export function getSfxEmotionTagState(): SfxEmotionTagState {
	return state;
}

/** 订阅标注进度，返回取消订阅函数 */
export function subscribeSfxEmotionTagState(
	listener: (next: SfxEmotionTagState) => void,
): () => void {
	listeners.add(listener);
	listener(state);
	return () => {
		listeners.delete(listener);
	};
}

/** 已标注的情感标签（只读快照） */
export function getSfxEmotionTags(): Record<string, string> {
	return loadTagFile().tags;
}

/** 已标注数量与对应的音效库版本 */
export function getSfxEmotionStats(): { tagged: number; libraryUpdatedAt: number | null } {
	const file = loadTagFile();
	return { tagged: Object.keys(file.tags).length, libraryUpdatedAt: file.libraryUpdatedAt };
}

/** 解析 AI 配置；未配置可用的模型时返回 null */
function resolveAIConfig() {
	const store = useAIConfigStore.getState();
	const provider = detectProvider(store.aiConfig.baseURL);
	const apiKey = store.aiConfig.apiKey || store.getApiKeyForProvider(provider);
	const isLocal = provider === "ollama" || provider === "lmstudio" || provider === "vllm";
	if (!apiKey && !isLocal) return null;
	return { ...store.aiConfig, apiKey };
}

let running: Promise<void> | null = null;
let abortController: AbortController | null = null;

/** 单批音效请求情感标注 */
async function tagBatch(
	sounds: SfxSound[],
	category: string,
	config: ReturnType<typeof resolveAIConfig>,
	signal: AbortSignal,
): Promise<Map<string, string>> {
	if (!config) return new Map();
	const messages: ChatMessage[] = [
		{ role: "system", content: SFX_EMOTION_SYSTEM_PROMPT },
		{
			role: "user",
			content: buildSfxEmotionUserPrompt(
				sounds.map((sound) => ({ id: sound.id, name: sound.name, category })),
				AUDIOBOOK_EMOTIONS,
			),
		},
	];
	const response = await sendChatCompletion(messages, config, signal);
	const tags = parseSfxEmotionResult(response, AUDIOBOOK_EMOTIONS);
	if (tags.size === 0) {
		logger.warn("[SFX]", "音效情感标注结果无法解析", "AI回复:", clipForLog(response));
	}
	return tags;
}

async function runTagging(
	config: NonNullable<ReturnType<typeof resolveAIConfig>>,
	options: SfxEmotionTaggingOptions,
	signal: AbortSignal,
): Promise<void> {
	const file = loadTagFile();
	if (options.restart) file.tags = {};
	if (options.libraryUpdatedAt !== undefined) file.libraryUpdatedAt = options.libraryUpdatedAt;

	const index = await loadSfxIndex();
	const categories: Array<{ name: string; sounds: SfxSound[] }> = [];
	for (const meta of index) {
		try {
			categories.push({ name: meta.name, sounds: await loadSfxCategory(meta.file) });
		} catch (error) {
			logger.errorGeneric("[SFX]", `读取音效分类「${meta.name}」失败:`, error);
		}
	}

	// 按批切分待标注音效（已标注的默认跳过，支持断点续跑）
	const jobs: Array<{ sounds: SfxSound[]; category: string }> = [];
	let total = 0;
	for (const category of categories) {
		const pending = category.sounds.filter((sound) => !file.tags[sound.id]);
		total += pending.length;
		for (let i = 0; i < pending.length; i += BATCH_SIZE) {
			jobs.push({ sounds: pending.slice(i, i + BATCH_SIZE), category: category.name });
		}
	}

	if (total === 0) {
		updateState({
			running: false,
			total: 0,
			done: 0,
			tagged: 0,
			failed: 0,
			message: "音效情感标签已是最新",
			error: "",
		});
		return;
	}

	updateState({
		running: true,
		total,
		done: 0,
		tagged: 0,
		failed: 0,
		message: `AI 正在标注音效情感 0/${total}…`,
		error: "",
	});

	let cursor = 0;
	let done = 0;
	let tagged = 0;
	let failed = 0;
	let consecutiveFailures = 0;

	const worker = async (): Promise<void> => {
		while (true) {
			if (signal.aborted) return;
			const jobIndex = cursor;
			cursor += 1;
			if (jobIndex >= jobs.length) return;
			const job = jobs[jobIndex];
			try {
				const tags = await tagBatch(job.sounds, job.category, config, signal);
				tags.forEach((emotion, id) => {
					file.tags[id] = emotion;
				});
				tagged += tags.size;
				consecutiveFailures = 0;
			} catch (error) {
				if (isAbortError(error)) return;
				failed += job.sounds.length;
				consecutiveFailures += 1;
				logger.errorGeneric("[SFX]", "音效情感标注失败:", error);
			}
			done += job.sounds.length;
			schedulePersist();
			updateState({
				done,
				tagged,
				failed,
				message: `AI 正在标注音效情感 ${done}/${total}…`,
			});
			if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
				stopSfxEmotionTagging();
				updateState({ error: "连续多次调用失败，已暂停情感标注" });
				return;
			}
		}
	};

	await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
	persistNow();
	updateState({
		running: false,
		done,
		tagged,
		failed,
		message: signal.aborted
			? `已停止标注，本次完成 ${done}/${total} 条`
			: `已完成 ${tagged} 条音效的情感标注`,
	});
}

/**
 * 启动音效情感标注（同一时间只会运行一个任务）。
 * 未配置 AI 模型时直接跳过；已标注的音效默认跳过，可断点续跑。
 */
export function startSfxEmotionTagging(
	options: SfxEmotionTaggingOptions = {},
): Promise<void> {
	if (running) return running;
	const config = resolveAIConfig();
	if (!config) {
		updateState({ running: false, message: "未配置 AI 模型，已跳过音效情感标注" });
		return Promise.resolve();
	}
	abortController = new AbortController();
	const controller = abortController;
	running = runTagging(config, options, controller.signal)
		.catch((error) => {
			if (isAbortError(error)) return;
			logger.errorGeneric("[SFX]", "音效情感标注任务失败:", error);
			updateState({ running: false, error: "音效情感标注失败，请稍后重试" });
		})
		.finally(() => {
			running = null;
			abortController = null;
		});
	return running;
}

/** 停止正在进行的标注任务 */
export function stopSfxEmotionTagging(): void {
	abortController?.abort();
	persistNow();
	updateState({ running: false });
}

/** 清空全部情感标注（用于音效库重建或重新标注） */
export function clearSfxEmotionTags(): void {
	stopSfxEmotionTagging();
	cachedFile = emptyFile();
	persistNow();
	updateState({
		running: false,
		total: 0,
		done: 0,
		tagged: 0,
		failed: 0,
		message: "已清除音效情感标签",
		error: "",
	});
}

function parseKeywords(query: string): string[] {
	return query
		.split(/[\s,，、/|]+/)
		.map((keyword) => keyword.trim())
		.filter(Boolean);
}

/** 全库热门音效（无检索词时的全库浏览） */
async function topLibrarySounds(limit: number): Promise<SfxSound[]> {
	const index = await loadSfxIndex();
	const all: SfxSound[] = [];
	for (const meta of index) {
		try {
			all.push(...(await loadSfxCategory(meta.file)));
		} catch (error) {
			// 单个分类加载失败不影响其余分类
			logger.warn("[SFX]", `音效分类「${meta.name}」加载失败:`, error);
		}
	}
	return all.sort((a, b) => b.downloads - a.downloads).slice(0, limit);
}

/**
 * 在指定情感范围内检索音效。
 * - 情绪标签缺失（尚未标注）时降级为全库关键词检索；
 * - 情绪范围内没有命中时扩大到整个音效库检索，仍无结果才回退到该情绪下的热门音效；
 * - `scope = "all"` 时跳过情绪限定，直接在整库中检索。
 */
export async function searchSfxByEmotion(
	emotion: string,
	query: string,
	limit = 30,
	scope: SfxSearchScope = "emotion",
): Promise<SfxEmotionSearchResult> {
	const keywords = parseKeywords(query);

	if (scope === "all") {
		const sounds = keywords.length > 0 ? await searchSfxList(query, limit) : await topLibrarySounds(limit);
		return {
			sounds,
			poolSize: 0,
			matchedByQuery: true,
			emotionTagged: false,
			fellBackToLibrary: true,
		};
	}

	const tags = getSfxEmotionTags();
	const index = await loadSfxIndex();
	const pool: SfxSound[] = [];
	for (const meta of index) {
		let items: SfxSound[];
		try {
			items = await loadSfxCategory(meta.file);
		} catch (error) {
			logger.warn("[SFX]", `音效分类「${meta.name}」加载失败:`, error);
			continue;
		}
		for (const sound of items) {
			if (tags[sound.id] === emotion) pool.push(sound);
		}
	}

	if (pool.length === 0) {
		const fallback = keywords.length > 0 ? await searchSfxList(query, limit) : [];
		return {
			sounds: fallback,
			poolSize: 0,
			matchedByQuery: fallback.length > 0,
			emotionTagged: false,
			fellBackToLibrary: true,
		};
	}

	const matched = keywords.length > 0
		? pool.filter((sound) => keywords.some((keyword) => sound.name.includes(keyword)))
		: pool;

	// 情绪范围内没有命中：扩大到整个音效库检索
	if (keywords.length > 0 && matched.length === 0) {
		const fromLibrary = await searchSfxList(query, limit);
		if (fromLibrary.length > 0) {
			return {
				sounds: fromLibrary,
				poolSize: pool.length,
				matchedByQuery: false,
				emotionTagged: true,
				fellBackToLibrary: true,
			};
		}
		const hot = pool.slice().sort((a, b) => b.downloads - a.downloads).slice(0, limit);
		return {
			sounds: hot,
			poolSize: pool.length,
			matchedByQuery: false,
			emotionTagged: true,
			fellBackToLibrary: false,
		};
	}

	const source = matched.length > 0 ? matched : pool;
	const sounds = source
		.slice()
		.sort((a, b) => b.downloads - a.downloads)
		.slice(0, limit);
	return {
		sounds,
		poolSize: pool.length,
		matchedByQuery: matched.length > 0 || keywords.length === 0,
		emotionTagged: true,
		fellBackToLibrary: false,
	};
}
