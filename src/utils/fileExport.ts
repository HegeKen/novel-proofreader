// ============================================================
// 文件导出与小说存储 — 导出对话框、小说 txt 读写、全量备份
// ============================================================
import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import { writeTextFile, writeFile, exists, readTextFile, mkdir, readDir, remove, BaseDirectory } from '@tauri-apps/plugin-fs';
import { logger } from './logger';

function isTauri(): boolean {
	return typeof window !== 'undefined' && '__TAURI__' in window;
}

/** 判断当前是否为 Tauri 运行时（v2 注入 __TAURI_INTERNALS__） */
function isTauriRuntime(): boolean {
	return (
		typeof window !== 'undefined' &&
		'__TAURI_INTERNALS__' in window &&
		typeof (window as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__?.invoke ===
			'function'
	);
}

/** 单次 IPC 传输的原始字节数：base64 后约 683KB，避免 Android WebView 桥接分配超大 Java 字符串 */
const EXPORT_CHUNK_SIZE = 512 * 1024;

/** 字节块转 base64（块内再分片，避免展开运算符撑爆调用栈） */
function bytesToBase64(bytes: Uint8Array): string {
	const sliceSize = 0x8000;
	let binary = '';
	for (let i = 0; i < bytes.length; i += sliceSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + sliceSize));
	}
	return btoa(binary);
}

/**
 * 通过 Rust 分块写出二进制文件：
 * Android 上整段大 base64 经 WebView 桥接会分配约 2 倍体积的 UTF-16 Java String 导致 OOM，
 * 因此按固定块大小逐块 invoke 写入同一文件句柄。
 */
export async function writeBinaryFileViaRust(filePath: string, data: Uint8Array): Promise<void> {
	const id = await invoke<number>('export_file_open', { path: filePath });
	try {
		for (let offset = 0; offset < data.byteLength; offset += EXPORT_CHUNK_SIZE) {
			const chunk = data.subarray(offset, Math.min(offset + EXPORT_CHUNK_SIZE, data.byteLength));
			await invoke('export_file_write', { id, dataBase64: bytesToBase64(chunk) });
		}
		await invoke('export_file_close', { id });
	} catch (error) {
		// 失败时尽力关闭会话释放文件句柄，忽略关闭错误
		try {
			await invoke('export_file_close', { id });
		} catch {
			// 忽略
		}
		throw error;
	}
}

function getBaseDir(): BaseDirectory {
	return BaseDirectory.Document;
}

function getNovelsSubDir(): string {
	return 'novels';
}

/** 小说目录名：对 novelId 编码，防止路径穿越与非法目录名 */
export function encodeNovelIdSegment(novelId: string): string {
	return encodeURIComponent(novelId).replace(/\.\./g, ".");
}

/** 单本小说目录（与元数据存储 novels/<novelId>/meta.json 保持一致） */
function getNovelDirPath(novelId: string): string {
	return `${getNovelsSubDir()}/${encodeNovelIdSegment(novelId)}`;
}

/** 小说正文落盘路径：novels/<novelId>/<name>.txt */
export function getNovelStoragePath(novelId: string, fileName: string): string {
	return `${getNovelDirPath(novelId)}/${sanitizeNovelFilename(fileName)}`;
}

/** 剧本结果目录：novels/<novelId>/scripts */
export function getNovelScriptsDirPath(novelId: string): string {
	return `${getNovelDirPath(novelId)}/scripts`;
}

/** 单章剧本结果文件路径：novels/<novelId>/scripts/<chapterId>.json */
export function getNovelScriptPath(novelId: string, chapterId: number): string {
	return `${getNovelScriptsDirPath(novelId)}/${chapterId}.json`;
}

/** 旧版扁平正文路径：novels/<name>.txt（仅用于兼容读取与迁移） */
function getLegacyNovelsStoragePath(fileName: string): string {
	return `${getNovelsSubDir()}/${sanitizeNovelFilename(fileName)}`;
}

/**
 * 消毒小说文件名，防止路径穿越（`../` 写出 baseDir 之外）与非法字符。
 * 同时额外处理路径分隔符。
 */
