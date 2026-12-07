// ============================================================
// TTS 音色选择工具
// ============================================================
import type { CharacterInfo, TTSConfig } from "../types";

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
