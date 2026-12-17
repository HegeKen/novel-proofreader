// ============================================================
// 小说元数据离线解析 — 从正文开头识别名称 / 作者 / 简介 / 标签
// ============================================================

export interface NovelMetaGuess {
	name?: string;
	author?: string;
	description?: string;
	tags?: string[];
}

/** 识别的字段类型 */
type MetaField = keyof NovelMetaGuess;

/** 各字段标签行匹配（支持全角 / 半角冒号） */
const FIELD_PATTERNS: Array<{ field: MetaField; pattern: RegExp }> = [
	{ field: "name", pattern: /^(?:书名|小说名称|小说名|作品名称|作品名|名称|标题)\s*[:：]\s*(.*)$/ },
	{ field: "author", pattern: /^(?:作\s*者|著\s*者|原作者)\s*[:：]\s*(.*)$/ },
	{
		field: "description",
		pattern: /^(?:内容简介|作品简介|故事简介|小说简介|简介|文案|梗概)\s*[:：]\s*(.*)$/,
	},
	{ field: "tags", pattern: /^(?:标签|分类|关键词|类型|题材)\s*[:：]\s*(.*)$/ },
];

/** 章节标题行，遇到时认为正文开始，停止收集简介 */
const CHAPTER_LINE_PATTERN =
	/^(?:第\s*[0-9零〇一二三四五六七八九十百千万两]+\s*[章节回卷部篇]|(?:chapter|part)\s+\d+|序章|序言|前言|引子|楔子|尾声|后记|番外)/i;

/** 归一化文本行：去除首尾空白、全角空格与零宽字符 */
function normalizeLine(line: string): string {
	return line
		.replace(/[\u3000\u00a0\u200b-\u200d\ufeff]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** 清理字段值：去首尾引号 / 书名号 / 括号 */
function cleanValue(value: string): string {
	return value
		.trim()
		.replace(/^[《「『【[（(]+/, "")
		.replace(/[》」』】\]）)]+$/, "")
		.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
		.trim();
}

/** 清理作者名：去掉尾部的「著」「编著」等标记，以及可能残留的引号 / 括号 */
function cleanAuthor(value: string): string {
	return cleanValue(value)
		.replace(/\s*(?:著|编著|原创|作品)$/u, "")
		.trim()
		.replace(/^["'“”‘’《》「」『』【】]+|["'“”‘’《》「」『』【】]+$/g, "")
		.trim();
}

/** 解析标签字符串为去重数组 */
export function parseNovelTags(value: string): string[] {
	const tags = value
		.split(/[,，、;；|/#\s]+/)
		.map((tag) => cleanValue(tag))
		.filter((tag) => tag.length > 0 && tag.length <= 20);
	return Array.from(new Set(tags)).slice(0, 10);
}

/** 在一行里查找字段匹配（兼容「《书名》：xxx」这类带书名号标签的写法） */
function matchField(line: string): { field: MetaField; value: string } | null {
	const candidates = [line];
	const wrapped = line.match(/^《([^》]{1,10})》\s*[:：]\s*(.*)$/);
	if (wrapped) candidates.unshift(`${wrapped[1]}：${wrapped[2]}`);
	for (const candidate of candidates) {
		for (const { field, pattern } of FIELD_PATTERNS) {
			const matched = candidate.match(pattern);
			if (matched) return { field, value: matched[1] ?? "" };
		}
	}
	return null;
}

/**
 * 从小说正文开头离线识别元数据。
 * 只扫描前 4000 字符，识别「书名 / 作者 / 简介 / 标签」等常见字段，
 * 无法识别的字段保持 undefined，由调用方决定如何回填。
 */
export function parseNovelMetaFromText(text: string): NovelMetaGuess {
	const result: NovelMetaGuess = {};
	if (!text) return result;

	const headLines = text.slice(0, 4000).split(/\r?\n/).slice(0, 60);
	let currentField: MetaField | null = null;
	const descriptionLines: string[] = [];

	for (let index = 0; index < headLines.length; index += 1) {
		const rawLine = headLines[index];
		const line = normalizeLine(rawLine);

		if (!line) {
			// 简介内部的空行继续保留；连续空行视为简介结束
			if (currentField === "description") {
				const nextLine = headLines[index + 1] ? normalizeLine(headLines[index + 1]) : "";
				if (!nextLine) currentField = null;
			} else {
				currentField = null;
			}
			continue;
		}

		const matched = matchField(line);
		if (matched) {
			currentField = matched.field;
			const value = matched.value;
			switch (matched.field) {
				case "name": {
					const name = cleanValue(value);
					if (!result.name && name && name.length <= 60) result.name = name;
					currentField = null;
					break;
				}
				case "author": {
					const author = cleanAuthor(value);
					if (!result.author && author && author.length <= 40) result.author = author;
					currentField = null;
					break;
				}
				case "tags": {
					const tags = parseNovelTags(value);
					if (!result.tags && tags.length > 0) result.tags = tags;
					currentField = null;
					break;
				}
				case "description": {
					if (value.trim()) descriptionLines.push(value.trim());
					break;
				}
			}
			continue;
		}

		// 简介续行：遇到章节标题、分隔线或其它样式行时结束
		if (currentField === "description") {
			if (CHAPTER_LINE_PATTERN.test(line) || /^[-=*_~]{3,}$/.test(line)) {
				currentField = null;
				continue;
			}
			descriptionLines.push(line);
			continue;
		}

		// 兜底：首段直接是《书名》时识别为名称
		if (!result.name) {
			const bookName = line.match(/^《([^》]{1,60})》$/);
			if (bookName) {
				result.name = cleanValue(bookName[1]);
				continue;
			}
		}
	}

	if (descriptionLines.length > 0) {
		const description = descriptionLines.join("\n").trim();
		if (description) result.description = description.slice(0, 2000);
	}

	return result;
}
