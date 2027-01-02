import { describe, it, expect, vi } from 'vitest'
import { repairTruncatedJson, extractJSON, normalizeErrors, parseMultiRoleplayResponse, hasSubstantiveContent, isBracketOnlyContent, parseBatchParagraphEmotionResult, parseAudiobookAmbienceResult, buildAudiobookAmbienceUserPrompt, buildAudiobookSegmentUserPrompt, AUDIOBOOK_SEGMENT_ENHANCE_SYSTEM_PROMPT, buildAudiobookEmotionFillUserPrompt, parseAudiobookEmotionFillResult, buildSfxEmotionUserPrompt, parseSfxEmotionResult, buildAudiobookAmbienceCandidateUserPrompt, parseAudiobookAmbienceCandidateResult } from '../aiClient'
import { isLocalModel, getEffectiveBaseURL, detectProvider, sendChatCompletionAuto, analyzeCharactersFromKnowledge, buildCharacterKnowledgeSystemPrompt, generateCoverImagePrompt, sanitizeCoverImagePrompt, splitCorrectionChunks } from '../aiClient'
import { normalizeLocalEndpoint } from '../localEndpoint'
import type { AIConfig, LocalModelConfig } from '../../types'

describe('splitCorrectionChunks', () => {
	it('keeps short paragraph as a single chunk', () => {
		expect(splitCorrectionChunks('少先队员因该为老人让坐。')).toEqual(['少先队员因该为老人让坐。'])
	})

	it('splits long paragraph at sentence boundaries and preserves all characters', () => {
		const text = '第一句话有一点小错误。第二句话稍微长一些，但也没有问题！第三句话结束了？'
		const chunks = splitCorrectionChunks(text, 20)
		expect(chunks.length).toBeGreaterThan(1)
		expect(chunks.join('')).toBe(text)
		for (const chunk of chunks) {
			expect(Array.from(chunk).length).toBeLessThanOrEqual(20)
		}
	})

	it('hard splits a single overlong sentence', () => {
		const text = '啊'.repeat(45)
		const chunks = splitCorrectionChunks(text, 20)
		expect(chunks).toEqual(['啊'.repeat(20), '啊'.repeat(20), '啊'.repeat(5)])
	})

	it('rejects general tasks for correction-only external model', async () => {
		const aiConfig: AIConfig = {
			baseURL: 'https://api.example.com/v1',
			apiKey: 'test-key',
			model: 'test-model',
			customHeaders: {},
			maxCharsPerRequest: 2000,
			enableLogging: false,
			apiFormat: 'openai',
			route: 'public',
		}
		const localConfig: LocalModelConfig = {
			modelSource: 'local-external',
			externalEndpoint: 'http://localhost:11434',
			externalApiKey: '',
			externalModel: 'my-correction-model',
			builtinModelPath: '',
			builtinContextSize: 4096,
			gpuLayers: -1,
			enabled: true,
			modelTypeOverrides: { 'external:my-correction-model': 'correction' },
		}
		await expect(
			sendChatCompletionAuto([{ role: 'user', content: '你好' }], aiConfig, localConfig),
		).rejects.toThrow('仅支持逐段校对')
	})
})

describe('repairTruncatedJson', () => {
	it('returns valid JSON unchanged', () => {
		const json = '{"key": "value"}'
		expect(repairTruncatedJson(json)).toBe(json)
	})

	it('returns null for unrepairable JSON', () => {
		expect(repairTruncatedJson('invalid json')).toBe(null)
	})

	it('repairs truncated JSON with missing closing brace', () => {
		const truncated = '{"key": "value"'
		const repaired = repairTruncatedJson(truncated)
		expect(repaired).not.toBe(null)
		if (repaired) {
			expect(() => JSON.parse(repaired)).not.toThrow()
		}
	})

	it('repairs truncated JSON array', () => {
		const truncated = '[1, 2, 3'
		const repaired = repairTruncatedJson(truncated)
		expect(repaired).not.toBe(null)
		if (repaired) {
			expect(() => JSON.parse(repaired)).not.toThrow()
		}
	})
})

describe('extractJSON', () => {
	it('extracts JSON array from valid JSON', () => {
		const result = extractJSON('[1, 2, 3]')
		expect(result).toEqual([1, 2, 3])
	})

	it('extracts JSON object from valid JSON', () => {
		const result = extractJSON('{"errors": [], "merge_suggestion": null}')
		expect(result).toEqual({ errors: [], merge_suggestion: null })
	})

	it('extracts JSON from markdown code block', () => {
		const text = '```json\n[1, 2, 3]\n```'
		const result = extractJSON(text)
		expect(result).toEqual([1, 2, 3])
	})

	it('extracts JSON object from markdown code block', () => {
		const text = '```json\n{"errors": [], "merge_suggestion": null}\n```'
		const result = extractJSON(text)
		expect(result).toEqual({ errors: [], merge_suggestion: null })
	})

	it('extracts JSON from text with surrounding content', () => {
		const text = 'Some text [{"a": 1}, {"b": 2}] more text'
		const result = extractJSON(text)
		expect(result).toEqual([{ a: 1 }, { b: 2 }])
	})

	it('extracts multi-line formatted JSON array (章节标题候选等场景)', () => {
		const text = `AI返回内容：
[
  {
    "title": "京城寻踪"
  },
  {
    "title": "铁匠传说"
  }
]
以上是建议。`
		const result = extractJSON(text)
		expect(result).toEqual([{ title: '京城寻踪' }, { title: '铁匠传说' }])
	})

	it('extracts JSON object from text with surrounding content', () => {
		const text = 'Some text {"errors": [{"line": 1}]} more text'
		const result = extractJSON(text)
		expect(result).toEqual({ errors: [{ line: 1 }] })
	})

	it('returns empty array for invalid input', () => {
		expect(extractJSON('not json')).toEqual([])
	})
})