export function sanitizeNovelFilename(fileName: string): string {
	// 替换路径分隔符与 Windows 非法字符
	let safe = fileName.replace(/[\\/:*?"<>|]/g, "_");
	// 剔除不可见控制字符（\x00-\x1f 与 \x7f），按码点过滤避免正则匹配控制字符
	safe = Array.from(safe)
		.filter((ch) => {
			const code = ch.charCodeAt(0);
			return code >= 0x20 && code !== 0x7f;
		})
		.join("");
	// 兜底：若仍含 ".." 片段（如 "a..b" 无分隔符场景），将连续点替换为单点，
	// 避免 Tauri 端对路径的进一步解析产生歧义
	safe = safe.replace(/\.\./g, ".");
	safe = safe.trim();
	if (!safe || safe === "." || safe === "..") safe = "novel";
	return safe;
}

export function ensureTxtFilename(fileName: string): string {
	return fileName.toLowerCase().endsWith('.txt') ? fileName : `${fileName}.txt`;
}

async function migrateFromDocumentDir(subDir: string): Promise<void> {
	try {
		const oldBaseDir = BaseDirectory.Document;
		const newBaseDir = getBaseDir();
		if (oldBaseDir === newBaseDir) return;
		const oldDirExists = await exists(subDir, { baseDir: oldBaseDir });
		if (!oldDirExists) return;
		const files = await readDir(subDir, { baseDir: oldBaseDir });
		for (const file of files) {
			if (!file.name || file.isDirectory) continue;
			const filePath = `${subDir}/${file.name}`;
			try {
				const content = await readTextFile(filePath, { baseDir: oldBaseDir });
				await writeTextFile(filePath, content, { baseDir: newBaseDir });
				logger.file(`[migrate] Migrated ${filePath} from Document to LocalData`);
			} catch (e) {
				logger.errorGeneric(`[migrate] Failed to migrate ${filePath}:`, e);
			}
		}
	} catch (e) {
		logger.errorGeneric('[migrate] Migration from Document dir failed:', e);
	}
}

async function ensureNovelsDirectory(): Promise<boolean> {
	if (!isTauri()) {
		logger.warn('fileExport - Not in Tauri environment, skipping ensureNovelsDirectory');
		return false;
	}
	try {
		const baseDir = getBaseDir();
		const novelsPath = getNovelsSubDir();
		const dirExists = await exists(novelsPath, { baseDir });
		if (!dirExists) {
			await mkdir(novelsPath, { baseDir, recursive: true });
		}
		await migrateFromDocumentDir(novelsPath);
		return true;
	} catch (e) {
		logger.errorGeneric('fileExport - Failed to create novels directory:', e);
		return false;
	}
}

export async function exportToFile(content: string, fileName: string): Promise<"success" | "fallback" | false> {
	try {
		const filePath = await save({
			defaultPath: fileName,
			filters: [{ name: 'Text Files', extensions: ['txt'] }],
		});
		if (filePath) {
			logger.file('Export path:', filePath);
			logger.file('Content length:', content.length);
			logger.file('Content preview:', content.slice(0, 100));

			try {
				await writeTextFile(filePath, content);
				logger.file('writeTextFile success');
			} catch (writeErr) {
				logger.errorGeneric('[fileExport]', 'writeTextFile failed:', writeErr);
				await writeFile(filePath, new TextEncoder().encode(content));
				logger.file('writeFile fallback success');
			}

			logger.file('Exported file to:', filePath);
			return "success";
		}
		return false;
	} catch (e) {
		logger.errorGeneric('[fileExport]', 'Failed to export file:', e);
		const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = fileName;
		document.body.appendChild(link);
		link.click();
		document.body.removeChild(link);
		URL.revokeObjectURL(url);
		return "fallback";
	}
}

/**
 * 导出二进制文件（如 WAV、EPUB）：
 * - Tauri 端由 Rust 命令写出（前端 fs 受 capabilities 写入范围限制，Android 保存路径为 content:// URI），
 *   写入失败直接抛出错误，避免静默回退产生 0 字节文件
 * - Web 端走浏览器下载
 */
export async function exportBinaryToFile(
	data: Uint8Array,
	fileName: string,
	filterName: string,
	extension: string,
): Promise<"success" | "fallback" | false> {
	if (data.byteLength === 0) {
		throw new Error('导出数据为空，无法写入文件');
	}
	const filePath = await save({
		defaultPath: fileName,
		filters: [{ name: filterName, extensions: [extension] }],
	});
	if (!filePath) return false;
	if (isTauriRuntime()) {
		try {
			await writeBinaryFileViaRust(filePath, data);
			logger.file('Exported binary file to:', filePath);
			return "success";
		} catch (e) {
			logger.errorGeneric('[fileExport]', 'Failed to export binary file:', e);
			throw e instanceof Error ? e : new Error(String(e));
		}
	}
	try {
		await writeFile(filePath, data);
		logger.file('Exported binary file to:', filePath);
		return "success";
	} catch (e) {
		logger.errorGeneric('[fileExport]', 'Failed to export binary file:', e);
		// 回退：浏览器直接下载（延迟释放对象 URL，避免下载尚未开始就被释放导致空文件）
		const blob = new Blob([data as unknown as BlobPart], { type: 'application/octet-stream' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = fileName;
		document.body.appendChild(link);
		link.click();
		document.body.removeChild(link);
		setTimeout(() => URL.revokeObjectURL(url), 1000);
		return "fallback";
	}
}

// ==================== 小说存储相关函数 ====================

/**
 * 串行写队列：保证对同一文件的多次写入按调用顺序落盘，
 * 避免异步写盘完成顺序与发起顺序不一致导致旧内容覆盖新内容。
 */
let fsWriteChain: Promise<unknown> = Promise.resolve();

function enqueueFsWrite<T>(task: () => Promise<T>): Promise<T> {
	const run = fsWriteChain.then(task);
	// 链上吞掉错误，避免单个失败中断后续写入
	fsWriteChain = run.catch(() => undefined);
	return run;
}

/** 等待已排队的小说文件写入完成，供全量恢复前统一写盘边界使用 */
export async function flushNovelStorageWrites(): Promise<void> {
	await fsWriteChain;
}

async function ensureNovelDirectory(novelId: string): Promise<boolean> {
	if (!isTauri()) {
		logger.warn('fileExport - Not in Tauri environment, skipping ensureNovelDirectory');
		return false;
	}
	try {
		const baseDir = getBaseDir();
		const novelsPath = getNovelsSubDir();
		if (!(await exists(novelsPath, { baseDir }))) {
			await mkdir(novelsPath, { baseDir, recursive: true });
		}
		const novelDir = getNovelDirPath(novelId);
		if (!(await exists(novelDir, { baseDir }))) {
			await mkdir(novelDir, { baseDir, recursive: true });
		}
		await migrateFromDocumentDir(novelsPath);
		return true;
	} catch (e) {
		logger.errorGeneric('fileExport - Failed to create novel directory:', e);
		return false;
	}
}

export async function loadNovelContent(novelId: string, fileName: string): Promise<string | null> {
	try {
		const baseDir = getBaseDir();
		const fullPath = getNovelStoragePath(novelId, fileName);
		if (await exists(fullPath, { baseDir })) {
			const content = await readTextFile(fullPath, { baseDir });
			logger.file('Loaded novel content from storage:', getNovelStoragePath(novelId, fileName));
			return content;
		}
		// 兼容旧版扁平文件：读取后迁移到 novels/<novelId>/<name>.txt
		const legacyPath = getLegacyNovelsStoragePath(fileName);
		if (!(await exists(legacyPath, { baseDir }))) return null;
		const content = await readTextFile(legacyPath, { baseDir });
		try {
			await ensureNovelDirectory(novelId);
			await writeTextFile(fullPath, content, { baseDir });
			await remove(legacyPath, { baseDir });
			logger.file('Migrated legacy novel file to:', fullPath);
		} catch (migrateError) {
			logger.warn('[fileExport]', '旧版小说文件迁移失败:', migrateError);
		}
		return content;
	} catch (e) {
		logger.errorGeneric('[fileExport]', 'Failed to load novel:', e);
		return null;
	}
}

export function saveNovelToStorage(novelId: string, fileName: string, content: string): Promise<boolean> {
	// 串行化写盘，防止并发保存乱序
	return enqueueFsWrite(() => doSaveNovelToStorage(novelId, fileName, content));
}

async function doSaveNovelToStorage(novelId: string, fileName: string, content: string): Promise<boolean> {
	try {
		await ensureNovelDirectory(novelId);
		const fullPath = getNovelStoragePath(novelId, fileName);
		const baseDir = getBaseDir();
		logger.proofread(`Saving to: ${fullPath} baseDir: ${baseDir}`);
		logger.proofread(`Content length: ${content.length}`);
		await writeTextFile(fullPath, content, { baseDir });
		// 写入新路径后清理旧版扁平文件，避免刷新列表时出现重复条目
		const legacyPath = getLegacyNovelsStoragePath(fileName);
		if (await exists(legacyPath, { baseDir })) {
			await remove(legacyPath, { baseDir });
		}
		logger.file('Save successful');
		return true;
	} catch (e) {
		logger.errorGeneric('[fileExport]', 'Failed to save novel to storage:', e);
		return false;
	}
}

export async function deleteNovelFromStorage(novelId: string, fileName: string): Promise<boolean> {
	try {
		const baseDir = getBaseDir();
		for (const path of [getNovelStoragePath(novelId, fileName), getLegacyNovelsStoragePath(fileName)]) {
			if (await exists(path, { baseDir })) {
				await remove(path, { baseDir });
			}
		}
		return true;
	} catch (e) {
		logger.errorGeneric('fileExport - Failed to delete novel from storage:', e);
		return false;
	}
}

export interface StoredNovelFile {
	/** 所属小说目录解出的 novelId；旧版扁平文件为 null */
	novelId: string | null;
	fileName: string;
}

/**
 * 列出存储目录下的小说文件（按小说目录递归读取，并兼容旧版扁平文件）。
 * 读取失败时返回 null（与"目录为空"区分开），避免调用方把读取失败当成书库为空。
 */
export async function loadNovelsFromStorage(): Promise<StoredNovelFile[] | null> {
	try {
		await ensureNovelsDirectory();
		const novelsPath = getNovelsSubDir();
		const baseDir = getBaseDir();
		const entries = await readDir(novelsPath, { baseDir });
		const files: StoredNovelFile[] = [];
		for (const entry of entries) {
			if (!entry.name) continue;
			if (entry.isDirectory) {
				let novelId = entry.name;
				try {
					novelId = decodeURIComponent(entry.name);
				} catch {
					// 保留原目录名
				}
				const dirPath = `${novelsPath}/${entry.name}`;
				try {
					const novelEntries = await readDir(dirPath, { baseDir });
					for (const file of novelEntries) {
						if (!file.name || file.isDirectory || !file.name.toLowerCase().endsWith('.txt')) continue;
						files.push({ novelId, fileName: file.name });
					}
				} catch (e) {
					logger.warn('[fileExport]', `读取小说目录失败: ${dirPath}`, e);
				}
				continue;
			}
			if (entry.name.toLowerCase().endsWith('.txt')) {
				files.push({ novelId: null, fileName: entry.name });
			}
		}
		logger.file('Loaded novels from storage:', files.map((f) => f.fileName));
		return files;
	} catch (e) {
		logger.errorGeneric('[fileExport]', 'Failed to load novels:', e);
		return null;
	}
}

export async function exportAllData(data: {
	novels: import('../types').Novel[];
	aiConfig: import('../types').AIConfig;
	apiUsage: import('../types').APIUsage;
	novelCategories: Record<string, import('../types').NovelCategory>;
	readingProgress: Record<string, {
		currentChapterIndex: number;
		currentParagraphIndex: number;
		readingStartTime: number;
		totalReadingTime: number;
	}>;
	dictionary: Record<string, import('../types').DictionaryWord[]>;
	exportTime: string;
	version: string;
}): Promise<boolean> {
	try {
		const content = JSON.stringify(data, null, 2);
		// 文件名带本地时间戳，避免覆盖历史备份
		const now = new Date();
		const pad = (n: number) => String(n).padStart(2, '0');
		const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
		const filePath = await save({
			defaultPath: `novel-proofreader-backup-${timestamp}.json`,
			filters: [{ name: 'JSON Files', extensions: ['json'] }],
		});
		if (filePath) {
			await writeTextFile(filePath, content);
			logger.file('Exported all data to:', filePath);
			return true;
		}
		return false;
	} catch (e) {
		logger.errorGeneric('[fileExport]', 'Failed to export all data:', e);
		return false;
	}
}
