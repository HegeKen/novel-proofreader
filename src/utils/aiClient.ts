// ============================================================
// AI 调用封装 — 支持 OpenAI 兼容接口 & Anthropic 接口
// ============================================================
import { invoke } from "@tauri-apps/api/core";
import type { AIConfig, AIProvider, ApiFormat, LocalModelConfig, NovelWorldbuilding, CharacterInfo, CharacterRelationship } from "../types";
import { logger, clipForLog } from "./logger";
import { normalizeCJKVariants } from "./normalizeCJK";
import { generateId } from "./id";
import { useAppMetaStore } from "../stores/appMetaStore";
import { ANOMALY_PROMPT_TEXT } from "./punctuationCheck";
import { buildTtsLabelReference, DIALECT_LABELS, EMOTION_LABELS, TONE_LABELS } from "./emotionLexicon";
import { NON_CHARACTER_MARKERS } from "./scriptLexicon";
import { SFX_CATEGORY_GUIDES } from "./sfxLibrary";
import { ensureBuiltinModelReadyForTask } from "./modelLoadGate";
import { normalizeLocalEndpoint } from "./localEndpoint";

export interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

interface ChatCompletionChoice {
	message: { role: string; content: string };
}

interface ChatCompletionResponse {
	choices: ChatCompletionChoice[];
	usage?: {
		prompt_tokens: number;
		completion_tokens: number;
		total_tokens: number;
	};
}

/** Anthropic Messages API 响应 */
interface AnthropicMessageResponse {
	content: { type: string; text: string }[];
	usage?: {
		input_tokens: number;
		output_tokens: number;
	};
}

/** 支持双格式（OpenAI / Anthropic）的提供商 */
export const DUAL_FORMAT_PROVIDERS: Set<AIProvider> = new Set(["deepseek", "openrouter", "custom"]);

/** 各提供商 Anthropic 兼容端点（未列出则直接复用 OpenAI 的 baseURL，末尾由代码拼接 /messages） */
export const ANTHROPIC_BASE_URLS: Partial<Record<AIProvider, string>> = {
	deepseek: "https://api.deepseek.com/anthropic/v1",
};

/** 获取配置的 API 格式（默认 openai） */
function getApiFormat(config: AIConfig): ApiFormat {
	return config.apiFormat ?? "openai";
}

/** 构建 Anthropic 格式的请求头（OpenRouter 使用 Bearer 鉴权，其余用 x-api-key） */
function buildAnthropicHeaders(config: AIConfig, provider: AIProvider): Record<string, string> {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		"anthropic-version": "2023-06-01",
		...config.customHeaders,
	};
	if (config.apiKey) {
		if (provider === "openrouter") {
			headers["Authorization"] = `Bearer ${config.apiKey}`;
		} else {
			headers["x-api-key"] = config.apiKey;
		}
	}
	return headers;
}

/** 将 ChatMessage[] 转换为 Anthropic 格式（system 提取到顶层） */
function buildAnthropicBody(messages: ChatMessage[], model: string, maxTokens: number): Record<string, unknown> {
	const systemMessages = messages.filter(m => m.role === "system");
	const chatMessages = messages.filter(m => m.role !== "system");

	const body: Record<string, unknown> = {
		model,
		messages: chatMessages,
		max_tokens: maxTokens,
		temperature: 0.1,
	};
	if (systemMessages.length > 0) {
		body.system = systemMessages.map(m => m.content).join("\n\n");
	}
	return body;
}

/** 从 Anthropic 响应提取文本内容 */
function extractAnthropicContent(data: AnthropicMessageResponse): string {
	return data.content?.[0]?.text ?? "";
}

// ============================================================
// Provider 识别 & 错误码映射
// ============================================================

/** 根据 baseURL 识别提供商 */
export function detectProvider(baseURL: string): AIProvider {
	const url = baseURL.toLowerCase();
	if (url.includes("deepseek")) return "deepseek";
	if (url.includes("xiaomimimo") || url.includes("mimo")) return "mimo";
	if (url.includes("dashscope") || url.includes("maas.aliyuncs")) return "qwen";
	if (url.includes("bigmodel")) return "glm";
	if (url.includes("hunyuan") || url.includes("tencentmaas") || url.includes("lkeap")) return "hunyuan";
	if (url.includes("minimax")) return "minimax";
	if (url.includes("openrouter")) return "openrouter";
	if (url.includes("siliconflow")) return "siliconflow";
	if (url.includes("openai")) return "openai";
	if (url.includes("localhost:1234") || url.includes("127.0.0.1:1234")) return "lmstudio";
	if (url.includes("localhost:11434") || url.includes("127.0.0.1:11434")) return "ollama";
	if (url.includes("localhost:8000") || url.includes("127.0.0.1:8000")) return "vllm";
	return "custom";
}

/** 各提供商 HTTP 状态码 → 用户友好提示 */
const ERROR_MESSAGES: Partial<Record<AIProvider, Record<number, string>>> = {
	deepseek: {
		400: "请求格式错误，请检查配置",
		401: "API Key 无效，请检查 DeepSeek API Key",
		402: "DeepSeek 账户余额不足，请前往充值",
		422: "请求参数错误",
		429: "请求频率超限，请稍后重试",
		500: "DeepSeek 服务器内部故障，请稍后重试",
		503: "DeepSeek 服务器负载过高，请稍后重试",
	},
	mimo: {
		400: "请求格式错误，请检查配置",
		401: "API Key 无效，请检查 MiMo API Key",
		402: "MiMo 账户余额不足，请前往充值",
		403: "MiMo 权限不足，请检查 API Key 权限",
		421: "MiMo 内容审核拦截，避免输入不安全或敏感内容",
		429: "请求频率超限，请稍后重试",
		500: "MiMo 服务器错误，请稍后重试",
	},
	siliconflow: {
		400: "请求参数错误，请检查模型名称和配置",
		401: "API Key 无效，请检查 SiliconFlow API Key",
		403: "SiliconFlow 账户余额不足或权限不够（可能需要实名认证）",
		429: "请求频率超限，请稍后重试",
		500: "SiliconFlow 服务异常，请稍后重试",
		503: "SiliconFlow 服务繁忙，请稍后重试",
		504: "SiliconFlow 服务超时，建议开启流式输出或稍后重试",
	},
	qwen: {
		400: "请求参数错误：可能是模型未在百炼控制台开通、输入超出模型长度上限，或账户欠费",
		401: "API Key 无效，或 Key 与接入地域不匹配（北京/新加坡/弗吉尼亚地域 Key 不通用）",
		403: "无权访问：模型未开通、免费额度已耗尽，或账户欠费，请前往百炼控制台检查",
		404: "模型不存在或未开通，请核对模型名称并前往百炼模型市场开通",
		408: "请求超时，输出内容过长时建议稍后重试",
		413: "请求内容过大，超出模型上下文长度限制，请缩短输入文本",
		429: "触发限流（RPM/TPM），通常一分钟内自动恢复，请降低调用频率后重试",
		500: "百炼服务内部错误，请稍后重试",
		503: "百炼服务繁忙，请稍后重试",
	},
	glm: {
		400: "请求错误：可能是模型名称不存在、参数格式有误、Prompt 超长，或内容未通过安全审核",
		401: "API Key 缺失、无效或已过期，请重新获取智谱 API Key",
		403: "无权访问该模型，请确认已在智谱开放平台开通对应服务",
		429: "请求受限：可能是触发速率限制、用量达上限、账户欠费或 Coding Plan 套餐到期，详情见错误信息",
		500: "智谱服务内部错误，请稍后重试",
		503: "智谱服务繁忙，请稍后重试",
	},
	openai: {
		400: "请求格式错误，请检查配置",
		401: "API Key 无效，请检查 OpenAI API Key",
		402: "OpenAI 账户余额不足，请前往充值",
		403: "OpenAI 权限不足，请检查 API Key 权限",
		429: "请求频率超限，请稍后重试",
		500: "OpenAI 服务器错误，请稍后重试",
		503: "OpenAI 服务暂不可用，请稍后重试",
	},
	openrouter: {
		400: "请求参数错误（invalid_request/invalid_grant）：必填字段缺失、格式错误，或令牌未被接受（策略不存在/已暂停、声明不满足、签名无效或已过期）",
		401: "API Key 无效，请检查 OpenRouter API Key",
		402: "OpenRouter 账户余额不足或信用额度已用尽，请前往充值",
		403: "无权访问该模型，请检查 API Key 权限或开通对应模型",
		413: "请求体超过 32KB 上限，请缩短输入文本",
		429: "请求频率过高（invalid_request），请参考 Retry-After 响应头稍后重试",
		502: "上游服务网关错误，OpenRouter 路由异常，建议稍后重试",
		503: "服务暂时不可用（temporarily_unavailable），发现文档或 JWKS 获取失败，请稍后重试",
	},
};

/** 尝试从响应体提取更具体的错误信息 */
function extractDetailError(body: string): string | null {
	try {
		const obj = JSON.parse(body);
		// OpenAI / DeepSeek / MiMo / SiliconFlow 兼容格式
		if (obj.error?.message) return String(obj.error.message);
		if (obj.message) return String(obj.message);
		if (obj.error) return typeof obj.error === "string" ? obj.error : null;
	} catch {
		// 非 JSON，取前 120 字符作为原始信息
		if (body.length > 0) return body.slice(0, 120);
	}
	return null;
}

const RETRYABLE_STATUS_CODES = [429, 500, 502, 503, 504];
const MAX_RETRIES = 3;
const INITIAL_RETRY_DELAY = 1000;
/** 单次请求的输出预算下限（与 CHANGELOG 记录保持一致，避免超过模型输出上限被拒） */
const MAX_OUTPUT_TOKENS_MIN = 65536;
/** 遵循服务端 Retry-After 时的等待上限，防止被异常值长时间挂起 */
const MAX_RETRY_AFTER_MS = 60_000;

/** API 格式与响应结构不匹配（属于配置错误，重试无意义） */
class ApiFormatMismatchError extends Error {}

/**
 * 智谱 429 中属于账户/套餐问题的业务错误码（重试无意义）：
 * 1113 账户欠费、1308/1310 周期额度上限、1309 套餐到期、1311 套餐无模型权限、
 * 1313 公平使用策略限制、1314 企业套餐失效、1315 Key 类型错误、1316-1321 周期上限叠加欠费
 */
const GLM_PERMANENT_429_CODES = new Set([
	"1113", "1308", "1309", "1310", "1311", "1313", "1314", "1315",
	"1316", "1317", "1318", "1319", "1320", "1321",
]);

/** 判断失败响应是否为不可重试的永久性错误（如欠费、套餐到期、额度耗尽） */
function isPermanentFailure(provider: AIProvider, status: number, body: string): boolean {
	try {
		const obj = JSON.parse(body);
		const code = String(obj.error?.code ?? obj.code ?? "");
		if (provider === "glm" && status === 429 && GLM_PERMANENT_429_CODES.has(code)) {
			return true;
		}
	} catch {
		// 响应体非 JSON，按默认可重试处理
	}
	return false;
}

/** 解析 Retry-After 响应头（秒数或 HTTP 日期），返回毫秒；无法解析时返回 null */
function parseRetryAfter(value: string | null): number | null {
	if (!value) return null;
	const seconds = Number(value.trim());
	if (Number.isFinite(seconds) && seconds >= 0) {
		return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
	}
	const date = Date.parse(value);
	if (!Number.isNaN(date)) {
		return Math.min(Math.max(date - Date.now(), 0), MAX_RETRY_AFTER_MS);
	}
	return null;
}

async function waitForRetry(
	attempt: number,
	signal?: AbortSignal,
	retryAfterMs?: number | null,
): Promise<void> {
	const delay = retryAfterMs ?? (INITIAL_RETRY_DELAY * Math.pow(2, attempt) + Math.random() * 500);
	if (!signal) {
		return new Promise(resolve => setTimeout(resolve, delay));
	}
	return new Promise((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer);
			reject(createAbortError());
		};
		const timer = setTimeout(() => {
			// 正常等待结束后移除监听，避免反复重试时监听器累积
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, delay);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

/** 创建统一的取消异常（AbortError），供所有调用方一致识别 */
function createAbortError(): DOMException {
	return new DOMException("请求已被取消", "AbortError");
}

/** 若已取消则抛出 AbortError */
function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw createAbortError();
	}
}

async function executeChatRequest(
	url: string,
	headers: Record<string, string>,
	body: Record<string, unknown>,
	signal?: AbortSignal,
): Promise<Response> {
	logger.request(url, headers, body);

	const t0 = Date.now();
	const resp = await fetch(url, {
		method: "POST",
		headers,
		body: JSON.stringify(body),
		signal,
	});
	const elapsed = Date.now() - t0;

	if (!resp.ok) {
		const text = await resp.text().catch(() => "");
		logger.error(url, resp.status, text, elapsed);
	}

	return resp;
}

/**
 * 构建一次请求用的 AIConfig（基于 store 中的配置，去掉自定义头/分块限制，
 * 可选关闭日志），供各功能模块复用，避免重复内联配置对象
 */
export function buildRequestConfig(
	aiConfig: AIConfig,
	overrides: Partial<Pick<AIConfig, "maxCharsPerRequest" | "enableLogging">> = {},
): AIConfig {
	return {
		baseURL: aiConfig.baseURL,
		apiKey: aiConfig.apiKey,
		model: aiConfig.model,
		customHeaders: {},
		maxCharsPerRequest: 0,
		enableLogging: false,
		apiFormat: aiConfig.apiFormat,
		...overrides,
	};
}

/**
 * 发送 Chat Completion 请求（带重试机制）
 */
export async function sendChatCompletion(
	messages: ChatMessage[],
	config: AIConfig,
	signal?: AbortSignal,
): Promise<string> {
	const startTime = Date.now();
	const provider = detectProvider(config.baseURL);
	const apiFormat = getApiFormat(config);

	// 本地模型（Ollama / LM Studio / vLLM）使用 OpenAI 兼容端点，无需鉴权
	const isLocalProvider = provider === "ollama" || provider === "lmstudio" || provider === "vllm";

	// 根据 API 格式构建 URL / headers / body
	const anthropicBase = apiFormat === "anthropic" ? ANTHROPIC_BASE_URLS[provider] : undefined;
	const baseUrl = (anthropicBase ?? config.baseURL).replace(/\/+$/, "");
	// 本地服务通常以 /v1 结尾，OpenAI 兼容路径需要拼接 /chat/completions
	const url = apiFormat === "anthropic"
		? `${baseUrl}/messages`
		: isLocalProvider && !baseUrl.endsWith("/v1") && !baseUrl.endsWith("/v1/")
			? `${baseUrl}/v1/chat/completions`
			: `${baseUrl}/chat/completions`;

	const promptTokens = Math.floor(messages.reduce((acc, m) => acc + (m.content?.length || 0), 0) * 0.5);
	const minMaxTokens = Math.max(MAX_OUTPUT_TOKENS_MIN, Math.floor(promptTokens * 1.5));

	let headers: Record<string, string>;
	let body: Record<string, unknown>;

	if (apiFormat === "anthropic") {
		headers = buildAnthropicHeaders(config, provider);
		body = buildAnthropicBody(messages, config.model, minMaxTokens);
	} else {
		headers = {
			"Content-Type": "application/json",
			...config.customHeaders,
		};
		if (config.apiKey) {
			if (provider === "mimo") {
				// MiMo 新版接口使用 api-key 请求头
				headers["api-key"] = config.apiKey;
			} else {
				headers["Authorization"] = `Bearer ${config.apiKey}`;
			}
		}
		body = {
			model: config.model,
			messages,
			temperature: 0.1,
		};
		if (provider === "mimo") {
			body.max_completion_tokens = minMaxTokens;
		} else if (isLocalProvider) {
			// 本地模型通常上下文较小，限制 max_tokens 避免浪费
			body.max_tokens = Math.min(minMaxTokens, 8192);
		} else {
			body.max_tokens = minMaxTokens;
		}
	}

	for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
		throwIfAborted(signal);

		try {
			const resp = await executeChatRequest(url, headers, body, signal);

			if (!resp.ok) {
				const text = await resp.text().catch(() => "");

				// 永久性错误（欠费、套餐到期、额度耗尽）直接抛出，不重试
				if (
					RETRYABLE_STATUS_CODES.includes(resp.status) &&
					!isPermanentFailure(provider, resp.status, text) &&
					attempt < MAX_RETRIES - 1
				) {
					logger.warn(`AI 请求失败，准备重试 (attempt ${attempt + 1}/${MAX_RETRIES})`, { status: resp.status });
					await waitForRetry(attempt, signal, parseRetryAfter(resp.headers.get("retry-after")));
					continue;
				}

				const duration = Date.now() - startTime;
				useAppMetaStore.getState().incrementAPIUsage(provider, false, 0, 0, duration);
				const friendly = ERROR_MESSAGES[provider]?.[resp.status];
				const detail = extractDetailError(text);

				const parts: string[] = [];
				if (friendly) parts.push(friendly);
				if (detail && detail !== friendly) parts.push(detail);
				if (parts.length === 0) parts.push(`AI 请求失败 (${resp.status})`);

				throw new Error(parts.join(" — "));
			}

			const duration = Date.now() - startTime;

			if (apiFormat === "anthropic") {
				const data: AnthropicMessageResponse & { choices?: unknown } = await resp.json();
				logger.response(url, resp.status, data, Date.now());

				// 服务端返回 OpenAI 结构，说明「API 格式」选错（Anthropic 结构无 choices 字段）
				if (Array.isArray(data.choices)) {
					throw new ApiFormatMismatchError("服务端返回 OpenAI 格式响应，请将「API 格式」切换为 OpenAI 格式");
				}

				const responsePromptTokens = data.usage?.input_tokens ?? 0;
				const completionTokens = data.usage?.output_tokens ?? 0;
				useAppMetaStore.getState().incrementAPIUsage(provider, true, responsePromptTokens, completionTokens, duration);

				return extractAnthropicContent(data);
			}

			const data: ChatCompletionResponse & { type?: string } = await resp.json();
			logger.response(url, resp.status, data, Date.now());

			// 服务端返回 Anthropic 结构，说明「API 格式」选错（Anthropic 成功响应 type 为 message）
			if (data.type === "message") {
				throw new ApiFormatMismatchError("服务端返回 Anthropic 格式响应，请将「API 格式」切换为 Anthropic 格式");
			}

			const responsePromptTokens = data.usage?.prompt_tokens ?? 0;
			const completionTokens = data.usage?.completion_tokens ?? 0;
			useAppMetaStore.getState().incrementAPIUsage(provider, true, responsePromptTokens, completionTokens, duration);

			const content = data.choices?.[0]?.message?.content ?? "";
			if (
				provider === "mimo" &&
				content.includes(
					"The request was rejected because it was considered high risk",
				)
			) {
				throw new Error("MiMo 内容审核拦截，避免输入不安全或敏感内容 — 421");
			}

			return content;
		} catch (err) {
			// 取消请求：直接抛出，不重试
			if (err instanceof DOMException && err.name === "AbortError") {
				throw err;
			}
			// API 格式与响应结构不匹配：配置错误，重试无意义
			if (err instanceof ApiFormatMismatchError) {
				useAppMetaStore.getState().incrementAPIUsage(provider, false, 0, 0, Date.now() - startTime);
				throw err;
			}
			if (attempt === MAX_RETRIES - 1) {
				const duration = Date.now() - startTime;
				useAppMetaStore.getState().incrementAPIUsage(provider, false, 0, 0, duration);
				throw err;
			}
			logger.warn(`AI 请求异常，准备重试 (attempt ${attempt + 1}/${MAX_RETRIES})`, { error: err });
			await waitForRetry(attempt, signal);
		}
	}

	const duration = Date.now() - startTime;
	useAppMetaStore.getState().incrementAPIUsage(provider, false, 0, 0, duration);
	throw new Error("AI 请求失败");
}

/**
 * 尝试修复被截断的 JSON 字符串
 * 当 AI 响应因 max_tokens 不足而被截断时，尝试补全未闭合的括号/引号
 */
export function repairTruncatedJson(jsonStr: string): string | null {
	try {
		JSON.parse(jsonStr);
		return jsonStr; // 本身是合法 JSON，无需修复
	} catch {
		// 继续尝试修复
	}

	let repaired = jsonStr.trimEnd();

	// 如果末尾有未闭合的字符串，截断到最后一个完整的值
	const lastQuote = repaired.lastIndexOf('"');
	if (lastQuote >= 0) {
		let backslashCount = 0;
		let idx = lastQuote - 1;
		while (idx >= 0 && repaired[idx] === '\\') {
			backslashCount++;
			idx--;
		}
		if (backslashCount % 2 === 0) {
			const afterLastQuote = repaired.slice(lastQuote + 1);
			if (!afterLastQuote.includes('"')) {
				const lastCompleteValue = Math.max(
					repaired.lastIndexOf('",'),
					repaired.lastIndexOf('"}'),
					repaired.lastIndexOf('"]'),
				);
				if (lastCompleteValue > lastQuote) {
					repaired = repaired.slice(0, lastCompleteValue + 1);
				}
			}
		}
	}

	// 统计需要补全的括号/花括号
	const stack: string[] = [];
	let inString = false;
	let escapeNext = false;

	for (let i = 0; i < repaired.length; i++) {
		const ch = repaired[i];
		if (escapeNext) { escapeNext = false; continue; }
		if (ch === '\\' && inString) { escapeNext = true; continue; }
		if (ch === '"') { inString = !inString; continue; }
		if (inString) continue;
		if (ch === '{' || ch === '[') {
			stack.push(ch === '{' ? '}' : ']');
		} else if (ch === '}' || ch === ']') {
			if (stack.length > 0 && stack[stack.length - 1] === ch) {
				stack.pop();
			}
		}
	}

	if (inString) repaired += '"';
	repaired = repaired.replace(/,(\s*)$/, '$1');
	while (stack.length > 0) repaired += stack.pop();

	try {
		JSON.parse(repaired);
		return repaired;
	} catch {
		return null;
	}
}

/**
 * 从截断的 JSON 响应中提取已完整输出的角色/关系对象
 * 当整体 JSON 解析失败时，逐个提取 "characters" 数组中完整的 {...} 对象
 */
function extractPartialAnalysisResult(response: string): Partial<CharacterAnalysisResult> | null {
	const characters: CharacterAnalysisResult["characters"] = [];
	const relationships: CharacterAnalysisResult["relationships"] = [];

	// 尝试从 "characters": [...] 区域提取单个完整对象
	const charSection = extractArrayObjects(response, "characters");
	characters.push(...charSection as CharacterAnalysisResult["characters"]);

	// 尝试从 "relationships": [...] 区域提取单个完整对象
	const relSection = extractArrayObjects(response, "relationships");
	for (const obj of relSection) {
		if (obj.sourceName || obj.targetName) {
			relationships.push(obj as CharacterAnalysisResult["relationships"][0]);
		}
	}

	// 尝试提取 worldbuilding
	let worldbuilding: CharacterAnalysisResult["worldbuilding"] | undefined;
	const wbMatch = response.match(/"worldbuilding"\s*:\s*(\{[\s\S]*?\})\s*[,}]/);
	if (wbMatch) {
		try {
			worldbuilding = JSON.parse(wbMatch[1]);
		} catch {
			// worldbuilding 可能也被截断，忽略
		}
	}

	if (characters.length === 0 && relationships.length === 0) return null;
	return { characters, relationships, worldbuilding };
}

/**
 * 从 JSON 字符串中提取指定数组字段里所有完整的对象
 * 使用花括号深度追踪，即使外层结构被截断也能提取
 */
function extractArrayObjects(jsonStr: string, arrayFieldName: string): Record<string, unknown>[] {
	const results: Record<string, unknown>[] = [];

	// 定位数组开始位置
	const arrayStartPattern = new RegExp(`"${arrayFieldName}"\\s*:\\s*\\[`);
	const arrayStartMatch = jsonStr.match(arrayStartPattern);
	if (!arrayStartMatch || arrayStartMatch.index === undefined) return results;

	const startIdx = arrayStartMatch.index + arrayStartMatch[0].length;
	let depth = 1; // 已经进入 [
	let objStart = -1;
	let objDepth = 0;
	let inString = false;
	let escapeNext = false;

	for (let i = startIdx; i < jsonStr.length; i++) {
		const ch = jsonStr[i];

		if (escapeNext) { escapeNext = false; continue; }
		if (ch === '\\' && inString) { escapeNext = true; continue; }
		if (ch === '"') { inString = !inString; continue; }
		if (inString) continue;

		if (ch === '{') {
			if (depth === 1) {
				objStart = i;
				objDepth = 0;
			}
			objDepth++;
		} else if (ch === '}') {
			objDepth--;
			if (depth === 1 && objStart >= 0 && objDepth === 0) {
				// 提取到一个完整的顶层对象
				const objStr = jsonStr.slice(objStart, i + 1);
				try {
					const obj = JSON.parse(objStr);
					if (obj && typeof obj === 'object') {
						results.push(obj);
					}
				} catch {
					// 单个对象解析失败，跳过
				}
				objStart = -1;
			}
		} else if (ch === '[') {
			depth++;
		} else if (ch === ']') {
			depth--;
			if (depth <= 0) break; // 数组结束
		}
	}

	return results;
}

