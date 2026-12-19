// ============================================================
// 校对报告导出 — 把持久化校对结果整理为可交付的文档
// 纯函数，不依赖 store 与 Tauri，便于单测与在任意上下文中调用
// ============================================================
import type { Chapter, ParagraphResult, ProofreadError } from "../types";

/** 错误类型中文标签（与校对面板展示保持一致） */
const ERROR_TYPE_LABELS: Record<string, string> = {
	typo: "错别字",
	format: "排版",
	grammar: "病句",
	punctuation: "标点",
	variant: "变体字",
	network: "网络错误",
};

/** 单条报告条目 */
export interface ProofreadReportEntry {
	chapterIndex: number;
	chapterTitle: string;
	paragraphIndex: number;
	error: ProofreadError;
	/** 段落上下文，用于定位原文位置 */
	context: string;
}

/** 报告汇总 */
export interface ProofreadReport {
	novelName: string;
	generatedAt: number;
	totalErrors: number;
	appliedCount: number;
	skippedCount: number;
	pendingCount: number;
	/** 按错误类型统计 */
	byType: Record<string, number>;
	/** 按章节统计（章节标题 → 错误数） */
	byChapter: Array<{ chapterTitle: string; count: number }>;
	entries: ProofreadReportEntry[];
}

function chapterTitleOf(chapters: Chapter[], chapterIndex: number): string {
	const chapter = chapters[chapterIndex];
	if (!chapter) return `第 ${chapterIndex + 1} 章`;
	return chapter.title || `第 ${chapterIndex + 1} 章`;
}

/** 截取错误位置附近的上下文片段 */
function extractContext(originalText: string, error: ProofreadError, radius = 20): string {
	if (!originalText) return "";
	const start = Math.max(0, error.startIndex - radius);
	const end = Math.min(originalText.length, error.endIndex + radius);
	const prefix = start > 0 ? "…" : "";
	const suffix = end < originalText.length ? "…" : "";
	return `${prefix}${originalText.slice(start, end)}${suffix}`;
}

/**
 * 汇总整本小说的校对结果。
 * @param results 校对结果 map，键为 `${novelId}:${chapterId}`
 * @param novelId 当前小说 id，用于过滤跨书数据
 * @param chapters 章节列表，用于标题与上下文
 */
export function buildProofreadReport(
	results: Record<string, ParagraphResult[]>,
	novelId: string | null | undefined,
	chapters: Chapter[],
	novelName: string,
	generatedAt = Date.now(),
): ProofreadReport {
	const prefix = `${novelId ?? "none"}:`;
	const entries: ProofreadReportEntry[] = [];
	const byType: Record<string, number> = {};
	const chapterCounts = new Map<number, number>();

	for (const [key, paragraphResults] of Object.entries(results)) {
		if (!key.startsWith(prefix)) continue;
		const chapterIndex = Number(key.slice(prefix.length));
		if (!Number.isFinite(chapterIndex)) continue;

		for (const para of paragraphResults ?? []) {
			for (const error of para.errors ?? []) {
				entries.push({
					chapterIndex,
					chapterTitle: chapterTitleOf(chapters, chapterIndex),
					paragraphIndex: para.paragraphIndex,
					error,
					context: extractContext(para.originalText, error),
				});
				byType[error.errorType] = (byType[error.errorType] ?? 0) + 1;
				chapterCounts.set(chapterIndex, (chapterCounts.get(chapterIndex) ?? 0) + 1);
			}
		}
	}

	// 按章节、段落、位置排序，输出顺序与正文一致
	entries.sort(
		(a, b) =>
			a.chapterIndex - b.chapterIndex ||
			a.paragraphIndex - b.paragraphIndex ||
			a.error.startIndex - b.error.startIndex,
	);

	return {
		novelName,
		generatedAt,
		totalErrors: entries.length,
		appliedCount: entries.filter((e) => e.error.applied).length,
		skippedCount: entries.filter((e) => e.error.skipped && !e.error.applied).length,
		pendingCount: entries.filter((e) => !e.error.applied && !e.error.skipped).length,
		byType,
		byChapter: Array.from(chapterCounts.entries())
			.sort((a, b) => a[0] - b[0])
			.map(([chapterIndex, count]) => ({ chapterTitle: chapterTitleOf(chapters, chapterIndex), count })),
		entries,
	};
}