describe('normalizeErrors', () => {
	it('returns array as-is', () => {
		const errors = [{ line: 1 }, { line: 2 }]
		expect(normalizeErrors(errors)).toEqual(errors)
	})

	it('extracts errors from object with errors field', () => {
		const obj = { errors: [{ line: 1 }], merge_suggestion: null }
		expect(normalizeErrors(obj)).toEqual([{ line: 1 }])
	})

	it('returns empty array for object without errors field', () => {
		expect(normalizeErrors({ key: 'value' })).toEqual([])
	})

	it('returns empty array for null/undefined', () => {
		expect(normalizeErrors(null)).toEqual([])
		expect(normalizeErrors(undefined)).toEqual([])
	})
})
describe('parseMultiRoleplayResponse', () => {
	it('parses pure JSON array with multiple characters', () => {
		const reply = '[{"character":"林晚","content":"你来了。"},{"character":"阿九","content":"我也在。"}]'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toEqual([
			{ character: '林晚', content: '你来了。' },
			{ character: '阿九', content: '我也在。' },
		])
	})

	it('parses JSON array wrapped in markdown code block', () => {
		const reply = '```json\n[{"character":"林晚","content":"第一句"}]\n```'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toEqual([{ character: '林晚', content: '第一句' }])
	})

	it('parses JSON array with surrounding explanation text', () => {
		const reply = '好的，以下是回复：\n[{"character":"林晚","content":"你好"},{"character":"阿九","content":"你好呀"}]\n希望你喜欢'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toHaveLength(2)
		expect(segments?.[0]).toEqual({ character: '林晚', content: '你好' })
	})

	it('parses text format "角色名：内容"', () => {
		const reply = '林晚：你终于来了。\n阿九：（微微一笑）是啊，我等很久了。'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toEqual([
			{ character: '林晚', content: '你终于来了。' },
			{ character: '阿九', content: '（微微一笑）是啊，我等很久了。' },
		])
	})

	it('parses text format with bracket prefix "（角色名）内容"', () => {
		const reply = '（林晚）你来了。\n（阿九）我也在。'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toEqual([
			{ character: '林晚', content: '你来了。' },
			{ character: '阿九', content: '我也在。' },
		])
	})

	it('returns null for plain text without character markers', () => {
		expect(parseMultiRoleplayResponse('这是一段普通的旁白文字，没有角色名。')).toBeNull()
	})

	it('returns null for empty or invalid input', () => {
		expect(parseMultiRoleplayResponse('')).toBeNull()
		expect(parseMultiRoleplayResponse('not json at all')).toBeNull()
	})

	it('filters out items missing character or content', () => {
		const reply = '[{"character":"林晚","content":"有效"},{"character":"","content":"缺名字"},{"name":"阿九"}]'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toEqual([{ character: '林晚', content: '有效' }])
	})
})

describe('parseMultiRoleplayResponse - 非标准格式', () => {
	it('parses concatenated JSON objects separated by newline', () => {
		const reply = '{"character":"林晚","content":"你来了。"}\n{"character":"阿九","content":"我也在。"}'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toEqual([
			{ character: '林晚', content: '你来了。' },
			{ character: '阿九', content: '我也在。' },
		])
	})

	it('parses concatenated JSON objects with no separator', () => {
		const reply = '{"character":"林晚","content":"你好"}{"character":"阿九","content":"你好呀"}'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toHaveLength(2)
	})

	it('parses a single JSON object (not array)', () => {
		const reply = '{"character":"林晚","content":"只有我说话"}'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toEqual([{ character: '林晚', content: '只有我说话' }])
	})

	it('parses concatenated objects with surrounding text', () => {
		const reply = '好的：\n{"character":"林晚","content":"第一句"}\n{"character":"阿九","content":"第二句"}'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toHaveLength(2)
	})

	it('parses objects with name/text field aliases', () => {
		const reply = '{"name":"林晚","text":"你好"}'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toEqual([{ character: '林晚', content: '你好' }])
	})

	it('skips non-object noise in concatenated mode', () => {
		const reply = '{"character":"林晚","content":"你好"}\n然后阿九说道：\n{"character":"阿九","content":"来了"}'
		const segments = parseMultiRoleplayResponse(reply)
		expect(segments).toEqual([
			{ character: '林晚', content: '你好' },
			{ character: '阿九', content: '来了' },
		])
	})
})

