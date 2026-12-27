// ============================================================
// 大事记事件配图生成 — 以事件描述 + 涉及角色信息拼接提示词，
// 优先使用角色已生成的图片（全身/半身/头像）作为图生图参考
// ============================================================
import type { NovelEvent, CharacterInfo } from "../types";
import type { AvatarConfig } from "../types";
import {
	findCharacterReferenceImage,
	generateImage,
} from "./avatarGenerator";
import type { AvatarProgress } from "./avatarGenerator";
import { logger } from "./logger";

/** 尺寸取整到 8 的倍数（与生成服务的尺寸约束一致） */
function roundTo8(value: number): number {
	return Math.max(64, Math.round(value / 8) * 8);
}

/** 事件配图输出 JPEG 长边上限（与头像/封面量级一致，控制 data URL 体积） */
export const EVENT_IMAGE_MAX_SIDE = 512;

/** 事件描述进入提示词的最大长度 */
const EVENT_DESC_MAX_CHARS = 240;

/** 性别 → 英文人物描述词 */
const GENDER_PERSON: Record<string, string> = {
	male: "man",
	female: "woman",
	other: "person",
};

/**
 * 从涉及角色中选取事件配图的图生图参考图：
 * 按涉及顺序取第一个已有生成图的角色，保证主要角色外形一致
 */
export function findEventReferenceImage(characters: CharacterInfo[]): string | null {
	for (const character of characters) {
		const reference = findCharacterReferenceImage(character);
		if (reference) return reference;
	}
	return null;
}

/**
 * 拼接事件配图提示词：
 * 画风基底（封面风格，场景化）→ 涉及角色外貌 → 事件场景描述 → 构图
 */
export function buildEventIllustrationPrompt(
	event: Pick<NovelEvent, "title" | "description">,
	characters: CharacterInfo[],
	stylePrompt: string,
): string {
	const parts: string[] = [stylePrompt.trim()];

	// 涉及角色外貌（让画面中的人物与角色档案一致）
	const characterParts = characters
		.map((c) => {
			const person = GENDER_PERSON[c.gender] ?? "person";
			const traits = [c.age, c.appearance, c.identity].map((v) => v?.trim()).filter(Boolean);
			return traits.length > 0 ? `${person} (${c.name.trim()}): ${traits.join(", ")}` : "";
		})
		.filter(Boolean);
	if (characterParts.length > 0) parts.push(`characters in the scene — ${characterParts.join("; ")}`);

	// 事件场景：描述为主，标题补充
	const description = (event.description ?? "").trim().slice(0, EVENT_DESC_MAX_CHARS);
	if (description) parts.push(`scene: ${description}`);
	const title = (event.title ?? "").trim();
	if (title && !description) parts.push(`scene about: ${title}`);

	parts.push(
		"story illustration, wide cinematic scene composition in landscape orientation, key moment of the event, characters interacting naturally with the environment, dramatic lighting, atmospheric depth, high detail",
	);

	return parts.filter(Boolean).join(", ");
}

/** 事件配图生成入参 */
export interface EventIllustrationParams {
	event: Pick<NovelEvent, "title" | "description">;
	/** 涉及角色列表（用于提示词与图生图参考） */
	characters: CharacterInfo[];
	/** 负向提示词基底（取自头像配置） */
	negativePrompt: string;
	seed?: number;
	steps?: number;
	cfgScale?: number;
}

/**
 * 生成事件配图：横版 3:2 场景插图；
 * 涉及角色已有生成图时自动使用图生图，保证人物长相与角色头像一致
 */
export async function generateEventIllustration(
	config: AvatarConfig,
	params: EventIllustrationParams,
	onProgress?: (progress: AvatarProgress) => void,
): Promise<{ dataUrl: string; referenceUsed: boolean }> {
	const base = Math.min(config.width, config.height);
	const baseSize = roundTo8(Number.isFinite(base) && base > 0 ? base : 512);
	const referenceImage = findEventReferenceImage(params.characters);
	const prompt = buildEventIllustrationPrompt(params.event, params.characters, config.coverStylePrompt);
	// 配图为场景插图：追加排除纯头像/单人特写类结果
	const negativePrompt = [
		params.negativePrompt.trim(),
		"headshot, close-up portrait only, vertical composition, portrait orientation, text, watermark",
	]
		.filter(Boolean)
		.join(", ");
	logger.info("[EventIllustration]", "开始生成事件配图", {
		title: params.event.title,
		characters: params.characters.map((c) => c.name),
		referenceUsed: Boolean(referenceImage),
	});
	const result = await generateImage(
		config,
		{
			prompt,
			negativePrompt,
			seed: params.seed ?? -1,
			width: roundTo8((baseSize * 3) / 2),
			height: baseSize,
			steps: params.steps ?? config.steps,
			cfgScale: params.cfgScale ?? config.cfgScale,
			aspectRatio: "3:2",
			outputMaxSide: EVENT_IMAGE_MAX_SIDE,
			referenceImageDataUrl: referenceImage ?? undefined,
		},
		onProgress,
	);
	return { dataUrl: result.dataUrl, referenceUsed: Boolean(referenceImage) };
}