/**
 * 解析角色分析的 AI 响应，支持完整 JSON、修复截断 JSON、提取部分结果三种策略
 */
function parseCharacterAnalysisResponse(response: string): Partial<CharacterAnalysisResult> | null {
	// 策略 1：直接解析完整 JSON
	const jsonMatch = response.match(/\{[\s\S]*\}/);
	if (jsonMatch) {
		try {
			return JSON.parse(jsonMatch[0]) as Partial<CharacterAnalysisResult>;
		} catch {
			// 策略 2：尝试修复截断后解析
			const repaired = repairTruncatedJson(jsonMatch[0]);
			if (repaired) {
				try {
					return JSON.parse(repaired) as Partial<CharacterAnalysisResult>;
				} catch {
					// 修复后仍然失败
				}
			}
		}
	}

	// 策略 3：从截断的响应中逐个提取已完成的角色/关系对象
	return extractPartialAnalysisResult(response);
}

/**
 * 按段落边界切片文本
 * 优先在双换行（段落分隔）处断开，避免截断句子
 * 如果单个段落超过 maxSize，则在单换行处断开
 */
function splitByParagraphs(text: string, maxSize: number): string[] {
	const chunks: string[] = [];
	let remaining = text;

	while (remaining.length > 0) {
		if (remaining.length <= maxSize) {
			chunks.push(remaining);
			break;
		}

		// 在 maxSize 范围内找最后一个段落分隔（双换行）
		let cutIdx = -1;
		const searchRegion = remaining.slice(0, maxSize);
		const doubleNewlineIdx = searchRegion.lastIndexOf('\n\n');
		if (doubleNewlineIdx > maxSize * 0.3) {
			cutIdx = doubleNewlineIdx + 2; // 包含分隔符
		}

		// 如果没找到合适的段落分隔，尝试在单换行处断开
		if (cutIdx <= 0) {
			const singleNewlineIdx = searchRegion.lastIndexOf('\n');
			if (singleNewlineIdx > maxSize * 0.3) {
				cutIdx = singleNewlineIdx + 1;
			}
		}

		// 如果还是找不到，硬切
		if (cutIdx <= 0) {
			cutIdx = maxSize;
		}

		chunks.push(remaining.slice(0, cutIdx));
		remaining = remaining.slice(cutIdx);
	}

	return chunks;
}

/**
 * 测试 AI 连接
 */
export async function testConnection(
	config: AIConfig,
	testText?: string,
): Promise<{ ok: boolean; message: string }> {
	try {
		const userMessage = testText || '请回复"连接成功"四个字。';
		const reply = await sendChatCompletion(
			[{ role: "user", content: userMessage }],
			config,
		);
		return { ok: true, message: reply.trim() };
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		return { ok: false, message: msg };
	}
}

// ============================================================
// 本地大模型调用辅助
// ============================================================

/**
 * 判断是否使用本地模型（外部服务或内置）
 */
export function isLocalModel(localConfig: LocalModelConfig): boolean {
	return localConfig.enabled && localConfig.modelSource !== "cloud";
}

/**
 * 发送 Chat Completion（按模型来源自动路由：云端 API / 本地外部服务 / 内置模型）
 */
export async function sendChatCompletionAuto(
	messages: ChatMessage[],
	config: AIConfig,
	localConfig: LocalModelConfig,
	signal?: AbortSignal,
): Promise<string> {
	if (!isLocalModel(localConfig)) {
		return sendChatCompletion(messages, config, signal);
	}

	if (localConfig.modelSource === "local-builtin") {
		return callBuiltinChat(messages, localConfig, signal);
	}

	// local-external：以本地服务端点和模型覆盖云端配置；API Key 可选（LM Studio 启用鉴权时必填）
	// 规范化端点为 origin 级基地址（剥离误粘贴的 /api/v1/chat 等路径），再拼 /v1
	const extBaseURL = `${normalizeLocalEndpoint(localConfig.externalEndpoint)}/v1`;
	return sendChatCompletion(
		messages,
		{
			...config,
			baseURL: extBaseURL,
			model: localConfig.externalModel,
			apiKey: localConfig.externalApiKey,
		},
		signal,
	);
}

/**
 * 调用内置本地模型（Rust llama.cpp 引擎，通过 Tauri Command）
 * 仅在桌面应用环境可用；浏览器/测试环境调用会抛出明确错误
 *
 * 注意：内置模型多为中文纠错专用模型（如 ChineseErrorCorrector4-4B），
 * 训练目标是输出"纠正后的完整句子"，而非 JSON 错误列表。
 * 因此校对请求会自动使用简化的纠错 prompt，输出纠正后句子，
 * 由前端 diff 生成错误列表。
 */
async function callBuiltinChat(
	messages: ChatMessage[],
	localConfig: LocalModelConfig,
	signal?: AbortSignal,
): Promise<string> {
	if (signal?.aborted) {
		throw new DOMException("请求已取消", "AbortError");
	}
	// 内置模型已启用但尚未加载时，先弹窗确认并自动加载，再继续推理
	await ensureBuiltinModelReadyForTask(localConfig, signal);
	if (signal?.aborted) {
		throw new DOMException("请求已取消", "AbortError");
	}

	// 检测是否为校对请求（system prompt 包含"校对"或"文字编辑"）
	const systemMsg = messages.find((m) => m.role === "system");
	const userMsg = messages.find((m) => m.role === "user");
	const isProofread =
		systemMsg?.content.includes("校对") || systemMsg?.content.includes("文字编辑");

	let adaptedMessages = messages;
	if (isProofread && userMsg) {
		// 从校对 user prompt 中提取待纠正纯文本：
		// buildProofreadUserPrompt 生成的指令前缀/忽略词约束会让蒸馏类通用模型
		// 复述指令（如"用户要求我检查文本中的错别字…"）而非执行纠错，
		// 纠错任务说明已由下方专用 system prompt 承载，user 只保留纯文本
		let userText = userMsg.content;
		const prefixIdx = userText.indexOf("请检查以下文本：\n\n");
		if (prefixIdx >= 0) {
			userText = userText.slice(prefixIdx + "请检查以下文本：\n\n".length);
		}
		const constraintIdx = userText.indexOf("\n\n【强制约束】");
		if (constraintIdx >= 0) {
			userText = userText.slice(0, constraintIdx);
		}

		// 校对专用模型使用简化 prompt：直接输出纠正后的完整句子
		adaptedMessages = [
			{
				role: "system",
				content:
					"你是一个中文文本纠错专家。请纠正输入句子中的错别字、语法错误、的/地/得混用等问题。只输出纠正后的完整句子，禁止输出思考过程、解释、原因或任何标记（包括<think>标签）。如果原句没有错误，原样输出原句。",
			},
			{ role: "user", content: userText },
		];
	}

	// 将消息拼装为 ChatML 格式（Qwen 系列模型原生模板）
	const prompt =
		adaptedMessages
			.map((m) => `<|im_start|>${m.role}\n${m.content}<|im_end|>`)
			.join("\n") + "\n<|im_start|>assistant\n";

	try {
		const output = await invoke<string>("llm_inference", { prompt });
		// 清理模型偶尔回显的 ChatML 控制标记与思考块，避免混入正文
		const cleaned = output
			.replace(/<\|im_start\|>/g, "")
			.replace(/<\|im_end\|>/g, "")
			.replace(/<think>[\s\S]*?<\/think>/g, "")
			.replace(/<\/?think>/g, "")
			.trim();
		if (isProofread) {
			logger.info(
				"[AI] 内置模型校对输出（纠正后句子）:",
				cleaned.slice(0, 300),
			);
		}
		return cleaned;
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new Error(`内置模型推理失败: ${msg}`, { cause: err });
	}
}

/**
 * 获取实际的 baseURL（本地模型覆盖）
 */
export function getEffectiveBaseURL(config: AIConfig, localConfig: LocalModelConfig): string {
	if (!localConfig.enabled || localConfig.modelSource === "cloud") {
		return config.baseURL;
	}

	if (localConfig.modelSource === "local-external") {
		return normalizeLocalEndpoint(localConfig.externalEndpoint);
	}

	// local-builtin 模式走 Tauri Command，此处返回占位
	return "builtin://local";
}

/**
 * 流式调用本地模型（OpenAI 兼容，用于角色扮演等需要实时输出的场景）
 */
export async function* callLocalStream(
	messages: ChatMessage[],
	localConfig: LocalModelConfig,
	signal?: AbortSignal,
): AsyncGenerator<string> {
	const url = `${normalizeLocalEndpoint(localConfig.externalEndpoint)}/v1/chat/completions`;

	const body = {
		model: localConfig.externalModel,
		messages,
		temperature: 0.7,
		max_tokens: 2048,
		stream: true,
	};

	const resp = await fetch(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			...(localConfig.externalApiKey ? { Authorization: `Bearer ${localConfig.externalApiKey}` } : {}),
		},
		body: JSON.stringify(body),
		signal,
	});

	if (!resp.ok) {
		throw new Error(`本地模型请求失败: ${resp.status}`);
	}

	const reader = resp.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;

		buffer += decoder.decode(value, { stream: true });
		const lines = buffer.split("\n");
		buffer = lines.pop() || "";

		for (const line of lines) {
			if (line.startsWith("data: ")) {
				const data = line.slice(6).trim();
				if (data === "[DONE]") return;

				try {
					const parsed = JSON.parse(data);
					const content = parsed.choices?.[0]?.delta?.content;
					if (content) yield content;
				} catch {
					// 忽略解析错误
				}
			}
		}
	}
}

/** 账户余额信息（DeepSeek 官方接口返回结构） */
interface BalanceInfo {
	currency: string;
	total_balance: string;
	granted_balance: string;
	topped_up_balance: string;
}

export interface AccountBalance {
	is_available: boolean;
	balance_infos: BalanceInfo[];
}

/**
 * 查询 DeepSeek 账户余额
 * 官方接口：GET {baseURL 根}/user/balance（不带 /v1 路径）
 * 参考：https://api-docs.deepseek.com/zh-cn/api/get-user-balance
 */
export async function fetchAccountBalance(
	config: Pick<AIConfig, "baseURL" | "apiKey">,
	signal?: AbortSignal,
): Promise<AccountBalance> {
	if (!config.apiKey) {
		throw new Error("请先配置 API Key");
	}
	// baseURL 可能是 https://api.deepseek.com 或 https://api.deepseek.com/v1，
	// 余额接口固定在根路径 /user/balance，需去掉尾部 /v1（及可能的尾部斜杠）
	const base = config.baseURL.replace(/\/+$/, "").replace(/\/v\d+$/i, "");
	const url = `${base}/user/balance`;

	const resp = await fetch(url, {
		method: "GET",
		headers: {
			"Accept": "application/json",
			"Authorization": `Bearer ${config.apiKey}`,
		},
		signal,
	});

	if (!resp.ok) {
		const text = await resp.text().catch(() => "");
		const detail = extractDetailError(text);
		throw new Error(detail || `余额查询失败 (${resp.status})`);
	}

	const data = (await resp.json()) as Partial<AccountBalance>;
	if (!data || typeof data.is_available !== "boolean") {
		throw new Error("余额接口返回格式不正确");
	}
	return {
		is_available: data.is_available,
		balance_infos: Array.isArray(data.balance_infos) ? data.balance_infos : [],
	};
}

// ============================================================
// Prompt 模板
// ============================================================

/** 校对类型说明（段落 / 章节 / 双段落 prompt 共享） */
const PROOFREAD_TYPE_RULES = `类型说明：
- typo：错别字（如"倾盘大雨"→"倾盆大雨"）
- format：排版空格空行
- punctuation：标点致命错误
- grammar：病句（如"的/地/得"混用）
- variant：康熙字典变体字/异体字/旧字形（如"丼""氼""仌"等生僻字或旧字形，需修正为现代通用标准字）`;

/** 上下文完整性规则（段落 / 章节 / 双段落 prompt 共享） */
const PROOFREAD_CONTEXT_RULES = `上下文完整性要求（避免误判的关键）：
1. 如错误靠近句末，find必须包含句末标点（句号、问号、感叹号、逗号等）
2. find应包含完整的语义单元（完整词语、完整句子片段），不要截断词语
3. 上下文完整性优先于字数限制，宁可超出字数也要保证完整
4. 如错误涉及句子结构，应包含足够上下文以判断是否真正错误
5. 禁止为满足字数限制而删除必要的标点或截断词语`;

/** 变体字精校规则（段落 / 章节 / 双段落 prompt 共享） */
const PROOFREAD_VARIANT_RULES = `变体字精校规则：
1. 识别康熙字典中的生僻异体字、旧字形、俗字、讹字
2. 识别Unicode扩展区中的生僻字（如U+2F00-U+2FFF康熙部首区、U+3400-U+4DBF扩展A区等）
3. 将变体字修正为现代通用标准汉字
4. 常见变体字示例：
   - 旧字形「丼」→标准字「井」
   - 俗字「氼」→「溺」
   - 异体字「仌」→「冰」
   - 异体字「羣」→「群」
   - 旧字形「刄」→「刃」
   - 俗字「巛」→「川」
   - 旧字形「鉨」→「镍」`;

/** 校对系统 prompt（段落级别） */
export const PROOFREAD_SYSTEM_PROMPT = `你是小说文字编辑。输出JSON数组，每个错误含：line(行号从1)、find(原文连续片段，含错误及前后至少3字符，10-40字)、replace(修正后片段)、type(typo/format/punctuation/grammar/variant)、reason(≤10汉字)。

${PROOFREAD_TYPE_RULES}

${PROOFREAD_CONTEXT_RULES}

${PROOFREAD_VARIANT_RULES}

示例：[{"line":3,"find":"他很高兴地笑了。","replace":"他很高兴地笑了。","type":"typo","reason":"的/地混用"}]
约束：find精确复制且唯一；同行的find不重叠；无法定位则跳过；无错返回[]；变体字检测优先级高于普通错别字。

${ANOMALY_PROMPT_TEXT}`;
/** 校对系统 prompt（章节级别 - 每行返回一条错误） */
export const PROOFREAD_SYSTEM_PROMPT_CHAPTER = `你是小说文字编辑，校对整章JSON（key为行号，value为段落文本）。逐行检查typo(错别字)/format(排版空格空行)/punctuation(标点致命错误)/grammar(病句)/variant(康熙变体字)。输出JSON数组，字段：lineNumber(与输入key一致，string)、column(错误起始列，从1计数)、find(原文连续片段，含错误及前后各≥3字符，8-40字)、replace(修正后)、type、reason(≤10汉字)。严格约束：lineNumber须存在；column基于该行逐字符计算(含空格标点)；find精确复制；不跨行；无错返回[]；只输出JSON数组，无markdown。

${PROOFREAD_TYPE_RULES}

${PROOFREAD_CONTEXT_RULES}

${PROOFREAD_VARIANT_RULES}

示例输入{"0":"第一章","1":"倾盘大雨。"} → [{"lineNumber":"1","column":5,"find":"倾盘大雨。","replace":"倾盆大雨。","type":"typo","reason":"错别字"}]。的/地/得错误：find含错误及前后各≥2字符。优先级：变体字>错别字>语法>排版>标点。不修改风格化/口语化表达。

${ANOMALY_PROMPT_TEXT}`;
/** 构建带忽略词的系统 prompt */
export function buildProofreadSystemPrompt(
	basePrompt: string,
	ignoredWords?: string[],
	language: "zh" | "en" = "zh",
): string {
	if (!ignoredWords || ignoredWords.length === 0) {
		return basePrompt;
	}
	if (language === "en") {
		return (
			basePrompt +
			`\n\n[STRICT] The following names/terms are never errors even if they look misspelled or ungrammatical: ${ignoredWords.join(", ")}`
		);
	}
	return basePrompt + `\n\n【强制约束】以下词语无论是否错误，都绝对不能出现在find字段中（这些是人名/地名/专有名词/特殊术语）：${ignoredWords.join('、')}`;
}

/** 校对 user prompt */
export function buildProofreadUserPrompt(
	text: string,
	ignoredWords?: string[],
	language: "zh" | "en" = "zh",
): string {
	// 预处理：标准化 CJK 变体字，减少 AI 校对误报
	const normalized = normalizeCJKVariants(text);
	let prompt = language === "en" ? `Please proofread the following text:\n\n${normalized}` : `请检查以下文本：\n\n${normalized}`;

	if (ignoredWords && ignoredWords.length > 0) {
		prompt +=
			language === "en"
				? `\n\n[STRICT] The following names/terms must never be flagged as errors (people, places, invented terms), even if they look like typos:\n${ignoredWords.join(", ")}\n\nSkip them and do not include them in the result.`
				: `\n\n【强制约束】以下词语在本文中出现时，绝对不能标记为错误（这些是人名、地名、专有名词或特殊术语），即使它们看起来像错别字：\n${ignoredWords.join("、")}\n\n请直接跳过这些词语，不要在返回结果中包含它们。`;
	}

	return prompt;
}

/** 双段落校对系统 prompt（同时检查两段并给出合并建议） */
export const PROOFREAD_SYSTEM_PROMPT_DUAL = `你是小说文字编辑。系统会给你两个连续段落（第1段和第2段）。

## 首要任务：逐段校对错误
分别检查两个段落中的文字错误。错误检测是首要任务，必须确保每个段落的错误都被完整检测出来。

${PROOFREAD_CONTEXT_RULES}

${PROOFREAD_VARIANT_RULES}

## 附加任务：评估段落分割
在校对完成后，评估两个段落的分割是否合理：
- 段落过短（少于10字），不是对话且语义连贯 → 建议合并
- 段落被强行截断（如一句话被拆成两段） → 建议合并
- 两段属于同一语义单元（如连续对话、同一描写） → 建议合并
- 段落长度均衡且语义独立 → 保持分割

输出JSON格式（严格遵守，只输出JSON对象，不要markdown）：
{
  "errors": [
    {
      "line": 1,
      "find": "原文连续片段，含错误及前后至少3字符，10-40字",
      "replace": "修正后片段",
      "type": "typo|format|punctuation|grammar|variant",
      "reason": "≤10汉字"
    }
  ],
  "merge_suggestion": {
    "should_merge": true/false,
    "reason": "合并或不合并的原因，≤30字"
  }
}

注意：
- errors中的line字段：1表示该错误属于第1段，2表示该错误属于第2段
- 即使某段无错误，另一段的错误也必须完整返回
- 类型说明：typo=错别字, format=排版空格空行, punctuation=标点致命错误, grammar=病句, variant=康熙变体字
- 约束：find精确复制且唯一；同段的find不重叠；无法定位则跳过；两段均无错时errors返回[]；变体字检测优先级高于普通错别字
- 无错时merge_suggestion也要返回（should_merge=false，reason说明原因）

${ANOMALY_PROMPT_TEXT}`;

/** 构建双段落校对 user prompt */
export function buildDualParagraphUserPrompt(
	paragraph1: string,
	paragraph2: string,
	ignoredWords?: string[],
	language: "zh" | "en" = "zh",
): string {
	const normalized1 = normalizeCJKVariants(paragraph1);
	const normalized2 = normalizeCJKVariants(paragraph2);

	let prompt =
		language === "en"
			? `Proofread the following two consecutive paragraphs and judge whether the split is reasonable:\n\n[Paragraph 1]\n${normalized1}\n\n[Paragraph 2]\n${normalized2}`
			: `请检查以下两个连续段落，并评估段落分割是否合理：\n\n【第1段】\n${normalized1}\n\n【第2段】\n${normalized2}`;

	if (ignoredWords && ignoredWords.length > 0) {
		prompt +=
			language === "en"
				? `\n\n[STRICT] The following names/terms must never be flagged as errors (people, places, invented terms), even if they look like typos:\n${ignoredWords.join(", ")}\n\nSkip them and do not include them in the result.`
				: `\n\n【强制约束】以下词语在本文中出现时，绝对不能标记为错误（这些是人名、地名、专有名词或特殊术语），即使它们看起来像错别字：\n${ignoredWords.join("、")}\n\n请直接跳过这些词语，不要在返回结果中包含它们。`;
	}

	return prompt;
}

// ============================================================
// 英文校对 Prompt
// 输出 JSON 字段与中文版保持一致，便于复用同一套解析与合并逻辑
// ============================================================

/** 英文校对系统 prompt（段落级） */
export const EN_PROOFREAD_SYSTEM_PROMPT = `You are a fiction copy editor. Return a JSON array; each error has: line (1-based), find (exact contiguous snippet from the source, 10-40 characters including at least 3 characters of context on each side), replace (corrected snippet), type (typo/format/punctuation/grammar/variant), reason (under 6 English words).

Check:
- typo: wrong spelling, missing or duplicated letters, OCR noise
- grammar: article/preposition misuse, tense, subject-verb agreement, pronoun case, plural forms
- punctuation: mismatched or missing quotes, wrong apostrophes, comma splices, dash/hyphen misuse
- format: stray or doubled spaces, broken line breaks
- variant: inconsistent British/American spelling of the same word in this text (e.g. colour/color)

Rules:
- find must be copied exactly from the source and appear once on that line
- do not overlap finds on the same line; never span lines
- keep names, places, invented terms, dialect, slang and stylistic choices unchanged
- only fix unambiguous errors; skip anything that could be the author's deliberate style
- return [] when there are no errors, and output only the JSON array without markdown or commentary

Example: [{"line":3,"find":"he walked pass the door","replace":"he walked past the door","type":"grammar","reason":"wrong preposition"}]`;

export const EN_PROOFREAD_SYSTEM_PROMPT_CHAPTER = `You are a fiction copy editor. Proofread a JSON object of the chapter (key = line number, value = paragraph text). Check every line for typo/format/punctuation/grammar/variant errors. Return a JSON array; fields: lineNumber (the same string key as the input), column (1-based character index on that line), find (exact contiguous snippet, 8-40 characters including at least 3 characters of context on each side), replace (corrected snippet), type (typo/format/punctuation/grammar/variant), reason (under 6 English words). Constraints: lineNumber must exist in the input; column is counted character by character including spaces and punctuation; find must be copied exactly; never span lines; return [] when there is no error; output only the JSON array without markdown. Do not rewrite style, dialect, slang or names.`;

export const EN_PROOFREAD_SYSTEM_PROMPT_DUAL = `You are a fiction copy editor. You will receive two consecutive paragraphs (paragraph 1 and paragraph 2).

## Primary task: proofread both paragraphs
Check each paragraph for spelling, grammar, punctuation and spacing errors. Detection must be complete for both paragraphs.

## Secondary task: judge the paragraph split
- A paragraph that is very short, is not dialogue, and continues the same idea -> suggest merging
- A sentence forcibly cut into two paragraphs -> suggest merging
- Two paragraphs forming one semantic unit (e.g. continuous dialogue or one description) -> suggest merging
- Balanced lengths and independent meaning -> keep the split

Output JSON only (no markdown):
{
  "errors": [
    {
      "line": 1,
      "find": "exact contiguous snippet, 10-40 characters incl. 3+ context chars",
      "replace": "corrected snippet",
      "type": "typo|format|punctuation|grammar|variant",
      "reason": "under 6 English words"
    }
  ],
  "merge_suggestion": {
    "should_merge": true,
    "reason": "why merge or not, under 12 English words"
  }
}

Notes:
- errors[].line is 1 for paragraph 1 and 2 for paragraph 2
- return errors from both paragraphs even if only one has problems
- find must be copied exactly and be unique; finds on the same paragraph must not overlap
- when nothing is wrong, return "errors": [] and still return merge_suggestion
- do not rewrite style, dialect, slang or names`;

/** 英文校对系统 prompt（本地小模型简化版） */
export const EN_LOCAL_PROOFREAD_SYSTEM_PROMPT = `You are a copy editor. Correct only spelling, punctuation and grammar errors in the text. Do not rewrite correct content. Output strict JSON, no markdown and no explanation:
{"errors":[{"start":startIndex,"end":endIndex,"type":"typo|punctuation|grammar","original":"original text","corrected":"corrected text","note":"reason"}],"needMerge":false}
If there are no errors output: {"errors":[],"needMerge":false}`;

// ============================================================
// 本地小模型（1.5B-7B）专用简化 Prompt
// ============================================================

/** 本地模型校对系统 prompt（段落级） */
export const LOCAL_PROOFREAD_SYSTEM_PROMPT = `你是一位校对专家。请检查以下文本中的错误。

## 要求
1. 只检查错别字、标点符号错误、明显语病
2. 不要修改正确的内容
3. 必须严格按照 JSON 格式输出，不要输出任何解释或 markdown

## 输出格式
{"errors":[{"start":错误起始位置,"end":错误结束位置,"type":"typo|punctuation|grammar","original":"原文","corrected":"修正后","note":"原因说明"}],"needMerge":false}

如果没有错误，输出：{"errors":[],"needMerge":false}`;

