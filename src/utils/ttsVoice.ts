// ============================================================
// TTS 音色选择工具
// ============================================================
import type { CharacterInfo, TTSConfig } from "../types";

/** 音色描述快捷预设（本地 VoiceDesign 与 MiMo 云端音色设计共用） */
export const VOICE_DESIGN_PRESETS = [
	{ label: "温柔女声", value: "温柔、清澈的年轻女性声音，语速舒缓，适合小说叙述。" },
	{ label: "沉稳男声", value: "低沉、沉稳的中年男性声音，语速适中，适合历史与悬疑叙述。" },
	{ label: "少年音", value: "清亮、活泼的少年声音，语气自然，略带朝气。" },
	{ label: "纪录片旁白", value: "专业纪录片旁白，声音厚实、吐字清晰、节奏平稳。" },
	{ label: "评书", value: "传统评书先生，声音洪亮、抑扬顿挫、富有戏剧张力。" },
];

/** MiMo 预置音色（value 为接口音色 id，label 含性别标注） */
export const MIMO_VOICE_OPTIONS = [
	{ value: "冰糖", label: "冰糖（女）" },
	{ value: "茉莉", label: "茉莉（女）" },
	{ value: "苏打", label: "苏打（男）" },
	{ value: "白桦", label: "白桦（男）" },
	{ value: "Mia", label: "Mia（女英）" },
	{ value: "Chloe", label: "Chloe（女英）" },
	{ value: "Milo", label: "Milo（男英）" },
	{ value: "Dean", label: "Dean（男英）" },
];

/** MiMo 有效音色 id（含默认音色），请求前校验与音色回退使用 */
export const MIMO_VALID_VOICES = ["mimo_default", ...MIMO_VOICE_OPTIONS.map((option) => option.value)];

/**
 * 外部 OpenAI 兼容服务按性别选择音色。
 * 未匹配到性别时使用默认/旁白音色。
 */
export function externalVoiceForGender(
	config: TTSConfig,
	gender?: "male" | "female" | "other" | null,
): string {
	if (gender === "male") {
		return config.externalTtsMaleVoice.trim() || "长乐";
	}
	if (gender === "female") {
		return config.externalTtsFemaleVoice.trim() || "白芷";
	}
	return config.externalTtsVoice.trim() || config.externalTtsMaleVoice.trim() || "长乐";
}

/**
 * 构造 VoiceDesign 指令：在音色设计前明确补充角色的性别与年龄，
 * 确保无论音色设计来自 AI 生成还是手动填写，都能强调角色特征。
 * 没有音色设计时返回 undefined（走普通 TTS）。
 */
export function buildVoiceDesignInstruction(
	character: Pick<CharacterInfo, "gender" | "age" | "voiceDesignPrompt" | "dialect">,
): string | undefined {
	const designPrompt = character.voiceDesignPrompt?.trim();
	if (!designPrompt) return undefined;

	const parts: string[] = [];
	if (character.gender === "male") parts.push("男性");
	else if (character.gender === "female") parts.push("女性");
	const age = character.age?.trim();
	if (age) parts.push(`年龄${age}`);
	parts.push(designPrompt);
	if (character.dialect) parts.push(`说${character.dialect}`);

	return parts.join("，");
}
