// ============================================================
// AI 调用封装 — 支持 OpenAI 兼容接口 & Anthropic 接口
// ============================================================
import { invoke } from "@tauri-apps/api/core";
import type { AIConfig, AIProvider, ApiFormat, LocalModelConfig, NovelWorldbuilding, CharacterInfo, CharacterRelationship } from "../types";
import { logger, clipForLog } from "./logger";
import { generateId } from "./id";
import { useAppMetaStore } from "../stores/appMetaStore";
import { ensureBuiltinModelReadyForTask } from "./modelLoadGate";
import { normalizeLocalEndpoint } from "./localEndpoint";
import {
	CORRECTION_CHUNK_MAX_CHARS,
	CORRECTION_MODEL_CAPABILITY_ERROR,
	CORRECTION_PROMPT_PREFIX,
	isCorrectionNativeMessages,
	resolveModelProfile,
} from "./modelProfile";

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
function buildAnthropicBody(
	messages: ChatMessage[],
	model: string,
	maxTokens: number,
	temperature = 0.1,
): Record<string, unknown> {
	const systemMessages = messages.filter(m => m.role === "system");
	const chatMessages = messages.filter(m => m.role !== "system");

	const body: Record<string, unknown> = {
		model,
		messages: chatMessages,
		max_tokens: maxTokens,
		temperature,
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
	temperature = 0.1,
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
		body = buildAnthropicBody(messages, config.model, minMaxTokens, temperature);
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
			temperature,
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

import { extractArrayObjects, extractJSON, repairTruncatedJson } from "./aiPrompts";
export * from "./aiPrompts";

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
 * 判断当前内置模型是否属于中文纠错专用微调模型。
 * 兼容旧调用；新代码统一通过 `resolveModelProfile` 获取模型能力档案。
 */
export function isBuiltinCorrectionModel(localConfig: LocalModelConfig): boolean {
	if (localConfig.modelSource !== "local-builtin") return false;
	return resolveModelProfile(localConfig).type === "correction";
}

/**
 * 发送 Chat Completion（按模型来源自动路由：云端 API / 本地外部服务 / 内置模型）
 */
export async function sendChatCompletionAuto(
	messages: ChatMessage[],
	config: AIConfig,
	localConfig: LocalModelConfig,
	signal?: AbortSignal,
	temperature = 0.1,
): Promise<string> {
	if (!isLocalModel(localConfig)) {
		return sendChatCompletion(messages, config, signal, temperature);
	}

	if (localConfig.modelSource === "local-builtin") {
		return callBuiltinChat(messages, localConfig, signal);
	}

	// local-external：以本地服务端点和模型覆盖云端配置；API Key 可选（LM Studio 启用鉴权时必填）
	// 规范化端点为 origin 级基地址（剥离误粘贴的 /api/v1/chat 等路径），再拼 /v1
	const extBaseURL = `${normalizeLocalEndpoint(localConfig.externalEndpoint)}/v1`;
	const extConfig: AIConfig = {
		...config,
		baseURL: extBaseURL,
		model: localConfig.externalModel,
		apiKey: localConfig.externalApiKey,
	};
	const profile = resolveModelProfile(localConfig);
	if (profile.type === "correction") {
		const correctionText = getCorrectionRequestText(messages);
		if (correctionText === null) {
			throw new Error(CORRECTION_MODEL_CAPABILITY_ERROR);
		}
		return runCorrectionChunks(
			correctionText,
			profile.maxCharsPerRequest,
			async (chunk) => {
				const reply = await sendChatCompletion(
					[{ role: "user", content: `${CORRECTION_PROMPT_PREFIX}${chunk}` }],
					extConfig,
					signal,
					temperature,
				);
				return reply.trim();
			},
			signal,
		);
	}
	return sendChatCompletion(messages, extConfig, signal, temperature);
}

/** 提取纠错原生请求中的原文；非纠错请求返回 null */
function getCorrectionRequestText(messages: ReadonlyArray<{ role: string; content: string }>): string | null {
	if (!isCorrectionNativeMessages(messages)) return null;
	return messages[0].content.slice(CORRECTION_PROMPT_PREFIX.length);
}

/** 纠错请求分段执行：单块空输出重试一次，仍为空则保留原文，避免整段被判解析失败 */
async function runCorrectionChunks(
	text: string,
	maxChars: number | undefined,
	runChunk: (chunk: string) => Promise<string>,
	signal?: AbortSignal,
): Promise<string> {
	const chunks = splitCorrectionChunks(text, maxChars ?? CORRECTION_CHUNK_MAX_CHARS);
	const parts: string[] = [];
	for (const chunk of chunks) {
		if (signal?.aborted) {
			throw new DOMException("请求已取消", "AbortError");
		}
		let part = await runChunk(chunk);
		if (!part) {
			if (signal?.aborted) {
				throw new DOMException("请求已取消", "AbortError");
			}
			part = await runChunk(chunk);
			if (!part) {
				logger.warn("[AI] 内置纠错模型对片段返回空内容，保留原文:", chunk.slice(0, 80));
				part = chunk;
			}
		}
		parts.push(part);
	}
	return parts.join("");
}

/**
 * 将过长段落按句末标点切成不超过 maxChars 的片段（1.5B 纠错模型在 300 字以上容易截断/复读）
 * 仅用于纠错专用模型；正常长度的段落会原样返回单片段
 */
export function splitCorrectionChunks(text: string, maxChars = CORRECTION_CHUNK_MAX_CHARS): string[] {
	const chars = Array.from(text);
	if (chars.length <= maxChars) return [text];

	const sentences: string[] = [];
	let current = "";
	for (let i = 0; i < chars.length; i++) {
		current += chars[i];
		if ("。！？!?；;…\n".includes(chars[i])) {
			// 把连续的句末标点（如 ？！”、……）并入同一句
			while (i + 1 < chars.length && "。！？!?；;…”’」』".includes(chars[i + 1])) {
				i++;
				current += chars[i];
			}
			sentences.push(current);
			current = "";
		}
	}
	if (current) sentences.push(current);

	const chunks: string[] = [];
	let buffer = "";
	const flush = () => {
		if (buffer) {
			chunks.push(buffer);
			buffer = "";
		}
	};
	for (const sentence of sentences) {
		const sentenceLen = Array.from(sentence).length;
		if (sentenceLen > maxChars) {
			flush();
			const sentenceChars = Array.from(sentence);
			for (let i = 0; i < sentenceChars.length; i += maxChars) {
				chunks.push(sentenceChars.slice(i, i + maxChars).join(""));
			}
		} else if (Array.from(buffer).length + sentenceLen > maxChars) {
			flush();
			buffer = sentence;
		} else {
			buffer += sentence;
		}
	}
	flush();
	return chunks;
}

function cleanBuiltinOutput(output: string): string {
	return output
		.replace(/<\|im_start\|>/g, "")
		.replace(/<\|im_end\|>/g, "")
		.replace(/<think>[\s\S]*?<\/think>/g, "")
		.replace(/<\/?think>/g, "")
		.trim();
}

/**
 * 调用内置本地模型（Rust llama.cpp 引擎，通过 Tauri Command）
 * 仅在桌面应用环境可用；浏览器/测试环境调用会抛出明确错误
 *
 * 注意：内置校对请求的提示词已由上层（useAICheck）按模型类型构建并适配：
 * 纠错微调模型（chinese-text-correction 等）使用单轮「文本纠错：\n原文」，
 * 通用模型使用固定纠错指令或用户自定义 Prompt；这里只负责拼装 ChatML 并调用 Rust 引擎。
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

	const profile = resolveModelProfile(localConfig);
	const correctionText = getCorrectionRequestText(messages);
	// 纠错专用模型只承担逐段校对，其他功能直接给出明确提示，避免输出无意义内容
	if (profile.type === "correction" && correctionText === null) {
		throw new Error(CORRECTION_MODEL_CAPABILITY_ERROR);
	}

	// 检测是否为校对请求（仅用于日志区分；具体提示词由上层按模型类型构建）
	const systemMsg = messages.find((m) => m.role === "system");
	const userMsg = messages.find((m) => m.role === "user");
	const isProofread =
		correctionText !== null ||
		systemMsg?.content.includes("校对") ||
		systemMsg?.content.includes("文字编辑") ||
		systemMsg?.content.includes("纠错") ||
		userMsg?.content.includes("请检查以下文本：");

	const runBuiltinPrompt = async (msgs: ChatMessage[]): Promise<string> => {
		// 将消息拼装为 ChatML 格式（Qwen 系列模型原生模板）
		const prompt =
			msgs
				.map((m) => `<|im_start|>${m.role}\n${m.content}<|im_end|>`)
				.join("\n") + "\n<|im_start|>assistant\n";
		const output = await invoke<string>("llm_inference", { prompt });
		return cleanBuiltinOutput(output);
	};

	try {
		const cleaned =
			correctionText !== null && profile.type === "correction"
				? await runCorrectionChunks(
						correctionText,
						profile.maxCharsPerRequest,
						(chunk) =>
							runBuiltinPrompt([
								{ role: "user", content: `${CORRECTION_PROMPT_PREFIX}${chunk}` },
							]),
						signal,
					)
				: await runBuiltinPrompt(messages);
		if (isProofread) {
			logger.info(
				"[AI] 内置模型校对输出（纠正后句子）:",
				cleaned.slice(0, 300),
			);
		}
		return cleaned;
	} catch (err: unknown) {
		if (err instanceof DOMException && err.name === "AbortError") {
			throw err;
		}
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
	const profile = resolveModelProfile(localConfig);
	if (profile.type === "correction") {
		throw new Error(CORRECTION_MODEL_CAPABILITY_ERROR);
	}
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

/** 封面 AI 提示词生成：参考角色信息 */
export interface CoverPromptCharacterInfo {
	name: string;
	gender?: string;
	age?: string;
	identity?: string;
	socialStatus?: string;
	appearance?: string;
	notes?: string;
}

/** 封面 AI 提示词生成输入 */
export interface CoverImagePromptInput {
	novelName?: string;
	author?: string;
	tags?: string[];
	worldOverview?: string;
	stylePrompt?: string;
	character?: CoverPromptCharacterInfo;
	currentPrompt?: string;
}

const COVER_IMAGE_PROMPT_SYSTEM_PROMPT = `你是一位电影级书籍封面美术指导兼 AI 绘画提示词工程师。你的任务不是翻译文字，而是根据小说设定「重新构思」一张有视觉冲击力的 2:3 竖版封面，并输出可直接驱动 Stable Diffusion / SDXL / FLUX 的英文生图提示词。

## 创作流程（必须按此思考，但不要输出思考过程）
1. 从小说信息中提炼：核心冲突、最有画面感的决定性瞬间、故事发生的环境与时代氛围。
2. 设计一个明确的画面定格：主角是谁、在做什么、位于画面何处、周围有哪些关键道具与人物、前景/中景/背景如何安排。
3. 用镜头语言落地：景别（特写/中景/远景/俯拍/仰拍）、光线方向与质感（逆光、侧光、霓虹、火光、晨雾等）、时间与天气、色彩基调、材质细节、景深与焦段。
4. 再转化为精准的英文视觉短语。

## 硬性要求
- 严禁逐句翻译世界观概述、参考角色档案或用户给出的中文描述；不要复述抽象剧情、人物关系、心理活动、背景故事等画不出来的内容。
- 不要写完整英文句子或故事解说（禁止出现 "a story about..."、"the world where..."、"this novel describes..." 等），只输出逗号分隔的英文视觉短语与关键词。
- 用具体、可绘制的视觉名词、动作、服饰、道具、环境、光影、色彩、镜头与艺术风格词，让画面更精准；避免空洞堆砌（如大量 best quality、masterpiece）。
- 构图必须是 2:3 竖版书籍封面：画面上方预留干净区域排布中文书名，下方预留干净区域排布作者署名；主体不可遮挡文字，文字清晰可读、字形正确。
- 小说书名与作者信息属于画面排版文字，必须逐字保留中文原文（书名原文、作者名原文、©作者：署名格式），严禁翻译成英文、音译、缩写或改写；提示词中必须原样包含书名与作者原文，排版说明只能用英文描述位置与样式。
- 若提供了参考角色，以该角色作为封面人物原型，准确体现其性别、年龄、身份、外貌与服饰特征，保证与参考头像人物一致；若提供了画风基底，必须遵循该画风。
- 中文只用于必须原样保留的中文书名、作者署名与少量专有名词，其余全部使用精准英文视觉词汇。
- 严禁出现水印、Logo、签名、乱码、错字；不得改动画面的中文书名与作者署名原文。
- 只输出最终的一段英文提示词本身，不要输出解释、标题、引号、列表或 markdown 代码块。`;

/** 清洗 AI 返回的封面提示词：去掉代码块、前缀标签、包裹引号与多余换行 */
export function sanitizeCoverImagePrompt(raw: string): string {
	let text = raw.trim();
	text = text.replace(/^```[a-zA-Z]*\s*/, "").replace(/\s*```$/, "").trim();
	text = text.replace(
		/^(?:here(?:'s| is)[^:\n]*[:：]\s*|(?:正向提示词|生图提示词|提示词|positive prompt|prompt)\s*[:：]\s*)/i,
		"",
	);
	text = text.replace(/^["'“”]+|["'“”]+$/g, "").trim();
	text = text
		.replace(/\s*\n+\s*/g, ", ")
		.replace(/\s*,\s*,\s*/g, ", ")
		.replace(/\s{2,}/g, " ");
	return text.replace(/^[,，\s]+|[,，\s]+$/g, "").trim();
}

/**
 * 让 AI 基于小说信息、封面画风与选中参考角色生成更精准的封面生图提示词
 */
export async function generateCoverImagePrompt(
	input: CoverImagePromptInput,
	config: AIConfig,
	localConfig: LocalModelConfig,
	signal?: AbortSignal,
): Promise<string> {
	if (!isLocalModel(localConfig) && (!config.apiKey || !config.baseURL)) {
		throw new Error("AI配置不完整");
	}

	const genderMap: Record<string, string> = { male: "男", female: "女", other: "其他" };
	const character = input.character;
	const characterParts = character
		? [
				character.name?.trim() ? `姓名：${character.name.trim()}` : "",
				character.gender ? `性别：${genderMap[character.gender] ?? character.gender}` : "",
				character.age?.trim() ? `年龄：${character.age.trim()}` : "",
				character.identity?.trim() ? `身份：${character.identity.trim()}` : "",
				character.socialStatus?.trim() ? `社会地位：${character.socialStatus.trim()}` : "",
				character.appearance?.trim() ? `外貌：${character.appearance.trim()}` : "",
				character.notes?.trim() ? `角色档案：${character.notes.trim().slice(0, 500)}` : "",
			].filter(Boolean)
		: [];

	const userLines = [
		"【小说信息】",
		`书名：${input.novelName?.trim() || "未命名小说"}`,
		input.author?.trim() ? `作者：${input.author.trim()}` : "",
		input.tags?.length ? `题材标签：${input.tags.join("、")}` : "",
		input.stylePrompt?.trim() ? `封面画风基底：${input.stylePrompt.trim()}` : "",
		input.worldOverview?.trim()
			? `世界观概述（仅作创作素材，请提炼为画面，不要逐句翻译）：\n${input.worldOverview.trim().slice(0, 1200)}`
			: "",
		characterParts.length > 0
			? `【参考角色设定】（封面人物需与其保持一致）：${characterParts.join("，")}`
			: "",
		input.currentPrompt?.trim()
			? `【用户补充的画面意图】（仅吸收画面元素并重新组织，不要逐句翻译）：${input.currentPrompt.trim()}`
			: "",
	].filter(Boolean);

	const userPrompt = `${userLines.join("\n")}\n\n【创作任务】\n请围绕一个最有张力、最能代表该小说的封面定格画面，重新创作一段细节丰富的英文生图提示词。必须包含 2:3 竖版构图、画面上方中文书名「${input.novelName?.trim() || "未命名小说"}」与下方作者署名「©作者：${input.author?.trim() || "作者名"}」的排版留白，并明确主体不遮挡文字。\n【排版文字约束】书名「${input.novelName?.trim() || "未命名小说"}」与作者署名「©作者：${input.author?.trim() || "作者名"}」必须逐字保留中文原文，严禁翻译成英文、音译、缩写或改写；提示词中必须原样出现这两段中文。只输出提示词本身，不要翻译原文。`;
	const messages: ChatMessage[] = [
		{ role: "system", content: COVER_IMAGE_PROMPT_SYSTEM_PROMPT },
		{ role: "user", content: userPrompt },
	];

	// 提示词创作需要一定发散度，避免低温下退化成逐句翻译
	const response = await sendChatCompletionAuto(messages, config, localConfig, signal, 0.75);
	const cleaned = sanitizeCoverImagePrompt(response);
	if (!cleaned) throw new Error("AI 未返回有效的生图提示词");
	// 兜底强制保留书名与作者原文，避免 AI 将排版文字翻译成英文
	const novelName = input.novelName?.trim() || "未命名小说";
	const author = input.author?.trim();
	const requiredClauses: string[] = [];
	if (!cleaned.includes(novelName)) {
		requiredClauses.push(
			`the Chinese book title "${novelName}" printed verbatim at the top of the cover, keep the original Chinese text untranslated and unaltered`,
		);
	}
	if (author && !cleaned.includes(author)) {
		requiredClauses.push(
			`the author credit "©作者：${author}" printed verbatim at the bottom of the cover, keep the original Chinese name untranslated and unaltered`,
		);
	}
	return [cleaned, ...requiredClauses].join(", ");
}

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