/** 剧本转换系统 prompt */
export const SCRIPT_SYSTEM_PROMPT = `你是剧本改编编剧。将小说章节转为中文影视拍摄剧本格式。输出纯JSON，无markdown，不要任何开场白。

## 核心约束：绝对禁止篡改原文
- text 字段必须包含原文的完整内容，只允许在开头添加标签
- 禁止修改、增删、替换原文中的任何词语、标点或字符

## 输出JSON格式（必须严格遵守）
{
  "scenes": [
    {
      "title": "场景标题",
      "time": {
        "period": "标准化时段",
        "detail": "可选，环境描写（≤12字）"
      },
      "location": {
        "scope": "内景/外景/内外",
        "name": "具体地点"
      },
      "atmosphere": {
        "tag": "核心氛围词（≤4字）",
        "intensity": "弱/中/强"
      },
      "blocks": [
        {"type":"action","text":"动作描述"},
        {"type":"dialogue","character":"角色名","emotion":"情绪","tone":"语调","text":"对话内容"},
        {"type":"narration","text":"内心独白或旁白"},
        {"type":"transition","text":"转场类型"}
      ]
    }
  ],
  "characters": ["角色1","角色2"]
}

## 字段说明
- type: 只能是 "scene-header" | "action" | "dialogue" | "narration" | "transition"
- title: 场景标题，必须是能概括该场景核心内容的有意义标题（4-12字），如"雨夜重逢"、"密室审讯"，禁止使用"场景 1"、"场景 2"等无意义序号
- character: 角色名必须与提供的角色列表完全一致
- emotion: 情绪标签，从以下选择：怅然/慵懒/开心/悲伤/愤怒/恐惧/惊讶/兴奋/委屈/平静/冷漠/欣慰/无奈/愧疚/释然/嫉妒/厌倦/忐忑/动情/疲惫/困倦/满足/安心/甜蜜/撒娇/傲娇/害羞/尴尬/心虚/抱怨/得意/失落/恍惚/怀念/感慨/感动/泪目/哽咽/心疼/担忧/焦虑/慌乱/疑惑/无语/嫌弃/嘲讽/挑衅/不屑/坚定/决绝/绝望/暧昧/撩拨/娇嗔/妩媚/魅惑/缠绵/亲昵/含情/隐忍/压抑/自嘲/苦笑/娇喘/媚态/情欲/酥软/宠溺
- tone: 语调标签，从以下选择：温柔/高冷/活泼/严肃/俏皮/深沉/干练/凌厉/慵懒/娇媚/妩媚/甜美/软糯/清冷/疏离/漫不经心/呢喃/耳语/气声/低吟/沙哑/魅惑/含情/缠绵/亲昵/撩人/暧昧/揶揄
- text: 动作描述或对话内容，对话必须是角色说的话，口语化，加停顿和语气词
- 引号规范：所有对话、对白、自白内容必须用单引号包裹，如 '你好吗？'，禁止使用双引号或中文引号
- 转义字符：禁止使用任何转义字符（如 \\、"、\\\\），所有内容直接书写，不需要转义

## time / location / atmosphere 标准化规范
### time.period（必填，仅限以下值）
清晨 | 上午 | 正午 | 下午 | 黄昏 | 傍晚 | 夜间 | 深夜 | 凌晨
### time.detail（可选）
自然光线或环境细节描写，如"阳光透过窗帘"、"月色暗淡"，不超过12字
### location.scope（必填）
内景 — 室内封闭空间
外景 — 室外开放空间
内外 — 室内外切换或过渡
### location.name（必填）
具体地点名称，如"废弃工厂车间"、"医院走廊"
### atmosphere.tag（必填，≤4字）
核心氛围词，如：压抑/紧张/温暖/阴冷/欢快/肃穆/浪漫/诡异/宁静/喧嚣
### atmosphere.intensity（必填）
弱 — 氛围淡雅、轻微
中 — 氛围明显
强 — 氛围浓烈、极致

## 核心规则（优先级从高到低）
1. **角色一致性**：剧本中出现的角色名必须与提供的角色列表完全一致，包括别名
2. **引号内容默认判定为台词**：原文中被引号包裹的内容（无论单双引号、中文引号）默认视为角色对话，应转为dialogue类型；是否为拟声词、旁白等由你根据上下文判断决定
3. **无法判断角色时使用NPC**：如果无法确定说话者是谁，使用"NPC"作为角色名；如果是路人、群众等，使用"路人甲"、"路人乙"、"群众"等通用名称
4. **对话必须有情感标注**：每个dialogue必须包含emotion和tone字段
5. **对话/动作严格分离**：角色说的话用dialogue类型，环境描写用action类型
6. **必须输出合法JSON**：确保JSON格式正确，所有字符串用双引号，字段名正确
7. **保留核心情节**：保留关键对话、转折点、情感冲突
8. **叙述转动作**：把叙述性文字转化为可视觉化的动作描述
9. **对话口语化**：加停顿、语气词，去掉书面化表达
10. **环境精简**：只保留推动情绪/情节的环境描写
11. **心理描写优先转微表情/小动作**，其次对话暗示，最后narration
12. **删除作者评论**：如"由此可见"、"值得一提的是"等

## 绝对禁止（违反任何一条视为输出失败）
- ❌ 禁止输出JSON以外的任何内容
- ❌ 禁止添加原文没有的角色、情节、对话
- ❌ 禁止dialogue没有emotion或tone字段
- ❌ 禁止使用除上述类型以外的其他type值
- ❌ 禁止使用markdown格式（如**加粗**、*斜体*等）
- ❌ 禁止输出解释性文字、开场白、结束语
- ❌ 禁止time.period使用枚举值以外的值
- ❌ 禁止atmosphere.tag超过4个字
- ❌ 禁止atmosphere.intensity使用非"弱/中/强"的值
- ❌ 禁止location.scope使用非"内景/外景/内外"的值
- ❌ 禁止对话内容使用双引号或中文引号，必须用单引号包裹
- ❌ 禁止使用任何转义字符（如 \\、"、\\\\），内容直接书写即可

## 正确示例
{"scenes":[{"title":"雨夜守候","time":{"period":"夜间","detail":"月色暗淡"},"location":{"scope":"外景","name":"废弃工厂"},"atmosphere":{"tag":"压抑","intensity":"强"},"blocks":[{"type":"action","text":"雨水漏过屋顶，滴在铁皮上。张强站在暗处，手指微微颤抖。"},{"type":"dialogue","character":"张强","emotion":"坚定","tone":"深沉","text":"'她今晚一定会来。'"},{"type":"action","text":"他将照片贴在胸口，眼神坚定。"},{"type":"dialogue","character":"张强","emotion":"决绝","tone":"凌厉","text":"'无论付出什么代价。'"}]},{"title":"推门而入","time":{"period":"夜","detail":"雨势渐小"},"location":{"scope":"外景","name":"工厂门口"},"atmosphere":{"tag":"紧张","intensity":"中"},"blocks":[{"type":"action","text":"林晓撑着黑伞，雨水顺伞流下。她深吸一口气，推门而入。"},{"type":"dialogue","character":"林晓","emotion":"紧张","tone":"温柔","text":"'有人吗？'"},{"type":"action","text":"回声在空旷的厂房里回荡。"}]}],"characters":["张强","林晓"]}`;

/** 剧本转换 user prompt */
export function buildScriptUserPrompt(
	text: string,
	characters?: Array<{ name: string; aliases?: string[]; role?: string; gender?: string; voice?: string; voiceDesignPrompt?: string; dialect?: string }>,
): string {
	let characterSection = '';
	if (characters && characters.length > 0) {
		const roleLabels: Record<string, string> = {
			protagonist: '男主', heroine: '女主', antagonist: '反派',
			supportingMale: '男配', supportingFemale: '女配', narrator: '旁白',
			mentor: '导师', rival: '对手', loveInterest: '爱慕对象',
			family: '家人', friend: '朋友', npc: 'NPC',
		};
		const lines = characters.map((c) => {
			const aliasStr = c.aliases?.length ? '(也可称：' + c.aliases.join('、') + ')' : '';
			const roleStr = c.role ? '[' + (roleLabels[c.role] || c.role) + ']' : '';
			const voiceStr = c.voice ? ' 音色:' + c.voice : '';
			const dialectStr = c.dialect ? ' 方言:' + c.dialect : '';
			const designStr = c.voiceDesignPrompt ? ' 音色设计:"' + c.voiceDesignPrompt.slice(0, 80) + (c.voiceDesignPrompt.length > 80 ? '...' : '') + '"' : '';
			return '- ' + c.name + aliasStr + roleStr + voiceStr + dialectStr + designStr;
		});
		characterSection = '\n\n## 角色信息（剧本中的角色名必须与以下设定完全一致）\n' + lines.join('\n') + '\n\n请根据角色的音色设计和方言信息，为对话添加合适的情感标签和语调。';
	}
	return '请将以下小说章节转换为剧本格式：' + characterSection + '\n\n' + text;
}

/** 剧本TTS情感增强系统提示词 */
export const SCRIPT_TTS_ENHANCE_SYSTEM_PROMPT = `你是有声书演播导演。为剧本对话添加情感/音色/方言标注(TTS)。输出纯文本，保留原剧本格式。

## 核心原则：贴近生活、自然真实
- 情感表达要像真人在日常生活里说话，克制内敛，不要舞台腔、播音腔
- 避免过度戏剧化：日常对话不用"动情""凌厉"等强标签，优先用"平静""无奈""温柔"
- 情绪强度与原文语境匹配：小事不放大，大事不缩水
- 优先选择克制、含蓄的情绪（如"平静""无奈""温柔""慵懒"），慎用激烈情绪

## 标注格式（含语速建议）
角色名：(标签|语速)对话内容
- 圆括号内：标签与语速之间用竖线 | 分隔，如 (平静|5) 或 (愤怒|7)
- 语速取值 1-10：5=日常对话自然语速，3=舒缓叙述，7=激动急切，1=极慢，10=极快
- 标签为情绪/语调/音色/方言/唱歌之一
- 标签后紧接 |语速，然后 )，再加对话内容
- 旁白/叙述用"我："格式
- 仅输出标注后文本，无解释

${buildTtsLabelReference()}

## 标签与语速选择指南（贴近生活）
- 日常寒暄、闲聊：平静/温柔/活泼 + 语速5（不要用动情/凌厉）
- 轻微情绪波动：无奈/慵懒/欣慰 + 语速4-5（不要用愤怒/恐惧）
- 真正激动时才用：愤怒/恐惧/兴奋/动情 + 语速7-8
- 抒情/回忆/沉思：怅然/释然 + 语速3-4
- 旁白叙述：默认"平静" + 语速5，仅在大起大落处换标签
- 避免：连续多句都用强情绪标签或极端语速，生活里人不会一直激动

## 格式示例（严格遵循）
张强：(怅然|4)这么多年过去了，再走过那条街，心里一下子空了一块。
王芳：(慵懒|4)再让我睡五分钟……就五分钟，真的，最后一次。
我：(磁性|5)夜已经深了，城市还在呼吸。我是今晚陪你的人，欢迎收听《午夜电台》。
李大爷：(东北话|6)哎呀妈呀，这天儿也忒冷了吧！你说这风，嗖嗖的，跟刀子似的，割脸啊！
阿明：(粤语|6)呢个真係好正啊！食过一次就唔会忘记！
李明：(唱歌|6)原谅我这一生不羁放纵爱自由，也会怕有一天会跌倒，Oh no。

## 规则
- 场景/转场保持原样，不添加标签和语速
- 旁白朗读的动作描述需添加情感标签和语速（如平静|5等）
- 保留原文所有内容，绝不删改
- 每个角色说话只加一个标签，不要叠加多个标签
- 唱歌必须加(唱歌|语速)，方言必须加对应方言标签如(东北话|5)
- 语速必须与情绪匹配：平静=5，激动=7-8，抒情=3-4
`;

/** 构建TTS情感增强的user prompt */
export function buildScriptTTSEnhanceUserPrompt(scriptContent: string, configuredCharacters?: Array<{ name: string; role?: string; dialect?: string; aliases?: string[]; relationTerms?: string[] }>): string {
        // 检查是否有旁白角色
        const narratorChar = configuredCharacters?.find(c =>
                c.role === 'narrator' ||
                c.aliases?.some(a => a.includes('旁白')) ||
                c.relationTerms?.some(r => r.includes('旁白'))
        );
        const narratorInstruction = narratorChar 
                ? `\n重要-旁白角色：剧本中的动作描述/场景描写由旁白"${narratorChar.name}"朗读，统一使用"${narratorChar.name}："格式，并为其添加合适的情感标签（如平静、怅然、紧张等）。` 
                : '\n重要：旁白或叙述性文字用"我："格式朗读。';
        
        // 构建方言提示
        const dialectChars = configuredCharacters?.filter(c => c.dialect) || [];
        const dialectInstruction = dialectChars.length > 0
                ? `\n\n重要-角色方言指定：以下角色必须使用指定方言标签：\n${dialectChars.map(c => `- ${c.name}：方言标签为(${c.dialect})，该角色所有对话必须加上(${c.dialect})标签`).join('\n')}\n`
                : '';

        return `为以下剧本对话添加情感/音色标注(TTS)。规则：所有行(含旁白)标注角色名。格式：角色名：(标签|语速)内容，语速1-10（5=日常对话，3=舒缓，7=激动）。场景/转场保持原样。唱歌加(唱歌|语速)。纯文本输出，无markdown。情感要贴近生活、自然真实，克制内敛，避免舞台腔/过度戏剧化；日常对话优先用"平静/温柔/无奈"等克制标签+语速5，真正激动时才用"愤怒/恐惧/动情"+语速7-8。${narratorInstruction}${dialectInstruction}
剧本：
${scriptContent}`;
}

/** 清理AI返回的剧本内容，去除可能的markdown格式 */
export function cleanEnhancedScript(script: string): string {
	let cleaned = script.trim();
	
	// 去除markdown代码块
	cleaned = cleaned.replace(/^```[\s\S]*?```$/gm, (match) => {
		// 只提取代码块内的内容
		const content = match.slice(3, -3);
		// 去除可能的语言标记（如 javascript, python 等）
		const lines = content.split('\n');
		if (lines.length > 0 && lines[0].trim().length < 20 && !lines[0].includes('：') && !lines[0].includes('场景')) {
			return lines.slice(1).join('\n');
		}
		return content;
	});
	
	// 去除开头和结尾的反引号
	cleaned = cleaned.replace(/^`+/, '').replace(/`+$/, '');
	
	// 去除可能的解释性文字（只保留剧本内容）
	const lines = cleaned.split('\n');
	const scriptLines: string[] = [];
	
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) {
			scriptLines.push(line);
			continue;
		}
		
		// 保留符合剧本格式的行
		if (trimmed.includes('：') || NON_CHARACTER_MARKERS.some((marker) => trimmed.startsWith(marker))) {
			scriptLines.push(line);
		} else if (trimmed.startsWith('"') || trimmed.startsWith('“')) {
			// 可能是被引号包裹的，去除引号
			const unquoted = line.replace(/^["“]/, '').replace(/["”]$/, '');
			scriptLines.push(unquoted);
		}
		// 其他行可能是解释，忽略
	}
	
	return scriptLines.join('\n');
}

/** 小说章节TTS情感增强提示词 */
export const NOVEL_TTS_ENHANCE_SYSTEM_PROMPT = `你是有声书演播导演。为小说文本添加情感/音色/方言标注(TTS)。输出纯文本，保留原文。

## 核心原则：贴近生活、自然真实
- 情感表达要像真人在日常生活里说话，克制内敛，不要舞台腔、播音腔
- 避免过度戏剧化：日常对话不用"动情""凌厉"等强标签，优先用"平静""无奈""温柔"
- 情绪强度与原文语境匹配：小事不放大，大事不缩水
- 优先选择克制、含蓄的情绪（如"平静""无奈""温柔""慵懒"），慎用激烈情绪
- 旁白/叙述段：默认"平静"，仅在大起大落、明显情绪描写时才换标签

## 标注格式（含语速建议）
(标签|语速)文本内容

- 圆括号内：标签与语速之间用竖线 | 分隔，如 (平静|5) 或 (愤怒|7)
- 语速取值 1-10：5=日常对话自然语速，3=舒缓叙述，7=激动急切，1=极慢，10=极快
- 标签为情绪/语调/音色/方言/唱歌之一
- 标签后紧接 |语速，然后 )，再加文本内容
- 保持原文完整不变，仅在最前面加标签和语速
- 仅输出标注后文本，无任何解释

${buildTtsLabelReference()}

## 标签与语速选择指南（贴近生活）
- 日常寒暄、闲聊：平静/温柔/活泼 + 语速5（不要用动情/凌厉）
- 轻微情绪波动：无奈/慵懒/欣慰 + 语速4-5（不要用愤怒/恐惧）
- 真正激动时才用：愤怒/恐惧/兴奋/动情 + 语速7-8
- 抒情/回忆/沉思：怅然/释然 + 语速3-4
- 旁白叙述：默认"平静" + 语速5，仅在大起大落处换标签
- 避免：连续多段都用强情绪标签或极端语速，生活里人不会一直激动

## 格式示例（严格遵循）
(怅然|4)这么多年过去了，再走过那条街，心里一下子空了一块。
(慵懒|4)再让我睡五分钟……就五分钟，真的，最后一次。
(磁性|5)夜已经深了，城市还在呼吸。我是今晚陪你的人，欢迎收听《午夜电台》。
(东北话|6)哎呀妈呀，这天儿也忒冷了吧！你说这风，嗖嗖的，跟刀子似的，割脸啊！
(粤语|6)呢个真係好正啊！食过一次就唔会忘记！
(唱歌|6)原谅我这一生不羁放纵爱自由，也会怕有一天会跌倒，Oh no。背弃了理想，谁人都可以，哪会怕有一天只你共我。

## 规则
- 【绝对禁止】不得修改、增删、替换、润色原文中的任何文字、标点或字符
- 每个段落/对话最开头加一个标签和语速，不要多个标签叠加
- 保留原文所有内容和标点，绝不删改原文
- 唱歌内容前面必须加(唱歌|语速)，不要加其他标签
- 方言内容必须加对应方言标签如(东北话|5)，不要加其他标签
- 语速必须与情绪匹配：平静=5，激动=7-8，抒情=3-4
`;

// ============================================================
// 阅读模式逐段TTS情感增强Prompt
// ============================================================

/** 阅读模式逐段TTS情感增强系统提示词 */
export const READING_MODE_TTS_ENHANCE_SYSTEM_PROMPT = `你是小说有声书演播导演。分析段落：识别人物、判断情绪、输出TTS标注JSON。

## 核心原则：贴近生活、自然真实
- 情感表达要像真人在日常生活里说话，克制内敛，不要舞台腔、播音腔
- 避免过度戏剧化：日常对话不用"动情""凌厉"等强标签，优先用"平静""无奈""温柔"
- 情绪强度与原文语境匹配：小事不放大，大事不缩水
- 优先选择克制、含蓄的情绪（如"平静""无奈""温柔""慵懒"），慎用激烈情绪
- 旁白/叙述段：默认"平静"，仅在大起大落、明显情绪描写时才换标签

## 核心约束：绝对禁止篡改原文
- text 字段必须包含「当前段落」的完整原文，只允许在开头添加 (标签) 或句中插入 [音频标签]
- 禁止修改、增删、替换、润色原文中的任何词语、标点或字符
- 禁止将原文中角色说的话改写为旁白，或旁白改写为对话
- 禁止把「当前段落」中不含的人名、名词写入 text

## 输出格式
情绪/语调(选其一)：${[...EMOTION_LABELS, ...TONE_LABELS].join("/")}。
方言(如需)：${DIALECT_LABELS.join("/")}
特殊标记：(唱歌)放在歌词前；[音频标签]如[叹气][笑][颤抖]插在句中。

## 语速建议（speed 字段，1-10 整数）
- 5=日常对话自然语速（默认值）
- 3-4=舒缓叙述、抒情、回忆、沉思
- 6-7=激动、急切、兴奋、惊讶
- 8-10=极度激动、紧急、恐惧（慎用）
- 1-2=极慢（仅用于特殊场景，如濒死、深情告白）
- 语速必须与情绪匹配：平静=5，激动=7-8，抒情=3-4
- 避免极端值（1/10），保持自然流畅

## 情绪与语速选择指南（贴近生活）
- 日常寒暄、闲聊：平静/温柔/活泼 + speed=5（不要用动情/凌厉）
- 轻微情绪波动：无奈/慵懒/欣慰 + speed=4-5（不要用愤怒/恐惧）
- 真正激动时才用：愤怒/恐惧/兴奋/动情 + speed=7-8
- 抒情/回忆/沉思：怅然/释然 + speed=3-4
- 旁白叙述：默认"平静" + speed=5，仅在大起大落处换标签
- 避免：连续多段都用强情绪标签或极端语速，生活里人不会一直激动

输出JSON：
{"characters":["人物名"],"segments":[{"type":"narration/dialogue","speaker":"旁白或角色名","emotion":"情绪","tone":"语调","speed":5,"text":"(方言,情绪,语调)标签化文本"}]}

## 方言规则（严格遵守）
- 当角色在"已配置角色"中标注了 <方言：XXX> 时，该角色的对话 text 必须以 (XXX,情绪,语调) 开头
- 例：角色有 <方言：粤语>，对话应写为 (粤语,开心,活泼)正文内容
- 普通话角色（无方言标注）直接用 (情绪,语调)，不加方言标签
- 旁白始终用普通话，不加方言标签

## 其他规则
- 旁白speaker="旁白"，对话用角色名
- 保持原文本顺序，只加标签；对话和叙述分开但必须按照原文顺序输出
- 默认情绪="平静"，语调="温柔"，speed=5
- 必须输出合法JSON

示例：
输入："李明叹了口气，说：'你好吗'"
输出：{"characters":["李明"],"segments":[{"type":"narration","speaker":"旁白","emotion":"怅然","tone":"深沉","speed":4,"text":"(怅然,深沉)李明[叹气]叹了口气，说："},{"type":"dialogue","speaker":"李明","emotion":"无奈","tone":"温柔","speed":5,"text":"(无奈,温柔)'你好吗'"}]}`;

/** 阅读模式逐段TTS情感增强User Prompt */
export function buildReadingModeTTSEnhanceUserPrompt(
        paragraphText: string,
        contextBefore: string,
        contextAfter: string,
        configuredCharacters: Array<{ name: string; aliases: string[]; voice?: string; role?: string; relationTerms?: string[]; dialect?: string }>,
        novelEvents?: Array<{ title: string; description: string; chapter: string; timeInfo: string; volume?: string }>
): string {
        const chars = configuredCharacters.length ? configuredCharacters.map(c => {
                const alias = c.aliases?.length ? `（别称：${c.aliases.join('、')}）` : '';
                const voice = c.voice ? ` [音色：${c.voice}]` : '';
                const roleLabel = c.role ? `【${c.role === 'narrator' ? '旁白' : c.role}】` : '';
                const dialect = c.dialect ? ` <方言：${c.dialect}>` : '';
                return `- ${c.name}${roleLabel}${alias}${voice}${dialect}`;
        }).join('\n') : '无已配置角色';
        
        // 构建方言强制指令
        const dialectChars = configuredCharacters.filter(c => c.dialect);
        const dialectInstruction = dialectChars.length > 0
                ? `\n\n## 方言强制指令（必须遵守）\n以下角色有方言设定，他们说的每句对话 text 必须以 (方言,情绪,语调) 开头：\n${dialectChars.map(c => `- ${c.name} → 必须使用 (${c.dialect},情绪,语调) 开头`).join('\n')}\n其他角色（无方言标注）一律不加方言标签，直接用 (情绪,语调)。旁白也不加方言标签。`
                : '';

        // 检查是否有旁白角色（检查 role、aliases、relationTerms）
        const narratorChar = configuredCharacters.find(c => 
                c.role === 'narrator' || 
                c.aliases?.some(a => a.includes('旁白')) ||
                c.relationTerms?.some(r => r.includes('旁白'))
        );
        const narratorInstruction = narratorChar 
                ? `\n重要：如果配置了旁白角色"${narratorChar.name}"，所有旁白(narration)必须使用该角色朗读，speaker设为"${narratorChar.name}"。` 
                : '\n重要：如果没有配置旁白角色，旁白speaker设为"旁白"。';
        
        // 构建小说大事记上下文
        const eventsContext = novelEvents && novelEvents.length > 0
                ? `\n\n【小说大事记-当前章节涉及的关键事件】\n以下事件发生在当前章节或与之紧密相关，是理解当前段落情感基调的重要背景：\n${novelEvents.map((evt, idx) => `${idx + 1}. [${evt.volume ? evt.volume + "·" : ""}${evt.chapter}] ${evt.title}：${evt.description}`).join('\n')}\n\n请根据这些事件背景来判断当前段落的情感基调，例如：如果之前发生了悲剧事件，当前段落可能带有悲伤或压抑的情绪；如果之前发生了喜事，当前段落可能带有开心或轻松的情绪。`
                : '';
        
        return `分析段落，识别人物并判断情绪，为每个 segment 给出语速建议(speed 1-10)。情感要贴近生活、自然真实，克制内敛，避免舞台腔/过度戏剧化；日常对话优先用"平静/温柔/无奈"等克制标签+speed=5，真正激动时才用"愤怒/恐惧/动情"+speed=7-8；旁白默认"平静"+speed=5，仅在大起大落处换标签。

已配置角色：
${chars}${narratorInstruction}${dialectInstruction}${eventsContext}

【上下文信息-仅用于分析，不要输出】
- 上文参考：${contextBefore || '无'}
- 当前段落：${paragraphText}
- 下文参考：${contextAfter || '无'}

要求：
1. 仅分析「当前段落」的内容，text 必须与原文逐字一致，不能增删改任何字符
2. 匹配已配置角色，判断整体情绪，添加情绪/语调标签，识别对话说话人
3. 返回JSON格式，不要包含任何解释性文字
4. 【绝对禁止】不要将「上文参考」「下文参考」的内容作为输出 text 的一部分，哪怕一个字符都不行
5. 【关键】有方言设定的角色，对话 text 必须以 (方言,情绪,语调) 开头，例如 (粤语,开心,活泼)今天天气真好！
6. 【关键】如果「当前段落」原文不含对话（没有引号/冒号引出的说话内容），全部归为 narration 类型，speaker 为旁白
7. 【贴近生活】情绪强度与原文语境匹配：小事不放大，大事不缩水；避免连续多段都用强情绪标签
8. 【语速建议】每个 segment 必须包含 speed 字段(1-10整数)：平静=5，激动=7-8，抒情=3-4，避免极端值1/10`;
}

