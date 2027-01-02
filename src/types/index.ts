// ============================================================
// 类型定义
// ============================================================

/** 小说连载状态 */
export type NovelStatus = "ongoing" | "completed";

/** 小说信息可编辑字段 */
export interface NovelMetaPatch {
	name?: string;
	author?: string;
	description?: string;
	status?: NovelStatus;
	/** 封面（压缩后的 data URL） */
	cover?: string;
	/** 小说标签 */
	tags?: string[];
}

/** 已导入的小说 */
export interface Novel {
	id: string;
	bookId?: number; // 按导入顺序分配的序号（1开始），由 store 自动分配
	name: string;
	author?: string; // 添加可选的作者字段
	/** 小说简介 */
	description?: string;
	/** 连载状态（缺省视为连载中） */
	status?: NovelStatus;
	/** 封面（压缩后的 data URL） */
	cover?: string;
	/** 小说标签 */
	tags?: string[];
	fullText: string;
	/** 自动检测的小说语言（zh 中文 / en 英文），缺省按中文处理 */
	language?: "zh" | "en";
	importedAt: number; // timestamp
	lastCacheSaveTime?: number; // 最后缓存保存时间
	chapters: Array<{
		title: string;
		content: string;
	}>;
}

/** 小说更新标记：导入新版本替换后，记录针对新内容的待分析事项 */
export interface NovelUpdateMark {
	/** 最近一次更新替换的时间戳 */
	updatedAt: number;
	/** 更新前章节数（不含分卷） */
	previousChapterCount: number;
	/** 更新后章节数（不含分卷） */
	chapterCount: number;
	/** 新增章节标题 */
	addedChapterTitles: string[];
	/** 内容有变更的章节标题 */
	modifiedChapterTitles: string[];
	/** 已移除章节标题 */
	removedChapterTitles: string[];
	/** 尚未分析大事记的章节标题（新增 + 内容变更） */
	pendingEventChapters: string[];
	/** 尚未分析角色的章节标题（新增 + 内容变更） */
	pendingCharacterChapters: string[];
	/** 用户已关闭角色页的更新提示条 */
	characterBannerDismissed?: boolean;
	/** 用户已关闭大事记页的更新提示条 */
	eventBannerDismissed?: boolean;
}

/** 章节 */
export interface Chapter {
	id: number;
	title: string;
	startIndex: number;
	endIndex: number;
	content: string;
	isVolume?: boolean;
	parentId?: number;
}

/** API 请求格式 */
export type ApiFormat = "openai" | "anthropic";

/** 云端 API 线路：公共（按量付费）与厂商套餐线路 */
export type AIRouteId = "public" | "token-plan" | "coding-plan";

/** AI 模型配置 */
export interface AIConfig {
	baseURL: string;
	apiKey: string;
	model: string;
	customHeaders: Record<string, string>;
	maxCharsPerRequest: number;
	enableLogging: boolean;
	/** API 请求格式（默认 openai） */
	apiFormat?: ApiFormat;
	/** 当前线路（仅支持多线路的厂商可选，默认 public） */
	route?: AIRouteId;
}

/** 错误类型 */
type ErrorType = "typo" | "format" | "grammar" | "punctuation" | "variant" | "network";

/** TTS 语音引擎：cloud = 小米 MiMo API，local = 本地内置模型，external = 外部 OpenAI 兼容 TTS 服务 */
export type TTSProvider = "cloud" | "local" | "external";

/** 本地 TTS 后端：base = llama.cpp（参考音频克隆），voicedesign = CrispASR（文字音色描述） */
export type LocalTTSEngine = "qwen3-base" | "qwen3-voicedesign";