describe('hasSubstantiveContent - 必须包含括号外实质台词', () => {
	it('accepts content with dialogue outside brackets', () => {
		expect(hasSubstantiveContent('你终于来了，（轻轻松了口气）我等了很久。')).toBe(true)
		expect(hasSubstantiveContent('（微微一笑）是啊，我等很久了。')).toBe(true)
		expect(hasSubstantiveContent('普通的一句话')).toBe(true)
	})

	it('rejects content that is only bracketed description', () => {
		expect(hasSubstantiveContent('（沉默地看向窗外）')).toBe(false)
		expect(hasSubstantiveContent('（他轻轻叹了口气）')).toBe(false)
		expect(hasSubstantiveContent('（眼神微微一黯）')).toBe(false)
	})

	it('rejects empty or whitespace content', () => {
		expect(hasSubstantiveContent('')).toBe(false)
		expect(hasSubstantiveContent('   ')).toBe(false)
	})

	it('parseMultiRoleplayResponse keeps all segments (校验移到 requestReply 层)', () => {
		const reply = '[{"character":"林晚","content":"（沉默地看向窗外）"},{"character":"阿九","content":"（笑了）你来了。"}]'
		const segments = parseMultiRoleplayResponse(reply)
		// 解析层不再过滤，由上层（requestReply）识别纯描写并触发重新生成
		expect(segments).toEqual([
			{ character: '林晚', content: '（沉默地看向窗外）' },
			{ character: '阿九', content: '（笑了）你来了。' },
		])
	})
})

describe('isBracketOnlyContent - 整段仅为一对括号包裹的描写', () => {
	it('detects content that is exactly one bracketed description', () => {
		expect(isBracketOnlyContent('（沉默地看向窗外）')).toBe(true)
		expect(isBracketOnlyContent('（他轻轻叹了口气）')).toBe(true)
		expect(isBracketOnlyContent('(微微一笑)')).toBe(true)
	})

	it('rejects content with dialogue outside or extra brackets', () => {
		expect(isBracketOnlyContent('你终于来了，（轻轻松了口气）我等了很久。')).toBe(false)
		expect(isBracketOnlyContent('（微微一笑）是啊，我等很久了。')).toBe(false)
		expect(isBracketOnlyContent('（沉默）（又沉默）')).toBe(false)
		expect(isBracketOnlyContent('普通的一句话')).toBe(false)
		expect(isBracketOnlyContent('')).toBe(false)
	})
})

describe('parseBatchParagraphEmotionResult - 整段朗读批量情感分析', () => {
	it('parses valid JSON with multiple paragraphs', () => {
		const reply = '{"paragraphs":[{"index":0,"characters":["李明"],"segments":[{"type":"narration","speaker":"旁白","emotion":"怅然","tone":"深沉","speed":4,"text":"(怅然,深沉)李明叹了口气。"},{"type":"dialogue","speaker":"李明","emotion":"无奈","tone":"温柔","speed":5,"text":"(无奈,温柔)\'你好吗\'"}]},{"index":1,"characters":[],"segments":[{"type":"narration","speaker":"旁白","emotion":"平静","tone":"温柔","speed":5,"text":"(平静,温柔)夜风轻轻吹过。"}]}]}'
		const result = parseBatchParagraphEmotionResult(reply)
		expect(result).not.toBeNull()
		expect(result!.size).toBe(2)
		expect(result!.get(0)?.characters).toEqual(['李明'])
		expect(result!.get(0)?.segments).toHaveLength(2)
		expect(result!.get(1)?.segments[0].text).toBe('(平静,温柔)夜风轻轻吹过。')
	})

	it('parses JSON wrapped in markdown code block', () => {
		const reply = '```json\n{"paragraphs":[{"index":3,"characters":["王芳"],"segments":[{"type":"dialogue","speaker":"王芳","emotion":"开心","tone":"活泼","speed":5,"text":"(开心,活泼)今天天气真好！"}]}]}\n```'
		const result = parseBatchParagraphEmotionResult(reply)
		expect(result).not.toBeNull()
		expect(result!.get(3)?.segments[0].speaker).toBe('王芳')
	})

	it('parses truncated JSON by extracting complete paragraph objects', () => {
		const reply = '{"paragraphs":[{"index":0,"characters":["李明"],"segments":[{"type":"narration","speaker":"旁白","emotion":"平静","tone":"温柔","speed":5,"text":"(平静,温柔)第一段。"}]},{"index":1,"characters":[],"segments":[{"type":"narration","speaker":"旁白","emotion":"平静","tone":"温柔","speed":5,"text":"(平静,温柔)第二段。"}]}]}'
		const result = parseBatchParagraphEmotionResult(reply)
		expect(result).not.toBeNull()
		expect(result!.get(1)?.segments[0].text).toBe('(平静,温柔)第二段。')
	})

	it('保留段落音效候选与情绪置信度', () => {
		const reply = JSON.stringify({
			paragraphs: [{
				index: 0,
				segments: [{
					type: 'narration',
					speaker: '旁白',
					emotion: '平静',
					emotionConfidence: 0.83,
					tone: '温柔',
					speed: 5,
					sfx: [{ presetId: 'rain', confidence: 0.9, position: 'during', duration: 8 }],
					text: '(平静,温柔)雨夜。',
				}],
			}],
		})
		const result = parseBatchParagraphEmotionResult(reply)
		expect(result?.get(0)?.segments[0].emotionConfidence).toBe(0.83)
		expect(result?.get(0)?.segments[0].sfx).toEqual([
			{ presetId: 'rain', confidence: 0.9, position: 'during', duration: 8 },
		])
	})

	it('returns null for invalid input', () => {
		expect(parseBatchParagraphEmotionResult('完全不是JSON')).toBeNull()
		expect(parseBatchParagraphEmotionResult('')).toBeNull()
		expect(parseBatchParagraphEmotionResult('{"foo":"bar"}')).toBeNull()
	})
})