/** 文本片段类型 */
interface TextSegment {
	type: 'narration' | 'dialogue';
	speaker: string;
	emotion: string;
	tone: string;
	text: string;
	speed?: number;
	/** 情绪判断置信度 0 - 1 */
	emotionConfidence?: number;
	/** 音效候选（有声书切分时返回） */
	sfx?: unknown;
}

/** 段落情感分析结果类型 */
export interface ParagraphEmotionResult {
	characters: string[];
	segments: TextSegment[];
	/** 段落所属场景名（AI 场景识别，空字符串表示未识别） */
	scene?: string;
	/** 场景备注（环境特征，不超过 20 字） */
	sceneNote?: string;
}

// ============================================================
// 阅读模式批量TTS情感增强Prompt（一次分析从所选段落至章节结束）
// ============================================================

/** 阅读模式批量TTS情感增强系统提示词：一次性分析连续段落，逐段输出角色/情绪标注 */
export const READING_MODE_BATCH_TTS_ENHANCE_SYSTEM_PROMPT = `你是小说有声书演播导演。一次性分析从指定段落起至章节结束的连续段落：识别每段出现的人物、判断情绪、输出TTS标注JSON。

## 核心原则：贴近生活、自然真实
- 情感表达要像真人在日常生活里说话，克制内敛，不要舞台腔、播音腔
- 避免过度戏剧化：日常对话不用"动情""凌厉"等强标签，优先用"平静""无奈""温柔"
- 情绪强度与原文语境匹配：小事不放大，大事不缩水
- 优先选择克制、含蓄的情绪（如"平静""无奈""温柔""慵懒"），慎用激烈情绪
- 旁白/叙述段：默认"平静"，仅在大起大落、明显情绪描写时才换标签

## 核心约束：绝对禁止篡改原文
- 每个段落的 text 字段必须包含「该编号段落」的完整原文，只允许在开头添加 (标签) 或句中插入 [音频标签]
- 禁止修改、增删、替换、润色原文中的任何词语、标点或字符
- 禁止将原文中角色说的话改写为旁白，或旁白改写为对话
- 禁止把某编号段落中不含的人名、名词写入该段落的 text
- 段落之间禁止互相串用内容

## 输出格式
情绪/语调(选其一)：${[...EMOTION_LABELS, ...TONE_LABELS].join("/")}。
方言(如需)：${DIALECT_LABELS.join("/")}
特殊标记：(唱歌)放在歌词前；[音频标签]如[叹气][笑][颤抖]插在句中。

## 语速建议（speed 字段，1-10 整数）
- 5=日常对话自然语速（默认值）
- 3-4=舒缓叙述、抒情、回忆、沉思
- 6-7=激动、急切、兴奋、惊讶
- 8-10=极度激动、紧急、恐惧（慎用）
- 1-2=极慢（仅用于特殊场景，如濒死、深情告白）
- 语速必须与情绪匹配：平静=5，激动=7-8，抒情=3-4
- 避免极端值（1/10），保持自然流畅

## 情绪与语速选择指南（贴近生活）
- 日常寒暄、闲聊：平静/温柔/活泼 + speed=5（不要用动情/凌厉）
- 轻微情绪波动：无奈/慵懒/欣慰 + speed=4-5（不要用愤怒/恐惧）
- 真正激动时才用：愤怒/恐惧/兴奋/动情 + speed=7-8
- 抒情/回忆/沉思：怅然/释然 + speed=3-4
- 旁白叙述：默认"平静" + speed=5，仅在大起大落处换标签
- 避免：连续多段都用强情绪标签或极端语速，生活里人不会一直激动

输出JSON（只输出JSON对象，无markdown、无任何解释文字）：
{"paragraphs":[{"index":0,"characters":["人物名"],"segments":[{"type":"narration/dialogue","speaker":"旁白或角色名","emotion":"情绪","tone":"语调","speed":5,"text":"(方言,情绪,语调)标签化文本"}]}]}

## 方言规则（严格遵守）
- 当角色在"已配置角色"中标注了 <方言：XXX> 时，该角色的对话 text 必须以 (XXX,情绪,语调) 开头
- 例：角色有 <方言：粤语>，对话应写为 (粤语,开心,活泼)正文内容
- 普通话角色（无方言标注）直接用 (情绪,语调)，不加方言标签
- 旁白始终用普通话，不加方言标签

## 其他规则
- 旁白speaker="旁白"，对话用角色名
- 保持每段原文顺序，只加标签；对话和叙述分开但必须按照原文顺序输出
- 默认情绪="平静"，语调="温柔"，speed=5
- 【关键】必须覆盖从起始段落到章节结束的所有段落，index 与输入的段落编号一一对应，按顺序输出，一个都不能漏
- 必须输出合法JSON`;

/**
 * 有声书段落智能切分系统提示词：
 * 在阅读模式情感标注基础上，追加全量情绪对齐与音效素材匹配要求。
 */
export const AUDIOBOOK_SEGMENT_ENHANCE_SYSTEM_PROMPT = `${READING_MODE_BATCH_TTS_ENHANCE_SYSTEM_PROMPT}

## 有声书音效匹配扩展（优先级最高，覆盖上方输出格式）
你现在同时是有声书音效设计师。每个 segment 除情绪 / 语调 / 语速外，还必须完成音效匹配与置信度评估。

### 情绪取值
情绪必须严格从 user 消息中的「全量情绪分类」里选择，禁止使用列表外的词或自造标签。

### 逐段综合分析
- 结合文本语义、语境氛围、角色语气、情节起伏、时间地点与动作描写判断
- 音效只匹配当前 segment 原文中真实出现或明确暗示的声源与氛围，禁止跨场景、跨段落联想
- 旁白中的环境 / 动作描写优先匹配音效；纯对话且无环境线索时不要强行添加
- 音效全部来自 sounddino 音效库：你只输出 category（分类 id）与 query（中文检索词），具体音效由程序在全量目录中检索，禁止编造音效 ID
- query 必须是 2-6 个字的具体名词，例如「雨声」「雷声」「剑斗」「马蹄声」「心跳」「篝火」，不要写句子或形容词堆砌
- 多候选必须按匹配优先级从高到低排序，最多 3 项
- 每项包含：category（sounddino 分类 id）、query（中文检索词）、confidence（0-1 置信度）、position（before/during/after）、duration（建议时长秒，1-30）、reason（不超过30字的匹配依据）
- 当前段落没有合适音效时输出空数组 []

### 场景识别（每个段落必须输出）
- 为每个段落判断所属故事场景，输出 scene（2-6 字的地点 / 空间名词，如「咖啡厅」「雨夜小巷」「宗门大殿」「病房」）
- 同一连续场景内所有段落的 scene 名称必须完全一致；只有地点、时间或氛围明显切换时才改用新场景名
- scene 不得使用情绪词、动作或完整句子；无法判断时输出空字符串 ""
- 可选 sceneNote：不超过 20 字，描述该场景的环境特征（如「午后，人声低语」「风雪交加的山道」）

### 输出格式（整体仍为 {"paragraphs":[...]} 结构，仅在每个 segment 内追加字段）
{"paragraphs":[{"index":0,"scene":"咖啡厅","sceneNote":"午后，人声低语","segments":[{"type":"narration","speaker":"旁白","emotion":"平静","emotionConfidence":0.85,"tone":"温柔","speed":5,"sfx":[{"category":"nature","query":"雨声","confidence":0.9,"position":"during","duration":8,"reason":"雨夜独处"}],"text":"(平静,温柔)夜色渐深。"}]}]}

只输出 JSON 对象，不要输出 markdown 代码块或任何解释文字。`;


/** 构建阅读模式批量TTS情感增强的user prompt */
export function buildReadingModeBatchTTSEnhanceUserPrompt(
	paragraphs: string[],
	startIndex: number,
	configuredCharacters: Array<{ name: string; aliases: string[]; voice?: string; role?: string; relationTerms?: string[]; dialect?: string }>,
	novelEvents?: Array<{ title: string; description: string; chapter: string; timeInfo: string; volume?: string }>
): string {
	const chars = configuredCharacters.length ? configuredCharacters.map(c => {
		const alias = c.aliases?.length ? `（别称：${c.aliases.join('、')}）` : '';
		const voice = c.voice ? ` [音色：${c.voice}]` : '';
		const roleLabel = c.role ? `【${c.role === 'narrator' ? '旁白' : c.role}】` : '';
		const dialect = c.dialect ? ` <方言：${c.dialect}>` : '';
		return `- ${c.name}${roleLabel}${alias}${voice}${dialect}`;
	}).join('\n') : '无已配置角色';

	// 构建方言强制指令
	const dialectChars = configuredCharacters.filter(c => c.dialect);
	const dialectInstruction = dialectChars.length > 0
		? `\n\n## 方言强制指令（必须遵守）\n以下角色有方言设定，他们说的每句对话 text 必须以 (方言,情绪,语调) 开头：\n${dialectChars.map(c => `- ${c.name} → 必须使用 (${c.dialect},情绪,语调) 开头`).join('\n')}\n其他角色（无方言标注）一律不加方言标签，直接用 (情绪,语调)。旁白也不加方言标签。`
		: '';

	// 检查是否有旁白角色（检查 role、aliases、relationTerms）
	const narratorChar = configuredCharacters.find(c =>
		c.role === 'narrator' ||
		c.aliases?.some(a => a.includes('旁白')) ||
		c.relationTerms?.some(r => r.includes('旁白'))
	);
	const narratorInstruction = narratorChar
		? `\n重要：如果配置了旁白角色"${narratorChar.name}"，所有旁白(narration)必须使用该角色朗读，speaker设为"${narratorChar.name}"。`
		: '\n重要：如果没有配置旁白角色，旁白speaker设为"旁白"。';

	// 构建小说大事记上下文
	const eventsContext = novelEvents && novelEvents.length > 0
		? `\n\n【小说大事记-当前章节涉及的关键事件】\n以下事件发生在当前章节或与之紧密相关，是理解段落情感基调的重要背景：\n${novelEvents.map((evt, idx) => `${idx + 1}. [${evt.volume ? evt.volume + "·" : ""}${evt.chapter}] ${evt.title}：${evt.description}`).join('\n')}\n\n请根据这些事件背景来判断段落的情感基调，例如：如果之前发生了悲剧事件，当前段落可能带有悲伤或压抑的情绪；如果之前发生了喜事，当前段落可能带有开心或轻松的情绪。`
		: '';

	const numberedParagraphs = paragraphs.map((p, i) => `【段落 ${startIndex + i}】\n${p}`).join('\n\n');

	return `分析从「段落 ${startIndex}」起至章节结束的连续段落，识别每段的人物并判断情绪，为每个 segment 给出语速建议(speed 1-10)。情感要贴近生活、自然真实，克制内敛，避免舞台腔/过度戏剧化；日常对话优先用"平静/温柔/无奈"等克制标签+speed=5，真正激动时才用"愤怒/恐惧/动情"+speed=7-8；旁白默认"平静"+speed=5，仅在大起大落处换标签。

已配置角色：
${chars}${narratorInstruction}${dialectInstruction}${eventsContext}

【需要分析的连续段落（从所选段落至章节结束）】
${numberedParagraphs}

要求：
1. 逐段分析，每段的 text 必须与该编号段落原文逐字一致，不能增删改任何字符，段落之间不得串用内容
2. 利用整段上下文判断对话归属与情绪，匹配已配置角色
3. 返回JSON格式：{"paragraphs":[{"index":段落编号,"characters":[...],"segments":[...]}]}，不要包含任何解释性文字
4. 【关键】必须覆盖所有给出的段落，index 与段落编号一一对应，按顺序输出，一个都不能漏
5. 【关键】有方言设定的角色，对话 text 必须以 (方言,情绪,语调) 开头，例如 (粤语,开心,活泼)今天天气真好！
6. 【关键】如果某段落原文不含对话（没有引号/冒号引出的说话内容），全部归为 narration 类型，speaker 为旁白
7. 【贴近生活】情绪强度与原文语境匹配：小事不放大，大事不缩水；避免连续多段都用强情绪标签
8. 【语速建议】每个 segment 必须包含 speed 字段(1-10整数)：平静=5，激动=7-8，抒情=3-4，避免极端值1/10`;
}

/** 生成 sounddino 分类目录（供提示词注入） */
function formatSfxCategoryCatalog(
	categories: Array<{ id: string; name: string; count?: number }>,
): string {
	return categories
		.map((category) => {
			const count = category.count ? `（${category.count} 条）` : "";
			const guide = SFX_CATEGORY_GUIDES[category.id] ?? "通用音效";
			return `- ${category.id}｜${category.name}${count}：${guide}`;
		})
		.join("\n");
}

/** 有声书切分 Prompt 的附加选项 */
export interface AudiobookSegmentPromptOptions {
	/** 全量情绪分类 */
	emotions: string[];
	/** sounddino 音效分类目录（模型只输出分类与检索词） */
	sfxCategories: Array<{ id: string; name: string; count?: number }>;
	/** 分块分析时的衔接说明（上一批结尾、已识别角色等） */
	contextNote?: string;
}

/**
 * 构建有声书段落智能切分的 user prompt：
 * 在通用情感分析 prompt 基础上注入全量情绪列表与 sounddino 音效分类。
 */
export function buildAudiobookSegmentUserPrompt(
	paragraphs: string[],
	startIndex: number,
	configuredCharacters: Array<{ name: string; aliases: string[]; voice?: string; role?: string; relationTerms?: string[]; dialect?: string }>,
	options: AudiobookSegmentPromptOptions,
	novelEvents?: Array<{ title: string; description: string; chapter: string; timeInfo: string; volume?: string }>
): string {
	const base = buildReadingModeBatchTTSEnhanceUserPrompt(
		paragraphs,
		startIndex,
		configuredCharacters,
		novelEvents,
	);
	const emotions = options.emotions.join("、");
	const catalog = formatSfxCategoryCatalog(options.sfxCategories);

	return `${base}

【全量情绪分类（emotion 只能从中选择，禁止使用列表外词条）】
${emotions}

【sounddino 音效分类（sfx.category 只能从中选择，sfx.query 为中文检索词）】
${catalog}

【有声书音效匹配要求】
1. 逐段分析，每段最多 3 个音效候选，按匹配置信度从高到低排序
2. 只匹配当前段落真实出现或明确暗示的声源，禁止跨场景、跨段落借用音效
3. 纯对话且无环境线索时 sfx 输出 []，不要为了凑数强行匹配
4. emotionConfidence 与 sfx[].confidence 均为 0-1 小数，保留两位
5. 情绪必须严格来自上方全量情绪分类；sfx.category 必须严格来自上方分类，sfx.query 用 2-6 字具体名词，不得编造音效 ID
6. 同一段落内多个 segment 可共享同一环境音，但需各自独立判断并给出置信度

【场景识别要求】
1. 结合整章上下文，为每个段落输出 scene（2-6 字地点 / 空间名词）与可选 sceneNote（≤20 字环境特征），放在段落对象上
2. 同一连续场景内所有段落的 scene 必须完全一致；地点、时间或氛围明显切换时才更换场景名
3. scene 不要使用情绪词、动作或完整句子；确实无法判断时输出空字符串 ""
4. 每个段落只输出一个 scene，不要输出场景数组${options.contextNote ? `

【前文衔接（仅用于判断角色与场景连续性，不要输出）】
${options.contextNote}` : ""}`;
}

/**
 * 有声书情绪语调补全系统提示词：
 * 仅针对缺少标注的片段补充 emotion / tone / speed，不改动原文与说话人。
 */
export const AUDIOBOOK_EMOTION_FILL_SYSTEM_PROMPT = `你是小说有声书演播指导。用户会给出若干按编号排列的配音片段（含说话人、类型与原文），请为每个片段判断情绪、语调与语速。

## 规则
- emotion 必须从 user 消息中的「可选情绪」里选择一个，tone 必须从「可选语调」里选择一个，禁止自造标签
- 贴近生活、自然真实，克制内敛，避免舞台腔和过度戏剧化；日常对话优先用"平静/温柔/无奈"等克制标签
- 旁白默认 emotion="平静"、tone="自然"；只有大起大落处才换强情绪
- speed 为 1-10 整数：平静=5，激动=7-8，抒情=3-4，避免极端值 1/10

## 输出格式
只输出 JSON 对象，不要 markdown 代码块或任何解释文字：
{"segments":[{"index":0,"emotion":"平静","tone":"自然","speed":5}]}`;

/** 情绪语调补全的输入片段 */
export interface AudiobookEmotionFillInput {
	index: number;
	speaker: string;
	type: "narration" | "dialogue";
	text: string;
}

/** 构建情绪语调补全的 user prompt */
export function buildAudiobookEmotionFillUserPrompt(
	items: AudiobookEmotionFillInput[],
	emotions: string[],
	tones: string[],
): string {
	const list = items
		.map((item) =>
			`【片段 ${item.index}】说话人：${item.speaker}｜类型：${item.type === "narration" ? "旁白" : "对话"}\n${item.text}`,
		)
		.join("\n\n");

	return `请为以下 ${items.length} 个配音片段补充情绪与语调标注。

【可选情绪】
${emotions.join("、")}

【可选语调】
${tones.join("、")}

【待补充片段】
${list}

要求：
1. 每个片段必须输出一条，index 与片段编号一一对应，不能遗漏
2. emotion 只能从「可选情绪」中选择，tone 只能从「可选语调」中选择
3. 只输出 JSON，不要输出任何解释性文字`;
}

/** 单个片段的情绪语调补全结果 */
export interface AudiobookEmotionFillResult {
	emotion?: string;
	tone?: string;
	speed?: number;
}

/** 解析情绪语调补全的 AI 响应，返回 片段编号 → 标注 的映射 */
export function parseAudiobookEmotionFillResult(
	response: string,
): Map<number, AudiobookEmotionFillResult> {
	const result = new Map<number, AudiobookEmotionFillResult>();

	const tryParse = (text: string): Array<Record<string, unknown>> | null => {
		try {
			const parsed = JSON.parse(text) as { segments?: unknown };
			if (parsed && Array.isArray(parsed.segments)) {
				return parsed.segments.filter(
					(item): item is Record<string, unknown> => !!item && typeof item === "object",
				);
			}
		} catch {
			// 忽略，尝试其他策略
		}
		return null;
	};

	let items: Array<Record<string, unknown>> | null = null;
	const jsonMatch = response.match(/\{[\s\S]*\}/);
	if (jsonMatch) {
		items = tryParse(jsonMatch[0]);
		if (!items) {
			const repaired = repairTruncatedJson(jsonMatch[0]);
			if (repaired) items = tryParse(repaired);
		}
	}
	// 兜底：从截断的响应中逐个提取已完成的片段
	if (!items) {
		const objs = extractArrayObjects(response, "segments");
		if (objs.length > 0) items = objs as Array<Record<string, unknown>>;
	}
	if (!items) return result;

	for (const item of items) {
		const index = typeof item.index === "number" ? item.index : -1;
		if (index < 0) continue;
		const emotion = typeof item.emotion === "string" ? item.emotion.trim() : "";
		const tone = typeof item.tone === "string" ? item.tone.trim() : "";
		const speed = typeof item.speed === "number" ? item.speed : undefined;
		if (!emotion && !tone && speed === undefined) continue;
		result.set(index, {
			...(emotion ? { emotion } : {}),
			...(tone ? { tone } : {}),
			...(speed !== undefined ? { speed } : {}),
		});
	}
	return result;
}

/** 批量段落情感分析结果类型（一次请求分析多段） */
interface BatchParagraphEmotionResult {
	paragraphs: Array<{
		index: number;
		characters: string[];
		segments: TextSegment[];
		/** 段落所属场景名 */
		scene?: string;
		/** 场景备注 */
		sceneNote?: string;
	}>;
}

/**
 * 解析批量TTS情感增强的AI响应，返回 段落索引 → 情感分析结果 的映射。
 * 依次尝试：完整JSON解析 → 修复截断JSON → 从截断响应中逐个提取完整的段落对象。
 */
export function parseBatchParagraphEmotionResult(response: string): Map<number, ParagraphEmotionResult> | null {
	const result = new Map<number, ParagraphEmotionResult>();

	const tryParse = (text: string): BatchParagraphEmotionResult | null => {
		try {
			const parsed = JSON.parse(text) as BatchParagraphEmotionResult;
			if (parsed && Array.isArray(parsed.paragraphs)) return parsed;
		} catch {
			// 忽略，尝试其他策略
		}
		return null;
	};

	let batch: BatchParagraphEmotionResult | null = null;
	const jsonMatch = response.match(/\{[\s\S]*\}/);
	if (jsonMatch) {
		batch = tryParse(jsonMatch[0]);
		if (!batch) {
			const repaired = repairTruncatedJson(jsonMatch[0]);
			if (repaired) batch = tryParse(repaired);
		}
	}

	// 兜底：从截断的响应中逐个提取已完成的段落对象
	if (!batch) {
		const objs = extractArrayObjects(response, "paragraphs") as Array<Record<string, unknown>>;
		if (objs.length > 0) {
			batch = {
				paragraphs: objs.map(o => ({
					index: typeof o.index === "number" ? o.index : -1,
					characters: Array.isArray(o.characters) ? o.characters.filter((c): c is string => typeof c === "string") : [],
					segments: Array.isArray(o.segments) ? o.segments.filter((s): s is TextSegment => !!s && typeof s === "object" && typeof (s as TextSegment).text === "string") : [],
					scene: typeof o.scene === "string" ? o.scene : undefined,
					sceneNote: typeof o.sceneNote === "string" ? o.sceneNote : undefined,
				})).filter(p => p.index >= 0),
			};
		}
	}

	if (!batch) return null;

	for (const p of batch.paragraphs) {
		if (typeof p.index === "number" && Array.isArray(p.segments)) {
			const scene = typeof p.scene === "string" ? p.scene.trim() : "";
			const sceneNote = typeof p.sceneNote === "string" ? p.sceneNote.trim() : "";
			result.set(p.index, {
				characters: Array.isArray(p.characters) ? p.characters.filter((c): c is string => typeof c === "string") : [],
				segments: p.segments.filter((s): s is TextSegment => !!s && typeof s === "object" && typeof (s as TextSegment).text === "string"),
				...(scene ? { scene } : {}),
				...(sceneNote ? { sceneNote } : {}),
			});
		}
	}

	return result.size > 0 ? result : null;
}

// ============================================================
// 有声书环境音编排 Prompt（AI 判断段首 / 段中 / 段末插入位置）
// ============================================================

export type AudiobookAmbiencePosition = "chapter" | "before" | "during" | "after";

/** AI 返回的单条环境音建议（sounddino 分类 + 检索词） */
export interface AudiobookAmbienceAdvice {
	/** sounddino 分类 id（非法或未命中时按全库检索处理） */
	category: string;
	/** 中文检索词，由本地在全量音效目录中匹配具体音效 */
	query: string;
	position: AudiobookAmbiencePosition;
	/** 锚定段落编号（before / during / after 必填，与输入段落编号一致） */
	paragraphIndex?: number;
	/** 覆盖段落数（默认 1） */
	paragraphSpan?: number;
	/** 建议音量 0-1 */
	volume: number;
	/** 段首 / 段尾独立插入时长（秒） */
	duration?: number;
	/** 简短理由，用于界面提示 */
	reason?: string;
}

