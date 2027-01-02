// ============================================================
// 大事记事件配图生成 — 以事件标题与内容为提示词，
// 优先使用角色已生成的图片（全身/半身/头像）压缩至 512px 作为图生图参考
// ============================================================
import type { NovelEvent, CharacterInfo } from "../types";
import type { AvatarConfig } from "../types";
import {
	compressReferenceImageDataUrl,
	findCharacterReferenceImage,
	generateImage,
} from "./avatarGenerator";
import type { AvatarProgress } from "./avatarGenerator";
import { logger } from "./logger";

/** 尺寸取整到 8 的倍数（与生成服务的尺寸约束一致） */
function roundTo8(value: number): number {
	return Math.max(64, Math.round(value / 8) * 8);
}

/** 事件配图输出 JPEG 长边上限，同时作为参考图压缩上限 */
export const EVENT_IMAGE_MAX_SIDE = 512;

/**
 * 事件配图使用角色图作参考时的去噪强度：
 * 默认 0.6 会被角色头像强烈拉回人像构图，提高到 0.9 让画面按事件场景重新绘制，
 * 仅轻量参考人物特征
 */
export const EVENT_IMAGE_REFERENCE_DENOISE = 0.9;

/** 事件描述进入提示词的最大长度 */
const EVENT_DESC_MAX_CHARS = 240;

/** 性别 → 英文人物描述词（用于提示词补充其余出场角色） */
const GENDER_PERSON: Record<string, string> = {
	male: "man",
	female: "woman",
	other: "person",
};

/** 事件配图可用的参考角色候选（已生成角色图） */
export interface EventReferenceCandidate {
	character: CharacterInfo;
	image: string;
}

/**
 * 按涉及顺序收集所有有可用生成图的角色，供用户选择谁作为图生图参考
 */
export function findEventReferenceCandidates(characters: CharacterInfo[]): EventReferenceCandidate[] {
	const candidates: EventReferenceCandidate[] = [];
	for (const character of characters) {
		const image = findCharacterReferenceImage(character);
		if (image) candidates.push({ character, image });
	}
	return candidates;
}

/**
 * 从涉及角色中选取事件配图的图生图参考图：
 * 按涉及顺序取第一个已有生成图的角色，保证主要角色外形一致
 */
export function findEventReferenceImage(characters: CharacterInfo[]): string | null {
	return findEventReferenceCandidates(characters)[0]?.image ?? null;
}

/**
 * 拼接事件配图提示词：
 * 画风基底（封面风格）→ 大事记标题 + 内容 → 其余出场角色外貌 → 构图约束
 */
export function buildEventIllustrationPrompt(
	event: Pick<NovelEvent, "title" | "description">,
	stylePrompt: string,
	extraCharacters: CharacterInfo[] = [],
): string {
	const parts: string[] = [stylePrompt.trim()];

	const title = (event.title ?? "").trim();
	const description = (event.description ?? "").trim().slice(0, EVENT_DESC_MAX_CHARS);
	if (title) parts.push(`事件标题：${title}`);
	if (description) parts.push(`事件内容：${description}`);

	// 未作为参考图推送的其他涉及角色，以文字描述补充进提示词
	const characterParts = extraCharacters
		.map((c) => {
			const name = c.name?.trim();
			if (!name) return "";
			const person = GENDER_PERSON[c.gender] ?? "person";
			const traits = [c.age, c.appearance, c.identity].map((v) => v?.trim()).filter(Boolean);
			return traits.length > 0 ? `${person} (${name}): ${traits.join(", ")}` : `${person} (${name})`;
		})
		.filter(Boolean);
	if (characterParts.length > 0) parts.push(`其他出场角色：${characterParts.join("; ")}`);

	parts.push(
		"story illustration, vertical 3:4 scene composition, cinematic full scene of the event, medium-long shot with characters inside the environment, key moment, dynamic interaction, dramatic lighting, atmospheric depth, high detail",
	);

	return parts.filter(Boolean).join(", ");
}

/** 事件配图生成入参 */
export interface EventIllustrationParams {
	event: Pick<NovelEvent, "title" | "description">;
	/** 涉及角色列表（用于提示词与图生图参考） */
	characters: CharacterInfo[];
	/** 用户确认作为图生图参考的角色 ID；未传时自动取第一个有图角色 */
	referenceCharacterId?: string;
	/** 负向提示词基底（取自头像配置） */
	negativePrompt: string;
	seed?: number;
	steps?: number;
	cfgScale?: number;
}

/**
 * 生成事件配图：竖版 3:4 场景插图；
 * 涉及角色已有生成图时自动使用图生图，保证人物长相与角色头像一致
 */
export async function generateEventIllustration(
	config: AvatarConfig,
	params: EventIllustrationParams,
	onProgress?: (progress: AvatarProgress) => void,
): Promise<{ dataUrl: string; referenceUsed: boolean }> {
	const base = Math.min(config.width, config.height);
	const baseSize = roundTo8(Number.isFinite(base) && base > 0 ? base : 512);
	// 指定参考角色时使用该角色；未指定时取第一个有图角色
	const referenceCharacter = params.referenceCharacterId
		? params.characters.find((c) => c.id === params.referenceCharacterId) ?? null
		: params.characters.find((c) => Boolean(findCharacterReferenceImage(c))) ?? null;
	const rawReferenceImage = referenceCharacter ? findCharacterReferenceImage(referenceCharacter) : null;
	// 参考图临时压缩到 512px（长边），降低图生图请求体积与耗时，且不改动角色原图
	const referenceImage = rawReferenceImage
		? await compressReferenceImageDataUrl(rawReferenceImage, EVENT_IMAGE_MAX_SIDE)
		: null;
	// 作为参考图的角色由图片承载外观，其余涉及角色以提示词补充
	const promptCharacters = referenceImage
		? params.characters.filter((c) => c.id !== referenceCharacter?.id)
		: params.characters;
	const prompt = buildEventIllustrationPrompt(params.event, config.coverStylePrompt, promptCharacters);
	// 配图为竖版场景插图：追加排除头像/单人特写与横版构图，避免复刻角色参考图
	const negativePrompt = [
		params.negativePrompt.trim(),
		"solo portrait, portrait photo, headshot, close-up face only, landscape orientation, horizontal composition, wide banner, text, watermark",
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
			width: baseSize,
			height: roundTo8((baseSize * 4) / 3),
			steps: params.steps ?? config.steps,
			cfgScale: params.cfgScale ?? config.cfgScale,
			aspectRatio: "3:4",
			outputMaxSide: EVENT_IMAGE_MAX_SIDE,
			referenceImageDataUrl: referenceImage ?? undefined,
			denoiseStrength: referenceImage ? EVENT_IMAGE_REFERENCE_DENOISE : undefined,
		},
		onProgress,
	);
	return { dataUrl: result.dataUrl, referenceUsed: Boolean(referenceImage) };
}