describe('normalizeLocalEndpoint', () => {
	it('剥离误粘贴的 API 路径后缀', () => {
		expect(normalizeLocalEndpoint('http://localhost:1234/api/v1/chat')).toBe('http://localhost:1234')
		expect(normalizeLocalEndpoint('http://localhost:1234/v1/chat/completions')).toBe('http://localhost:1234')
		expect(normalizeLocalEndpoint('http://localhost:11434/api/tags')).toBe('http://localhost:11434')
		expect(normalizeLocalEndpoint('http://localhost:1234/v1/models')).toBe('http://localhost:1234')
	})

	it('剥离 /v1 后缀', () => {
		expect(normalizeLocalEndpoint('http://localhost:1234/v1')).toBe('http://localhost:1234')
		expect(normalizeLocalEndpoint('http://localhost:1234/v1/')).toBe('http://localhost:1234')
	})

	it('保留干净的基地址不变', () => {
		expect(normalizeLocalEndpoint('http://localhost:11434')).toBe('http://localhost:11434')
		expect(normalizeLocalEndpoint('http://127.0.0.1:61843')).toBe('http://127.0.0.1:61843')
	})

	it('去除首尾空白和尾部斜杠', () => {
		expect(normalizeLocalEndpoint('  http://localhost:1234/  ')).toBe('http://localhost:1234')
	})
})

describe('detectProvider', () => {
	it('识别混元与 MiniMax 的新旧端点域名', () => {
		expect(detectProvider('https://api.hunyuan.cloud.tencent.com/v1')).toBe('hunyuan')
		expect(detectProvider('https://tokenhub.tencentmaas.com/plan/v3')).toBe('hunyuan')
		expect(detectProvider('https://api.minimax.cn/v1')).toBe('minimax')
		expect(detectProvider('https://api.minimax.io/v1')).toBe('minimax')
	})
})

describe('isLocalModel', () => {
	const localConfig: LocalModelConfig = {
		modelSource: 'local-external',
		externalEndpoint: 'http://localhost:11434',
		externalApiKey: '',
		externalModel: 'qwen2.5:7b',
		builtinModelPath: '',
		builtinContextSize: 4096,
		gpuLayers: -1,
		enabled: true,
	}

	it('returns true for local-external when enabled', () => {
		expect(isLocalModel(localConfig)).toBe(true)
	})

	it('returns false when disabled', () => {
		expect(isLocalModel({ ...localConfig, enabled: false })).toBe(false)
	})

	it('returns false for cloud source even when enabled', () => {
		expect(isLocalModel({ ...localConfig, modelSource: 'cloud' })).toBe(false)
	})

	it('returns true for local-builtin when enabled', () => {
		expect(isLocalModel({ ...localConfig, modelSource: 'local-builtin' })).toBe(true)
	})
})

describe('getEffectiveBaseURL', () => {
	const cloudConfig: AIConfig = {
		baseURL: 'https://api.deepseek.com/v1',
		apiKey: 'test-key',
		model: 'deepseek-chat',
		customHeaders: {},
		maxCharsPerRequest: 2000,
		enableLogging: false,
		apiFormat: 'openai',
	}

	const localConfig: LocalModelConfig = {
		modelSource: 'local-external',
		externalEndpoint: 'http://localhost:11434',
		externalApiKey: '',
		externalModel: 'qwen2.5:7b',
		builtinModelPath: '',
		builtinContextSize: 4096,
		gpuLayers: -1,
		enabled: true,
	}

	it('returns cloud baseURL when local model disabled', () => {
		expect(getEffectiveBaseURL(cloudConfig, { ...localConfig, enabled: false })).toBe('https://api.deepseek.com/v1')
	})

	it('returns cloud baseURL when modelSource is cloud', () => {
		expect(getEffectiveBaseURL(cloudConfig, { ...localConfig, modelSource: 'cloud' })).toBe('https://api.deepseek.com/v1')
	})

	it('returns external endpoint for local-external', () => {
		expect(getEffectiveBaseURL(cloudConfig, localConfig)).toBe('http://localhost:11434')
	})

	it('returns builtin placeholder for local-builtin', () => {
		expect(getEffectiveBaseURL(cloudConfig, { ...localConfig, modelSource: 'local-builtin' })).toBe('builtin://local')
	})
})