/** TTS 语音朗读配置 */
export interface TTSConfig {
	enabled: boolean;
	/** 语音引擎（默认 cloud，兼容旧配置） */
	provider: TTSProvider;
	/** 本地引擎（provider 为 local 时生效） */
	localEngine: LocalTTSEngine;
	voice: string;
	speed: number;
	volume: number;
	apiKey: string;
	baseUrl: string;
	characterVoices: Record<string, string>;
	audioCacheEnabled: boolean;
	audioCachePersistent: boolean;
	dialect: string;
	// ── 本地 Qwen3-TTS 配置 ──
	/** 主模型路径（Qwen3-TTS-12Hz-1.7B-Base-*.gguf） */
	localModelPath: string;
	/** 配套 mmproj 路径（必需） */
	localMmprojPath: string;
	/** llama-server 可执行文件路径（留空自动检测） */
	localBinaryPath: string;
	/** 音色参考音频路径（wav/mp3，可留空） */
	localSpeakerRefPath: string;
	/** 合成语言（zh/en/ja/ko/de/fr/ru/pt/es/it） */
	localLanguage: string;
	/** GPU 加速层数（-1 = 全部） */
	localGpuLayers: number;
	/** 使用本地情感分析模型（离线；替代 AI 做段落情感/语调标注） */
	localEmotionEnabled?: boolean;
	/** 本地分析时跨段追踪对话角色，减少无标记对白被判为旁白 */
	localSpeakerTrackingEnabled?: boolean;
	/** 本地整段朗读时随朗读滚动预分析，避免等待全章分析完成 */
	localRollingAnalysisEnabled?: boolean;
	// ── 本地 VoiceDesign（CrispASR）──
	/** VoiceDesign talker GGUF 路径 */
	voiceDesignModelPath: string;
	/** 配套 tokenizer/codec GGUF 路径 */
	voiceDesignCodecPath: string;
	/** crispasr 可执行文件路径（留空自动检测） */
	voiceDesignBinaryPath: string;
	/** 音色描述（自然语言，VoiceDesign 必填） */
	voiceDesignInstruct: string;
	// ── 外部 OpenAI 兼容 TTS 服务 ──
	/** 服务根地址，例如 http://127.0.0.1:5005/v1 */
	externalTtsBaseUrl: string;
	/** 服务 API Key（可选） */
	externalTtsApiKey: string;
	/** 模型名（可选，透传给服务） */
	externalTtsModel: string;
	/** 默认/旁白音色（透传给服务） */
	externalTtsVoice: string;
	/** 男性角色音色 */
	externalTtsMaleVoice: string;
	/** 女性角色音色 */
	externalTtsFemaleVoice: string;
	/** 是否透传 <laugh> 等情感标签（关闭时移除） */
	externalTtsEmotionTags: boolean;
	/** 音色/风格描述（可选，透传为 instructions） */
	externalTtsInstructions: string;
	/** 合成语言 */
	externalTtsLanguage: string;
	// ── 小米 MiMo 云端 TTS 音色模式 ──
	/** 预置音色（默认）、文本音色设计（mimo-v2.5-tts-voicedesign）或音色复刻（mimo-v2.5-tts-voiceclone） */
	cloudVoiceMode?: "preset" | "voicedesign" | "voiceclone";
	/** 音色复刻的全局参考音频路径（mp3/wav，角色自带参考音频时优先使用角色参考） */
	cloudCloneRefPath?: string;
}

/** 校对引擎配置 */
export interface ProofreadConfig {
	enableParallelProcessing: boolean;
	maxConcurrentBatches: number;
	/** 熄屏模式：Android 端校对期间启动前台服务并持有 WakeLock，锁屏后继续检测 */
	keepAwakeOnScreenOff: boolean;
}

/** 单个检测错误 */
export interface ProofreadError {
	id: string;
	startIndex: number;
	endIndex: number;
	errorType: ErrorType;
	suggestion: string;
	originalText: string;
	/** AI 建议的修正文本（用于替换） */
	correctedText: string;
	applied: boolean;
	skipped: boolean;
}

/** 段落检测结果 */
export interface ParagraphResult {
	paragraphIndex: number;
	originalText: string;
	errors: ProofreadError[];
	status: "pending" | "checking" | "done" | "error";
	errorMessage?: string;
	/** 段落合并建议（AI 判定此段落应与下一段合并） */
	mergeSuggestion?: MergeSuggestion;
}

