import { describe, it, expect } from 'vitest'
import { splitChapters, splitParagraphs, splitTextChunks, chaptersNeedResplit } from '../chapterSplit'

describe('英文章节识别', () => {
	it('识别全大写、混合大小写与 OCR 拆字形态', () => {
		const text = [
			'¡¡¡¡CHAPTER ONE',
			'Content one.',
			'¡¡¡¡CHAPTER TWo',
			'Content two.',
			'¡¡¡¡CHAPTER F I v E',
			'Content five.',
		].join('\n')
		expect(splitChapters(text).map((c) => c.title)).toEqual([
			'CHAPTER ONE',
			'CHAPTER TWo',
			'CHAPTER F I v E',
		])
	})

	it('不把正文中提及 chapter 的长句当成章节', () => {
		const text = [
			'Chapter One',
			'Real content here.',
			'chapter sixteen, Ivor Dillonsby claims he had already discovered eight uses of it.',
		].join('\n')
		expect(splitChapters(text)).toHaveLength(1)
	})

	it('丢弃只有标题的目录页条目', () => {
		const toc = Array.from({ length: 6 }, (_, i) => `Chapter ${i + 1}: Title ${i + 1}`).join('\n')
		const body = Array.from(
			{ length: 6 },
			(_, i) => `Chapter ${i + 1}: Title ${i + 1}\n${'Real content sentence. '.repeat(20)}`,
		).join('\n')
		expect(splitChapters(`${toc}\n${body}`)).toHaveLength(6)
	})

	it('识别破折号包裹与带 OCR 前缀残留的标题', () => {
		const text = [
			'- CHAPTER ONE -',
			'Dudley Demented',
			'Body text.',
			'Sirius CHAPTER NINETEEN - THE HORNTAIL',
			'Body text.',
		].join('\n')
		expect(splitChapters(text).map((c) => c.title)).toEqual([
			'CHAPTER ONE -',
			'CHAPTER NINETEEN - THE HORNTAIL',
		])
	})
})

describe('splitParagraphs', () => {
	it('splits text by newlines', () => {
		expect(splitParagraphs('a\nb\nc')).toEqual(['a', 'b', 'c'])
	})

	it('preserves empty lines', () => {
		expect(splitParagraphs('a\n\nb')).toEqual(['a', '', 'b'])
	})

	it('handles single line', () => {
		expect(splitParagraphs('hello')).toEqual(['hello'])
	})

	it('handles empty string', () => {
		expect(splitParagraphs('')).toEqual([''])
	})
})

describe('splitTextChunks', () => {
	it('returns single chunk if text is short enough', () => {
		expect(splitTextChunks('hello', 100)).toEqual(['hello'])
	})

	it('splits long text into chunks', () => {
		const text = 'a'.repeat(50) + '\n\n' + 'b'.repeat(50)
		const chunks = splitTextChunks(text, 60)
		expect(chunks.length).toBe(2)
	})

	it('handles single paragraph longer than maxChars', () => {
		const text = 'a'.repeat(200)
		const chunks = splitTextChunks(text, 100)
		expect(chunks.length).toBe(2)
		expect(chunks[0]).toBe('a'.repeat(100))
		expect(chunks[1]).toBe('a'.repeat(100))
	})
})