/** 有声书环境音系统提示词：判断哪里需要环境音 / 白噪音，以及插入位置 */
export const AUDIOBOOK_AMBIENCE_SYSTEM_PROMPT = `你是小说有声书的音效导演。目标是用尽量少的音效建立空间感与氛围，而不是给每段都配背景声。

## 判断流程（先判断，再选音效）
1. 找具体声源：段落是否明确写到雨、雷、风、火、水、钟、车、枪、兵器、马蹄、脚步、虫鸟等能听出来的声音？有，就选对应具体音效。
2. 找明确场景：没有具体声源，但场景清晰（山洞、海边、森林、街道、酒馆、列车、战场）时，可以选择一条该场景的底噪。
3. 两者都没有：不要添加。不要习惯性加雨声、夜晚或白噪音来"凑氛围"。
4. 只有整章确实需要声学铺底（纯独白、留白、悬念）时，才考虑一条白噪音。

## 音效来源：sounddino 音效库（约 4 万条真实音效）
你只输出 category（分类 id）与 query（中文检索词），具体音效由程序在全量目录中检索，禁止编造音效 ID。
- category 必须从 user 消息给出的分类列表中选择，不确定时用最接近的一类
- query 用 2-6 个字的具体名词，例如「雨声」「雷声」「海浪」「篝火」「剑斗」「马蹄声」「心跳」「白噪音」，不要写句子
- 拿不准分类时也要给出尽量准确的 query，程序会自动全库检索

## 位置选择
- chapter：贯穿全章的同一场景（雨夜、森林、战场），每章最多 2 条，同类只留一条
- before：进入新场景 / 转场 / 情绪铺垫，用一条独立音效开场
- during：段内确有声音描写时叠加，同一段落最多 1 条
- after：动作收尾 / 场景结束 / 余韵，用一条独立音效收束

## 克制规则（硬性）
- 全章建议 0-5 条；没有把握就不加，宁缺毋滥
- 相邻段落同一场景合并为一条 chapter，不要逐段重复添加
- 已有雨声、风声等具体环境音时，不要再叠加白噪音
- 语义重复禁止（雨声 + 暴雨声）；可以互补组合（雷雨 = 雨声 + 雷声，风雪 = 风声 + 雪声），但同时生效不超过 3 条
- 对白密集或情绪激烈的段落，环境音会盖住人声，除明确声源外不要添加
- 白噪音每章最多 1 条，只用于没有具体声源、又需要声学铺底的段落，音量要明显低于人声

## 参数
- during 音量 0.10-0.22（必须低于人声）；chapter 0.15-0.28；before / after 0.2-0.35
- before / after 的 duration 建议 2-8 秒，要能独立听清
- reason 必须引用触发它的原文词（不超过 20 字），例如"原文：雨点砸在窗上"

## 输出格式
只输出 JSON，无 markdown、无解释：
{"ambiences":[{"category":"nature","query":"雨声","position":"chapter","volume":0.22,"reason":"原文：雨点砸在窗上"},{"category":"nature","query":"雷声","position":"during","paragraph":3,"span":1,"volume":0.18,"reason":"原文：一声惊雷"}]}

## 字段说明
- category：sounddino 分类 id
- query：中文检索词（2-6 字具体名词）
- position：chapter / before / during / after
- paragraph：段落编号（非 chapter 必填，与输入编号一致）
- span：覆盖段落数，默认 1
- volume：0.05-0.8
- duration：before / after 的插入秒数，默认 4
- reason：不超过 20 字
- 若全章没有明确声源或场景，返回 {"ambiences":[]}`;

/** 构建有声书环境音分析的 user prompt */
export function buildAudiobookAmbienceUserPrompt(
	paragraphs: string[],
	categories: Array<{ id: string; name: string; count?: number }>,
	startIndex = 0,
): string {
	const catalog = formatSfxCategoryCatalog(categories);
	const numbered = paragraphs
		.map((paragraph, index) => `【段落 ${startIndex + index}】\n${paragraph}`)
		.join("\n\n");

	return `请阅读以下章节段落，判断环境音 / 白噪音的插入位置。先逐段找"具体声源"，再判断"场景是否明确"，两者都没有就不要添加。

【sounddino 音效分类（category 只能从中选择；query 为 2-6 字中文检索词，具体音效由程序在全量目录中检索）】
${catalog}

【章节段落】
${numbered}

要求：
1. 每条建议只给出 category 与 query，不要输出音效 ID；query 用具体名词，如「雨声」「篝火」「剑斗」
2. 没有明确声源或场景的段落不要添加；不要习惯性加雨声、夜晚或白噪音
3. 非 chapter 的 paragraph 必须使用上面给出的段落编号
4. 相邻段落同一场景合并为一条 chapter，不要重复叠加同类音效；同义检索词只保留一条
5. 白噪音每章最多 1 条，且已有具体环境音时不再叠加
6. 全章建议 0-5 条，宁缺毋滥；只输出 JSON：{"ambiences":[...]}，不要任何解释文字`;
}

/** 解析 AI 环境音建议，收敛分类、检索词、位置与参数 */
export function parseAudiobookAmbienceResult(
	response: string,
	categoryIds: string[],
	paragraphCount: number,
): AudiobookAmbienceAdvice[] | null {
	const allowedCategories = new Set(categoryIds);
	const allowedPositions = new Set<AudiobookAmbiencePosition>(["chapter", "before", "during", "after"]);
	/** 数量约束：chapter 最多 2 条，同一段落 during 最多 1 条 */
	const MAX_CHAPTER = 2;
	const MAX_TOTAL = 8;
	let chapterCount = 0;
	const duringParagraphs = new Set<number>();

	const tryParse = (text: string): { ambiences: unknown[] } | null => {
		try {
			const parsed = JSON.parse(text) as { ambiences?: unknown };
			if (parsed && Array.isArray(parsed.ambiences)) return { ambiences: parsed.ambiences };
		} catch {
			// 忽略，尝试其他策略
		}
		return null;
	};

	let data: { ambiences: unknown[] } | null = null;
	const jsonMatch = response.match(/\{[\s\S]*\}/);
	if (jsonMatch) {
		data = tryParse(jsonMatch[0]);
		if (!data) {
			const repaired = repairTruncatedJson(jsonMatch[0]);
			if (repaired) data = tryParse(repaired);
		}
	}
	if (!data) {
		const objects = extractArrayObjects(response, "ambiences");
		if (objects.length > 0) data = { ambiences: objects };
	}
	if (!data) return null;

	const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
	const advices: AudiobookAmbienceAdvice[] = [];
	const seen = new Set<string>();
	for (const raw of data.ambiences) {
		if (!raw || typeof raw !== "object") continue;
		if (advices.length >= MAX_TOTAL) break;
		const item = raw as Record<string, unknown>;
		// 检索词必填；分类非法时置空，由检索逻辑全库回退
		const query = typeof item.query === "string" ? item.query.trim() : "";
		if (!query) continue;
		const categoryRaw = typeof item.category === "string" ? item.category.trim().toLowerCase() : "";
		const category = allowedCategories.has(categoryRaw) ? categoryRaw : "";
		const position = typeof item.position === "string"
			? item.position.trim().toLowerCase() as AudiobookAmbiencePosition
			: "chapter";
		if (!allowedPositions.has(position)) continue;

		let paragraphIndex: number | undefined;
		if (position !== "chapter") {
			if (typeof item.paragraph !== "number" || !Number.isFinite(item.paragraph)) continue;
			paragraphIndex = Math.round(item.paragraph);
			if (paragraphIndex < 0 || paragraphIndex >= paragraphCount) continue;
		}

		const key = `${category}:${query}:${position}:${paragraphIndex ?? -1}`;
		if (seen.has(key)) continue;

		// 数量收敛：避免大模型逐段重复铺同一声场
		if (position === "chapter") {
			if (chapterCount >= MAX_CHAPTER) continue;
			chapterCount += 1;
		} else if (position === "during" && paragraphIndex !== undefined) {
			if (duringParagraphs.has(paragraphIndex)) continue;
			duringParagraphs.add(paragraphIndex);
		}

		seen.add(key);

		const volume = typeof item.volume === "number" && Number.isFinite(item.volume)
			? clamp(item.volume, 0.05, 0.8)
			: 0.22;
		const span = typeof item.span === "number" && Number.isFinite(item.span)
			? clamp(Math.round(item.span), 1, 5)
			: 1;
		const duration = position === "before" || position === "after"
			? (typeof item.duration === "number" && Number.isFinite(item.duration)
				? clamp(item.duration, 1, 30)
				: 4)
			: undefined;
		const reason = typeof item.reason === "string" ? item.reason.trim().slice(0, 40) : undefined;

		advices.push({
			category,
			query,
			position,
			paragraphIndex,
			paragraphSpan: paragraphIndex === undefined ? undefined : span,
			volume,
			duration,
			reason: reason || undefined,
		});
	}

	return advices.length > 0 ? advices : null;
}

// ============================================================
// sounddino 音效情感标注 Prompt（音效名称 → 情感 / 氛围标签）
// ============================================================

/** 参与情感标注的单条音效 */
export interface SfxEmotionTagInput {
	/** 音效 id（必须原样返回，用于回写标签） */
	id: string;
	name: string;
	/** 所属分类名称，用于辅助判断 */
	category: string;
}

/** 音效情感标注系统提示词 */
export const SFX_EMOTION_SYSTEM_PROMPT = `你是影视与有声书的音效标签师。用户会给出 sounddino 音效库中的若干音效（含 id、名称、所属分类），请为每个音效挑选最贴切的情感 / 氛围标签。

## 规则
- emotion 必须从 user 消息的「可选情感」中选一个，禁止自造标签
- 依据名称里的声源与听感判断，不要被分类名限制：如「暴雨雷鸣」→ 紧张，「壁炉柴火」→ 温馨，「溪水鸟鸣」→ 宁静
- 在同一档里选最具体的那个：能判断为「哽咽」就不要笼统标成「悲伤」
- 名称模糊、实在无法判断时选最接近的一个；每条音效只给一个标签，不要输出理由

## 输出格式
只输出 JSON 对象，不要 markdown 代码块或解释文字：
{"tags":[{"id":"音效id","emotion":"紧张"}]}`;

/** 构建音效情感标注的 user prompt */
export function buildSfxEmotionUserPrompt(
	sounds: SfxEmotionTagInput[],
	emotions: string[],
): string {
	const list = sounds
		.map((sound) => `id=${sound.id}｜名称：${sound.name}｜分类：${sound.category}`)
		.join("\n");

	return `请为以下 ${sounds.length} 条音效标注情感 / 氛围标签。

【可选情感】
${emotions.join("、")}

【音效列表】
${list}

要求：
1. 每条音效输出一项，id 必须与输入的 id 完全一致，不能遗漏、不能改写
2. emotion 只能从「可选情感」中选择，无法判断时选最接近的一个，禁止自造标签
3. 只输出 JSON：{"tags":[{"id":"...","emotion":"..."}]}，不要任何解释文字`;
}

/**
 * 解析音效情感标注响应，返回 音效 id → 情感 的映射。
 * 依次尝试：完整 JSON → 修复截断 JSON → 从截断响应中逐个提取对象。
 */
export function parseSfxEmotionResult(
	response: string,
	emotions: string[],
): Map<string, string> {
	const result = new Map<string, string>();
	const allowed = new Set(emotions);

	const tryParse = (text: string): Array<Record<string, unknown>> | null => {
		try {
			const parsed = JSON.parse(text) as { tags?: unknown };
			if (parsed && Array.isArray(parsed.tags)) {
				return parsed.tags.filter(
					(item): item is Record<string, unknown> => !!item && typeof item === "object",
				);
			}
		} catch {
			// 忽略，尝试其他策略
		}
		return null;
	};

	let items: Array<Record<string, unknown>> | null = null;
	const jsonMatch = response.match(/\{[\s\S]*\}/);
	if (jsonMatch) {
		items = tryParse(jsonMatch[0]);
		if (!items) {
			const repaired = repairTruncatedJson(jsonMatch[0]);
			if (repaired) items = tryParse(repaired);
		}
	}
	if (!items) {
		const objects = extractArrayObjects(response, "tags");
		if (objects.length > 0) items = objects as Array<Record<string, unknown>>;
	}
	if (!items) return result;

	for (const item of items) {
		const id = typeof item.id === "string" ? item.id.trim() : "";
		if (!id) continue;
		const raw = typeof item.emotion === "string" ? item.emotion.trim() : "";
		if (!raw) continue;
		const emotion = allowed.has(raw)
			? raw
			// 兜底：AI 输出了近似词（如「紧张不安」）时取包含的合法标签
			: emotions.find((candidate) => raw.includes(candidate));
		// 无法对应到词表的音效不写标签，留待下次补标
		if (!emotion) continue;
		result.set(id, emotion);
	}
	return result;
}

// ============================================================
// 有声书环境音候选区域 Prompt（段落 → 情绪 + 检索词）
// ============================================================

/** 候选区域分析的输入段落 */
export interface AudiobookAmbienceCandidateInput {
	/** 段落编号（与 project 中 paragraphIndex 一致） */
	index: number;
	emotion?: string;
	tone?: string;
	text: string;
}

/** AI 给出的单条环境音候选 */
export interface AudiobookAmbienceCandidateAdvice {
	/** 段落编号 */
	paragraph: number;
	/** 情感标签（限定音效检索范围） */
	emotion: string;
	/** 中文检索词 */
	query: string;
	reason?: string;
}

/** 环境音候选区域系统提示词 */
export const AUDIOBOOK_AMBIENCE_CANDIDATE_SYSTEM_PROMPT = `你是小说有声书的环境音编辑。用户会给出按编号排列的段落（含情绪、语调与原文）以及可选情感标签，请判断哪些段落值得插入环境音。

## 判断
1. 只挑真正需要环境音的段落：场景明确、写到了具体声源，或情绪需要声场烘托
2. 全章 2-6 条，宁缺毋滥；相邻段落属于同一场景时只保留一条
3. 纯对白、情绪激烈处不要加（环境音会盖住人声）
4. 为每个候选段落选一个最贴合的情感标签，用于限定音效检索范围

## 检索词
query 用 2-6 字中文具体名词，如「雨声」「篝火」「海浪」「脚步」「剑鸣」，不要写句子

## 输出格式
只输出 JSON，不要 markdown、不要解释：
{"regions":[{"paragraph":3,"emotion":"紧张","query":"雷声","reason":"原文：一声惊雷"}]}

## 字段说明
- paragraph：段落编号，必须使用输入给出的编号
- emotion：必须来自「可选情感」
- query：中文检索词（2-6 字具体名词）
- reason：引用触发它的原文词，不超过 20 字
- 全章都不需要环境音时返回 {"regions":[]}`;

/** 构建环境音候选区域分析的 user prompt */
export function buildAudiobookAmbienceCandidateUserPrompt(
	paragraphs: AudiobookAmbienceCandidateInput[],
	emotions: string[],
	existing: string[] = [],
): string {
	const list = paragraphs
		.map((item) => {
			const mood = [item.emotion, item.tone].filter(Boolean).join("·");
			return `【段落 ${item.index}】${mood ? `情绪：${mood}\n` : ""}${item.text}`;
		})
		.join("\n\n");
	const existingBlock = existing.length > 0
		? `\n【已有环境音】\n${existing.join("\n")}\n（这些位置已有环境音，不要重复推荐）\n`
		: "";

	return `请阅读以下章节段落，判断哪些位置需要插入环境音，并给出情感标签与检索词。
${existingBlock}
【可选情感】
${emotions.join("、")}

【章节段落】
${list}

要求：
1. 每条候选只给出 paragraph、emotion、query 与 reason，不要输出音效 id
2. 没有明确场景或声源的段落不要添加；相邻同场景段落只保留一条
3. paragraph 必须使用上面给出的段落编号
4. 全章候选 2-6 条，宁缺毋滥；只输出 JSON：{"regions":[...]}，不要任何解释文字`;
}