/** 段落合并建议 */
export interface MergeSuggestion {
	/** 建议合并的目标段落索引（与当前段落合并） */
	targetParagraphIndex: number;
	/** AI 给出的合并原因 */
	reason: string;
	/** 是否已被采纳 */
	applied: boolean;
}

/** 检测粒度 */
export type CheckGranularity = "paragraph" | "chapter" | "line";

/** AI 模型提供商 */
export type AIProvider =
	| "openai"
	| "deepseek"
	| "siliconflow"
	| "mimo"
	| "qwen"
	| "glm"
	| "hunyuan"
	| "minimax"
	| "openrouter"
	| "lmstudio"
	| "ollama"
	| "vllm"
	| "custom";

/** 校对任务队列项 */
export interface ProofreadQueueItem {
	id: string;
	chapterId: number;
	chapterTitle: string;
	novelId: string;
	status: "pending" | "running" | "done" | "error";
	errorMessage?: string;
	startTime?: number;
	endTime?: number;
}

/** 校对进度记录 */
export interface ProofreadProgress {
	novelId: string;
	chapterId: number;
	lastParagraphIndex: number; // 上次校对到的段落索引
	completed: boolean; // 是否已完成
	updatedAt: number;
}

/** 词典词条：忽略（校对跳过）或替换（可一键应用到全文） */
export interface DictionaryWord {
	word: string;
	type: "ignore" | "replace";
	/** 替换目标文本（type 为 replace 时必填） */
	replacement?: string;
}

// ============================================================
// 本地大模型类型
// ============================================================

/** 模型来源 */
export type ModelSource = "cloud" | "local-external" | "local-builtin";

/** 模型任务类型：通用指令模型 / 纠错专用微调模型 */
export type ModelTaskType = "general" | "correction";

/** 本地模型配置 */
export interface LocalModelConfig {
	/** 模型来源 */
	modelSource: ModelSource;
	/** 外部服务地址（Ollama / LM Studio） */
	externalEndpoint: string;
	/** 外部服务 API Key（LM Studio 等启用鉴权时必填，留空则不携带） */
	externalApiKey: string;
	/** 外部服务模型名称 */
	externalModel: string;
	/** 内置模型文件路径 */
	builtinModelPath: string;
	/** 内置模型上下文长度 */
	builtinContextSize: number;
	/** GPU 加速层数（-1 为自动） */
	gpuLayers: number;
	/** 是否启用本地模型 */
	enabled: boolean;
	/** 用户手动覆盖的模型类型标签，key 为 `${来源}:${模型标识}`，未配置时自动推断 */
	modelTypeOverrides?: Record<string, ModelTaskType>;
}

/** 本地模型状态 */
export interface LocalModelState {
	/** 服务状态 */
	status: "idle" | "connecting" | "ready" | "error" | "loading";
	/** 已发现的模型列表 */
	availableModels: string[];
	/** 当前加载的模型 */
	loadedModel: string | null;
	/** 错误信息 */
	errorMessage: string | null;
}

/** API 使用统计 */
export interface APIUsage {
	totalRequests: number;
	successfulRequests: number;
	failedRequests: number;
	totalTokens: number; // 保留兼容性，等于 inputTokens + outputTokens
	inputTokens: number; // 输入 token（prompt tokens）
	outputTokens: number; // 输出 token（completion tokens）
	totalDuration: number; // 总耗时（毫秒）
	minDuration: number; // 最小耗时（毫秒）
	maxDuration: number; // 最大耗时（毫秒）
	lastReset: number;
	providerStats: Record<string, {
		requests: number;
		success: number;
		failure: number;
		tokens: number; // 保留兼容性
		inputTokens: number;
		outputTokens: number;
		duration: number; // 总耗时（毫秒）
		minDuration: number; // 最小耗时（毫秒）
		maxDuration: number; // 最大耗时（毫秒）
	}>;
	/** 按日期统计（key 为 YYYY-MM-DD 格式） */
	dailyStats: Record<string, {
		requests: number;
		success: number;
		failure: number;
		inputTokens: number;
		outputTokens: number;
		duration: number; // 总耗时（毫秒）
		minDuration: number; // 最小耗时（毫秒）
		maxDuration: number; // 最大耗时（毫秒）
		providerStats: Record<string, {
			requests: number;
			success: number;
			failure: number;
			inputTokens: number;
			outputTokens: number;
			duration: number; // 总耗时（毫秒）
			minDuration: number; // 最小耗时（毫秒）
			maxDuration: number; // 最大耗时（毫秒）
		}>;
	}>;
}