describe('sendChatCompletionAuto - 模型来源路由', () => {
	const cloudConfig: AIConfig = {
		baseURL: 'https://api.deepseek.com/v1',
		apiKey: 'test-key',
		model: 'deepseek-chat',
		customHeaders: {},
		maxCharsPerRequest: 2000,
		enableLogging: false,
		apiFormat: 'openai',
	}

	const messages = [{ role: 'user' as const, content: '测试' }]

	const makeLocal = (overrides: Partial<LocalModelConfig> = {}): LocalModelConfig => ({
		modelSource: 'local-external',
		externalEndpoint: 'http://localhost:11434',
		externalApiKey: '',
		externalModel: 'qwen2.5:7b',
		builtinModelPath: '',
		builtinContextSize: 4096,
		gpuLayers: -1,
		enabled: true,
		...overrides,
	})

	it('云端模式走 fetch 请求', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ choices: [{ message: { content: '云端回复' } }] }),
		})
		vi.stubGlobal('fetch', fetchMock)
		try {
			const reply = await sendChatCompletionAuto(messages, cloudConfig, makeLocal({ enabled: false }))
			expect(reply).toBe('云端回复')
			expect(fetchMock).toHaveBeenCalledOnce()
			expect(String(fetchMock.mock.calls[0][0])).toContain('api.deepseek.com')
		} finally {
			vi.unstubAllGlobals()
		}
	})

	it('本地外部服务模式覆盖 baseURL 与 model，不携带 API Key', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ choices: [{ message: { content: '本地回复' } }] }),
		})
		vi.stubGlobal('fetch', fetchMock)
		try {
			const reply = await sendChatCompletionAuto(messages, cloudConfig, makeLocal())
			expect(reply).toBe('本地回复')
			const [url, init] = fetchMock.mock.calls[0]
			expect(String(url)).toContain('localhost:11434')
			const body = JSON.parse(String(init?.body))
			expect(body.model).toBe('qwen2.5:7b')
			expect(init?.headers?.Authorization).toBeUndefined()
		} finally {
			vi.unstubAllGlobals()
		}
	})

	it('内置模型模式在非 Tauri 环境抛出明确错误', async () => {
		await expect(
			sendChatCompletionAuto(messages, cloudConfig, makeLocal({ modelSource: 'local-builtin' })),
		).rejects.toThrow('内置模型推理失败')
	})

	it('signal 已中止时内置模型模式直接抛 AbortError', async () => {
		const controller = new AbortController()
		controller.abort()
		await expect(
			sendChatCompletionAuto(messages, cloudConfig, makeLocal({ modelSource: 'local-builtin' }), controller.signal),
		).rejects.toThrow('请求已取消')
	})
})

describe('generateCoverImagePrompt - 封面生图提示词', () => {
	const config: AIConfig = {
		baseURL: 'https://api.deepseek.com/v1',
		apiKey: 'test-key',
		model: 'deepseek-chat',
		customHeaders: {},
		maxCharsPerRequest: 2000,
		enableLogging: false,
		apiFormat: 'openai',
	}
	const localConfig: LocalModelConfig = {
		modelSource: 'cloud',
		externalEndpoint: '',
		externalApiKey: '',
		externalModel: '',
		builtinModelPath: '',
		builtinContextSize: 4096,
		gpuLayers: -1,
		enabled: false,
	}

	it('sanitizeCoverImagePrompt 去除代码块、前缀、引号与多余换行', () => {
		expect(sanitizeCoverImagePrompt('```\nPrompt: "cinematic book cover,\n ancient city at dusk"\n```')).toBe(
			'cinematic book cover, ancient city at dusk',
		)
		expect(sanitizeCoverImagePrompt('正向提示词：book cover, lone city')).toBe('book cover, lone city')
	})

	it('把小说信息、封面画风与参考角色交给 AI 并清洗返回结果', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				choices: [
					{
						message: {
							content:
								'```\nPrompt: cinematic book cover, ancient city at dusk, the Chinese book title "孤城" at top, author "©作者：张三" at bottom\n```',
						},
					},
				],
			}),
		})
		vi.stubGlobal('fetch', fetchMock)
		try {
			const result = await generateCoverImagePrompt(
				{
					novelName: '孤城',
					author: '张三',
					tags: ['悬疑'],
					worldOverview: '林雪踏入孤城',
					stylePrompt: 'cinematic cover art',
					character: { name: '林雪', gender: 'female', appearance: '长发白衣' },
					currentPrompt: '旧提示词',
				},
				config,
				localConfig,
			)
			expect(result).toBe(
				'cinematic book cover, ancient city at dusk, the Chinese book title "孤城" at top, author "©作者：张三" at bottom',
			)
			const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
				messages: { role: string; content: string }[]
				temperature: number
			}
			expect(body.temperature).toBe(0.75)
			const systemPrompt = body.messages.find((m) => m.role === 'system')?.content ?? ''
			expect(systemPrompt).toContain('严禁逐句翻译')
			expect(systemPrompt).toContain('严禁翻译成英文')
			const userPrompt = body.messages.find((m) => m.role === 'user')?.content ?? ''
			expect(userPrompt).toContain('书名：孤城')
			expect(userPrompt).toContain('作者：张三')
			expect(userPrompt).toContain('长发白衣')
			expect(userPrompt).toContain('不要逐句翻译')
			expect(userPrompt).toContain('旧提示词')
		} finally {
			vi.unstubAllGlobals()
		}
	})

	it('AI 将书名或作者翻译成英文时，兜底补回原文约束', async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				choices: [{ message: { content: 'cinematic book cover, Lone City, author Zhang San' } }],
			}),
		})
		vi.stubGlobal('fetch', fetchMock)
		try {
			const result = await generateCoverImagePrompt(
				{ novelName: '孤城', author: '张三', worldOverview: '雪夜孤城' },
				config,
				localConfig,
			)
			expect(result).toContain('孤城')
			expect(result).toContain('©作者：张三')
			expect(result).toContain('untranslated')
		} finally {
			vi.unstubAllGlobals()
		}
	})

	it('未配置 AI 模型时抛出明确错误', async () => {
		await expect(
			generateCoverImagePrompt({ novelName: '孤城' }, { ...config, apiKey: '' }, localConfig),
		).rejects.toThrow('AI配置不完整')
	})
})

