// ============================================================
// AI Prompt 模板与响应解析工具
// 从 aiClient.ts 拆分，原有导出路径由 aiClient 门面 re-export 保持兼容
// ============================================================
import { normalizeCJKVariants } from "./normalizeCJK";
import { ANOMALY_PROMPT_TEXT } from "./punctuationCheck";
import { buildTtsLabelReference, DIALECT_LABELS, EMOTION_LABELS, TONE_LABELS } from "./emotionLexicon";
import { NON_CHARACTER_MARKERS } from "./scriptLexicon";
import { SFX_CATEGORY_GUIDES } from "./sfxLibrary";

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
 * 从 JSON 字符串中提取指定数组字段里所有完整的对象
 * 使用花括号深度追踪，即使外层结构被截断也能提取
 */
export function extractArrayObjects(jsonStr: string, arrayFieldName: string): Record<string, unknown>[] {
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