/** 小说分类类型 */
export type NovelCategory =
	| "xuanhuan" // 玄幻
	| "dushi" // 都市
	| "kehuan" // 科幻
	| "wuxia" // 武侠
	| "xianxia" // 仙侠
	| "lishi" // 历史
	| "love" // 言情
	| "shentan" // 悬疑
	| "dongman" // 动漫
	| "qita"; // 其他

/** 角色类型枚举 */
export type CharacterRole =
	| "protagonist" // 男主
	| "heroine" // 女主
	| "antagonist" // 反派
	| "supportingMale" // 男配
	| "supportingFemale" // 女配
	| "mentor" // 导师
	| "rival" // 对手
	| "loveInterest" // 爱慕对象
	| "family" // 家人
	| "friend" // 朋友
	| "narrator" // 旁白
	| "npc"; // NPC

/** 头像生成服务类型 */
export type AvatarServiceType = "comfyui" | "localdream" | "nightmare";

/** 生成画面类型：头像 / 半身 / 全身 / 三视图 */
export type AvatarShotType = "portrait" | "halfBody" | "fullBody" | "threeView";

/** 角色头像生成配置（远程 ComfyUI / LocalDream / Nightmare） */
export interface AvatarConfig {
	service: AvatarServiceType;
	/** 服务地址，如 http://192.168.1.100:8188、http://127.0.0.1:8081 或 http://192.168.1.6:8820 */
	endpoint: string;
	/** 写实画风提示词前缀 */
	stylePrompt: string;
	/** 反向提示词 */
	negativePrompt: string;
	/** 小说封面风格提示词前缀 */
	coverStylePrompt: string;
	steps: number;
	cfgScale: number;
	/** 基准尺寸（短边），其余画面类型按比例自动换算宽高 */
	width: number;
	height: number;
	/** 默认画面类型 */
	shotType: AvatarShotType;
	/** 固定种子，-1 表示每次随机 */
	seed: number;
	/** ComfyUI 默认工作流使用的 Checkpoint 名称，留空自动选用首个可用模型 */
	comfyCheckpoint: string;
	/** ComfyUI 自定义 API 格式工作流模板（JSON，可含 {{prompt}} 等占位符） */
	comfyWorkflowJson: string;
	/** LocalDream 采样调度器 */
	localDreamScheduler: string;
	/** Nightmare API 访问令牌（设置 → 高级 → API） */
	nightmareToken: string;
	/** Nightmare 模型 ID，留空自动选用首个已安装图像模型 */
	nightmareModel: string;
}