describe('buildCharacterKnowledgeSystemPrompt - 输出语言', () => {
	it('中文语言要求正文使用简体中文', () => {
		const prompt = buildCharacterKnowledgeSystemPrompt('zh')
		expect(prompt).toContain('所有描述性文本字段必须使用简体中文')
		expect(prompt).not.toContain('所有描述性文本字段必须使用英文')
	})

	it('英文语言要求正文使用英文', () => {
		const prompt = buildCharacterKnowledgeSystemPrompt('en')
		expect(prompt).toContain('所有描述性文本字段必须使用英文')
	})
})

describe('analyzeCharactersFromKnowledge - 按书名识别', () => {
	const config: AIConfig = {
		baseURL: 'https://api.deepseek.com/v1',
		apiKey: 'test-key',
		model: 'deepseek-chat',
		customHeaders: {},
		maxCharsPerRequest: 2000,
		enableLogging: false,
		apiFormat: 'openai',
	}

	it('小说名为空时直接返回未知，不发起请求', async () => {
		const fetchMock = vi.fn()
		vi.stubGlobal('fetch', fetchMock)
		try {
			const result = await analyzeCharactersFromKnowledge('   ', config)
			expect(result.known).toBe(false)
			expect(result.characters).toEqual([])
			expect(fetchMock).not.toHaveBeenCalled()
		} finally {
			vi.unstubAllGlobals()
		}
	})

	it('模型认识作品时返回角色与关系', async () => {
		const reply = JSON.stringify({
			known: true,
			confidence: 0.9,
			characters: [
				{ name: '林晚', aliases: ['晚晚'], gender: 'female', role: 'heroine', description: '女主角' },
				{ name: '林晚', aliases: [], gender: 'female', role: 'heroine', description: '重复角色' },
				{ name: '  ', description: '空名角色' },
			],
			relationships: [{ sourceName: '林晚', targetName: '阿九', relationType: 'friend', description: '好友' }],
		})
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ choices: [{ message: { content: reply } }] }),
		})
		vi.stubGlobal('fetch', fetchMock)
		try {
			const result = await analyzeCharactersFromKnowledge('某某小说', config, { language: 'en' })
			expect(result.known).toBe(true)
			expect(result.confidence).toBe(0.9)
			expect(result.characters).toHaveLength(1)
			expect(result.characters[0].aliases).toEqual(['晚晚'])
			expect(result.relationships).toHaveLength(1)
			const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
			expect(body.messages[0].content).toContain('所有描述性文本字段必须使用英文')
		} finally {
			vi.unstubAllGlobals()
		}
	})

	it('模型不认识时返回 known=false 且清空角色', async () => {
		const reply = JSON.stringify({
			known: false,
			confidence: 0.2,
			characters: [{ name: '猜测角色', description: '不应保留' }],
			relationships: [],
		})
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ choices: [{ message: { content: reply } }] }),
		})
		vi.stubGlobal('fetch', fetchMock)
		try {
			const result = await analyzeCharactersFromKnowledge('不存在的小说', config)
			expect(result.known).toBe(false)
			expect(result.characters).toEqual([])
			expect(result.relationships).toEqual([])
		} finally {
			vi.unstubAllGlobals()
		}
	})
})