describe('splitChapters', () => {
	it('returns single chapter for text without chapter markers', () => {
		const text = '这是一段没有章节标记的文本。'.repeat(10)
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(1)
		expect(chapters[0].title).toContain('段')
	})

	it('detects chapters with 第X章 pattern', () => {
		const text = '第一章 开始\n这是第一章的内容\n第二章 继续\n这是第二章的内容'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(2)
		expect(chapters[0].title).toContain('第一章')
		expect(chapters[1].title).toContain('第二章')
	})

	it('detects chapters with numeric pattern', () => {
		const text = '第1章 开始\n内容\n第2章 继续\n内容'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(2)
	})

	it('detects volume markers', () => {
		const text = '第一卷 风起\n第一章 开始\n内容\n第二章 继续\n内容'
		const chapters = splitChapters(text)
		const volumes = chapters.filter(ch => ch.isVolume)
		expect(volumes.length).toBe(1)
		expect(volumes[0].title).toContain('第一卷')
	})

	it('handles preamble before first chapter', () => {
		const text = '这是前言内容\n\n第一章 开始\n正文内容'
		const chapters = splitChapters(text)
		expect(chapters[0].title).toBe('前言')
	})

	it('detects 序章 and 楔子', () => {
		const text = '楔子\n一些内容\n第一章 开始\n正文'
		const chapters = splitChapters(text)
		expect(chapters.some(ch => ch.title.includes('楔子'))).toBe(true)
	})

	it('识别「第〇章 引子」（中文数字 〇 / U+3007，不常见但存在）', () => {
		const text = '第〇章 引子\n这是引子的内容\n第一章 开始\n这是第一章的内容'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(2)
		expect(chapters[0].title).toBe('第〇章 引子')
		expect(chapters[1].title).toBe('第一章 开始')
	})

	it('识别「第〇卷」与「〇章」裸写形式（数字 〇 全覆盖）', () => {
		const text = '第〇卷 序\n〇章 开篇\n内容\n第一章 开始\n内容'
		const chapters = splitChapters(text)
		expect(chapters.some(ch => ch.isVolume && ch.title.includes('第〇卷'))).toBe(true)
		expect(chapters.some(ch => ch.title.includes('〇章'))).toBe(true)
		expect(chapters.some(ch => ch.title.includes('第一章'))).toBe(true)
	})

	it('keeps long chapters intact when markers exist (no truncation)', () => {
		const text = '第一章 开始\n' + '内容很长'.repeat(3000) + '\n第二章 继续\n' + '内容很长'.repeat(2000)
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(2)
		expect(chapters[0].content.length).toBeGreaterThan(10000)
		expect(chapters[1].content.length).toBeGreaterThan(5000)
	})

	it('detects 一、二、三 chapter style (明确断章不被截断)', () => {
		const text = '一、初入江湖\n内容一\n二、再遇故人\n内容二\n三、真相大白\n内容三'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(3)
		expect(chapters[0].title).toContain('一、')
		expect(chapters[2].title).toContain('三、')
	})

	it('detects （一）（二） bracketed chapter style', () => {
		const text = '（一）初入江湖\n内容一\n（二）再遇故人\n内容二\n（三）真相大白\n内容三'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(3)
		expect(chapters[0].title).toContain('（一）')
	})

	it('detects "1. 标题" numeric-separator chapter style', () => {
		const text = '1. 初入江湖\n内容一\n2. 再遇故人\n内容二\n3. 真相大白\n内容三'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(3)
		expect(chapters[0].title).toContain('1.')
	})

	it('detects 第X话 chapter style', () => {
		const text = '第一话 相遇\n内容一\n第二话 离别\n内容二'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(2)
		expect(chapters[0].title).toContain('第一话')
	})

	it('keeps full title with colon separator', () => {
		const text = '第一章：风起\n内容一\n第二章：云涌\n内容二'
		const chapters = splitChapters(text)
		expect(chapters[0].title).toBe('第一章：风起')
		expect(chapters[1].title).toBe('第二章：云涌')
	})

	it('detects English word chapters', () => {
		const text = 'Chapter One: The Beginning\ncontent one\nChapter Two: The Middle\ncontent two'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(2)
		expect(chapters[0].title).toContain('Chapter One')
	})

	it('does not treat a single enumerated line as chapter (needs >=2 same-style markers)', () => {
		const text = '前言\n1. 这是一个要点\n后面是正文内容，没有任何章节标记。'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(1)
	})

	it('ignores lenient styles when strict chapter markers exist', () => {
		const text = '第一章 开始\n正文\n1. 列表项一\n2. 列表项二\n第二章 继续\n正文'
		const chapters = splitChapters(text)
		expect(chapters.length).toBe(2)
	})
})

describe('chaptersNeedResplit — 刷新后正文恢复（回归 BUG-01）', () => {
	it('空列表需要重新分章', () => {
		expect(chaptersNeedResplit([])).toBe(true)
	})

	it('undefined / null 需要重新分章', () => {
		expect(chaptersNeedResplit(undefined)).toBe(true)
		expect(chaptersNeedResplit(null)).toBe(true)
	})

	it('persist 回填的「有结构无正文」章节必须重新分章', () => {
		const persisted = [
			{ title: '第一章 夜雨', content: '' },
			{ title: '第二章 旧信', content: '' },
		]
		expect(chaptersNeedResplit(persisted)).toBe(true)
	})

	it('已有正文时不再重新分章', () => {
		const chapters = [
			{ title: '第一章 夜雨', content: '正文……' },
			{ title: '第二章 旧信', content: '' },
		]
		expect(chaptersNeedResplit(chapters)).toBe(false)
	})

	it('从持久化状态恢复后，splitChapters 能重建正文', () => {
		const fullText = '第一章 开始\n\n第一段正文。\n\n第二章 继续\n\n第二段正文。'
		const persisted = splitChapters(fullText).map(ch => ({ ...ch, content: '' }))
		expect(chaptersNeedResplit(persisted)).toBe(true)
		const restored = splitChapters(fullText)
		expect(restored[0].content).toContain('第一段正文')
		expect(restored[1].content).toContain('第二段正文')
	})
})