/** 角色信息 */
export interface CharacterInfo {
	id: string;
	name: string;
	gender: "male" | "female" | "other";
	/** 角色头像（data URL，由头像生成服务生成） */
	avatar?: string;
	/** 各画面类型已生成的图片（data URL），用于其他画面类型图生图时作为参考 */
	avatarShots?: Partial<Record<AvatarShotType, string>>;
	role?: CharacterRole; // 角色类型
	age?: string; // 年龄描述（如：20多岁、中年、年过半百等）
	appearance?: string; // 外貌特征（身高、体型、面容、穿着风格等）
	identity?: string; // 身份职业（如：剑客、商人、书生、将军等）
	socialStatus?: string; // 社会地位（如：贵族、平民、江湖高手等）
	personality?: string; // 核心性格特质（如：沉稳内敛、开朗活泼等）
	background?: string; // 出身背景（如：名门望族、寒门子弟、孤儿等）
	characterArc?: string; // 角色弧光（成长变化、内心转变等）
	notes?: string; // 人物小传（整合各维度信息的完整描述）
	voice?: string; // 为该角色指定的音色
	voiceDesignPrompt?: string; // 音色设计描述，用于TTS情感朗读
	/** CrispASR 生成并由用户保留的 Base TTS 参考音频绝对路径 */
	localVoiceRefPath?: string;
	dialect?: string; // 方言：东北话/四川话/河南话/粤语/台湾腔/吴语等
	aliases?: string[]; // 别称列表，如"我"、"主角"等
	relationTerms?: string[]; // 关系代称列表，如"老婆"、"老公"等
	order?: number; // 自定义排序顺序
	majorEvents?: string; // 角色大事件分析（全文经历总结）
}

/** 小说大事记事件 */
export interface NovelEvent {
	id: string;
	title: string;
	description: string;
	timeOrder: number; // 时间顺序（故事时间线，数字越小越早）
	chapterOrder: number; // 行文顺序（阅读顺序/章节顺序，数字越小越早出现）
	timeInfo: string; // 具体时间描述（如：第一章、三年后、清晨等）
	chapter: string; // 发生章节（如：第1章、第一章）
	volume?: string; // 所属分卷标题（如：第一卷·风起，无分卷时为空）
	involvedCharacterIds: string[]; // 涉及的角色ID列表
	/** 事件配图（data URL，由图片生成服务依据事件描述与涉及角色生成） */
	image?: string;
}

/** 剧本块类型 */
type ScriptBlockType = "scene-header" | "action" | "dialogue" | "narration" | "transition";

/** 剧本块 */
export interface ScriptBlock {
	type: ScriptBlockType;
	text: string;
	character?: string;
	emotion?: string;
	tone?: string;
}

/** 场景时间信息 */
interface SceneTime {
	period: string;   // 标准化时段：清晨/上午/正午/下午/黄昏/傍晚/夜间/深夜/凌晨
	detail?: string;  // 可选，自然/环境描写（≤12字）
}

/** 场景地点信息 */
interface SceneLocation {
	scope: string;   // 内景/外景/内外
	name: string;    // 具体地点名称
}

/** 场景氛围信息 */
interface SceneAtmosphere {
	tag: string;       // 核心氛围词（≤4字）
	intensity: string; // 氛围强度：弱/中/强
}

/** 剧本场景 */
export interface ScriptScene {
	title: string;
	time: SceneTime;
	location: SceneLocation;
	atmosphere: SceneAtmosphere;
	blocks: ScriptBlock[];
}

/** 剧本 JSON 结构 */
export interface ScriptJSON {
	scenes: ScriptScene[];
	characters: string[];
}

/** 人物关系类型枚举 */
export type RelationType =
	| "couple" // 夫妻
	| "father-son" // 父子
	| "father-daughter" // 父女
	| "mother-son" // 母子
	| "mother-daughter" // 母女
	| "brother" // 兄弟
	| "sister" // 姐妹
	| "brother-sister" // 兄妹
	| "sister-brother" // 姐弟
	| "mother-daughter-in-law" // 婆媳（婆婆与儿媳）
	| "father-daughter-in-law" // 公媳（公公与儿媳）
	| "mother-son-in-law" // 岳母女婿
	| "father-son-in-law" // 翁婿（岳父与女婿）
	| "co-parents-male" // 亲家公
	| "co-parents-female" // 亲家母
	| "lover" // 恋人
	| "ex-lover" // 前任
	| "classmate" // 同学
	| "friend" // 朋友
	| "bestie" // 闺蜜
	| "rival" // 竞争对手
	| "arch-enemy" // 宿敌
	| "enemy" // 仇人
	| "master-disciple" // 师徒
	| "teacher-student" // 师生
	| "employer-employee" // 上下级
	| "colleague" // 同事
	| "neighbor" // 邻居
	| "relative" // 亲戚
	| "stranger" // 陌生人
	| "other"; // 其他