describe('parseAudiobookAmbienceResult - AI 环境音插入位置', () => {
	const categories = ['nature', 'human', 'cold-weapon']
	const paragraphCount = 5

	it('解析合法建议并收敛参数', () => {
		const reply = '```json\n{"ambiences":[{"category":"nature","query":"雨声","position":"chapter","volume":0.3,"reason":"全章雨夜"},{"category":"nature","query":"雷声","position":"during","paragraph":2,"span":2,"volume":0.9,"reason":"惊雷"}]}\n```'
		const result = parseAudiobookAmbienceResult(reply, categories, paragraphCount)
		expect(result).toEqual([
			{ category: 'nature', query: '雨声', position: 'chapter', paragraphIndex: undefined, paragraphSpan: undefined, volume: 0.3, duration: undefined, reason: '全章雨夜' },
			{ category: 'nature', query: '雷声', position: 'during', paragraphIndex: 2, paragraphSpan: 2, volume: 0.8, duration: undefined, reason: '惊雷' },
		])
	})

	it('段首 / 段尾建议带默认插入时长', () => {
		const reply = '{"ambiences":[{"category":"nature","query":"风声","position":"before","paragraph":1},{"category":"nature","query":"雨声","position":"after","paragraph":3,"duration":12.5}]}'
		const result = parseAudiobookAmbienceResult(reply, categories, paragraphCount)
		expect(result?.[0]).toMatchObject({ position: 'before', paragraphIndex: 1, duration: 4 })
		expect(result?.[1]).toMatchObject({ position: 'after', paragraphIndex: 3, duration: 12.5 })
	})

	it('过滤缺检索词、非法位置与越界段落，未知分类按全库检索处理', () => {
		const reply = JSON.stringify({
			ambiences: [
				{ category: 'nature', position: 'during', paragraph: 1 },
				{ category: 'nature', query: '雨声', position: 'middle', paragraph: 1 },
				{ category: 'nature', query: '雨声', position: 'during', paragraph: 99 },
				{ category: 'unknown-cat', query: '雨声', position: 'during', paragraph: 1 },
				{ category: 'unknown-cat', query: '雨声', position: 'during', paragraph: 1 },
			],
		})
		const result = parseAudiobookAmbienceResult(reply, categories, paragraphCount)
		expect(result).toHaveLength(1)
		expect(result?.[0]).toMatchObject({ category: '', query: '雨声', position: 'during', paragraphIndex: 1 })
	})

	it('无有效建议时返回 null', () => {
		expect(parseAudiobookAmbienceResult('{"ambiences":[]}', categories, paragraphCount)).toBeNull()
		expect(parseAudiobookAmbienceResult('不是 JSON', categories, paragraphCount)).toBeNull()
	})

	it('构建 user prompt 时包含 sounddino 分类与段落编号', () => {
		const prompt = buildAudiobookAmbienceUserPrompt(
			['雨夜，他推门而入。', '雷声滚过屋檐。'],
			[{ id: 'nature', name: '自然', count: 1644 }],
		)
		expect(prompt).toContain('nature｜自然')
		expect(prompt).toContain('1644')
		expect(prompt).toContain('段落 0')
		expect(prompt).toContain('段落 1')
		expect(prompt).toContain('雷声滚过屋檐')
	})

	it('限制 chapter 数量并忽略同段落重复 during', () => {
		const reply = JSON.stringify({
			ambiences: [
				{ category: 'nature', query: '雨声', position: 'chapter', volume: 0.2 },
				{ category: 'nature', query: '风声', position: 'chapter', volume: 0.2 },
				{ category: 'nature', query: '雷声', position: 'chapter', volume: 0.2 },
				{ category: 'nature', query: '雨声', position: 'during', paragraph: 0, volume: 0.2 },
				{ category: 'nature', query: '风声', position: 'during', paragraph: 0, volume: 0.2 },
			],
		})
		const result = parseAudiobookAmbienceResult(reply, categories, paragraphCount)
		expect(result?.filter((item) => item.position === 'chapter')).toHaveLength(2)
		expect(result?.filter((item) => item.position === 'during')).toHaveLength(1)
	})
})

describe('buildAudiobookSegmentUserPrompt - 有声书全量情绪与音效目录', () => {
	it('注入全量情绪列表与 sounddino 音效分类', () => {
		const prompt = buildAudiobookSegmentUserPrompt(
			['雨夜，张三推门而入。'],
			0,
			[{ name: '张三', aliases: ['三哥'] }],
			{
				emotions: ['平静', '紧张', '温柔'],
				sfxCategories: [{ id: 'nature', name: '自然', count: 1644 }],
			},
		)
		expect(prompt).toContain('全量情绪分类')
		expect(prompt).toContain('平静、紧张、温柔')
		expect(prompt).toContain('nature｜自然')
		expect(prompt).toContain('sfx.category')
	})

	it('系统提示词要求输出检索词、情绪置信度并限制候选数量', () => {
		expect(AUDIOBOOK_SEGMENT_ENHANCE_SYSTEM_PROMPT).toContain('emotionConfidence')
		expect(AUDIOBOOK_SEGMENT_ENHANCE_SYSTEM_PROMPT).toContain('query')
		expect(AUDIOBOOK_SEGMENT_ENHANCE_SYSTEM_PROMPT).toContain('最多 3 项')
	})
})

describe('parseAudiobookEmotionFillResult - 情绪语调补全', () => {
	it('解析标准 JSON 输出', () => {
		const reply = JSON.stringify({
			segments: [
				{ index: 0, emotion: '平静', tone: '自然', speed: 5 },
				{ index: 1, emotion: '愤怒', tone: '急促', speed: 7 },
			],
		})
		const result = parseAudiobookEmotionFillResult(reply)
		expect(result.size).toBe(2)
		expect(result.get(0)).toEqual({ emotion: '平静', tone: '自然', speed: 5 })
	})

	it('忽略非法编号与空条目', () => {
		const reply = '{"segments":[{"index":-1,"emotion":"平静"},{"index":2,"emotion":"","tone":""},{"index":3,"tone":"温柔"}]}'
		const result = parseAudiobookEmotionFillResult(reply)
		expect(result.size).toBe(1)
		expect(result.get(3)).toEqual({ tone: '温柔' })
	})

	it('响应被截断时尽量提取已完成片段', () => {
		const reply = '{"segments":[{"index":0,"emotion":"平静","tone":"自然","speed":5},{"index":1,"emotion":"温'
		const result = parseAudiobookEmotionFillResult(reply)
		expect(result.get(0)?.emotion).toBe('平静')
	})

	it('无有效 JSON 时返回空 Map', () => {
		expect(parseAudiobookEmotionFillResult('无法解析').size).toBe(0)
	})
})

