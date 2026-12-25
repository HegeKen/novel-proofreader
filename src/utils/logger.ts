// ============================================================
// 调试日志工具 — 支持生产环境日志持久化
// ============================================================
import { generateId } from "./id";

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
	id: string;
	timestamp: number;
	level: LogLevel;
	category: string;
	message: string;
	data?: unknown[];
}

let enabled = false;
const minLevel: LogLevel = 'warn';
const logHistory: LogEntry[] = [];
const MAX_LOG_ENTRIES = 500;

const LEVEL_PRIORITY: Record<LogLevel, number> = {
	debug: 0,
	info: 1,
	warn: 2,
	error: 3,
};

const isDev = import.meta.env?.DEV ?? true;

export function setLoggerEnabled(v: boolean) {
	enabled = v;
}

/** 截断长文本用于日志：保留前 max 个字符并注明总长度，便于定位 AI 回复问题 */
export function clipForLog(value: unknown, max = 800): string {
	if (value === null || value === undefined) return "(空)";
	const text = typeof value === "string" ? value : (() => {
		try {
			return JSON.stringify(value);
		} catch {
			return String(value);
		}
	})();
	if (!text) return "(空)";
	return text.length > max ? `${text.slice(0, max)}…(共 ${text.length} 字)` : text;
}

// Error 实例经 JSON.stringify 会变成 {}，统一转为可读对象，避免日志里只显示空对象
function normalizeLogArg(arg: unknown): unknown {
	if (arg instanceof Error) {
		return arg.cause !== undefined
			? { name: arg.name, message: arg.message, cause: normalizeLogArg(arg.cause) }
			: { name: arg.name, message: arg.message };
	}
	return arg;
}

function addLogEntry(level: LogLevel, category: string, message: string, data?: unknown[]) {
	const entry: LogEntry = {
		id: generateId("log", 7),
		timestamp: Date.now(),
		level,
		category,
		message,
		data: data?.map(normalizeLogArg),
	};
	logHistory.unshift(entry);
	if (logHistory.length > MAX_LOG_ENTRIES) {
		logHistory.pop();
	}
}

export function getLogHistory(): LogEntry[] {
	return [...logHistory];
}

export function clearLogHistory(): void {
	logHistory.length = 0;
}

function shouldLog(level: LogLevel): boolean {
	if (level === 'error' || level === 'warn') return true;
	if (!enabled) return false;
	return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[minLevel];
}

function ts(): string {
	return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

function formatMsg(category: string, label: string): string {
	return `[${category}] ${ts()} ${label}`;
}

export const logger = {
	request(url: string, headers: Record<string, string>, body: unknown) {
		if (!shouldLog('debug')) return;
		addLogEntry('debug', 'AI', `请求: ${url}`);
		console.groupCollapsed(
			`%c[AI →] ${ts()} ${url}`,
			"color:#2196F3;font-weight:bold",
		);
		if (isDev) {
			console.log("Headers:", { ...headers, Authorization: headers.Authorization ? "***已隐藏***" : "(无)" });
			console.log("Body:", body);
		}
		console.groupEnd();
	},

	response(url: string, status: number, data: unknown, elapsed: number) {
		if (!shouldLog('debug')) return;
		addLogEntry('debug', 'AI', `响应: ${url} ${status} (${elapsed}ms)`);
		console.groupCollapsed(
			`%c[AI ←] ${ts()} ${url} ${status} (${elapsed}ms)`,
			"color:#4CAF50;font-weight:bold",
		);
		if (isDev) console.log("Response:", data);
		console.groupEnd();
	},

	error(url: string, status: number, body: string, elapsed: number) {
		if (!shouldLog('error')) return;
		addLogEntry('error', 'AI', `错误: ${url} ${status} (${elapsed}ms)`);
		console.groupCollapsed(
			`%c[AI ✗] ${ts()} ${url} ${status} (${elapsed}ms)`,
			"color:#F44336;font-weight:bold",
		);
		console.log("Error body:", body);
		console.groupEnd();
	},

	info(label: string, ...args: unknown[]) {
		if (!shouldLog('info')) return;
		addLogEntry('info', 'INFO', label, args.length > 0 ? args : undefined);
		console.log(`%c${formatMsg('INFO', label)}`, "color:#9C27B0;font-weight:bold", ...args);
	},

	debug(label: string, ...args: unknown[]) {
		if (!shouldLog('debug')) return;
		addLogEntry('debug', 'DEBUG', label, args.length > 0 ? args : undefined);
		console.log(`%c${formatMsg('DEBUG', label)}`, "color:#607D8B;font-weight:normal", ...args);
	},

	warn(label: string, ...args: unknown[]) {
		addLogEntry('warn', 'WARN', label, args.length > 0 ? args : undefined);
		console.warn(`%c${formatMsg('WARN', label)}`, "color:#FF9800;font-weight:bold", ...args);
	},

	errorGeneric(label: string, ...args: unknown[]) {
		addLogEntry('error', 'ERROR', label, args.length > 0 ? args : undefined);
		console.error(`%c${formatMsg('ERROR', label)}`, "color:#F44336;font-weight:bold", ...args);
	},

	proofread(label: string, ...args: unknown[]) {
		if (!shouldLog('debug')) return;
		addLogEntry('debug', '校对', label, args.length > 0 ? args : undefined);
		console.log(`%c${formatMsg('校对', label)}`, "color:#7C4DFF;font-weight:bold", ...args);
	},

	search(label: string, ...args: unknown[]) {
		if (!shouldLog('debug')) return;
		addLogEntry('debug', '搜索', label, args.length > 0 ? args : undefined);
		console.log(`%c${formatMsg('搜索', label)}`, "color:#00BCD4;font-weight:bold", ...args);
	},

	tts(label: string, ...args: unknown[]) {
		if (!shouldLog('debug')) return;
		addLogEntry('debug', 'TTS', label, args.length > 0 ? args : undefined);
		console.log(`%c${formatMsg('TTS', label)}`, "color:#FF5722;font-weight:bold", ...args);
	},

	file(label: string, ...args: unknown[]) {
		if (!shouldLog('info')) return;
		addLogEntry('info', '文件', label, args.length > 0 ? args : undefined);
		console.log(`%c${formatMsg('文件', label)}`, "color:#4CAF50;font-weight:bold", ...args);
	},

	ui(label: string, ...args: unknown[]) {
		if (!shouldLog('debug')) return;
		addLogEntry('debug', 'UI', label, args.length > 0 ? args : undefined);
		console.log(`%c${formatMsg('UI', label)}`, "color:#E91E63;font-weight:bold", ...args);
	},
};