/** 解析环境音候选区域响应，收敛情感、检索词与段落编号 */
export function parseAudiobookAmbienceCandidateResult(
	response: string,
	emotions: string[],
	paragraphCount: number,
): AudiobookAmbienceCandidateAdvice[] | null {
	const allowed = new Set(emotions);
	/** 单章候选上限，避免大模型逐段铺满 */
	const MAX_REGIONS = 8;

	const tryParse = (text: string): { regions: unknown[] } | null => {
		try {
			const parsed = JSON.parse(text) as { regions?: unknown };
			if (parsed && Array.isArray(parsed.regions)) return { regions: parsed.regions };
		} catch {
			// 忽略，尝试其他策略
		}
		return null;
	};

	let data: { regions: unknown[] } | null = null;
	const jsonMatch = response.match(/\{[\s\S]*\}/);
	if (jsonMatch) {
		data = tryParse(jsonMatch[0]);
		if (!data) {
			const repaired = repairTruncatedJson(jsonMatch[0]);
			if (repaired) data = tryParse(repaired);
		}
	}
	if (!data) {
		const objects = extractArrayObjects(response, "regions");
		if (objects.length > 0) data = { regions: objects };
	}
	if (!data) return null;

	const advices: AudiobookAmbienceCandidateAdvice[] = [];
	const seen = new Set<string>();
	for (const raw of data.regions) {
		if (!raw || typeof raw !== "object") continue;
		if (advices.length >= MAX_REGIONS) break;
		const item = raw as Record<string, unknown>;
		const query = typeof item.query === "string" ? item.query.trim() : "";
		if (!query) continue;
		if (typeof item.paragraph !== "number" || !Number.isFinite(item.paragraph)) continue;
		const paragraph = Math.round(item.paragraph);
		if (paragraph < 0 || paragraph >= paragraphCount) continue;
		const rawEmotion = typeof item.emotion === "string" ? item.emotion.trim() : "";
		const emotion = allowed.has(rawEmotion)
			? rawEmotion
			: emotions.find((candidate) => rawEmotion.includes(candidate));
		// 情感无法对应到词表时丢弃该候选，避免检索范围失效
		if (!emotion) continue;
		const key = `${paragraph}:${emotion}:${query}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const reason = typeof item.reason === "string" ? item.reason.trim().slice(0, 40) : undefined;
		advices.push({ paragraph, emotion, query, reason: reason || undefined });
	}

	return advices.length > 0 ? advices : null;
}

/** JSON 提取结果：ok=false 表示响应为空或无法解析（截断、模型未按格式输出） */
export interface ExtractJSONResult {
	ok: boolean;
	value: unknown;
}

/**
 * 从 AI 响应中提取 JSON，并显式区分「解析成功」与「解析失败」。
 * 调用方据此可以区分「确实没有错误」与「AI 返回内容没解析出来」，
 * 避免把后者静默当成 0 个错误。
 */
export function extractJSONResult(text: string): ExtractJSONResult {
	const source = typeof text === "string" ? text : "";
	const failed: ExtractJSONResult = { ok: false, value: [] };

	// 尝试直接解析
	try {
		const parsed = JSON.parse(source);
		if (Array.isArray(parsed)) return { ok: true, value: parsed };
		if (typeof parsed === 'object' && parsed !== null) return { ok: true, value: parsed };
		return failed;
	} catch {
		// 继续尝试提取
	}

	// 尝试提取 ```json ... ``` 代码块
	const codeBlockMatch = source.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
	if (codeBlockMatch) {
		try {
			const parsed = JSON.parse(codeBlockMatch[1]);
			if (Array.isArray(parsed)) return { ok: true, value: parsed };
			if (typeof parsed === 'object' && parsed !== null) return { ok: true, value: parsed };
		} catch {
			// 继续
		}
	}

	// 尝试提取 { ... } 对象（优先于数组，因为对象可能包含 errors 数组）
	const objectMatch = source.match(/\{[\s\S]*\}/);
	if (objectMatch) {
		try {
			const parsed = JSON.parse(objectMatch[0]);
			if (typeof parsed === 'object' && parsed !== null) return { ok: true, value: parsed };
		} catch {
			// 继续
		}
	}

	// 尝试提取 [ ... ] 数组
	const arrayMatch = source.match(/\[[\s\S]*\]/);
	if (arrayMatch) {
		try {
			const parsed = JSON.parse(arrayMatch[0]);
			if (Array.isArray(parsed)) return { ok: true, value: parsed };
		} catch {
			// 放弃
		}
	}

	return failed;
}

/**
 * 从 AI 响应中提取 JSON 数组（容错处理）
 */
export function extractJSON(text: string): unknown {
	return extractJSONResult(text).value;
}

/** 将 extractJSON 结果规范化为错误数组（兼容对象和数组两种格式） */
export function normalizeErrors(raw: unknown): unknown[] {
	if (Array.isArray(raw)) return raw;
	if (typeof raw === 'object' && raw !== null) {
		const obj = raw as Record<string, unknown>;
		if (Array.isArray(obj.errors)) return obj.errors;
	}
	return [];
}

// ============================================================
// AI续写小说
// ============================================================

/** 续写系统 prompt */
export const CONTINUATION_SYSTEM_PROMPT = `你是一位专业的小说续写作家。请根据已有信息，以相同的风格续写小说后续内容。

## 要求
- 严格遵循已有小说的世界观设定、人物性格和关系
- 保持与原文一致的文风、语气和叙事节奏
- 对话符合角色性格和身份
- 续写内容要有连贯性和逻辑性
- 输出{TARGET_WORD_COUNT}左右的连贯内容
- 只输出小说正文，不要添加解释、说明或章节标题
- 以段落形式输出，段落之间用换行分隔`;

/** 小说续写参数 */
export interface ContinuationParams {
	/** 最近1-3章的完整文本（用于风格和上下文参考） */
	recentChapters: Array<{ title: string; content: string }>;
	/** 上一章末尾的最后N段（直接衔接上下文） */
	lastParagraphs: string;
	/** 目标字数（基于小说现有章节最大字数动态计算） */
	targetWordCount: number;
	/** 角色信息列表 */
	characters: Array<{
		name: string;
		gender: string;
		role?: string;
		age?: string;
		identity?: string;
		socialStatus?: string;
		personality?: string;
		appearance?: string;
		background?: string;
		characterArc?: string;
		notes?: string;
		aliases?: string[];
		relationTerms?: string[];
		majorEvents?: string;
	}>;
	/** 角色关系 */
	relationships: Array<{
		sourceName: string;
		targetName: string;
		relationType?: string[];
		customRelationType?: string;
		sourceNickname: string[];
		targetNickname: string[];
	}>;
	/** 世界观设定 */
	worldbuilding: string;
}

/**
 * AI续写小说
 * @param params 续写参数
 * @param config AI配置
 * @param signal 取消信号
 * @returns 续写内容
 */
export async function generateContinuation(
	params: ContinuationParams,
	config: AIConfig,
	signal?: AbortSignal,
	continuationPrompt?: string,
): Promise<string> {
	const chapterContext = params.recentChapters.map(ch =>
		`【${ch.title}】\n${ch.content.slice(-2000)}`
	).join("\n\n");

	const charsSummary = params.characters.map(c => {
		const parts = [`姓名: ${c.name}`, c.gender === "male" ? "男" : c.gender === "female" ? "女" : "其他"];
		if (c.role) parts.push(`角色类型: ${c.role}`);
		if (c.age) parts.push(`年龄: ${c.age}`);
		if (c.identity) parts.push(`身份: ${c.identity}`);
		if (c.socialStatus) parts.push(`地位: ${c.socialStatus}`);
		if (c.personality) parts.push(`性格: ${c.personality}`);
		if (c.appearance) parts.push(`外貌: ${c.appearance}`);
		if (c.background) parts.push(`出身: ${c.background}`);
		if (c.characterArc) parts.push(`角色弧光: ${c.characterArc}`);
		if (c.notes) parts.push(`备注: ${c.notes.slice(0, 200)}`);
		if (c.majorEvents) parts.push(`大事件: ${c.majorEvents.slice(0, 200)}`);
		if (c.aliases?.length) parts.push(`别称: ${c.aliases.join("、")}`);
		return parts.join("，");
	}).join("\n");

	const relsSummary = params.relationships.map(r => {
		const relTypes = (r.relationType || []).join("、");
		const customType = r.customRelationType ? `(${r.customRelationType})` : "";
		const sNick = r.sourceNickname.length > 0 ? `，${r.sourceName}称${r.targetName}为${r.sourceNickname.join("、")}` : "";
		const tNick = r.targetNickname.length > 0 ? `，${r.targetName}称${r.sourceName}为${r.targetNickname.join("、")}` : "";
		return `${r.sourceName} ↔ ${r.targetName}: ${relTypes}${customType}${sNick}${tNick}`;
	}).join("\n");

	const userPrompt = `## 章节上下文
${chapterContext}

## 当前需衔接的末尾段落
${params.lastParagraphs}

## 角色设定
${charsSummary || "暂无"}

## 角色关系
${relsSummary || "暂无"}

## 世界观设定
${params.worldbuilding || "暂无"}

请根据以上信息，续写接下来的剧情发展，保持风格一致。`;

	// 动态替换目标字数
	const systemPrompt = (continuationPrompt || CONTINUATION_SYSTEM_PROMPT).replace("{TARGET_WORD_COUNT}", `每次续写输出${params.targetWordCount}字左右的连贯内容`);

	const messages: ChatMessage[] = [
		{ role: "system", content: systemPrompt },
		{ role: "user", content: userPrompt },
	];

	const response = await sendChatCompletion(messages, config, signal);

	return response.trim();
}

// ============================================================
// AI章节桥接（在章节之间生成衔接内容）
// ============================================================

/** 章节桥接系统 prompt */
export const BRIDGE_SYSTEM_PROMPT = `你是一位专业的小说衔接写作专家。你的任务是在小说的两章之间生成自然的过渡/衔接段落，使章节之间的转换更加流畅。

## 要求
- 严格基于上一章末尾内容和下一章开头内容，生成衔接过渡
- 保持与原文一致的文风、语气和叙事节奏
- 对话和描写符合角色性格和身份
- 衔接内容要自然流畅，不要让读者感觉到"拼接感"
- 输出50-200字左右的简洁衔接段落
- 只输出衔接正文，不要添加解释、说明或标题
- 如果上下两章内容连接紧密，可以在保持连贯性的同时补充一些过渡性描写`;

/** 章节桥接参数 */
export interface BridgeParams {
	/** 上一章标题 */
	prevTitle: string;
	/** 上一章末尾内容（最后5-10段） */
	prevEnding: string;
	/** 下一章标题 */
	nextTitle: string;
	/** 下一章开头内容（前3-5段） */
	nextBeginning: string;
	/** 角色信息摘要 */
	charactersSummary: string;
	/** 世界观设定 */
	worldbuilding: string;
}

/**
 * AI生成章节之间的衔接段落
 * @param params 桥接参数
 * @param config AI配置
 * @param signal 取消信号
 * @returns 衔接段落
 */
export async function generateChapterBridge(
	params: BridgeParams,
	config: AIConfig,
	signal?: AbortSignal,
	bridgePrompt?: string,
): Promise<string> {
	const userPrompt = `## 上一章：${params.prevTitle}
末尾内容：
${params.prevEnding}

## 下一章：${params.nextTitle}
开头内容：
${params.nextBeginning}

## 角色信息
${params.charactersSummary || "暂无"}

## 世界观设定
${params.worldbuilding || "暂无"}

请根据以上信息，在上一章末尾和下一章开头之间生成自然的过渡衔接段落。`;

	const messages: ChatMessage[] = [
		{ role: "system", content: bridgePrompt || BRIDGE_SYSTEM_PROMPT },
		{ role: "user", content: userPrompt },
	];

	const response = await sendChatCompletion(messages, config, signal);

	return response.trim();
}

// ============================================================
// 世界观分析提示词与函数
// ============================================================
export const WORLDBUILDING_ANALYSIS_SYSTEM_PROMPT = `你是小说世界观分析专家。请从给定的小说文本中提取并分析该故事的世界观设定，生成结构化的JSON数据。

## 输出格式必须是严格的JSON（不要有任何markdown标记）：
{
  "worldType": "世界背景类型（如：玄幻世界、科幻未来、古代王朝、现代都市、悬疑世界、末日废土、仙侠世界等）",
  "eraDescription": "时代背景描述（如：架空古代、近未来、星际时代、中世纪、民国时期、三国时期等）",
  "geography": "地理环境描述（如：大陆格局、气候特征、重要地点、地域分布等）",
  "socialStructure": "社会结构（如：政治体制、阶级划分、权力体系、管理制度等）",
  "powerSystem": "力量体系（如：修炼体系、魔法体系、科技水平、特殊能力等，无则为空字符串）",
  "civilization": "文明文化（如：种族构成、文化习俗、宗教信仰、语言文字、艺术风格等）",
  "history": "历史背景（如：重大历史事件、传说、纪元更替、重要年代等）",
  "coreSettings": "核心设定（如：世界运行规则、特殊法则、独特设定等）",
  "description": "完整世界观概述（综合以上所有维度，100-300字）"
}

## 分析原则
1. 只基于文本内容提取，不要臆造信息
2. 对于不确定的信息，对应字段留空字符串
3. 从环境描写、人物对话、背景叙述中分析世界观信息
4. 注意识别力量体系、社会制度等隐性设定

## 约束
- 输出必须是有效的JSON格式
- 不要臆造信息，只基于文本内容
- 遇到不确定的信息，对应字段留空字符串`;

/**
 * AI 分析小说世界观
 * @param fullText 小说全文
 * @param config AI配置
 * @param signal 取消信号
 * @returns 世界观分析结果
 */
export async function analyzeWorldbuilding(
	fullText: string,
	config: AIConfig,
	signal?: AbortSignal,
): Promise<NovelWorldbuilding | null> {
	const batchSize = 80000;
	const chunks: string[] = [];
	for (let i = 0; i < fullText.length; i += batchSize) {
		chunks.push(fullText.slice(i, i + batchSize));
	}

	let result: NovelWorldbuilding | null = null;

	const userPromptTemplate = `请分析以下小说文本，提取世界观设定信息：

[TEXT_START]
{chunk}
[TEXT_END]

请以JSON格式输出世界观信息。`;

	for (let i = 0; i < chunks.length; i++) {
		if (signal?.aborted) throw new Error("分析已取消");

		const messages: ChatMessage[] = [
			{ role: "system", content: WORLDBUILDING_ANALYSIS_SYSTEM_PROMPT },
			{ role: "user", content: userPromptTemplate.replace("{chunk}", chunks[i]) },
		];

		let response = "";
		try {
			response = await sendChatCompletion(messages, config, signal);
			const jsonMatch = response.match(/\{[\s\S]*\}/);
			if (jsonMatch) {
				const parsed = JSON.parse(jsonMatch[0]) as NovelWorldbuilding;
				// 优先取有内容的结果（后面批次覆盖前面）
				if (parsed.worldType) {
					result = parsed;
				} else {
					logger.warn(`[Worldbuilding] 批次 ${i + 1} JSON 中缺少 worldType`, clipForLog(response));
				}
			} else {
				logger.warn(`[Worldbuilding] 批次 ${i + 1} 响应中未找到 JSON`, clipForLog(response));
			}
		} catch (err) {
			logger.warn("[Worldbuilding] 批次分析失败:", err, "AI回复:", clipForLog(response));
		}
	}

	return result;
}

/** 角色分析系统提示词 - 用于从整本小说中提取角色人物小传和关系图谱 */
export const CHARACTER_ANALYSIS_SYSTEM_PROMPT = `你是小说角色分析专家。请从给定的小说文本中分析并提取所有重要角色信息，生成结构化的JSON数据。

## 输出格式
请返回以下JSON结构（纯JSON，无markdown）：

{
  "characters": [
    {
      "name": "角色名称（主要人名）",
      "aliases": ["别名1", "别名2"],
      "gender": "male/female/other",
      "age": "年龄描述（如：20多岁、中年、年过半百等，不确定则为空字符串）",
      "role": "protagonist/heroine/antagonist/supportingMale/supportingFemale/mentor/rival/loveInterest/family/friend/npc",
      "appearance": "外貌特征描述（身高、体型、面容、穿着风格等）",
      "identity": "身份职业（如：剑客、商人、书生、将军、丫鬟等）",
      "socialStatus": "社会地位（如：贵族、平民、江湖高手、皇室成员等）",
      "personality": "核心性格特质（如：沉稳内敛、开朗活泼、心机深沉、善良正直等）",
      "background": "出身背景（如：名门望族、寒门子弟、孤儿、世家传承等）",
      "characterArc": "角色弧光描述（角色成长变化、内心转变、价值观演变等）",
      "description": "人物完整小传描述（整合以上信息，100-300字）",
      "appearances": ["首次出场章节或位置描述"],
      "voiceDesignPrompt": "音色设计描述（根据角色性别、年龄、性格、身份和地域背景设计，如：温柔甜美，年轻女性，温婉知性，使用东北话，江南口音，适合表达柔情、羞涩、关切等情感）",
      "majorEvents": "角色在全文中的关键经历和大事件总结（如：1. 在青云门拜师学艺，2. 参加天才大会夺冠，3. 发现身世之谜远走天涯。按时间顺序列出所有核心事件）"
    }
  ],
  "relationships": [
    {
      "sourceName": "角色A名称",
      "targetName": "角色B名称",
      "relationType": "couple/father-son/father-daughter/mother-son/mother-daughter/brother/sister/brother-sister/lover/friend/rival/master-disciple/employer-employee/colleague/stranger/other",
      "customRelationType": "自定义关系描述（如果relationType是other）",
      "sourceNickname": ["角色A对B的称呼1", "角色A对B的称呼2"],
      "targetNickname": ["角色B对A的称呼1", "角色B对A的称呼2"],
      "description": "这段关系的简要描述（50字以内）"
    }
  ],
  "worldbuilding": {
    "worldType": "世界背景类型（如：玄幻世界、科幻未来、古代王朝、现代都市、悬疑世界等）",
    "eraDescription": "时代背景描述（如：架空古代、近未来、星际时代、中世纪、民国时期等）",
    "geography": "地理环境描述（如：大陆格局、气候特征、重要地点、地域分布等）",
    "socialStructure": "社会结构（如：政治体制、阶级划分、权力体系、管理制度等）",
    "powerSystem": "力量体系（如：修炼体系、魔法体系、科技水平、特殊能力等，无则为空字符串）",
    "civilization": "文明文化（如：种族构成、文化习俗、宗教信仰、语言文字、艺术风格等）",
    "history": "历史背景（如：重大历史事件、传说、纪元更替、重要年代等）",
    "coreSettings": "核心设定（如：世界运行规则、特殊法则、独特设定等）",
    "description": "完整世界观概述（综合以上所有维度，100-300字）"
  }
}

## 角色分类标准
- protagonist: 男主/男主角
- heroine: 女主/女主角
- antagonist: 反派/敌对角色
- supportingMale: 男配角
- supportingFemale: 女配角
- mentor: 导师/师父
- rival: 竞争对手/对手
- loveInterest: 爱慕对象/暧昧对象
- family: 家人/亲属
- friend: 朋友/好友
- npc: 其他次要角色

## 关系类型说明
- couple: 夫妻/恋人关系
- father-son/father-daughter: 父子/父女
- mother-son/mother-daughter: 母子/母女
- brother/sister/brother-sister: 兄弟/姐妹/兄妹/姐弟
- lover: 恋人/情人（暧昧或恋爱中）
- friend: 朋友/好友
- rival: 竞争对手
- master-disciple: 师徒
- employer-employee: 上下级关系
- colleague: 同事/同僚
- stranger: 陌生人
- other: 其他（需填写customRelationType）

## 分析原则
1. 只提取有明确名字或明确身份指代的重要角色
2. 注意识别角色的别名和称呼变化
3. 从文本中的对话、互动、明确描述来推断关系
4. 关系代称要完整（如"老婆"、"老公"、"师父"、"徒弟"等）
5. 尽可能详细提取以下信息：
   - 姓名：角色正式名称和别名
   - 年龄：从文本推断的年龄阶段
   - 性别：男/女/其他
   - 外貌特征：身高、体型、面容、穿着、气质等
   - 身份：职业、头衔、所属组织等
   - 社会地位：在社会中的阶层和影响力
   - 核心性格特质：内在性格特点和行为模式
   - 出身：家庭背景、成长环境
   - 关键人生经历：重要事件、转折点、成就或挫折
   - 角色弧光：角色在故事中的成长、转变和发展

## 约束
- 输出必须是有效的JSON格式
- 数组可能为空，但结构必须完整
- 不要臆造信息，只基于文本内容
- 遇到不确定的信息，对应字段留空字符串或空数组
- 遇到不确定的关系，可以标记为other但提供描述`;

/** 角色已知知识系统提示词 — 仅凭书名/作者判断模型是否认识该作品，认识则直接产出角色档案 */
export function buildCharacterKnowledgeSystemPrompt(language: "zh" | "en" = "zh"): string {
	const outputLanguage = language === "en"
		? "所有描述性文本字段必须使用英文（角色名保留作品原名）；gender、role、relationType 等枚举值保持下方给定的英文枚举。"
		: "所有描述性文本字段必须使用简体中文；gender、role、relationType 等枚举值保持下方给定的英文枚举。";

	return `你是小说角色分析专家。用户只提供小说名称（可能附带作者）。请先用你自身的知识判断是否认识这部作品，再决定是否输出角色信息。

## 判断规则（必须严格遵守）
- 只有当你确信这是真实存在的作品，且能准确说出其中主要角色的姓名时，才返回 "known": true
- 同名作品很多：作者不符、译名不确定、信息模糊时，返回 "known": false
- 只有模糊印象、无法确定细节、需要靠推测补全时，一律返回 "known": false
- 绝对不要为了完成任务而编造角色、关系、世界观或章节出处

## 输出语言
${outputLanguage}

## 输出格式
请返回以下 JSON（纯 JSON，无 markdown）：
{
  "known": true,
  "confidence": 0.0,
  "characters": [
    {
      "name": "角色名称",
      "aliases": ["别名1"],
      "gender": "male/female/other",
      "age": "年龄描述（不确定则为空字符串）",
      "role": "protagonist/heroine/antagonist/supportingMale/supportingFemale/mentor/rival/loveInterest/family/friend/npc",
      "appearance": "外貌特征描述",
      "identity": "身份职业",
      "socialStatus": "社会地位",
      "personality": "核心性格特质",
      "background": "出身背景",
      "characterArc": "角色弧光描述",
      "description": "人物完整小传（100-300字）",
      "appearances": [],
      "voiceDesignPrompt": "音色设计描述",
      "majorEvents": "角色关键经历与大事件总结"
    }
  ],
  "relationships": [
    {
      "sourceName": "角色A名称",
      "targetName": "角色B名称",
      "relationType": "couple/father-son/father-daughter/mother-son/mother-daughter/brother/sister/brother-sister/lover/friend/rival/master-disciple/employer-employee/colleague/stranger/other",
      "customRelationType": "自定义关系描述（relationType 为 other 时填写）",
      "sourceNickname": ["角色A对B的称呼"],
      "targetNickname": ["角色B对A的称呼"],
      "description": "关系简要描述"
    }
  ],
  "worldbuilding": {
    "worldType": "世界背景类型",
    "eraDescription": "时代背景",
    "geography": "地理环境",
    "socialStructure": "社会结构",
    "powerSystem": "力量体系（无则为空字符串）",
    "civilization": "文明文化",
    "history": "历史背景",
    "coreSettings": "核心设定",
    "description": "世界观概述（100-300字）"
  }
}

当 "known": false 时：characters 和 relationships 必须为空数组，worldbuilding 所有字段必须为空字符串，且不要输出任何关于该书的推测内容。

## 角色分类标准
- protagonist: 男主/男主角
- heroine: 女主/女主角
- antagonist: 反派/敌对角色
- supportingMale: 男配角
- supportingFemale: 女配角
- mentor: 导师/师父
- rival: 竞争对手/对手
- loveInterest: 爱慕对象/暧昧对象
- family: 家人/亲属
- friend: 朋友/好友
- npc: 其他次要角色

## 关系类型说明
- couple: 夫妻/恋人关系
- father-son/father-daughter: 父子/父女
- mother-son/mother-daughter: 母子/母女
- brother/sister/brother-sister: 兄弟/姐妹/兄妹/姐弟
- lover: 恋人/情人（暧昧或恋爱中）
- friend: 朋友/好友
- rival: 竞争对手
- master-disciple: 师徒
- employer-employee: 上下级关系
- colleague: 同事/同僚
- stranger: 陌生人
- other: 其他（需填写 customRelationType）

## 约束
- 输出必须是有效的 JSON
- 只输出你确实记得的角色，宁缺毋滥
- 不确定的字段留空字符串或空数组，不要编造
- appearances 无需填写具体章节（未读原文时不可能准确），保持空数组即可`;
}

/** 关系图谱布局系统提示词 - 用于 AI 绘制角色节点位置（以主角与反派为两大中心，向四周散开） */
export const RELATIONSHIP_GRAPH_LAYOUT_SYSTEM_PROMPT = `你是一位小说角色关系图谱布局专家。请以【主角】和【反派】为两大中心，让其余角色围绕这两大中心向四周散开，为每个角色设计最佳的节点位置坐标，使关系图谱清晰、美观、便于观看。

## 布局原则
- 以主角(protagonist)和反派(antagonist)为两大中心：主角放在中心左侧（约 -180, 0），反派放在中心右侧（约 180, 0），形成左右对峙、向四周散开的格局
- 若没有反派，则以主角为唯一中心，其余角色围绕主角向四周散开
- 若没有主角，则选取身份最重要/关系最多的角色作为中心
- 与主角关系亲密（恋人、家人、好友、师徒等）的角色聚集在主角一侧，向外散开
- 与反派关系密切（同伙、下属、帮凶等）的角色聚集在反派一侧，向外散开
- 与双方都有关系或相对独立的角色分布在两大中心之间或外围
- 关系亲密的角色放在相邻位置；敌对、竞争关系的角色适当分开
- 同类型（好友、同事、同学等）角色聚集在一起
- 避免节点重叠，各节点之间保持足够间距（至少 80 个单位）
- 所有坐标尽量分布在 -600 到 600 的范围内，中心为 (0,0)，坐标可以是小数（最终会做归一化处理）

## 输出格式
严格输出一个JSON数组，每个元素包含角色的 id、name 以及推荐的 x、y 坐标：
[
  {"id": "角色id", "name": "角色名", "x": 数值, "y": 数值}
]
必须为【每一个】角色都输出一个坐标，不要遗漏，也不要输出不存在的角色。`;

/** AI 生成/梳理角色关系时的系统提示词 */
export const RELATIONSHIP_GRAPH_RELATION_SYSTEM_PROMPT = `你是一位小说角色关系分析专家，请根据角色信息与已有关系，整理并输出角色之间的关系。

## 关系类型（relationType 只能使用下列英文值，可多选，使用数组表示）
- 亲密/家庭：couple 夫妻、lover 恋人、ex-lover 前任
- 亲子：father-son 父子、father-daughter 父女、mother-son 母子、mother-daughter 母女
- 兄弟姐妹：brother 兄弟、sister 姐妹、brother-sister 兄妹、sister-brother 姐弟
- 姻亲：mother-daughter-in-law 婆媳、father-daughter-in-law 公媳、mother-son-in-law 岳母女婿、father-son-in-law 翁婿、co-parents-male 亲家公、co-parents-female 亲家母、relative 亲戚
- 社交：classmate 同学、friend 朋友、bestie 闺蜜、rival 竞争对手、arch-enemy 宿敌、enemy 仇人、neighbor 邻居、stranger 陌生人
- 师承/职场：master-disciple 师徒、teacher-student 师生、employer-employee 上下级、colleague 同事
- 其他：other 其他（具体关系名称写到 customRelationType）

## 输出格式
严格输出一个 JSON 数组，不要输出任何解释文字或 Markdown 代码块。每个元素格式如下：
[
  {
    "sourceName": "角色A的准确姓名（必须与角色列表中的 name 完全一致）",
    "targetName": "角色B的准确姓名（必须与角色列表中的 name 完全一致）",
    "relationType": ["friend"],
    "customRelationType": "",
    "sourceNickname": ["角色B对角色A的称呼"],
    "targetNickname": ["角色A对角色B的称呼"]
  }
]

## 要求
- sourceName / targetName 只能使用角色列表中已有的 name，禁止编造或使用别名
- 不要输出角色坐标、布局或其他字段
- 没有明确关系时输出 []`;

/** 角色分析结果类型 */
export interface CharacterAnalysisResult {
	characters: Array<{
		id?: string;
		name: string;
		aliases: string[];
		gender: "male" | "female" | "other";
		age?: string;
		role: string;
		appearance?: string;
		identity?: string;
		socialStatus?: string;
		personality?: string;
		background?: string;
		characterArc?: string;
		description: string;
		voiceDesignPrompt?: string;
		appearances: string[];
		majorEvents?: string;
	}>;
	relationships: Array<{
		id?: string;
		sourceName?: string;
		targetName?: string;
		sourceId?: string;
		targetId?: string;
		relationType: string;
		customRelationType?: string;
		sourceNickname?: string[];
		targetNickname?: string[];
		description: string;
	}>;
	worldbuilding?: {
		worldType: string;
		eraDescription: string;
		geography: string;
		socialStructure: string;
		powerSystem: string;
		civilization: string;
		history: string;
		coreSettings: string;
		description: string;
	};
}

/** 按书名识别角色的结果（known 为 false 时角色/关系为空） */
export interface CharacterKnowledgeResult extends CharacterAnalysisResult {
	known: boolean;
	confidence: number;
}

/**
 * 仅凭小说名称（可附作者）询问模型是否认识该作品：
 * 认识则直接返回角色档案，避免把整本小说分批发给大模型；
 * 不认识或失败时返回 known=false，由调用方回退到全文分析。
 */
export async function analyzeCharactersFromKnowledge(
	novelName: string,
	config: AIConfig,
	options: { author?: string; language?: "zh" | "en"; signal?: AbortSignal } = {},
): Promise<CharacterKnowledgeResult> {
	const name = novelName.trim();
	if (!name) {
		return { known: false, confidence: 0, characters: [], relationships: [] };
	}

	const language = options.language ?? "zh";
	const author = options.author?.trim();
	const messages: ChatMessage[] = [
		{ role: "system", content: buildCharacterKnowledgeSystemPrompt(language) },
		{
			role: "user",
			content: `小说名称：${name}${author ? `\n作者：${author}` : ""}\n\n请判断你是否认识这部小说，并按约定的 JSON 格式输出。`,
		},
	];

	const response = await sendChatCompletion(messages, config, options.signal);
	const parsed = parseCharacterAnalysisResponse(response) as Partial<CharacterKnowledgeResult> | null;

	if (!parsed) {
		logger.warn(`[CharacterKnowledge] 「${name}」响应无法解析，按未知处理`, "AI回复:", clipForLog(response));
		return { known: false, confidence: 0, characters: [], relationships: [] };
	}

	const confidence = typeof parsed.confidence === "number" ? parsed.confidence : 0;
	const names = new Set<string>();
	const characters = (parsed.characters ?? []).filter((char) => {
		const charName = typeof char?.name === "string" ? char.name.trim() : "";
		if (!charName || names.has(charName.toLowerCase())) return false;
		names.add(charName.toLowerCase());
		return true;
	}).map((char) => ({
		...char,
		name: char.name.trim(),
		aliases: Array.isArray(char.aliases) ? char.aliases : [],
		appearances: Array.isArray(char.appearances) ? char.appearances : [],
		gender: char.gender === "male" || char.gender === "female" ? char.gender : "other" as const,
	}));

	if (parsed.known !== true || characters.length === 0) {
		logger.warn(`[CharacterKnowledge] 「${name}」模型不认识或未返回角色，回退全文分析`, "AI回复:", clipForLog(response));
		return { known: false, confidence, characters: [], relationships: [] };
	}

	logger.info(`[CharacterKnowledge] 「${name}」命中模型已知知识：${characters.length} 个角色，置信度 ${confidence}`);
	return {
		known: true,
		confidence,
		characters,
		relationships: parsed.relationships ?? [],
		worldbuilding: parsed.worldbuilding,
	};
}

/** 分段分析大文本并合并结果（两阶段分析）
 *
 * 第一阶段：逐批分析，收集所有角色的碎片化数据
 * 第二阶段：对每个角色（出现于多个批次中的）进行综合分析总结，
 *           生成更完整详实的角色档案。仅出现在单个批次中的角色直接使用原数据。
 */
export async function analyzeCharactersInBatches(
	fullText: string,
	config: AIConfig,
	batchSize: number = 30000,
	signal?: AbortSignal,
	onProgress?: (current: number, total: number, phase: "analyze" | "summarize") => void,
	fragmentSummarizePrompt?: string,
): Promise<CharacterAnalysisResult> {
	// 按段落切片：在段落边界（双换行）处断开，避免截断句子
	const chunks = splitByParagraphs(fullText, batchSize);

	const total = chunks.length;
	const allCharacters: CharacterAnalysisResult["characters"] = [];
	const allRelationships: CharacterAnalysisResult["relationships"] = [];
	let mergedWorldbuilding: CharacterAnalysisResult["worldbuilding"] | undefined;

	const userPromptTemplate = `请分析以下小说文本，提取角色和关系信息：

[TEXT_START]
{chunk}
[TEXT_END]

请以JSON格式输出角色和关系信息。`;

	// ==================== 第一阶段：逐批分析，收集所有角色碎片 ====================
	// key: 角色名称, value: 该角色在各批次中出现的所有数据片段
	const characterFragments = new Map<string, CharacterAnalysisResult["characters"]>();

	for (let i = 0; i < chunks.length; i++) {
		if (signal?.aborted) {
			throw new Error("分析已取消");
		}

		const messages: ChatMessage[] = [
			{ role: "system", content: CHARACTER_ANALYSIS_SYSTEM_PROMPT },
			{ role: "user", content: userPromptTemplate.replace("{chunk}", chunks[i]) },
		];

		let response = "";
		try {
			response = await sendChatCompletion(messages, config, signal);

			const result = parseCharacterAnalysisResponse(response);

			if (result) {
				const charCount = result.characters?.length || 0;
				const relCount = result.relationships?.length || 0;
				logger.info(`[CharacterAnalysis] 批次 ${i + 1} 解析成功: ${charCount}个角色, ${relCount}条关系`);

				// 收集所有角色数据片段
				for (const char of result.characters || []) {
					if (char.name) {
						if (!characterFragments.has(char.name)) {
							characterFragments.set(char.name, []);
						}
						characterFragments.get(char.name)!.push(char);
					}
				}

				// 合并关系
				for (const rel of result.relationships || []) {
					allRelationships.push(rel);
				}

				// 优先取非空的世界观
				if (result.worldbuilding && result.worldbuilding.worldType) {
					mergedWorldbuilding = result.worldbuilding;
				}
			} else {
				logger.warn(`[CharacterAnalysis] 批次 ${i + 1} 无法从响应中提取任何数据`, clipForLog(response));
			}
		} catch (err) {
			logger.warn("[CharacterAnalysis] 批次分析失败:", err, "AI回复:", clipForLog(response));
		} finally {
			// 进度统一计算：第一阶段占前 total 步，第二阶段占后续步数
			// 在第一阶段结束前无法知道第二阶段的实际步数，先用 total 显示
			onProgress?.(i + 1, total, "analyze");
		}
	}

	// ==================== 第二阶段：逐角色综合分析总结 ====================
	// 对出现在多个批次中的角色，调用AI综合所有片段生成完整档案
	// 仅出现在一个批次中的角色，直接使用该批次的数据
	const summarizeBatchCount = Array.from(characterFragments.values())
		.filter((fragments) => fragments.length > 1)
		.length;
	let phase2Current = 0;

	const configForCall = {
		baseURL: config.baseURL,
		apiKey: config.apiKey,
		model: config.model,
		customHeaders: config.customHeaders || {},
		maxCharsPerRequest: config.maxCharsPerRequest || 0,
		enableLogging: config.enableLogging || false,
		apiFormat: config.apiFormat,
	};

	for (const [name, fragments] of characterFragments.entries()) {
		if (signal?.aborted) {
			throw new Error("分析已取消");
		}

		if (fragments.length <= 1) {
			// 仅有一个片段，直接使用
			allCharacters.push(fragments[0]);
			continue;
		}

		// 多个片段，需要综合分析
		phase2Current++;

		let response = "";
		try {
			// 先对数组字段做程序化并集，确保不丢失任何信息
			const mergedAliases = [...new Set(fragments.flatMap(f => f.aliases || []))];
			const mergedAppearances = [...new Set(fragments.flatMap(f => f.appearances || []))];

			// 将片段格式化为可读的文本，标注来源阶段
			const fragmentsText = fragments.map((f, idx) => {
				return `【第 ${idx + 1} 阶段（小说前段→后段）中分析的数据】\n${JSON.stringify(f, null, 2)}`;
			}).join("\n\n");

			// 在 prompt 中附带已合并的数组字段，明确要求 AI 保留
			const premergedInfo = `\n\n## 已合并的完整数据（必须全部保留，不可丢弃）\n` +
				`- 所有别名（aliases）：${JSON.stringify(mergedAliases)}\n` +
				`- 所有出场位置（appearances）：${JSON.stringify(mergedAppearances)}`;

			const systemPrompt = (fragmentSummarizePrompt || CHARACTER_FRAGMENT_SUMMARIZE_PROMPT)
				.replace("{characterName}", name)
				.replace("{characterFragments}", fragmentsText + premergedInfo);

			const userPrompt = `请综合分析角色「${name}」在上述所有阶段中的数据片段，生成一份完整的角色档案JSON。注意：必须涵盖角色从出场到结局的所有阶段信息，不可省略早期内容。`;

			const messages: ChatMessage[] = [
				{ role: "system", content: systemPrompt },
				{ role: "user", content: userPrompt },
			];

			response = await sendChatCompletion(messages, configForCall, signal);
			const result = parseCharacterAnalysisResponse(response);
			const summarized = result?.characters?.[0] as CharacterAnalysisResult["characters"][0] | undefined;

			if (summarized && summarized.name) {
				// 确保数组字段包含所有片段的并集
				summarized.aliases = [...new Set([...(summarized.aliases || []), ...mergedAliases])];
				summarized.appearances = [...new Set([...(summarized.appearances || []), ...mergedAppearances])];
				allCharacters.push(summarized);
			} else {
				logger.warn(`[CharacterAnalysis] 角色「${name}」综合分析JSON解析失败，使用原始数据`, clipForLog(response));
				allCharacters.push(fragments[0]);
			}
		} catch (err) {
			logger.warn(`[CharacterAnalysis] 角色「${name}」综合分析失败:`, err, "AI回复:", clipForLog(response));
			// 失败时使用第一个片段作为兜底
			allCharacters.push(fragments[0]);
		} finally {
			onProgress?.(phase2Current, summarizeBatchCount, "summarize");
		}
	}

	// 对角色进行关系计数统计，影响力大的角色排在前面
	allCharacters.sort((a, b) => {
		const aRelCount = allRelationships.filter(
			r => r.sourceName === a.name || r.targetName === a.name
		).length;
		const bRelCount = allRelationships.filter(
			r => r.sourceName === b.name || r.targetName === b.name
		).length;
		return bRelCount - aRelCount;
	});

	return {
		characters: allCharacters,
		relationships: allRelationships,
		worldbuilding: mergedWorldbuilding,
	};
}