describe('buildAudiobookEmotionFillUserPrompt - 情绪语调补全提示词', () => {
	it('注入情绪/语调候选与待补充片段', () => {
		const prompt = buildAudiobookEmotionFillUserPrompt(
			[{ index: 0, speaker: '旁白', type: 'narration', text: '夜色渐深。' }],
			['平静', '温柔'],
			['自然', '低沉'],
		)
		expect(prompt).toContain('平静、温柔')
		expect(prompt).toContain('自然、低沉')
		expect(prompt).toContain('【片段 0】')
		expect(prompt).toContain('夜色渐深。')
	})
})

describe('parseSfxEmotionResult - 音效情感标注', () => {
	const emotions = ['平静', '紧张', '温馨', '悲伤']

	it('解析标准 JSON 输出', () => {
		const reply = JSON.stringify({
			tags: [
				{ id: 'a', emotion: '紧张' },
				{ id: 'b', emotion: '温馨' },
			],
		})
		const result = parseSfxEmotionResult(reply, emotions)
		expect(result.size).toBe(2)
		expect(result.get('a')).toBe('紧张')
		expect(result.get('b')).toBe('温馨')
	})

	it('超出词表的近似词按包含关系收敛，无法识别的音效不写标签', () => {
		const reply = '{"tags":[{"id":"a","emotion":"紧张不安"},{"id":"b","emotion":"史诗感"}]}'
		const result = parseSfxEmotionResult(reply, emotions)
		expect(result.get('a')).toBe('紧张')
		expect(result.has('b')).toBe(false)
	})

	it('响应被截断时尽量提取已完成条目', () => {
		const reply = '{"tags":[{"id":"a","emotion":"紧张"},{"id":"b","emo'
		const result = parseSfxEmotionResult(reply, emotions)
		expect(result.get('a')).toBe('紧张')
	})

	it('无有效 JSON 时返回空 Map', () => {
		expect(parseSfxEmotionResult('无法解析', emotions).size).toBe(0)
	})
})

describe('buildSfxEmotionUserPrompt - 音效情感标注提示词', () => {
	it('注入可选情感与音效列表', () => {
		const prompt = buildSfxEmotionUserPrompt(
			[{ id: 'a', name: '暴雨雷鸣', category: '自然' }],
			['紧张', '宁静'],
		)
		expect(prompt).toContain('紧张、宁静')
		expect(prompt).toContain('id=a｜名称：暴雨雷鸣｜分类：自然')
	})
})

describe('parseAudiobookAmbienceCandidateResult - 环境音候选区域', () => {
	const emotions = ['紧张', '温馨', '悲伤']

	it('解析标准 JSON 并丢弃越界段落', () => {
		const reply = JSON.stringify({
			regions: [
				{ paragraph: 1, emotion: '紧张', query: '雷声', reason: '一声惊雷' },
				{ paragraph: 9, emotion: '温馨', query: '篝火' },
				{ paragraph: 2, emotion: '', query: '' },
			],
		})
		const result = parseAudiobookAmbienceCandidateResult(reply, emotions, 5)
		expect(result).toHaveLength(1)
		expect(result?.[0]).toEqual({
			paragraph: 1,
			emotion: '紧张',
			query: '雷声',
			reason: '一声惊雷',
		})
	})

	it('非法情绪丢弃，重复候选自动去重', () => {
		const reply = '{"regions":[{"paragraph":0,"emotion":"史诗","query":"风声"},{"paragraph":0,"emotion":"悲伤","query":"风声"}]}'
		const result = parseAudiobookAmbienceCandidateResult(reply, emotions, 3)
		expect(result).toHaveLength(1)
		expect(result?.[0].emotion).toBe('悲伤')
	})

	it('没有候选段落时返回 null', () => {
		expect(parseAudiobookAmbienceCandidateResult('{"regions":[]}', emotions, 3)).toBeNull()
		expect(parseAudiobookAmbienceCandidateResult('无法解析', emotions, 3)).toBeNull()
	})
})

describe('buildAudiobookAmbienceCandidateUserPrompt - 环境音候选提示词', () => {
	it('注入情绪候选与段落正文', () => {
		const prompt = buildAudiobookAmbienceCandidateUserPrompt(
			[{ index: 0, emotion: '紧张', tone: '急促', text: '雨点砸在窗上。' }],
			['紧张', '宁静'],
		)
		expect(prompt).toContain('紧张、宁静')
		expect(prompt).toContain('【段落 0】情绪：紧张·急促')
		expect(prompt).toContain('雨点砸在窗上。')
	})

	it('注入已有环境音，避免重复推荐', () => {
		const prompt = buildAudiobookAmbienceCandidateUserPrompt(
			[],
			['紧张'],
			['- 段落 2：雨声'],
		)
		expect(prompt).toContain('【已有环境音】')
		expect(prompt).toContain('- 段落 2：雨声')
	})
})