/** 状态文案 */
function statusText(error: ProofreadError): string {
	if (error.applied) return "已采纳";
	if (error.skipped) return "已忽略";
	return "待处理";
}

/** 按类型统计行，固定顺序保证输出稳定 */
function typeSummaryLines(byType: Record<string, number>): string[] {
	const order = ["typo", "punctuation", "grammar", "format", "variant", "network"];
	const known = order
		.filter((type) => byType[type])
		.map((type) => ({ type, label: ERROR_TYPE_LABELS[type] ?? type, count: byType[type] }));
	const unknown = Object.entries(byType)
		.filter(([type]) => !order.includes(type))
		.map(([type, count]) => ({ type, label: type, count }));
	return [...known, ...unknown].map((item) => `- ${item.label}：${item.count} 处`);
}

/** 生成 Markdown 格式报告 */
export function renderReportMarkdown(report: ProofreadReport): string {
	const lines: string[] = [];
	const generatedAt = new Date(report.generatedAt).toLocaleString("zh-CN", { hour12: false });

	lines.push(`# 《${report.novelName}》校对报告`);
	lines.push("");
	lines.push(`- 生成时间：${generatedAt}`);
	lines.push(`- 错误总数：${report.totalErrors} 处`);
	lines.push(`- 已采纳：${report.appliedCount} 处 ｜ 已忽略：${report.skippedCount} 处 ｜ 待处理：${report.pendingCount} 处`);
	lines.push("");

	if (report.totalErrors === 0) {
		lines.push("> 本次校对未发现问题。");
		lines.push("");
		return lines.join("\n");
	}

	lines.push("## 错误类型分布");
	lines.push("");
	lines.push(...typeSummaryLines(report.byType));
	lines.push("");

	lines.push("## 章节分布");
	lines.push("");
	for (const chapter of report.byChapter) {
		lines.push(`- ${chapter.chapterTitle}：${chapter.count} 处`);
	}
	lines.push("");

	lines.push("## 问题清单");
	lines.push("");

	let currentChapter = "";
	for (const entry of report.entries) {
		if (entry.chapterTitle !== currentChapter) {
			currentChapter = entry.chapterTitle;
			lines.push(`### ${currentChapter}`);
			lines.push("");
		}
		const label = ERROR_TYPE_LABELS[entry.error.errorType] ?? entry.error.errorType;
		lines.push(`- **${label}**（第 ${entry.paragraphIndex + 1} 段 · ${statusText(entry.error)}）`);
		lines.push(`  - 原文：${entry.error.originalText}`);
		lines.push(`  - 建议：${entry.error.correctedText}`);
		if (entry.error.suggestion) {
			lines.push(`  - 说明：${entry.error.suggestion}`);
		}
		if (entry.context) {
			lines.push(`  - 上下文：${entry.context}`);
		}
		lines.push("");
	}

	return lines.join("\n");
}

/** CSV 单元格转义：包裹引号并转义内部引号 */
function csvCell(value: string): string {
	return `"${value.replace(/"/g, '""')}"`;
}

/** 生成 CSV 格式报告（便于导入 Excel 统计） */
export function renderReportCsv(report: ProofreadReport): string {
	const header = ["章节", "段落", "类型", "状态", "原文", "建议", "说明", "上下文"];
	const rows = [header.map(csvCell).join(",")];

	for (const entry of report.entries) {
		rows.push(
			[
				entry.chapterTitle,
				String(entry.paragraphIndex + 1),
				ERROR_TYPE_LABELS[entry.error.errorType] ?? entry.error.errorType,
				statusText(entry.error),
				entry.error.originalText,
				entry.error.correctedText,
				entry.error.suggestion ?? "",
				entry.context,
			]
				.map(csvCell)
				.join(","),
		);
	}

	// 带 BOM，避免 Excel 打开中文乱码
	return "\uFEFF" + rows.join("\r\n");
}

/** 生成报告文件名 */
export function buildReportFileName(novelName: string, extension: string, now = new Date()): string {
	const safe = novelName.replace(/[\\/:*?"<>|\s]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "novel";
	const pad = (value: number) => String(value).padStart(2, "0");
	const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	return `${safe}-校对报告-${timestamp}.${extension}`;
}