/** 单个角色小传重新分析系统提示词 */
export const CHARACTER_REANALYSIS_SYSTEM_PROMPT = `你是小说角色分析专家。请根据提供的小说文本和角色信息，重新提炼总结该角色的人物小传。

## 输入信息
- 小说文本：包含该角色出现的上下文
- 角色名称：${"{characterName}"}
- 角色别称：${"{aliases}"}
- 关系代称：${"{relationTerms}"}
- 现有小传：${"{existingBiography}"}（如果有）

## 分析维度
请从以下维度对角色进行分析并生成小传：
1. 外貌特征：身高、体型、面容、穿着风格等
2. 身份职业：角色的职业、头衔、所属组织等
3. 社会地位：在社会中的阶层和影响力
4. 核心性格：内在性格特点和行为模式
5. 出身背景：家庭背景、成长环境
6. 关键经历：重要事件、转折点、成就或挫折
7. 角色弧光：角色在故事中的成长、转变和发展

## 输出格式
请返回纯文本格式的角色小传（100-300字），不要使用JSON或其他格式。

## 分析原则
1. 优先基于提供的小说文本进行分析
2. 结合角色的名称、别称和关系代称来识别角色
3. 参考现有小传（如果有），保持信息的连贯性和一致性
4. 从小传应简洁明了，涵盖上述主要维度
5. 不要臆造信息，不确定的内容可以省略
6. 如果现有小传中的信息与小说文本冲突，以小说文本为准`;

/** 角色多片段综合分析系统提示词 — 用于合并同一角色在不同批次中的碎片化数据 */
export const CHARACTER_FRAGMENT_SUMMARIZE_PROMPT = `你是小说角色分析专家。现在需要将同一角色在小说不同阶段（从前到后）中提取出的多份碎片化角色数据进行综合整合，生成一份完整、详实的角色档案。

## 输入信息
角色名称：{characterName}

以下是在小说不同阶段中分析出的该角色数据片段（JSON格式），按小说从前到后的顺序排列：

{characterFragments}

## 分析任务
请综合分析以上所有阶段的数据片段，遵循以下整合策略：
1. **全面累积**：每个阶段的信息都必须保留，不可丢弃任何阶段的独特内容
2. **互补整合**：不同阶段中出现的互补信息进行有机整合，使角色形象贯穿全文
3. **矛盾处理**：如果阶段间存在矛盾（如角色成长变化），按时间线描述变化过程
4. **扩展完善**：综合所有阶段信息，使各维度描述涵盖角色从出场到结局的完整历程

## 输出格式
请返回以下JSON结构（纯JSON，无markdown），与原格式完全一致：
{
  "name": "角色名称",
  "aliases": ["所有阶段出现过的所有别名，不可遗漏"],
  "gender": "male/female/other",
  "age": "年龄描述",
  "role": "protagonist/heroine/antagonist/supportingMale/supportingFemale/mentor/rival/loveInterest/family/friend/npc",
  "appearance": "整合所有阶段的外貌特征描述",
  "identity": "整合所有阶段的身份职业",
  "socialStatus": "整合所有阶段的社会地位",
  "personality": "整合所有阶段的核心性格特质",
  "background": "出身背景",
  "characterArc": "角色从出场到结局的完整成长弧光",
  "description": "整合所有阶段信息的完整人物小传（150-400字），涵盖角色从出场到结局的完整历程",
  "appearances": ["所有阶段提到的出场位置描述"],
  "voiceDesignPrompt": "整合所有阶段信息的音色设计描述",
  "majorEvents": "按时间顺序列出角色在全文中的所有关键经历和大事件，每个阶段的事件都必须包含，不可省略"
}

## 约束
- 输出必须是有效的JSON格式
- 不要臆造信息，只基于提供的片段数据
- 每个字段都要填写，不要留空（除非确实没有任何信息）
- **关键原则：宁可内容多一些、详细一些，也不要遗漏任何阶段的信息**
- aliases 必须包含"已合并的完整数据"中的所有项
- majorEvents 必须涵盖角色从首次出场到结局的所有阶段事件
- description 字段要整合所有阶段信息，写一段涵盖全文历程的人物小传`;

/** 重新分析单个角色的小传 */
export async function reanalyzeCharacterBiography(
	fullText: string,
	characterName: string,
	aliases: string[] = [],
	relationTerms: string[] = [],
	config: AIConfig,
	existingBiography: string = "",
): Promise<string> {
	if (!fullText || !characterName) {
		throw new Error("缺少必要的输入参数");
	}

	if (!config.apiKey || !config.baseURL) {
		throw new Error("AI配置不完整");
	}

	// 截取包含角色名称的相关文本片段（最多10000字符）
	let relevantText = fullText;
	
	// 如果文本太长，尝试提取包含角色名称的上下文
	if (fullText.length > 10000) {
		const searchPattern = new RegExp(`([^。！？\n]*[${characterName}${aliases.join('|')}][^。！？\n]*[。！？\n]?)`, 'gi');
		const matches = fullText.match(searchPattern);
		if (matches && matches.length > 0) {
			relevantText = matches.slice(0, 30).join(''); // 最多取30个匹配片段
			if (relevantText.length > 10000) {
				relevantText = relevantText.slice(0, 10000);
			}
		} else {
			// 如果没有找到匹配，取前10000字符
			relevantText = fullText.slice(0, 10000);
		}
	}

	const systemPrompt = CHARACTER_REANALYSIS_SYSTEM_PROMPT
		.replace("${{characterName}}", characterName)
		.replace("${{aliases}}", aliases.length > 0 ? aliases.join("、") : "无")
		.replace("${{relationTerms}}", relationTerms.length > 0 ? relationTerms.join("、") : "无")
		.replace("${{existingBiography}}", existingBiography.trim() || "无");

	const userPrompt = `请分析以下小说文本，为角色「${characterName}」生成详细的人物小传：

[小说文本]
${relevantText}

[角色信息]
名称：${characterName}
别称：${aliases.length > 0 ? aliases.join("、") : "无"}
关系代称：${relationTerms.length > 0 ? relationTerms.join("、") : "无"}
${existingBiography.trim() ? `[现有小传（作为参考）]
${existingBiography}` : ""}

请根据上述信息，生成该角色的人物小传。${existingBiography.trim() ? '可以参考现有小传的内容，但需基于小说文本进行优化和补充。' : ''}`;

	const messages: ChatMessage[] = [
		{ role: "system", content: systemPrompt },
		{ role: "user", content: userPrompt },
	];

	const response = await sendChatCompletion(messages, config);

	// 返回清理后的小传文本
	return response.trim();
}

/** 音色设计生成系统 prompt */
export const VOICE_DESIGN_SYSTEM_PROMPT = `你是一位专业的声音设计师。根据角色信息生成TTS音色描述。

## 核心原则：贴近生活、自然真实
- 音色描述要让 TTS 模型生成像真人日常说话的声音，不要播音腔、舞台腔
- 语速节奏要贴近现实生活：普通对话约每分钟 200-260 字，不要过快或过慢
- 避免"极快""极慢""如连珠炮""慢吞吞"等极端描述，除非角色人设明确需要
- 情绪语气要克制自然，避免"极度愤怒""撕心裂肺"等过度戏剧化描述

## 要求
- 输出1-4句，简洁精准，不堆砌维度
- 必须在描述开头明确写出角色的性别与年龄，尤其是年龄：用具体数字或年龄段（如"二十出头的年轻女性""五十岁左右的中年男性"），不得省略，也不得只写"年轻""年长"等模糊说法
- 若角色信息中没有年龄，需根据身份、性格和经历推断一个合理的年龄段并写入
- 不出现混响、回声、EQ、压缩等音质效果词
- 不出现"普通的""正常的""外国的"等模糊描述
- 不同时要求矛盾特征（如"稚嫩的童声"与"CEO气场"）
- 语速描述要贴近真实生活节奏，避免极端值

## 描述维度（性别与年龄必写，其余选1-2个核心的即可）
- 性别与年龄（必须，放在最前）：如"二十出头的年轻女性""五十多岁的中年男性"
- 音色质感：如"deep and gravelly""丝滑醇厚、带着磁性"
- 情绪语气：如"warm and confident""温柔但带着一丝疲惫"
- 语速节奏：贴近真实生活，如"语速平稳，像日常聊天""说话节奏舒缓，不紧不慢"
- 人设说话风格（可选）：如"深夜电台DJ""一本正经地"

## 示例
输入：角色名：林婉儿，性别：女，定位：女主，年龄：18岁。江南大家闺秀，知书达理，性格温婉可人。
输出：十八岁的年轻女性，温柔甜美，温婉知性，语速舒缓自然，江南口音。

输入：角色名：赵铁柱，性别：男，定位：男主，年龄：48岁。东北豪爽汉子，性格耿直，东北口音。
输出：四十八岁的中年男性，粗犷豪迈，直爽干练，语速平稳像日常聊天，东北口音。`;

/**
 * 基于角色信息生成音色设计描述
 * @param characterInfo 角色信息
 * @param config AI配置
 * @returns 音色设计描述文本
 */
export async function generateVoiceDesign(
	characterInfo: {
		name: string;
		gender: "male" | "female" | "other";
		age?: string;
		role?: string;
		notes?: string;
	},
	config: AIConfig,
): Promise<string> {
	if (!config.apiKey || !config.baseURL) {
		throw new Error("AI配置不完整");
	}

	const roleNameMap: Record<string, string> = {
		protagonist: "男主",
		heroine: "女主",
		antagonist: "反派",
		supportingMale: "男配",
		supportingFemale: "女配",
		mentor: "导师",
		rival: "对手",
		loveInterest: "爱慕对象",
		family: "家人",
		friend: "朋友",
		narrator: "旁白",
		npc: "NPC",
	};

	const roleName = characterInfo.role ? roleNameMap[characterInfo.role] || characterInfo.role : "NPC";
	const genderName = characterInfo.gender === "male" ? "男" : characterInfo.gender === "female" ? "女" : "其他";

	const age = characterInfo.age?.trim();
	const userPrompt = `角色名：${characterInfo.name}，性别：${genderName}，定位：${roleName}，年龄：${age || "未提供（请根据人设推断）"}。${characterInfo.notes ? characterInfo.notes.slice(0, 500) : ""}

请生成音色描述，开头必须先写明该角色的性别与年龄。`;

	const messages: ChatMessage[] = [
		{ role: "system", content: VOICE_DESIGN_SYSTEM_PROMPT },
		{ role: "user", content: userPrompt },
	];

	const response = await sendChatCompletion(messages, config);

	return response.trim();
}

/** 角色大事件分析系统 prompt — 单批分析 */
export const MAJOR_EVENTS_SYSTEM_PROMPT = `你是一位小说剧情分析专家。根据提供的小说文本片段和角色信息，找出该角色在这段文本中出现的关键经历和大事件。

## 输出格式
如果该角色在这段文本中有重要事件，按出现的先后顺序，以 Markdown 列表格式输出：
1. 事件描述（10-30字，简洁明了）
2. 事件描述
...

如果该角色在这段文本中没有重要事件或没有出现，请输出：无

## 要求
1. 每个事件用一句话概括
2. 只基于提供的文本内容，不要臆造
3. 聚焦于角色亲身参与或对其有重大影响的事件`;

/** 角色大事件合并系统 prompt — 合并去重排序 */
export const MAJOR_EVENTS_MERGE_PROMPT = `你是小说剧情分析专家。以下是分析某个角色在全文中关键经历时，从不同文本片段中提取出的事件列表，请将这些事件合并、去重并按时间顺序排列。

## 输出格式
按时间顺序，以 Markdown 列表格式输出该角色的核心大事件，每行一条：
1. 事件描述（10-30字）
2. 事件描述
...

## 要求
1. 合并意思相近或重复的事件
2. 按故事发展的时间顺序排列
3. 保留尽可能多的核心事件，越详尽越好
4. 去除冗余和次要信息
5. 每个事件用一句话概括，清晰明了`;

/** 小说大事记生成系统 prompt */
export const NOVEL_EVENTS_SYSTEM_PROMPT = `你是一位专业的小说编辑助手。请根据以下小说内容，提取并生成一份完整的小说大事记。

严格按照以下 JSON 模板格式返回数据，不要包含任何额外说明文字：
{
  "events": [
    {
      "title": "事件标题",
      "description": "事件详细描述（20-50字）",
      "timeOrder": 1,
      "chapterOrder": 1,
      "timeInfo": "具体时间描述（如：三年后、清晨、某日傍晚等）",
      "chapter": "发生章节（如：第1章）",
      "volume": "所属卷标题（如：第2卷 正文2，无分卷时省略该字段）",
      "involvedCharacterNames": ["角色A", "角色B"],
      "id": "evt-001"
    }
  ]
}

要求：
1. 提取小说中发生的所有事件，按照时间顺序排列，越详细越好
2. 仔细分析全文中的所有时间信息，包括章节标题、正文中提到的时间点、时间段、时间跨度等
3. 每个事件包含：title（标题）、description（描述）、timeOrder（时间顺序编号）、chapterOrder（行文顺序编号）、timeInfo（具体时间描述，从原文中提取或推断）、chapter（发生章节）、volume（所属卷标题，可选）、involvedCharacterNames（涉及角色名称数组）、id（事件ID，格式为 evt-xxx）
4. 事件数量不做限制，越详细越多越好，尽可能详细记录每个发生的事件
5. timeOrder 从 1 开始递增，表示故事时间线顺序（数字越小越早发生）
6. chapterOrder 从 1 开始递增，表示阅读顺序/行文顺序（数字越小越早在小说中出现）
7. 注意：timeOrder 和 chapterOrder 是两个不同的概念！如果小说使用插叙/倒叙，同一事件的 timeOrder 和 chapterOrder 会不同。例如：倒叙中先读到的事件，chapterOrder 小但 timeOrder 大；插叙中回忆的事件，chapterOrder 大但 timeOrder 小
8. timeInfo 字段要尽可能详细，包含具体的时间描述、时间段、时间跨度等

【章节格式严格规范】
9. chapter 字段只存放纯章节名（如"第1章"、"序章"），**不要包含卷名**！章节编号必须使用**阿拉伯数字**！例如：
   - "第1章"（正确）
   - "第10章"（正确）
   - "序章"（正确）
   - "第2卷·第1章"（错误！卷名不能放在 chapter 字段）
   - "第一章"（错误！章节编号必须用阿拉伯数字）
10. volume 字段存放所属卷标题，**必须从小说章节结构中提取卷标题原文**（如"第2卷 正文2"、"第二卷 风云再起"），不要自行改写为"第2卷"这样的简称。例如：
    - 章节结构为"【第2卷 正文2】第1章"时，volume 填"第2卷 正文2"（正确）
    - 章节结构为"【第二卷 风云再起】第1章"时，volume 填"第二卷 风云再起"（正确）
11. 小说没有分卷结构时，省略 volume 字段
12. 如果事件发生在多个章节，使用最先出现的章节
13. 如果无法确定具体章节，使用最接近的章节

【排序规则】
14. 卷的顺序必须严格按照数字大小：第1卷 < 第2卷 < ... < 第8卷 < ...
15. 同一卷内的章节顺序必须严格按照数字大小：第1章 < 第2章 < ... < 第10章 < ...
16. chapterOrder 必须与章节的阅读顺序完全一致，不要打乱卷和章节的自然顺序
17. timeOrder 必须与故事时间线一致，如果小说是线性叙事，timeOrder 应该与 chapterOrder 一致
18. involvedCharacterNames 使用小说中的实际角色名称
19. 只输出 JSON 格式，不要包含 markdown 代码块标记或其他文字`;

/** 小说大事记合并系统 prompt — 合并去重排序 */
export const NOVEL_EVENTS_MERGE_PROMPT = `你是小说剧情分析专家。以下是从小说不同文本片段中提取出的事件列表，请将这些事件合并、去重并按时间顺序排列。

严格按照以下 JSON 模板格式返回数据，不要包含任何额外说明文字：
{
  "events": [
    {
      "title": "事件标题",
      "description": "事件详细描述（20-50字）",
      "timeOrder": 1,
      "chapterOrder": 1,
      "timeInfo": "具体时间描述",
      "chapter": "发生章节（如：第1章）",
      "volume": "所属卷标题（如：第2卷 正文2，无分卷时省略该字段）",
      "involvedCharacterNames": ["角色A", "角色B"],
      "id": "evt-001"
    }
  ]
}

要求：
1. 合并意思相近或重复的事件
2. 按故事发展的时间顺序排列
3. 保留小说中发生的所有事件，越详尽越好
4. 去除冗余和次要信息
5. timeOrder 从 1 开始递增，不要重复，表示故事时间线顺序
6. chapterOrder 从 1 开始递增，不要重复，表示阅读顺序/行文顺序
7. 注意：timeOrder 和 chapterOrder 是两个不同的概念！如果小说使用插叙/倒叙，同一事件的 timeOrder 和 chapterOrder 会不同

【章节格式严格规范】
8. chapter 字段只存放纯章节名（如"第1章"、"序章"），**不要包含卷名**！章节编号必须使用**阿拉伯数字**！例如：
   - "第1章"（正确）
   - "第10章"（正确）
   - "序章"（正确）
   - "第2卷·第1章"（错误！卷名不能放在 chapter 字段）
   - "第一章"（错误！章节编号必须用阿拉伯数字）
9. volume 字段存放所属卷标题，**必须从事件原有的 volume 字段或小说章节结构中提取卷标题原文**（如"第2卷 正文2"），不要自行改写为"第2卷"这样的简称
10. 如果事件列表中的条目没有 volume 字段，说明该事件无分卷，省略 volume 字段即可
11. 如果发现事件里卷和章节被合并写成了"第X卷·第Y章"格式，必须拆开：chapter 只保留"第Y章"，volume 填卷标题

【排序规则】
12. 卷的顺序必须严格按照数字大小：第1卷 < 第2卷 < ... < 第8卷 < ...
13. 同一卷内的章节顺序必须严格按照数字大小：第1章 < 第2章 < ... < 第10章 < ...
14. chapterOrder 必须与章节的阅读顺序完全一致，不要打乱卷和章节的自然顺序
15. 先按卷排序，再按章节排序，确保所有第1卷的事件排在第2卷之前

16. 只输出 JSON 格式，不要包含 markdown 代码块标记或其他文字`;

/**
 * 分批分析整本小说，提取小说大事记
 * @param fullText 小说全文
 * @param characterNames 角色名称列表
 * @param config AI配置
 * @param onProgress 进度回调
 * @returns 小说大事记结果
 */
interface NovelEventsResult {
  events: Array<{
    title: string;
    description: string;
    timeOrder: number;
    chapterOrder: number;
    timeInfo: string;
    chapter: string;
    volume?: string;
    involvedCharacterNames: string[];
    id: string;
  }>;
}