/** 角色扮演消息的一个分支版本（编辑/重新生成产生） */
export interface RoleplayBranch {
	/** 用户输入内容（assistant 分支与对应用户输入相同） */
	content: string;
	/** 该分支下 AI 的回复链 */
	replies: RoleplayMessage[];
	createdAt: number;
}

/** 角色扮演消息 */
export interface RoleplayMessage {
	id: string;
	/** user = 用户发言；assistant = 扮演角色的回复 */
	role: "user" | "assistant";
	/** assistant 消息对应的扮演角色 ID（user 消息为空） */
	characterId?: string;
	content: string;
	timestamp: number;
	/** 用户消息被编辑前的原始内容（存在即表示该消息被编辑过，用于查看修改前后） */
	originalContent?: string;
	/** 用户消息被编辑前，其输入对应的后续回复链（编辑保存时保留旧回复，用于查看修改前的完整对话） */
	originalReplies?: RoleplayMessage[];
	/** 分支列表：包含当前激活分支在内的所有版本（按创建顺序） */
	branches?: RoleplayBranch[];
	/** 当前激活分支索引（指向 branches） */
	activeBranch?: number;
	/** 群聊轮次标识：同一次 AI 请求生成的多条发言共享一个 turnId（用于 UI 轮次分组） */
	turnId?: string;
	/** 发言在本轮中的顺序（0-based，按 AI 实际输出顺序记录，不重排） */
	turnOrder?: number;
}

/** 角色扮演会话 */
export interface RoleplaySession {
	id: string;
	novelId: string;
	/** 扮演的角色 ID */
	characterId: string;
	/** 用户扮演的角色 ID（缺省表示用户是局外人/旁观者） */
	userCharacterId?: string;
	/** 群聊在场角色 ID 列表（持久化；含主角色，不含用户扮演角色；有序，新邀请的排前） */
	presentCharacterIds: string[];
	/** 剧情位置：章节索引 */
	chapterIndex: number;
	/** 会话标题 */
	title: string;
	messages: RoleplayMessage[];
	createdAt: number;
	updatedAt: number;
}

/** 人物关系 */
export interface CharacterRelationship {
	id: string;
	novelId: string;
	sourceId: string; // 关系源角色ID
	targetId: string; // 关系目标角色ID
	relationType?: RelationType[]; // 双人关系类型（可多个）
	customRelationType?: string; // 自定义关系类型（包含 "other" 时使用）
	sourceNickname: string[]; // 源角色对目标角色的称呼（可多个）
	targetNickname: string[]; // 目标角色对源角色的称呼（可多个）
}

/** 阅读背景类型 */
export type ReadingBackground =
	/** 跟随应用主题（深色主题用深色阅读面，亮色主题用米色） */
	| "auto"
	| "white"
	| "cream"
	| "sepia"
	| "mint"
	| "sky"
	| "lavender"
	| "peach"
	| "sage"
	| "slate"
	| "dark"
	| "custom"
	| "image";

/** 小说世界观 */
export interface NovelWorldbuilding {
	/** 世界背景类型（如：玄幻世界、科幻未来、古代王朝、现代都市等） */
	worldType: string;
	/** 时代背景描述（如：架空古代、近未来、星际时代、中世纪等） */
	eraDescription: string;
	/** 地理环境（如：大陆格局、气候特征、重要地点等） */
	geography: string;
	/** 社会结构（如：政治体制、阶级划分、权力体系等） */
	socialStructure: string;
	/** 力量体系（如：修炼体系、魔法体系、科技水平等，无则为空） */
	powerSystem: string;
	/** 文明文化（如：种族、文化习俗、宗教信仰、语言等） */
	civilization: string;
	/** 历史背景（如：重大历史事件、传说、纪元等） */
	history: string;
	/** 核心设定（如：世界运行规则、特殊法则等） */
	coreSettings: string;
	/** 完整世界观描述（AI 综合生成的概述） */
	description: string;
}