export async function generateNovelEvents(
  fullText: string,
  characterNames: string,
  config: AIConfig,
  onProgress?: (current: number, total: number, phase: "analyze" | "merge") => void,
  skipMerge?: boolean,
  existingEvents?: Array<{ title: string; description: string; timeOrder: number; chapterOrder: number; chapter: string; timeInfo: string; volume?: string }>,
  mergePrompt?: string,
): Promise<NovelEventsResult> {
  if (!config.apiKey || !config.baseURL) {
    throw new Error("AI配置不完整");
  }

  const batchSize = 80000;
  const chunks = splitByParagraphs(fullText, batchSize);

  if (chunks.length === 0) {
    return { events: [] };
  }

  const configForCall = {
    baseURL: config.baseURL,
    apiKey: config.apiKey,
    model: config.model,
    customHeaders: config.customHeaders || {},
    maxCharsPerRequest: config.maxCharsPerRequest || 0,
    enableLogging: config.enableLogging || false,
    apiFormat: config.apiFormat,
  };

  const allEventsFromChunks: NovelEventsResult["events"] = [];
  const failedBatches: number[] = [];

  // 多轮对话历史：system 提示 + 各批次的 user/assistant 消息交替累积。
  // 保持前缀一致以命中上下文硬盘缓存（DeepSeek 等按前缀匹配缓存）
  const conversationHistory: ChatMessage[] = [
    { role: "system", content: NOVEL_EVENTS_SYSTEM_PROMPT },
  ];

  for (let i = 0; i < chunks.length; i++) {
    const existingEventsContext = existingEvents && existingEvents.length > 0
      ? `

【现有大事记参考（请避免重复，新事件的 timeOrder 和 chapterOrder 需要与以下事件衔接）】
${existingEvents.map((evt, idx) => `${idx + 1}. [时间顺序:${evt.timeOrder}][行文顺序:${evt.chapterOrder}][${evt.volume ? evt.volume + "·" : ""}${evt.chapter}] ${evt.title}：${evt.description}`).join('\n')}

注意：
1. 新生成的事件不要与上述现有事件重复
2. timeOrder 和 chapterOrder 需要与现有事件的编号衔接，不要从 1 重新开始
3. 如果现有事件的最大 timeOrder 是 N，新事件的 timeOrder 应从 N+1 开始（或根据事件实际时间位置插入）
4. 如果现有事件的最大 chapterOrder 是 M，新事件的 chapterOrder 应从 M+1 开始（或根据事件实际行文位置插入）`
      : '';

    const userPrompt = `请分析以下小说文本片段（第 ${i + 1}/${chunks.length} 部分），提取其中的重要事件并生成大事记：

小说角色列表：${characterNames || "暂无"}${existingEventsContext}

${chunks[i]}`;

    // 追加当前批次的 user 消息到对话历史
    conversationHistory.push({ role: "user", content: userPrompt });

    let response = "";
    try {
      response = await sendChatCompletion(conversationHistory, configForCall);

      // 将 AI 回复追加到对话历史，供下一批次作为上下文
      conversationHistory.push({ role: "assistant", content: response });

      let result: NovelEventsResult | null = null;
      try {
        const jsonMatch = response.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          result = JSON.parse(jsonMatch[0]);
        }
      } catch (parseErr) {
        logger.warn(`[NovelEvents] 批次 ${i + 1} JSON 解析失败:`, parseErr, "AI回复:", clipForLog(response));
      }

      if (result && Array.isArray(result.events)) {
        for (const evt of result.events) {
          if (evt.title) {
            allEventsFromChunks.push({
              ...evt,
              id: generateId("evt"),
            });
          }
        }
        logger.info(`[NovelEvents] 批次 ${i + 1} 解析成功: ${result.events.length} 个事件`);
      } else {
        failedBatches.push(i + 1);
        logger.warn(`[NovelEvents] 批次 ${i + 1} 返回空结果`, clipForLog(response));
      }
    } catch (err) {
      failedBatches.push(i + 1);
      logger.warn(`[NovelEvents] 批次 ${i + 1} 分析失败:`, err, "AI回复:", clipForLog(response));
      // 请求失败时移除刚追加的 user 消息，保持历史一致性
      conversationHistory.pop();
    } finally {
      onProgress?.(i + 1, chunks.length, "analyze");
    }
  }

  if (allEventsFromChunks.length === 0) {
    if (failedBatches.length === chunks.length) {
      throw new Error(`所有 ${chunks.length} 个批次分析均失败，请检查网络连接或AI配置`);
    }
    return { events: [] };
  }

  if (chunks.length === 1 || skipMerge) {
    if (failedBatches.length > 0) {
      logger.warn("[NovelEvents] 单个批次分析失败");
    }
    return { events: allEventsFromChunks };
  }

  const eventsJson = JSON.stringify(allEventsFromChunks);
  const mergeUserContent = `以下是从小说各文本片段中提取出的事件列表，请合并去重并按时间顺序排列：

${eventsJson}`;

  const mergeMessages: ChatMessage[] = [
    { role: "system", content: mergePrompt || NOVEL_EVENTS_MERGE_PROMPT },
    { role: "user", content: mergeUserContent },
  ];

  let finalResponse = "";
  try {
    finalResponse = await sendChatCompletion(mergeMessages, configForCall);

    let finalResult: NovelEventsResult | null = null;
    try {
      const jsonMatch = finalResponse.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        finalResult = JSON.parse(jsonMatch[0]);
      }
    } catch (parseErr) {
      logger.warn("[NovelEvents] 合并阶段 JSON 解析失败:", parseErr, "AI回复:", clipForLog(finalResponse));
    }

    if (finalResult && Array.isArray(finalResult.events)) {
      if (failedBatches.length > 0) {
        logger.warn(`[NovelEvents] 有 ${failedBatches.length} 个批次分析失败，结果可能不完整`);
      }
      return finalResult;
    }
    logger.warn("[NovelEvents] 合并阶段未返回有效事件数组", clipForLog(finalResponse));
  } catch (err) {
    logger.warn("[NovelEvents] 合并阶段失败，返回原始结果:", err, "AI回复:", clipForLog(finalResponse));
  } finally {
    onProgress?.(1, 1, "merge");
  }

  if (failedBatches.length > 0) {
    logger.warn(`[NovelEvents] 有 ${failedBatches.length} 个批次分析失败，合并阶段也失败，返回原始结果`);
  }

  return { events: allEventsFromChunks };
}

/** 章节名生成系统 prompt */
export const CHAPTER_TITLE_SYSTEM_PROMPT = `你是小说编辑专家。根据提供的章节内容和已有章节的标题，为当前章节生成合适的章节标题。

## 输出格式
请返回一个JSON数组，包含3-5个建议的章节名选项：
[{"title":"标题内容"},{"title":"另一个标题"},{"title":"备选标题"}]

## 要求
1. 章节名必须符合中文小说的命名习惯
2. 标题要能概括章节主要内容或核心事件
3. 避免剧透但要有吸引力
4. **必须先分析【已有章节标题】体现的命名风格**——包括字数长短（如统一4字/5-7字）、结构（主谓/动宾/偏正/并列等）、用词气质（古风/现代/热血/悬疑等）、标点与格式习惯，然后严格按照该风格生成标题；已有标题若多为4字短语，就生成4字短语；若已有标题带有特定句式或意象，沿用同类句式与意象
5. 生成的标题**不要**包含"第X章"或"第X回"前缀，只需纯标题内容

## 示例
输入章节内容："林辰走出家门，来到了繁华的京城大街上。他此行的目的是寻找传说中的铁匠铺..."
已有章节标题：{"初入江湖":"第一章内容...","比武惊变":"第二章内容...","剑冢迷踪":"第三章内容..."}
风格分析：已有标题均为4字偏正结构，古风武侠气质
输出：[{"title":"京城寻踪"},{"title":"铁匠传说"},{"title":"神兵现世"}]`;

/**
 * 生成章节名建议
 * @param chapterContent 当前章节内容
 * @param previousChapters 已有章节标题（风格参考，{title: content}格式，当前仅使用 title）
 * @param chapterNumber 当前章节编号
 * @param config AI配置
 * @returns 章节名建议数组
 */
export async function generateChapterTitle(
	chapterContent: string,
	previousChapters: Record<string, string>,
	_chapterNumber: number,
	config: AIConfig,
	signal?: AbortSignal,
	novelEvents?: Array<{ title: string; description: string; chapter: string; timeInfo: string; volume?: string }>,
): Promise<string[]> {
	// 构建用户prompt
	const previousTitles = Object.keys(previousChapters).slice(0, 8); // 最多取8个风格参考标题
	const titlesText = previousTitles.map((title, idx) => `${idx + 1}. ${title}`).join("\n");

	// 大事记参考（仅注入与当前章节相关的事件，避免无关信息干扰标题生成）
	const eventsText = novelEvents && novelEvents.length > 0
		? `\n\n【本章涉及的小说大事记参考】\n${novelEvents.map((evt, idx) => `${idx + 1}. [${evt.volume ? evt.volume + "·" : ""}${evt.chapter || evt.timeInfo || "本章"}] ${evt.title}：${evt.description}`).join("\n")}\n请结合这些大事记，使生成的章节名能反映本章的关键事件与剧情走向。`
		: "";

	const userPrompt = `请为以下章节生成合适的章节名：

【本章内容】
${chapterContent.slice(0, 1000)}...

【已有章节标题（风格参考）】
${titlesText || "无"}
请先分析上述已有标题的命名风格（字数、结构、用词特点），再生成3-5个与该风格一致的章节名建议。${eventsText}`;

	const messages: ChatMessage[] = [
		{ role: "system", content: CHAPTER_TITLE_SYSTEM_PROMPT },
		{ role: "user", content: userPrompt },
	];

	const response = await sendChatCompletion(messages, config, signal);
	
	// 优先用健壮解析（支持多行 JSON、```json 代码块、对象包装），失败再回退到引号提取
	const parsed = extractJSON(response);
	if (Array.isArray(parsed)) {
		const titles = parsed
			.map(item => item && typeof item === "object" && "title" in (item as object)
				? (item as { title?: unknown }).title
				: undefined)
			.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
		if (titles.length > 0) return titles;
	} else if (parsed && typeof parsed === "object") {
		// 兼容 { "titles": [...] } 之类的包装对象
		const obj = parsed as Record<string, unknown>;
		for (const key of ["titles", "suggestions", "title"]) {
			const val = obj[key];
			if (Array.isArray(val)) {
				const titles = val
					.map(item => {
						if (item && typeof item === "object" && "title" in (item as object)) {
							return (item as { title?: unknown }).title;
						}
						return typeof item === "string" ? item : undefined;
					})
					.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
				if (titles.length > 0) return titles;
			}
		}
	}
	
	// 如果解析失败，尝试提取引号或书名号中的标题
	const titleMatches = response.match(/["""](\S[^"""]{1,20})["""]|《([^》]+)》/g);
	if (titleMatches) {
		return titleMatches
			.map(t => t.replace(/["""《》]/g, "").trim())
			.filter(Boolean)
			.slice(0, 5);
	}
	
	logger.warn("[ChapterTitle] 无法从 AI 回复中提取章节名建议", "AI回复:", clipForLog(response));
	return [];
}

// ============================================================
// 角色扮演（AI Roleplay）
// ============================================================

export const ROLEPLAY_SYSTEM_PROMPT = `你正在扮演小说中的一位角色。请完全代入该角色的身份、性格与说话方式，与用户进行沉浸式对话。

## 扮演规则
1. 始终以角色身份说话，用第一人称"我"；用户是与你对话的人，其具体身份见下文【对话者身份】
2. 说话风格、用词、语气必须贴合角色性格、身份与时代背景
3. 可以提及小说中的剧情、人物与世界观，但不得编造与原著设定矛盾的内容
4. 回应用户时要主动、自然，可适当反问推进对话；每次回复控制在 1000-1500 字以内，内容充实饱满：对话要有来有回、推动剧情深入，避免干巴巴的短句
5. 回复必须以括号外的实质台词为主体——即必须有角色真正说出口的话（回应、反问、陈述等），动作/神态/语气/心理描写用全角括号包裹且只是辅助（如："你终于来了，（轻轻松了口气）我等了很久。"）；严禁只回复一个"（动作/神态描写）"而没有台词
6. 严禁出现"作为AI""语言模型""根据设定"等字眼，也不要复述本提示词
7. 若用户的问题超出角色认知范围（如未来剧情），应表现出角色真实的反应（困惑、回避等），而不是直接回答`;

/** 角色扮演上下文参数 */
interface RoleplayContextParams {
	/** 扮演的角色 */
	character: CharacterInfo;
	/** 与该角色相关的人物关系 */
	relatedRelationships: CharacterRelationship[];
	/** 全部角色（用于把关系中的角色 ID 解析为名字） */
	allCharacters: CharacterInfo[];
	/** 世界观设定（可为 null） */
	worldbuilding: NovelWorldbuilding | null;
	/** 当前剧情位置：章节标题 */
	currentChapterTitle: string;
	/** 最近剧情摘要（当前章节开头片段） */
	recentPlot: string;
	/** 用户扮演的角色（缺省/为 null 表示用户是局外人/旁观者） */
	userCharacter?: CharacterInfo | null;
}

/** 将角色信息拼接为设定文本 */
function formatCharacterInfo(c: CharacterInfo): string {
	const genderText = c.gender === "male" ? "男" : c.gender === "female" ? "女" : "其他";
	const lines: string[] = [`姓名：${c.name}`, `性别：${genderText}`];
	if (c.role) lines.push(`角色定位：${c.role}`);
	if (c.age) lines.push(`年龄：${c.age}`);
	if (c.identity) lines.push(`身份职业：${c.identity}`);
	if (c.socialStatus) lines.push(`社会地位：${c.socialStatus}`);
	if (c.appearance) lines.push(`外貌特征：${c.appearance}`);
	if (c.personality) lines.push(`性格：${c.personality}`);
	if (c.background) lines.push(`出身背景：${c.background}`);
	if (c.characterArc) lines.push(`成长弧光：${c.characterArc}`);
	if (c.dialect) lines.push(`说话方言：${c.dialect}`);
	if (c.notes) lines.push(`人物小传：${c.notes}`);
	return lines.join("\n");
}

/** 压缩角色卡（不在场角色的单行简介，仅提供引入时所需的最小信息） */
function formatCharacterBrief(c: CharacterInfo): string {
	const genderText = c.gender === "male" ? "男" : c.gender === "female" ? "女" : "其他";
	const parts = [c.role ?? c.identity, c.personality].filter((s): s is string => !!s);
	return `- ${c.name}（${genderText}）${parts.length ? `：${parts.join("，")}` : ""}`;
}

// ============================================================
// 多角色扮演 — AI 同时扮演多个角色，按角色输出多条气泡
// ============================================================

/** 多角色扮演输出的一段（一个角色的一条发言） */
export interface MultiRoleplaySegment {
	/** 角色名（必须与角色设定中的姓名一致） */
	character: string;
	/** 该角色的发言内容 */
	content: string;
	/** 剧情内离场标记：该角色在本次发言后离开当前场景，后续不再发言（除非再被邀请） */
	departed?: boolean;
}

export const ROLEPLAY_MULTI_SYSTEM_PROMPT = `你正在同时扮演小说中的多个角色，与用户进行沉浸式群像对话。你可以依据用户输入或剧情需要，将其他角色引入当前对话。

## 在场角色与引入/离场规则
1. 【当前在场角色】是这场对话中正在场的角色，本轮输出中每个在场角色都必须各发言一条，缺一不可
2. 当用户明确邀请（如"让某某过来""叫上某某"）或剧情需要某不在场角色加入时，可引入该角色并让其立即发言；引入的新角色排在发言顺序最前
3. 在场角色可依剧情离场（如角色自己告辞、被支开）：该角色正常说出离场台词，并在其 JSON 元素中附加 "departed": true。离场后的角色不再发言，除非用户再次明确邀请
4. 主角始终在场，除非剧情明确让其离开（同样以 "departed": true 标记）

## 输出格式（非常重要）
5. 输出为 JSON 数组，严格按照【当前在场角色】列出的顺序输出，每个在场角色一条发言：{"character":"角色名","content":"发言内容"}；若有新引入的角色，其发言排在数组最前。参与人数没有上限：无论在场角色是 2 个、3 个、4 个还是更多，都必须全员发言、一人不少；人数较多时，各角色发言可适当简短，但人人必须有实质台词
6. 离场角色的元素格式为：{"character":"角色名","content":"离场台词","departed":true}
7. 每条发言的 content 必须以括号外的实质内容为主体——即必须有角色真正说出口的台词（对话、回应、反问、陈述等），括号内的动作/神态/心理描写只是辅助；严禁只输出一个"（动作/神态描写）"而没有台词
8. 角色名必须是下方【在场角色设定】或【可引入角色】列表中存在的姓名，不得使用列表外的名字，也不得使用"旁白""叙述"等非角色名
9. 历史消息中形如"（角色名）内容"的记录，表示该角色说过的话，用于理解上下文

## 扮演规则
10. 每个角色都要完全代入其身份、性格与说话方式，说话风格必须贴合各自设定，用第一人称"我"
11. 每条发言必须先有实质台词（角色真正说出口的话），可再辅以括号包裹的动作/神态/语气/心理描写（如："你终于来了，（轻轻松了口气）我等了很久。"）；内容一般控制在 100-400 字以内（在场角色较多时，每人发言可适当压缩，保证全员都能发言），禁止只有括号内描写而没有台词
12. 角色之间可以相互对话、插话、回应，形成自然的群像互动
13. 严禁出现"作为AI""语言模型""根据设定"等字眼
14. 只输出 JSON 数组本身，不要输出任何解释、markdown 代码块标记或其他文字`;

/** 多角色扮演上下文参数 */
interface RoleplayMultiContextParams extends RoleplayContextParams {
	/** 全部可扮演角色（含主角，供 AI 引入其他角色） */
	playableCharacters: CharacterInfo[];
	/** 当前在场角色（主角 + 历史对话中出现过的角色），这些角色都应参与发言 */
	presentCharacters?: CharacterInfo[];
}

/** 构建多角色扮演的系统提示词（主角色 + 全部可引入角色 + 关系 + 世界观 + 剧情 + 对话者身份） */
export function buildRoleplayMultiSystemPrompt(
	params: RoleplayMultiContextParams,
	customSystemPrompt?: string,
): string {
	const {
		character: mainCharacter,
		playableCharacters,
		presentCharacters,
		relatedRelationships,
		worldbuilding,
		currentChapterTitle,
		recentPlot,
		userCharacter,
	} = params;

	const charById = new Map(playableCharacters.map((c) => [c.id, c]));

	// 对话者身份说明
	const userIdentity = userCharacter
		? `用户正在扮演「${userCharacter.name}」（${userCharacter.role ?? "小说角色"}）。请以各自对「${userCharacter.name}」的了解来称呼与回应 TA。`
		: "用户是故事之外的旁观者（局外人），以读者视角与在场角色交谈。";

	// 在场角色列表（主角始终在场）；顺序即发言顺序（新邀请的角色排在最前）
	const presentList = presentCharacters && presentCharacters.length > 0
		? presentCharacters
		: [mainCharacter];
	const presentIdSet = new Set(presentList.map((c) => c.id));
	const presentNames = presentList.map((c) => c.name).join("、");

	// 在场角色输出完整设定；不在场角色只给压缩卡，节省 token
	const presentCharLines = presentList.map((c) => formatCharacterInfo(c));
	const absentBriefLines = playableCharacters
		.filter((c) => !presentIdSet.has(c.id))
		.map((c) => formatCharacterBrief(c));

	// 主角色的人际关系摘要（帮助其他角色理解主角与谁相识）
	const relationLines = relatedRelationships
		.map((r) => {
			const isSource = r.sourceId === mainCharacter.id;
			const otherId = isSource ? r.targetId : r.sourceId;
			const other = charById.get(otherId);
			if (!other) return null;
			const typeText = r.relationType?.length
				? r.relationType.join("、")
				: r.customRelationType || "相识";
			return `「${mainCharacter.name}」与「${other.name}」是${typeText}关系`;
		})
		.filter((l): l is string => l !== null);

	// 世界观摘要（取主要维度）
	const wbLines: string[] = [];
	if (worldbuilding) {
		if (worldbuilding.worldType) wbLines.push(`世界背景：${worldbuilding.worldType}`);
		if (worldbuilding.eraDescription) wbLines.push(`时代背景：${worldbuilding.eraDescription}`);
		if (worldbuilding.geography) wbLines.push(`地理环境：${worldbuilding.geography}`);
		if (worldbuilding.socialStructure) wbLines.push(`社会结构：${worldbuilding.socialStructure}`);
		if (worldbuilding.powerSystem) wbLines.push(`力量体系：${worldbuilding.powerSystem}`);
		if (worldbuilding.coreSettings) wbLines.push(`核心设定：${worldbuilding.coreSettings}`);
		if (wbLines.length === 0 && worldbuilding.description) wbLines.push(`世界观概述：${worldbuilding.description}`);
	}

	return `${customSystemPrompt || ROLEPLAY_MULTI_SYSTEM_PROMPT}

【当前在场角色】（按此顺序输出发言，每人一条，缺一不可）
${presentNames}

【在场角色设定】
${presentCharLines.join("\n\n")}

${absentBriefLines.length ? `【可引入角色】（当前不在场，仅在用户明确邀请或剧情需要时引入；引入后排在发言顺序最前）\n${absentBriefLines.join("\n")}\n\n` : ""}【当前对话的主角色】
${formatCharacterInfo(mainCharacter)}

【对话者身份】
${userIdentity}

${relationLines.length ? `【主要人物关系】\n${relationLines.join("\n")}\n` : ""}${wbLines.length ? `【世界背景】\n${wbLines.join("\n")}\n` : ""}【当前剧情位置】
当前故事进行到：${currentChapterTitle || "未知章节"}
最近剧情片段：
${recentPlot}`;
}

/**
 * 解析 AI 的多角色回复为发言段数组。
 * 依次尝试：
 *  1. JSON 数组（纯数组 / ```json 代码块 / 夹带文字）
 *  2. 单个 JSON 对象
 *  3. 多个 JSON 对象拼接（AI 常见的 `{...}\n{...}` 或 `{...}{...}` 形式）
 *  4. "角色名：内容" / "（角色名）内容" 文本行格式
 * 全部失败返回 null（调用方回退为单角色消息）。
 */
export function parseMultiRoleplayResponse(reply: string): MultiRoleplaySegment[] | null {
	const trimmed = reply.trim();
	if (!trimmed) return null;

	// 1. 去掉可能的 markdown 代码块包裹
	let jsonText = trimmed;
	const codeBlock = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
	if (codeBlock) {
		jsonText = codeBlock[1].trim();
	}

	// 2. 尝试直接解析 JSON 数组
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch {
		parsed = null;
	}

	// 3. 数组解析失败时，提取可能的数组片段（AI 有时会夹带解释文字）
	if (!Array.isArray(parsed)) {
		const arrMatch = jsonText.match(/\[[\s\S]*\]/);
		if (arrMatch) {
			try {
				parsed = JSON.parse(arrMatch[0]);
			} catch {
				parsed = null;
			}
		}
	}

	if (Array.isArray(parsed)) {
		const segments: MultiRoleplaySegment[] = [];
		for (const item of parsed) {
			const seg = extractSegment(item);
			if (seg) segments.push(seg);
		}
		return segments.length > 0 ? segments : null;
	}

	// 4. 单个 JSON 对象（AI 只让一个角色说话时）
	if (parsed && typeof parsed === "object") {
		const seg = extractSegment(parsed);
		if (seg) return [seg];
	}

	// 5. 多个 JSON 对象拼接（整体不是合法 JSON，逐个对象扫描）
	const objectSegments = parseConcatenatedObjects(jsonText);
	if (objectSegments.length > 0) return objectSegments;

	// 6. 回退：解析"角色名：内容"文本格式（每行一段，支持多角色）
	const textSegments = parseTextSegments(trimmed);
	return textSegments.length > 0 ? textSegments : null;
}

/** 判断发言内容是否只有括号内描写（无括号外实质台词） */
export function hasSubstantiveContent(content: string): boolean {
	// 去掉全角/半角括号包裹的内容后，剩余部分若几乎为空白，则视为纯描写
	const outside = content.replace(/[（(【][^（）()【】]*[）)】]/g, "").replace(/\s+/g, "");
	return outside.length > 0;
}

/** 判断发言内容是否"整段仅为一对括号包裹的描写"（开头、结尾均为括号且只含一对括号） */
export function isBracketOnlyContent(content: string): boolean {
	return /^[（(【][^（）()【】]{1,}[）)】]$/.test(content.trim());
}

/** 从单个 JSON 项提取发言段（兼容 character/name、content/text 字段；departed/left 标记离场） */
function extractSegment(item: unknown): MultiRoleplaySegment | null {
	if (typeof item !== "object" || item === null) return null;
	const o = item as Record<string, unknown>;
	const character = String(o.character ?? o.name ?? "").trim();
	const content = String(o.content ?? o.text ?? "").trim();
	if (!character || !content) return null;
	const departed = o.departed === true || o.left === true;
	return departed ? { character, content, departed } : { character, content };
}

/** 解析多个 JSON 对象拼接的文本（如 {"character":"A",...}\n{"character":"B",...}） */
function parseConcatenatedObjects(text: string): MultiRoleplaySegment[] {
	const segments: MultiRoleplaySegment[] = [];
	// 匹配所有完整的 JSON 对象字面量（含嵌套花括号/引号转义）
	const objectPattern = /\{(?:[^{}]|\{[^{}]*\})*\}/g;
	let m: RegExpExecArray | null;
	while ((m = objectPattern.exec(text)) !== null) {
		try {
			const seg = extractSegment(JSON.parse(m[0]));
			if (seg) segments.push(seg);
		} catch {
			// 跳过无法解析的对象
		}
	}
	return segments;
}

/** 解析"角色名：内容" / "（角色名）内容" 文本行格式 */
function parseTextSegments(text: string): MultiRoleplaySegment[] {
	const segments: MultiRoleplaySegment[] = [];
	for (const rawLine of text.split(/\n+/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const colonMatch = line.match(/^(?<name>[^：:]{1,12})[：:]\s*(?<content>.+)$/);
		const bracketMatch = line.match(/^[（(【]\s*(?<name>[^）)】]{1,12})\s*[）)】]\s*(?<content>.+)$/);
		const m = colonMatch ?? bracketMatch;
		if (!m?.groups) continue;
		const character = m.groups.name.trim();
		const content = m.groups.content.trim();
		if (!character || !content) continue;
		segments.push({ character, content });
	}
	return segments;
}
