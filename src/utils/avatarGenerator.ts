// ============================================================
// 角色头像生成 — 对接远程 ComfyUI / LocalDream / Nightmare HTTP API
// 协议编排在前端，桌面/移动端网络请求经 Rust 代理绕过 CORS
// ============================================================
import { invoke } from "@tauri-apps/api/core";
import type { AvatarConfig, AvatarServiceType, AvatarShotType, CharacterInfo } from "../types";
import { getBuildTarget } from "../lib/backend/runtime";
import { detectImageDimensions } from "./avatarImport";
import { logger } from "./logger";

/** 各服务的默认地址 */
export const DEFAULT_COMFYUI_ENDPOINT = "http://127.0.0.1:8188";
export const DEFAULT_LOCAL_DREAM_ENDPOINT = "http://127.0.0.1:8081";
export const DEFAULT_NIGHTMARE_ENDPOINT = "http://127.0.0.1:8820";

/** 按服务类型取默认地址 */
export function getDefaultAvatarEndpoint(service: AvatarServiceType): string {
	if (service === "localdream") return DEFAULT_LOCAL_DREAM_ENDPOINT;
	if (service === "nightmare") return DEFAULT_NIGHTMARE_ENDPOINT;
	return DEFAULT_COMFYUI_ENDPOINT;
}

/** 服务展示名称 */
export function getAvatarServiceLabel(service: AvatarServiceType): string {
	if (service === "localdream") return "LocalDream";
	if (service === "nightmare") return "Nightmare";
	return "ComfyUI";
}

/**
 * 切换服务类型时解析新地址：
 * 当前地址为空或仍是任意服务的默认地址时返回新服务默认地址；用户自定义地址返回 null（保持不变）
 */
export function resolveEndpointForServiceChange(
	currentEndpoint: string,
	nextService: AvatarServiceType,
): string | null {
	const current = normalizeAvatarEndpoint(currentEndpoint);
	const isDefault =
		!current ||
		current === DEFAULT_COMFYUI_ENDPOINT ||
		current === DEFAULT_LOCAL_DREAM_ENDPOINT ||
		current === DEFAULT_NIGHTMARE_ENDPOINT;
	return isDefault ? getDefaultAvatarEndpoint(nextService) : null;
}

/** 单次头像生成入参（提示词与种子允许在弹窗中临时修改） */
export interface AvatarGenerateParams {
	prompt: string;
	negativePrompt: string;
	seed: number;
	shotType: AvatarShotType;
	steps: number;
	cfgScale: number;
	/** 图生图参考图（data URL）：已生成过其他画面类型时传入，其他类型改用图生图 */
	referenceImage?: string;
	/** 图生图参考图对应的画面类型；空表示来自角色当前头像（按头像处理） */
	referenceShotType?: AvatarShotType;
}

/** 图生图默认去噪强度（0-1） */
export const DEFAULT_IMG2IMG_DENOISE = 0.6;

/** 图生图参考图解析结果 */
export interface AvatarImg2ImgReference {
	dataUrl: string;
	/** 参考图对应的画面类型；空表示来自角色当前头像 */
	shotType?: AvatarShotType;
}

/** 选取图生图参考图时其他画面类型的优先顺序（优先全身/半身，人物信息更完整） */
const IMG2IMG_REFERENCE_ORDER: AvatarShotType[] = ["fullBody", "halfBody", "portrait", "threeView"];

/**
 * 解析当前画面类型可用的图生图参考图：
 * 优先取已生成的其他画面类型图片；没有其他类型时，若角色已有头像且不等于当前类型已生成图，则用当前头像兜底
 */
export function findImg2ImgReference(
	generatedShots: Partial<Record<AvatarShotType, string>> | undefined,
	shotType: AvatarShotType,
	fallbackAvatar?: string,
): AvatarImg2ImgReference | null {
	if (generatedShots) {
		for (const candidate of IMG2IMG_REFERENCE_ORDER) {
			if (candidate === shotType) continue;
			const dataUrl = generatedShots[candidate];
			if (dataUrl) return { dataUrl, shotType: candidate };
		}
	}
	const fallback = fallbackAvatar?.trim();
	if (fallback && fallback !== generatedShots?.[shotType]) {
		return { dataUrl: fallback };
	}
	return null;
}

/**
 * 画面类型切换时的图生图去噪强度：参考图本身带有构图先验，
 * 沿用 0.6 很容易把目标画面「拉回」参考图的景别（如全身参考生成头像却出全身、头像参考生成三视图却只出半身），
 * 因此按「参考图 → 目标画面」的景别变化提高去噪，让构图重新绘制、同时靠提示词保留人物特征。
 */
const IMG2IMG_SHOT_DENOISE: Record<AvatarShotType, Record<AvatarShotType, number>> = {
	portrait: { portrait: DEFAULT_IMG2IMG_DENOISE, halfBody: 0.72, fullBody: 0.75, threeView: 0.75 },
	halfBody: { portrait: 0.72, halfBody: DEFAULT_IMG2IMG_DENOISE, fullBody: 0.72, threeView: 0.72 },
	fullBody: { portrait: 0.8, halfBody: 0.76, fullBody: DEFAULT_IMG2IMG_DENOISE, threeView: 0.72 },
	threeView: { portrait: 0.85, halfBody: 0.85, fullBody: 0.85, threeView: DEFAULT_IMG2IMG_DENOISE },
};

/** 解析图生图去噪强度：未指定参考图类型时按头像（最常见的参考来源）处理 */
export function resolveImg2ImgDenoise(
	shotType: AvatarShotType,
	referenceShotType?: AvatarShotType,
): number {
	return IMG2IMG_SHOT_DENOISE[shotType]?.[referenceShotType ?? "portrait"] ?? DEFAULT_IMG2IMG_DENOISE;
}

/** 画面类型定义：提示词附加描述、排除项、宽高比与尺寸比例 */
export interface AvatarShotOption {
	value: AvatarShotType;
	label: string;
	/** 置于正向提示词最前的构图强约束（短词，避免提示词过长时被截断或被画风词稀释） */
	promptLead: string;
	/** 追加到正向提示词末尾的画面描述 */
	promptAddon: string;
	/** 追加到反向提示词的排除项（含其他画面类型的构图排除） */
	negativeAddon: string;
	/** LocalDream SDXL NPU 模式宽高比 */
	aspectRatio: string;
	heightRatio: number;
}

export const AVATAR_SHOT_OPTIONS: AvatarShotOption[] = [
	{
		value: "portrait",
		label: "头像",
		promptLead: "close-up headshot portrait, face and shoulders only, cropped at chest",
		promptAddon: "headshot portrait, head and shoulders, looking at viewer, centered composition, single person",
		negativeAddon:
			"full body, full-length, head to toe, legs, feet, knees, wide shot, long shot, walking, character sheet, three views, multiple views, multiple people",
		aspectRatio: "1:1",
		heightRatio: 1,
	},
	{
		value: "halfBody",
		label: "半身照",
		promptLead: "half body shot, waist-up portrait, upper body from head to hips, cropped at hips",
		promptAddon: "half body shot, waist up, upper body visible, cropped at hips, looking at viewer, single person",
		negativeAddon:
			"full body, full-length, head to toe, legs, feet, knees, close-up, face only, extreme close-up, character sheet, three views, multiple views, multiple people",
		aspectRatio: "3:4",
		heightRatio: 4 / 3,
	},
	{
		value: "fullBody",
		label: "全身照",
		promptLead: "full body shot, full-length figure, entire body visible from head to toe, feet visible",
		promptAddon:
			"full body shot, standing pose, full figure visible, head to toe, feet on ground, natural proportions, wide shot, simple clean background, single person",
		negativeAddon:
			"cropped, cropped legs, cropped feet, out of frame, close-up, headshot, portrait only, bust shot, upper body only, half body, knees up, character sheet, three views, multiple views, multiple people",
		aspectRatio: "2:3",
		heightRatio: 3 / 2,
	},
	{
		value: "threeView",
		label: "三视图",
		promptLead:
			"character turnaround reference sheet, three full-length figures side by side, front view, side view and back view, each figure full body from head to toe",
		promptAddon:
			"character reference sheet, model sheet, three views: front view, side view, back view, three full-body figures standing in a row, full body visible head to toe, feet visible, arranged side by side in one landscape horizontal image, same character, all views identical in proportions, height and scale, consistent outfit and appearance, plain light background",
		negativeAddon:
			"half body, upper body only, bust, close-up, headshot, portrait, cropped legs, cropped feet, knees up, out of frame, single figure, one view, two views, vertical layout, multiple different characters, different outfits, different body proportions, inconsistent scale",
		aspectRatio: "16:9",
		heightRatio: 9 / 16,
	},
];

/** 生成过程状态回调 */
export interface AvatarProgress {
	statusText?: string;
	/** 当前扩散步数（LocalDream 流式 progress 事件） */
	step?: number;
	/** 总步数 */
	totalSteps?: number;
}

export interface AvatarGenerateResult {
	/** 可直接用于展示与持久化的 data URL（保持原始比例的 JPEG；头像长边 384，封面不超过 360×520） */
	dataUrl: string;
	seed?: number;
}

/** ComfyUI 工作流入参（已包含最终尺寸与提示词） */
export interface ComfyWorkflowParams {
	prompt: string;
	negativePrompt: string;
	seed: number;
	width: number;
	height: number;
	steps: number;
	cfgScale: number;
	/** 图生图参考图：ComfyUI 为上传后的图片文件名，自定义模板用 {{image}} 引用 */
	referenceImage?: string;
	/** 图生图去噪强度（0-1），未提供参考图时忽略 */
	denoise?: number;
}

/** 通用图片生成请求（头像与小说封面共用） */
export interface ImageGenerateRequest extends ComfyWorkflowParams {
	/** LocalDream SDXL NPU 模式宽高比 */
	aspectRatio?: string;
	/** 图生图参考图 data URL，提供后各服务均切换为图生图 */
	referenceImageDataUrl?: string;
	/** 图生图去噪强度（0-1），默认 DEFAULT_IMG2IMG_DENOISE */
	denoiseStrength?: number;
	/** 输出 JPEG 长边上限 */
	outputMaxSide?: number;
	/** 输出 JPEG 宽度上限 */
	outputMaxWidth?: number;
	/** 输出 JPEG 高度上限 */
	outputMaxHeight?: number;
	/** JPEG 质量，默认 0.86 */
	jpegQuality?: number;
}

/** 小说封面相关尺寸限制 */
export const COVER_MAX_WIDTH = 360;
export const COVER_MAX_HEIGHT = 520;

/** 小说封面提示词来源：以世界观概述为画面主体，不使用小说简介 */
export interface CoverPromptSource {
	name?: string;
	author?: string;
	/** 世界观概述（来自 characterStore.worldbuilding[novelId].description） */
	worldOverview?: string;
	tags?: string[];
}

/**
 * 从角色已生成图片中选取图生图参考：
 * 优先当前头像（用户最新导入/确认的形象），其次按全身 > 半身 > 头像 > 三视图回退，
 * 避免导入新照片后仍沿用旧画面类型作为参考。
 */
export function findCharacterReferenceImage(character: CharacterInfo): string | null {
	const currentAvatar = character.avatar?.trim();
	if (currentAvatar) return currentAvatar;
	for (const shot of ["fullBody", "halfBody", "portrait", "threeView"] as const) {
		const dataUrl = character.avatarShots?.[shot];
		if (dataUrl) return dataUrl;
	}
	return null;
}

/** 从世界观概述中识别提及的角色（匹配姓名或长度≥2的别称），按角色列表顺序返回 */
export function findCharactersMentionedInOverview(
	worldOverview: string,
	characters: CharacterInfo[],
): CharacterInfo[] {
	const text = worldOverview.trim();
	if (!text) return [];
	return characters.filter((character) => {
		const name = character.name?.trim();
		if (name && text.includes(name)) return true;
		return (character.aliases ?? []).some((alias) => {
			const trimmed = alias.trim();
			return trimmed.length >= 2 && text.includes(trimmed);
		});
	});
}

/** 封面图生图参考候选：角色及其可用作参考的头像图片 */
export interface CoverReferenceCandidate {
	character: CharacterInfo;
	image: string;
	/** 是否在世界观概述中被提及（自动匹配），未提及的供用户手动选择 */
	mentioned: boolean;
}

/**
 * 构建封面图生图参考候选列表：
 * 收录所有已生成头像（当前头像优先，其次画面类型图）的角色；
 * 标注哪些由世界观概述自动匹配，其余保留给用户手动选择；顺序沿用角色列表顺序。
 */
export function buildCoverReferenceCandidates(
	worldOverview: string,
	characters: CharacterInfo[],
): CoverReferenceCandidate[] {
	const mentionedIds = new Set(
		findCharactersMentionedInOverview(worldOverview, characters).map((character) => character.id),
	);
	const candidates: CoverReferenceCandidate[] = [];
	for (const character of characters) {
		const image = findCharacterReferenceImage(character);
		if (!image) continue;
		candidates.push({ character, image, mentioned: mentionedIds.has(character.id) });
	}
	return candidates;
}

interface AvatarHttpResult {
	status: number;
	ok: boolean;
	contentType: string;
	bytes: Uint8Array;
	text: string;
}

interface TauriProxyResponse {
	status: number;
	contentType: string;
	bodyBase64: string;
}

export interface ComfyImageRef {
	filename: string;
	subfolder?: string;
	type?: string;
}

export interface ComfyHistoryEntry {
	outputs?: Record<string, { images?: ComfyImageRef[] }>;
	status?: { status_str?: string; messages?: unknown };
}

interface LocalDreamCompletePayload {
	image: string;
	width: number;
	height: number;
	channels?: number;
	seed?: number;
}

/** Rust 代理流式转发给前端的 LocalDream 进度事件 */
interface LocalDreamProgressEvent {
	requestId: string;
	step: number;
	totalSteps: number;
}

const AVATAR_MAX_SIDE = 384;
const COMFY_POLL_INTERVAL_MS = 1000;
const COMFY_TIMEOUT_MS = 5 * 60 * 1000;
const LOCAL_DREAM_TIMEOUT_SECS = 600;
/** Nightmare 在手机端推理（含模型首次加载）耗时可达数分钟到二十分钟 */
const NIGHTMARE_TIMEOUT_SECS = 1200;
/** Nightmare 收到 409 占用后轮询 /info 等待空闲的间隔 */
const NIGHTMARE_BUSY_POLL_INTERVAL_MS = 1500;
/** 查询 /info 忙碌状态的单次超时 */
const NIGHTMARE_BUSY_INFO_TIMEOUT_SECS = 15;
/** 已结束的 Nightmare 生成记录保留时长：并发或重试请求可接上刚完成的结果 */
const NIGHTMARE_RUN_RECORD_TTL_MS = 15_000;
const DEFAULT_TIMEOUT_SECS = 120;
/** Nightmare 固定画布模型（SDXL / SDXL Swap / Anima）通过 aspect 控制画幅 */
const NIGHTMARE_FIXED_CANVAS_FAMILIES = new Set(["SDXL", "SDXL_SWAP", "ANIMA"]);
/** Nightmare 固定画布模型支持的宽高比选项 */
const NIGHTMARE_ASPECTS = ["1:1", "9:7", "7:9", "4:3", "3:4", "3:2", "2:3", "5:3", "3:5", "16:9", "9:16"];
/** LocalDream 图生图参考图长边上限：交付前临时压缩为 512px 低画质 JPEG，降低请求体与推理内存（不影响原头像） */
export const LOCAL_DREAM_REFERENCE_MAX_SIDE = 512;
const LOCAL_DREAM_REFERENCE_JPEG_QUALITY = 0.5;

/** 规范化服务地址：补全省略的 http:// 并去掉末尾斜杠 */
export function normalizeAvatarEndpoint(raw: string): string {
	let endpoint = raw.trim();
	if (!endpoint) return "";
	if (!/^https?:\/\//i.test(endpoint)) endpoint = `http://${endpoint}`;
	return endpoint.replace(/\/+$/, "");
}

/** 服务配置是否完整（Nightmare 还需要 API 令牌，令牌可来自输入框或粘贴链接中的 ?token=） */
export function isAvatarServiceConfigured(config: AvatarConfig): boolean {
	if (!normalizeAvatarEndpoint(config.endpoint)) return false;
	if (config.service === "nightmare") return !!resolveNightmareToken(config);
	return true;
}

/** 获取画面类型定义，未知值回退为头像 */
export function getAvatarShotOption(shotType: AvatarShotType): AvatarShotOption {
	return AVATAR_SHOT_OPTIONS.find((item) => item.value === shotType) ?? AVATAR_SHOT_OPTIONS[0];
}

/** 获取画面类型对应的宽高比（width / height） */
export function getAvatarShotAspectRatio(shotType: AvatarShotType): number {
	return 1 / getAvatarShotOption(shotType).heightRatio;
}

/** 根据角色档案拼接拟真头像提示词（不包含画面类型附加词） */
export function buildAvatarPrompt(
	character: Partial<CharacterInfo>,
	stylePrompt: string,
	negativePrompt: string,
): { prompt: string; negativePrompt: string } {
	const genderDesc = character.gender === "female" ? "woman" : character.gender === "male" ? "man" : "person";
	const parts = [stylePrompt.trim(), genderDesc].filter(Boolean);
	const details = [character.age, character.identity, character.appearance, character.personality]
		.map((item) => item?.trim())
		.filter(Boolean);
	if (details.length > 0) parts.push(details.join("，"));
	return { prompt: parts.join(", "), negativePrompt: negativePrompt.trim() };
}

/**
 * 按画面类型约束正向提示词：构图强约束置于最前与最后各一次。
 * 置前避免用户/默认风格前缀较长时（如含 portrait photo）被稀释或被 77 token 截断，置后再次强化。
 */
export function buildShotPrompt(prompt: string, shotType: AvatarShotType): string {
	const option = getAvatarShotOption(shotType);
	return [option.promptLead, prompt.trim(), option.promptAddon].filter(Boolean).join(", ");
}

/** 合并并去重逗号分隔的提示词词项（忽略大小写，保留先出现的写法） */
function mergePromptTerms(base: string, addon: string): string {
	const seen = new Set<string>();
	const terms: string[] = [];
	for (const part of [base, addon]) {
		for (const raw of part.split(",")) {
			const term = raw.trim();
			if (!term) continue;
			const key = term.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			terms.push(term);
		}
	}
	return terms.join(", ");
}

/** 按画面类型为反向提示词追加排除项（与其他画面类型互斥，避免生成错景别） */
export function buildShotNegativePrompt(negativePrompt: string, shotType: AvatarShotType): string {
	const addon = getAvatarShotOption(shotType).negativeAddon;
	return mergePromptTerms(negativePrompt, addon);
}

/** 按画面类型自动换算宽高：以配置中的较小边为基准，保持各画面比例 */
export function resolveAvatarDimensions(
	config: Pick<AvatarConfig, "width" | "height">,
	shotType: AvatarShotType,
): { width: number; height: number } {
	const rawBase = Math.min(config.width, config.height);
	const base = roundTo8(Number.isFinite(rawBase) && rawBase > 0 ? rawBase : 512);
	const option = getAvatarShotOption(shotType);
	if (option.value === "threeView") return { width: roundTo8(base / option.heightRatio), height: base };
	if (option.value === "portrait") return { width: base, height: base };
	return { width: base, height: roundTo8(base * option.heightRatio) };
}

function roundTo8(value: number): number {
	return Math.max(64, Math.round(value / 8) * 8);
}

/** 基础反向提示词中会抑制封面文字渲染的词，拼封面提示词时剔除 */
const COVER_STRIPPED_NEGATIVES = new Set([
	"text",
	"letter",
	"letters",
	"typography",
	"title",
	"word",
	"words",
	"font",
	"fonts",
	"writing",
	"caption",
	"subtitle",
]);

/**
 * 小说题材标签 → 封面视觉关键词映射。
 * 中文标签与 NovelCategory 拼音键均支持，把抽象题材转为图像模型更易理解的英文场景/氛围描述。
 */
const COVER_GENRE_VISUALS: Record<string, string> = {
	// 玄幻 / 仙侠 / 武侠
	xuanhuan: "epic fantasy landscape, mystical floating islands, glowing magic energy, grand-scale scenery",
	"玄幻": "epic fantasy landscape, mystical floating islands, glowing magic energy, grand-scale scenery",
	xianxia: "ethereal immortal realm, clouds and mist, jade palaces, celestial glow, oriental fantasy",
	"仙侠": "ethereal immortal realm, clouds and mist, jade palaces, celestial glow, oriental fantasy",
	wuxia: "ancient chinese martial arts world, swordsman, bamboo forest, misty mountains, ink-wash atmosphere",
	"武侠": "ancient chinese martial arts world, swordsman, bamboo forest, misty mountains, ink-wash atmosphere",
	// 都市 / 言情
	dushi: "modern city skyline, urban street scene, neon lights, contemporary setting",
	"都市": "modern city skyline, urban street scene, neon lights, contemporary setting",
	love: "romantic mood, soft warm tones, dreamy bokeh, gentle atmosphere",
	"言情": "romantic mood, soft warm tones, dreamy bokeh, gentle atmosphere",
	// 科幻
	kehuan: "science fiction, futuristic cityscape, spaceships, advanced technology, holographic interface",
	"科幻": "science fiction, futuristic cityscape, spaceships, advanced technology, holographic interface",
	// 历史
	lishi: "historical setting, ancient architecture, period costume, classical atmosphere",
	"历史": "historical setting, ancient architecture, period costume, classical atmosphere",
	// 悬疑 / 推理
	shentan: "mystery and suspense, dark moody lighting, fog, deep shadows, cinematic noir",
	"悬疑": "mystery and suspense, dark moody lighting, fog, deep shadows, cinematic noir",
	"推理": "mystery, detective atmosphere, dim lighting, suspenseful mood",
	// 冒险 / 恐怖 / 末世 / 战争
	"冒险": "adventure, vast wilderness, exploration, dynamic heroic composition",
	"恐怖": "dark eerie atmosphere, ominous shadows, unsettling mood, horror",
	"末世": "post-apocalyptic ruins, desolate wasteland, overgrown decay",
	"战争": "war battlefield, dramatic conflict, smoke and fire, military",
	"军事": "military scene, battlefield, war machinery, dramatic conflict",
	// 其他
	dongman: "stylized vivid scene, expressive composition, rich colors",
	"动漫": "stylized vivid scene, expressive composition, rich colors",
	qita: "",
	"其他": "",
};

/** 将题材标签映射为英文视觉关键词，去重后拼接；未匹配的标签不产生输出 */
function collectCoverGenreVisuals(tags: string[]): string {
	const visuals: string[] = [];
	for (const tag of tags) {
		const key = tag.toLowerCase();
		const visual = COVER_GENRE_VISUALS[key] ?? COVER_GENRE_VISUALS[tag];
		if (visual) visuals.push(visual);
	}
	return Array.from(new Set(visuals)).join(", ");
}

/** 性别 → 英文人物描述词（封面提示词中使用） */
const COVER_GENDER_PERSON: Record<string, string> = {
	male: "man",
	female: "woman",
	other: "person",
};

/** 封面构图描述：同时作为角色描述片段的定位锚点 */
const COVER_COMPOSITION_TEXT =
	"vertical 2:3 book cover composition, strong central focal subject, foreground and background depth layering, atmospheric perspective";
const COVER_CHARACTER_SECTION_LEAD = "characters in the cover — ";

/** 拼接封面提示词中的角色描述片段：仅包含传入的选中角色，角色缺少姓名与档案特征时返回空字符串 */
export function buildCoverCharacterSection(characters: CharacterInfo[]): string {
	const characterParts = characters
		.map((c) => {
			const name = c.name?.trim();
			const person = COVER_GENDER_PERSON[c.gender] ?? "person";
			const traits = [c.age, c.appearance, c.identity].map((v) => v?.trim()).filter(Boolean);
			if (!name && traits.length === 0) return "";
			const base = name ? `${person} (${name})` : person;
			return traits.length > 0 ? `${base}: ${traits.join(", ")}` : base;
		})
		.filter(Boolean);
	return characterParts.length > 0 ? `${COVER_CHARACTER_SECTION_LEAD}${characterParts.join("; ")}` : "";
}

/**
 * 将正向提示词中的角色描述片段替换为指定角色（仅保留选中角色）；
 * 未选中角色时移除角色片段，提示词其余内容（含用户手动编辑）保持不变。
 */
export function replaceCoverPromptCharacters(prompt: string, characters: CharacterInfo[]): string {
	const section = buildCoverCharacterSection(characters);
	const leadIndex = prompt.indexOf(COVER_CHARACTER_SECTION_LEAD);
	if (leadIndex !== -1) {
		const compositionIndex = prompt.indexOf(COVER_COMPOSITION_TEXT, leadIndex);
		// 角色片段由 ", " 与前后内容连接
		let start = leadIndex;
		if (prompt.slice(Math.max(0, start - 2), start) === ", ") start -= 2;
		else if (start > 0 && prompt[start - 1] === ",") start -= 1;
		const end =
			compositionIndex === -1
				? prompt.length
				: prompt.slice(compositionIndex - 2, compositionIndex) === ", "
					? compositionIndex - 2
					: compositionIndex;
		const before = prompt.slice(0, start);
		const after = prompt.slice(end);
		if (!section) {
			return before.endsWith(", ") && after.startsWith(", ") ? before + after.slice(2) : before + after;
		}
		return `${before}, ${section}${after}`;
	}
	if (!section) return prompt;
	const compositionIndex = prompt.indexOf(COVER_COMPOSITION_TEXT);
	if (compositionIndex !== -1) {
		return `${prompt.slice(0, compositionIndex)}${section}, ${prompt.slice(compositionIndex)}`;
	}
	return prompt.trim() ? `${prompt}, ${section}` : section;
}

/**
 * 根据小说信息拼接封面提示词：
 * 分层组织为「画风基底 → 题材视觉 → 世界观概述场景主体 → 选中角色 → 构图 → 文字排版」，
 * 以世界观概述为主、标签补充题材并映射为英文视觉关键词，
 * 约定在封面上/下方留出干净区域排版小说名与作者名，全量拼接发送不做长度裁剪。
 */
export function buildCoverPrompt(
	novel: CoverPromptSource,
	stylePrompt: string,
	negativePrompt: string,
	selectedCharacters: CharacterInfo[] = [],
): { prompt: string; negativePrompt: string } {
	const worldOverview = (novel.worldOverview ?? "").trim().slice(0, 320);
	const tags = (novel.tags ?? []).map((tag) => tag.trim()).filter(Boolean);
	const name = (novel.name ?? "").trim();
	const author = (novel.author ?? "").trim();

	// 1) 画风基底
	const parts: string[] = [stylePrompt.trim()];

	// 2) 题材视觉关键词：中文标签 → 英文场景/氛围描述，增强模型对题材的理解
	const genreVisuals = collectCoverGenreVisuals(tags);
	if (genreVisuals) parts.push(genreVisuals);

	// 3) 场景主体：世界观概述为主，缺少时用标签兜底（不再使用小说简介）
	const subject = worldOverview || tags.join("，");
	if (subject) parts.push(subject);
	if (worldOverview && tags.length > 0) parts.push(`themes: ${tags.join(", ")}`);

	// 3.1) 仅拼接选中的参考角色：与参考头像图中的人物外观保持一致；未选角色时不携带角色信息
	const characterSection = buildCoverCharacterSection(selectedCharacters);
	if (characterSection) parts.push(characterSection);

	// 4) 构图：竖版 2:3、主体居中、前后景层次与大气透视
	parts.push(COVER_COMPOSITION_TEXT);

	// 5) 文字排版：上方排小说名、下方排作者名，强调留出干净区域并避免画面主体遮挡文字
	if (name) {
		parts.push(
			`book cover with the Chinese title "${name}" printed clearly at the top of the cover in large elegant book-title typography`,
		);
	}
	if (author) {
		parts.push(
			`the author name printed clearly at the bottom of the cover in clean typography, credited as "©作者：${author}"`,
		);
	}
	parts.push(
		"reserved clean text area at top for the title and at bottom for the author, artwork arranged around the lettering without overlapping text, readable well-formed characters, professional book cover design, cinematic lighting, high detail",
	);

	// 反向提示词：剔除基础反向词中会压制封面文字的条目，保留质量类排除项，再补充封面专用排除
	const baseNegativeTerms = negativePrompt
		.split(",")
		.map((term) => term.trim())
		.filter((term) => term && !COVER_STRIPPED_NEGATIVES.has(term.toLowerCase()));
	const coverNegativeTerms = [
		"watermark",
		"logo",
		"signature",
		"frame",
		"border",
		"garbled characters",
		"misspelled characters",
		"random symbols",
		"cropped subject",
		"out of frame",
		"cluttered layout",
	];
	const negativeTerms = Array.from(new Set([...baseNegativeTerms, ...coverNegativeTerms]));
	return {
		prompt: parts.join(", "),
		negativePrompt: negativeTerms.join(", "),
	};
}

/** 封面固定 2:3 竖版：短边取基准尺寸，长边按 3:2 换算 */
export function resolveCoverDimensions(
	config: Pick<AvatarConfig, "width" | "height">,
): { width: number; height: number } {
	const rawBase = Math.min(config.width, config.height);
	const base = roundTo8(Number.isFinite(rawBase) && rawBase > 0 ? rawBase : 512);
	return { width: base, height: roundTo8((base * 3) / 2) };
}

/** 将 ComfyUI 自定义工作流模板中的占位符替换为实际参数 */
export function fillComfyWorkflowPlaceholders(
	template: unknown,
	vars: Record<string, string | number>,
): unknown {
	if (typeof template === "string") {
		const exact = template.match(/^\{\{\s*([\w-]+)\s*\}\}$/);
		if (exact && exact[1] in vars) return vars[exact[1]];
		return template.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (match, key: string) =>
			key in vars ? String(vars[key]) : match,
		);
	}
	if (Array.isArray(template)) {
		return template.map((item) => fillComfyWorkflowPlaceholders(item, vars));
	}
	if (template && typeof template === "object") {
		const result: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(template as Record<string, unknown>)) {
			result[key] = fillComfyWorkflowPlaceholders(value, vars);
		}
		return result;
	}
	return template;
}

/** 解析 LocalDream SSE 文本中的所有 data JSON 载荷 */
export function parseSseDataPayloads(text: string): unknown[] {
	const payloads: unknown[] = [];
	const blocks = text.split(/\r?\n\r?\n/);
	for (const block of blocks) {
		const dataLines = block
			.split(/\r?\n/)
			.filter((line) => line.startsWith("data:"))
			.map((line) => line.slice(5).trimStart());
		if (dataLines.length === 0) continue;
		const raw = dataLines.join("\n").trim();
		if (!raw) continue;
		try {
			payloads.push(JSON.parse(raw));
		} catch {
			// 忽略无法解析的片段（如心跳或半截数据）
		}
	}
	return payloads;
}

/** 增量 SSE 解析器：按块喂入文本，遇到空行时派发已累积的 data JSON 载荷 */
export function createIncrementalSseParser(onPayload: (payload: unknown) => void): {
	feed: (chunk: string) => void;
	flush: () => void;
} {
	let buffer = "";
	let dataLines: string[] = [];
	const dispatch = () => {
		if (dataLines.length === 0) return;
		const raw = dataLines.join("\n").trim();
		dataLines = [];
		if (!raw) return;
		try {
			onPayload(JSON.parse(raw));
		} catch {
			// 忽略无法解析的片段（如心跳或半截数据）
		}
	};
	const processLine = (rawLine: string) => {
		const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
		if (line === "") {
			dispatch();
			return;
		}
		if (line.startsWith("data:")) {
			dataLines.push(line.slice(5).trimStart());
		}
	};
	return {
		feed(chunk: string) {
			buffer += chunk;
			let index = buffer.indexOf("\n");
			while (index >= 0) {
				const line = buffer.slice(0, index);
				buffer = buffer.slice(index + 1);
				processLine(line);
				index = buffer.indexOf("\n");
			}
		},
		flush() {
			if (buffer) {
				processLine(buffer);
				buffer = "";
			}
			dispatch();
		},
	};
}

/** 自定义 ComfyUI 模板是否具备图生图所需占位符（参考图与重绘强度缺一不可） */
function hasComfyImg2ImgPlaceholders(template: string): boolean {
	return /\{\{\s*image\s*\}\}/.test(template) && /\{\{\s*denoise\s*\}\}/.test(template);
}

/** 构建 ComfyUI API 格式工作流（优先使用自定义模板，否则使用内置 txt2img 工作流） */
export function buildComfyWorkflow(
	config: AvatarConfig,
	params: ComfyWorkflowParams,
	checkpoint: string,
): Record<string, unknown> {
	const template = config.comfyWorkflowJson.trim();
	const vars: Record<string, string | number> = {
		prompt: params.prompt,
		negative_prompt: params.negativePrompt,
		negativePrompt: params.negativePrompt,
		seed: params.seed,
		steps: params.steps,
		cfg: params.cfgScale,
		cfg_scale: params.cfgScale,
		width: params.width,
		height: params.height,
		checkpoint,
		image: params.referenceImage ?? "",
		denoise: params.denoise ?? DEFAULT_IMG2IMG_DENOISE,
	};
	// 图生图时模板必须同时提供 {{image}} 与 {{denoise}}，否则回退内置图生图工作流（避免模板固定低去噪导致直接复刻参考图）
	const useTemplate = !!template && (!params.referenceImage || hasComfyImg2ImgPlaceholders(template));
	if (useTemplate) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(template);
		} catch (error) {
			throw new Error(
				`自定义工作流模板不是合法的 JSON：${error instanceof Error ? error.message : String(error)}`,
				{ cause: error },
			);
		}
		return fillComfyWorkflowPlaceholders(parsed, vars) as Record<string, unknown>;
	}
	if (!checkpoint.trim()) {
		throw new Error("未找到可用的 ComfyUI Checkpoint 模型，请在设置中填写模型名");
	}
	const useImg2Img = !!params.referenceImage;
	const latentInputs = useImg2Img
		? {
				"3": {
					class_type: "KSampler",
					inputs: {
						seed: params.seed,
						steps: params.steps,
						cfg: params.cfgScale,
						sampler_name: "euler",
						scheduler: "normal",
						denoise: params.denoise ?? DEFAULT_IMG2IMG_DENOISE,
						model: ["4", 0],
						positive: ["6", 0],
						negative: ["7", 0],
						latent_image: ["11", 0],
					},
				},
				"1": {
					class_type: "LoadImage",
					inputs: { image: params.referenceImage },
				},
				"10": {
					class_type: "ImageScale",
					inputs: {
						image: ["1", 0],
						upscale_method: "lanczos",
						width: params.width,
						height: params.height,
						crop: "center",
					},
				},
				"11": {
					class_type: "VAEEncode",
					inputs: { pixels: ["10", 0], vae: ["4", 2] },
				},
			}
		: {
				"3": {
					class_type: "KSampler",
					inputs: {
						seed: params.seed,
						steps: params.steps,
						cfg: params.cfgScale,
						sampler_name: "euler",
						scheduler: "normal",
						denoise: 1,
						model: ["4", 0],
						positive: ["6", 0],
						negative: ["7", 0],
						latent_image: ["5", 0],
					},
				},
				"5": {
					class_type: "EmptyLatentImage",
					inputs: { width: params.width, height: params.height, batch_size: 1 },
				},
			};
	return {
		...latentInputs,
		"4": {
			class_type: "CheckpointLoaderSimple",
			inputs: { ckpt_name: checkpoint.trim() },
		},
		"6": {
			class_type: "CLIPTextEncode",
			inputs: { text: params.prompt, clip: ["4", 1] },
		},
		"7": {
			class_type: "CLIPTextEncode",
			inputs: { text: params.negativePrompt, clip: ["4", 1] },
		},
		"8": {
			class_type: "VAEDecode",
			inputs: { samples: ["3", 0], vae: ["4", 2] },
		},
		"9": {
			class_type: "SaveImage",
			inputs: { filename_prefix: "proofreader_avatar", images: ["8", 0] },
		},
	};
}

/** Nightmare /models 返回的模型条目 */
export interface NightmareModel {
	id: string;
	label?: string;
	family?: string;
	dit?: boolean;
	native?: string;
	steps?: number;
	cfg?: number;
	scheduler?: string;
	features?: string[];
}

/** 规范化 Nightmare API 令牌：去除空白与误粘贴的 "Bearer " 前缀 */
function normalizeNightmareToken(raw: string | undefined): string {
	return (raw ?? "").trim().replace(/^bearer\s+/i, "").trim();
}

/**
 * 解析 Nightmare 服务地址：允许粘贴完整 API 链接
 * （如 http://192.168.31.11:8820/modules?token=xxx 或 /models?token=xxx），
 * 统一提取根地址（协议 + 主机 + 端口）与链接中的查询令牌
 */
export function parseNightmareEndpoint(raw: string | undefined): { endpoint: string; token: string } {
	const normalized = normalizeAvatarEndpoint(raw ?? "");
	if (!normalized) return { endpoint: "", token: "" };
	try {
		const url = new URL(normalized);
		const token = (url.searchParams.get("token") ?? "").trim();
		return { endpoint: `${url.protocol}//${url.host}`, token };
	} catch {
		return { endpoint: normalized, token: "" };
	}
}

/** 解析 Nightmare 令牌：优先使用输入框令牌，其次使用服务地址链接中的 ?token= */
function resolveNightmareToken(config: Pick<AvatarConfig, "endpoint" | "nightmareToken">): string {
	const explicit = normalizeNightmareToken(config.nightmareToken);
	if (explicit) return explicit;
	return normalizeNightmareToken(parseNightmareEndpoint(config.endpoint).token);
}

/** Nightmare 固定画布模型最近宽高比（按对数比例距离，与 Nightmare 的 A1111 接口一致） */
export function nearestNightmareAspect(width: number, height: number): string {
	const want = Math.log(Math.max(1, width) / Math.max(1, height));
	const ratioOf = (aspect: string) => {
		const [w, h] = aspect.split(":").map(Number);
		return w / Math.max(1, h);
	};
	return NIGHTMARE_ASPECTS.reduce((best, item) =>
		Math.abs(Math.log(ratioOf(item)) - want) < Math.abs(Math.log(ratioOf(best)) - want) ? item : best,
	);
}

/** 获取 Nightmare 已安装的模型列表（需要令牌） */
async function fetchNightmareModels(endpoint: string, token: string): Promise<NightmareModel[]> {
	const base = parseNightmareEndpoint(endpoint).endpoint;
	const res = await avatarHttpRequest(
		"GET",
		`${base}/models`,
		undefined,
		15,
		undefined,
		`Bearer ${token}`,
	);
	if (!res.ok) throw new Error(`Nightmare 返回 HTTP ${res.status}：${extractErrorDetail(res.text)}`);
	const data = asRecord(parseJsonSafe(res.text));
	const rawModels = Array.isArray(data?.models) ? data.models : [];
	return rawModels
		.map((item) => asRecord(item))
		.filter((item): item is Record<string, unknown> => !!item && typeof item.id === "string" && !!item.id.trim())
		.map((item) => ({
			id: (item.id as string).trim(),
			label: typeof item.label === "string" ? item.label : undefined,
			family: typeof item.family === "string" ? item.family : undefined,
			dit: typeof item.dit === "boolean" ? item.dit : undefined,
			native: typeof item.native === "string" ? item.native : undefined,
			steps: typeof item.steps === "number" ? item.steps : undefined,
			cfg: typeof item.cfg === "number" ? item.cfg : undefined,
			scheduler: typeof item.scheduler === "string" ? item.scheduler : undefined,
			features: Array.isArray(item.features)
				? item.features.filter((feature): feature is string => typeof feature === "string")
				: undefined,
		}));
}

/** 列出 Nightmare 已安装的图像模型（供设置页下拉选择，自动规范化地址与令牌并过滤视频模型） */
export async function listNightmareModels(
	config: Pick<AvatarConfig, "endpoint" | "nightmareToken">,
): Promise<NightmareModel[]> {
	const { endpoint } = parseNightmareEndpoint(config.endpoint);
	if (!endpoint) throw new Error("请先填写服务地址");
	const token = resolveNightmareToken(config);
	if (!token) throw new Error("请先填写 Nightmare API 令牌");
	const models = await fetchNightmareModels(endpoint, token);
	return models.filter((item) => item.family?.toUpperCase() !== "WAN");
}

/** 测试头像服务连通性，返回可展示的成功信息 */
export async function testAvatarService(config: AvatarConfig): Promise<string> {
	const endpoint = normalizeAvatarEndpoint(config.endpoint);
	if (!endpoint) throw new Error("请先填写服务地址");
	if (config.service === "comfyui") {
		const res = await avatarHttpRequest("GET", `${endpoint}/system_stats`, undefined, 10);
		if (!res.ok) throw new Error(`ComfyUI 返回 HTTP ${res.status}：${extractErrorDetail(res.text)}`);
		const checkpoints = await fetchComfyCheckpoints(endpoint).catch(() => []);
		return checkpoints.length > 0 ? `连接成功，检测到 ${checkpoints.length} 个模型` : "连接成功";
	}
	if (config.service === "nightmare") {
		const token = resolveNightmareToken(config);
		if (!token) throw new Error("请先填写 Nightmare API 令牌");
		const models = await fetchNightmareModels(endpoint, token);
		const imageModels = models.filter((item) => item.family?.toUpperCase() !== "WAN");
		return imageModels.length > 0 ? `连接成功，检测到 ${imageModels.length} 个模型` : "连接成功";
	}
	const res = await avatarHttpRequest("POST", `${endpoint}/tokenize`, { prompt: "test" }, 10);
	if (!res.ok) throw new Error(`LocalDream 返回 HTTP ${res.status}：${extractErrorDetail(res.text)}`);
	return "连接成功";
}

/** 生成角色头像，按配置自动选择 ComfyUI 或 LocalDream */
export async function generateAvatar(
	config: AvatarConfig,
	params: AvatarGenerateParams,
	onProgress?: (progress: AvatarProgress) => void,
): Promise<AvatarGenerateResult> {
	const shotType: AvatarShotType = params.shotType || "portrait";
	const dimensions = resolveAvatarDimensions(config, shotType);
	return generateImage(
		config,
		{
			prompt: buildShotPrompt(params.prompt, shotType),
			negativePrompt: buildShotNegativePrompt(params.negativePrompt, shotType),
			seed: params.seed,
			width: dimensions.width,
			height: dimensions.height,
			steps: params.steps,
			cfgScale: params.cfgScale,
			aspectRatio: getAvatarShotOption(shotType).aspectRatio,
			outputMaxSide: AVATAR_MAX_SIDE,
			referenceImageDataUrl: params.referenceImage,
			denoiseStrength: params.referenceImage
				? resolveImg2ImgDenoise(shotType, params.referenceShotType)
				: undefined,
		},
		onProgress,
	);
}

/** 通用图片生成：按配置选择 ComfyUI / LocalDream / Nightmare，头像与封面共用 */
export async function generateImage(
	config: AvatarConfig,
	request: ImageGenerateRequest,
	onProgress?: (progress: AvatarProgress) => void,
): Promise<AvatarGenerateResult> {
	const endpoint = normalizeAvatarEndpoint(config.endpoint);
	if (!endpoint) throw new Error("请先在 设置 → 角色头像 中配置服务地址");
	logger.info("[Avatar] 开始生成图片", {
		service: config.service,
		endpoint,
		width: request.width,
		height: request.height,
		steps: request.steps,
		cfgScale: request.cfgScale,
		seed: request.seed,
	});
	if (config.service === "comfyui") {
		return generateWithComfyUI(config, endpoint, request, onProgress);
	}
	if (config.service === "localdream") {
		return generateWithLocalDream(config, endpoint, request, onProgress);
	}
	return generateWithNightmare(config, endpoint, request, onProgress);
}

async function generateWithComfyUI(
	config: AvatarConfig,
	endpoint: string,
	params: ImageGenerateRequest,
	onProgress?: (progress: AvatarProgress) => void,
): Promise<AvatarGenerateResult> {
	const seed = resolveSeed(params.seed);
	const denoise = params.denoiseStrength ?? DEFAULT_IMG2IMG_DENOISE;
	const rawTemplate = config.comfyWorkflowJson.trim();
	const referenceDataUrl = params.referenceImageDataUrl;
	const hasReference = !!referenceDataUrl;
	if (hasReference && rawTemplate && !hasComfyImg2ImgPlaceholders(rawTemplate)) {
		const missing: string[] = [];
		if (!/\{\{\s*image\s*\}\}/.test(rawTemplate)) missing.push("{{image}}");
		if (!/\{\{\s*denoise\s*\}\}/.test(rawTemplate)) missing.push("{{denoise}}");
		logger.warn("[Avatar] 自定义工作流模板缺少图生图占位符，改用内置工作流", { missing });
	}
	const hasTemplate = !!rawTemplate && (!hasReference || hasComfyImg2ImgPlaceholders(rawTemplate));
	let checkpoint = config.comfyCheckpoint.trim();
	if (!hasTemplate && !checkpoint) {
		onProgress?.({ statusText: "读取 ComfyUI 模型列表…" });
		const checkpoints = await fetchComfyCheckpoints(endpoint);
		checkpoint = checkpoints[0] ?? "";
	}
	let uploadedReferenceName = "";
	if (hasReference) {
		onProgress?.({ statusText: "上传参考图到 ComfyUI…" });
		uploadedReferenceName = await uploadComfyReferenceImage(endpoint, referenceDataUrl);
		logger.info("[Avatar] ComfyUI 参考图已上传，切换为图生图", { image: uploadedReferenceName, denoise });
	}
	const workflow = buildComfyWorkflow(
		hasTemplate ? config : { ...config, comfyWorkflowJson: "" },
		{
			...params,
			seed,
			referenceImage: hasReference ? uploadedReferenceName : undefined,
			denoise,
		},
		checkpoint,
	);

	onProgress?.({ statusText: "提交生成任务…" });
	const submit = await avatarHttpRequest(
		"POST",
		`${endpoint}/prompt`,
		{ prompt: workflow, client_id: createClientId() },
		DEFAULT_TIMEOUT_SECS,
	);
	if (!submit.ok) {
		throw new Error(`ComfyUI 提交任务失败（HTTP ${submit.status}）：${extractErrorDetail(submit.text)}`);
	}
	const submitted = asRecord(parseJsonSafe(submit.text));
	if (submitted?.error !== undefined) {
		throw new Error(`ComfyUI 错误：${pickErrorMessage(submitted.error) || JSON.stringify(submitted.error)}`);
	}
	const nodeErrors = submitted?.node_errors;
	if (nodeErrors && typeof nodeErrors === "object" && Object.keys(nodeErrors as object).length > 0) {
		throw new Error(`ComfyUI 节点错误：${JSON.stringify(nodeErrors).slice(0, 300)}`);
	}
	const promptId = typeof submitted?.prompt_id === "string" ? submitted.prompt_id : "";
	if (!promptId) throw new Error("ComfyUI 未返回 prompt_id");

	const deadline = Date.now() + COMFY_TIMEOUT_MS;
	let imageRef: ComfyImageRef | null = null;
	while (Date.now() < deadline) {
		onProgress?.({ statusText: "ComfyUI 生成中…" });
		const historyRes = await avatarHttpRequest(
			"GET",
			`${endpoint}/history/${encodeURIComponent(promptId)}`,
			undefined,
			DEFAULT_TIMEOUT_SECS,
		);
		if (historyRes.ok) {
			const history = asRecord(parseJsonSafe(historyRes.text));
			const entry = history?.[promptId];
			if (entry && typeof entry === "object") {
				const typed = entry as ComfyHistoryEntry;
				if (typed.status?.status_str === "error") {
					throw new Error(`ComfyUI 生成失败：${JSON.stringify(typed.status.messages ?? "").slice(0, 300)}`);
				}
				imageRef = findFirstImage(typed, uploadedReferenceName);
				if (imageRef) break;
			}
		}
		await delay(COMFY_POLL_INTERVAL_MS);
	}
	if (!imageRef) throw new Error("ComfyUI 生成超时（5 分钟）");

	onProgress?.({ statusText: "下载生成结果…" });
	const viewUrl = `${endpoint}/view?filename=${encodeURIComponent(imageRef.filename)}&subfolder=${encodeURIComponent(imageRef.subfolder ?? "")}&type=${encodeURIComponent(imageRef.type ?? "output")}`;
	const imageRes = await avatarHttpRequest("GET", viewUrl, undefined, DEFAULT_TIMEOUT_SECS);
	if (!imageRes.ok) {
		throw new Error(`下载 ComfyUI 生成图片失败（HTTP ${imageRes.status}）：${extractErrorDetail(imageRes.text)}`);
	}
	const dataUrl = await imageBytesToAvatarDataUrl(imageRes.bytes, imageRes.contentType, params);
	logger.info("[Avatar] ComfyUI 生成完成", { bytes: imageRes.bytes.length, seed });
	return { dataUrl, seed };
}

/** 图生图参考图处理结果（LocalDream / 事件配图等） */
export interface LocalDreamReferenceImage {
	bytes: Uint8Array;
	/** 压缩后的 JPEG data URL；压缩失败时回退原 data URL */
	dataUrl: string;
	/** 源图/输出图尺寸（无法识别时为 0） */
	width: number;
	height: number;
	/** 是否已重编码为低画质参考图 */
	compressed: boolean;
}

/**
 * 准备图生图参考图（LocalDream 及事件配图）：
 * 交付前临时按比例压缩到长边不超过 maxSide 并重编码为低画质 JPEG；
 * 只影响本次请求体，不会改动角色原头像；解码失败时回退原始字节。
 */
export async function prepareLocalDreamReferenceImage(
	dataUrl: string,
	maxSide = LOCAL_DREAM_REFERENCE_MAX_SIDE,
): Promise<LocalDreamReferenceImage> {
	const parsed = parseDataUrlBytes(dataUrl);
	if (!parsed) throw new Error("参考图格式无效，无法进行图生图");
	const dims = detectImageDimensions(parsed.bytes);
	try {
		const image = await loadImage(dataUrl);
		const width = image.naturalWidth || dims?.width || 0;
		const height = image.naturalHeight || dims?.height || 0;
		if (!width || !height) throw new Error("无法识别参考图尺寸");
		const longest = Math.max(width, height);
		const scale = longest > maxSide ? maxSide / longest : 1;
		const targetWidth = Math.max(1, Math.round(width * scale));
		const targetHeight = Math.max(1, Math.round(height * scale));
		const canvas = document.createElement("canvas");
		canvas.width = targetWidth;
		canvas.height = targetHeight;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("当前环境不支持 Canvas");
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, targetWidth, targetHeight);
		ctx.drawImage(image, 0, 0, width, height, 0, 0, targetWidth, targetHeight);
		const resizedUrl = canvas.toDataURL("image/jpeg", LOCAL_DREAM_REFERENCE_JPEG_QUALITY);
		const resized = parseDataUrlBytes(resizedUrl);
		if (!resized) throw new Error("参考图压缩编码失败");
		return { bytes: resized.bytes, dataUrl: resizedUrl, width: targetWidth, height: targetHeight, compressed: true };
	} catch (error) {
		logger.warn("[Avatar] 参考图压缩失败，沿用原图:", error);
		return { bytes: parsed.bytes, dataUrl, width: dims?.width ?? 0, height: dims?.height ?? 0, compressed: false };
	}
}

/**
 * 将参考图按比例压缩到指定长边上限后返回 JPEG data URL（压缩失败回退原图）
 */
export async function compressReferenceImageDataUrl(dataUrl: string, maxSide = 512): Promise<string> {
	const prepared = await prepareLocalDreamReferenceImage(dataUrl, maxSide);
	return prepared.dataUrl;
}

async function generateWithLocalDream(
	config: AvatarConfig,
	endpoint: string,
	params: ImageGenerateRequest,
	onProgress?: (progress: AvatarProgress) => void,
): Promise<AvatarGenerateResult> {
	const seed = resolveSeed(params.seed);
	const body: Record<string, unknown> = {
		prompt: params.prompt,
		negative_prompt: params.negativePrompt,
		steps: params.steps,
		cfg: params.cfgScale,
		seed,
		width: params.width,
		height: params.height,
		scheduler: config.localDreamScheduler || "dpm",
	};
	if (params.aspectRatio) body.aspect_ratio = params.aspectRatio;
	if (params.width === params.height) body.size = params.width;
	if (params.referenceImageDataUrl) {
		const reference = await prepareLocalDreamReferenceImage(params.referenceImageDataUrl);
		const denoise = params.denoiseStrength ?? DEFAULT_IMG2IMG_DENOISE;
		body.image = encodeBase64(reference.bytes);
		body.denoise_strength = denoise;
		logger.info("[Avatar] LocalDream 使用参考图，切换为图生图", {
			bytes: reference.bytes.length,
			compressed: reference.compressed,
			width: reference.width,
			height: reference.height,
			denoise,
		});
	}

	onProgress?.({ statusText: "LocalDream 生成中…" });
	const requestId = `localdream-${Date.now()}-${Math.random().toString(16).slice(2)}`;
	const reportStep = (step: number, totalSteps: number) => {
		if (!Number.isFinite(step) || !Number.isFinite(totalSteps) || totalSteps <= 0) return;
		onProgress?.({
			statusText: `LocalDream 生成中… ${step}/${totalSteps} 步`,
			step,
			totalSteps,
		});
	};
	let res: AvatarHttpResult;
	let unlisten: (() => void) | null = null;
	try {
		if (shouldUseRustProxy()) {
			// Rust 代理逐块读取 text/event-stream，通过 avatar-progress 事件实时回传步数
			const { listen } = await import("@tauri-apps/api/event");
			unlisten = await listen<LocalDreamProgressEvent>("avatar-progress", (event) => {
				const payload = event.payload;
				if (!payload || payload.requestId !== requestId) return;
				if (typeof payload.step === "number" && typeof payload.totalSteps === "number") {
					reportStep(payload.step, payload.totalSteps);
				}
			});
			const response = await invoke<TauriProxyResponse>("avatar_http_stream", {
				method: "POST",
				url: `${endpoint}/generate`,
				body: JSON.stringify(body),
				bodyBase64: null,
				contentType: null,
				timeoutSecs: LOCAL_DREAM_TIMEOUT_SECS,
				requestId,
			});
			const bytes = decodeBase64(response.bodyBase64);
			res = {
				status: response.status,
				ok: response.status >= 200 && response.status < 300,
				contentType: response.contentType ?? "",
				bytes,
				text: new TextDecoder().decode(bytes),
			};
		} else {
			res = await fetchLocalDreamStreaming(endpoint, body, LOCAL_DREAM_TIMEOUT_SECS, reportStep);
		}
	} finally {
		if (unlisten) unlisten();
	}
	if (!res.ok) {
		throw new Error(`LocalDream 生成失败（HTTP ${res.status}）：${extractErrorDetail(res.text)}`);
	}

	let complete: LocalDreamCompletePayload | null = null;
	if (res.contentType.toLowerCase().includes("text/event-stream") || res.text.includes("data:")) {
		for (const payload of parseSseDataPayloads(res.text)) {
			const record = asRecord(payload);
			if (!record) continue;
			const type = typeof record.type === "string" ? record.type : "";
			if (type === "error" || typeof record.error === "string") {
				throw new Error(`LocalDream 生成失败：${pickErrorMessage(record) || "未知错误"}`);
			}
			if (type === "complete" && typeof record.image === "string") {
				complete = record as unknown as LocalDreamCompletePayload;
			}
		}
	} else {
		const json = asRecord(parseJsonSafe(res.text));
		if (json && (json.type === "error" || typeof json.error === "string")) {
			throw new Error(`LocalDream 生成失败：${pickErrorMessage(json) || "未知错误"}`);
		}
		if (json && typeof json.image === "string" && typeof json.width === "number" && typeof json.height === "number") {
			complete = json as unknown as LocalDreamCompletePayload;
		} else {
			throw new Error(`LocalDream 返回了无法识别的结果：${extractErrorDetail(res.text)}`);
		}
	}
	if (!complete) throw new Error("LocalDream 未返回完整图片结果");

	const dataUrl = rawRgbToAvatarDataUrl(
		complete.image,
		complete.width,
		complete.height,
		complete.channels ?? 3,
		params,
	);
	const finalSeed = typeof complete.seed === "number" ? complete.seed : seed;
	logger.info("[Avatar] LocalDream 生成完成", {
		width: complete.width,
		height: complete.height,
		seed: finalSeed,
	});
	return { dataUrl, seed: finalSeed };
}

/** Nightmare 空闲等待选项 */
export interface NightmareIdleWaitOptions {
	/** 总等待上限（毫秒）；未传 deadline 时生效 */
	timeoutMs?: number;
	/** 轮询间隔（毫秒） */
	pollIntervalMs?: number;
	/** 等待截止时间戳（毫秒），优先于 timeoutMs */
	deadline?: number;
	/** 等待期间状态回调 */
	onProgress?: (progress: AvatarProgress) => void;
}

/**
 * 等待 Nightmare 退出忙碌状态：轮询 GET /info 的 busy 字段。
 * 返回 true 表示服务已空闲，false 表示等待超时；单次查询失败会继续重试直到超时。
 */
export async function waitForNightmareIdle(
	baseEndpoint: string,
	authorization: string,
	options: NightmareIdleWaitOptions = {},
): Promise<boolean> {
	const startedAt = Date.now();
	const deadline = options.deadline ?? startedAt + (options.timeoutMs ?? NIGHTMARE_TIMEOUT_SECS * 1000);
	const interval = Math.max(10, options.pollIntervalMs ?? NIGHTMARE_BUSY_POLL_INTERVAL_MS);
	let lastError = "";
	for (;;) {
		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			if (lastError) logger.warn("[Avatar] 等待 Nightmare 空闲超时", { lastError });
			return false;
		}
		try {
			const res = await avatarHttpRequest(
				"GET",
				`${baseEndpoint}/info`,
				undefined,
				NIGHTMARE_BUSY_INFO_TIMEOUT_SECS,
				undefined,
				authorization,
			);
			const info = res.ok ? asRecord(parseJsonSafe(res.text)) : null;
			if (info && info.busy === false) return true;
			lastError = res.ok ? "Nightmare 仍在渲染" : `HTTP ${res.status}：${extractErrorDetail(res.text)}`;
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
		const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
		options.onProgress?.({
			statusText: `Nightmare 正在渲染其他任务，等待空闲后继续…（已等待 ${elapsedSec} 秒）`,
		});
		const waitMs = Math.min(interval, Math.max(0, deadline - Date.now()));
		if (waitMs <= 0) return false;
		await delay(waitMs);
	}
}

/** Nightmare 单次生成记录：409 时可接上同参数结果，或等待其结束后再提交 */
interface NightmareRunRecord {
	id: number;
	/** 请求特征（随机种子归一化），用于判断是否同一次生成 */
	signature: string;
	promise: Promise<AvatarGenerateResult>;
	/** 是否仍在进行 */
	running: boolean;
	/** 结束时间戳（用于过期清理） */
	settledAt: number;
	/** 成功生成的结果（失败时不设置），供刚完成的并发/重试请求接上 */
	result?: AvatarGenerateResult;
}

const nightmareRunRecords = new Map<string, NightmareRunRecord[]>();
let nightmareRunRecordSeq = 0;

/** 清理指定服务地址下已结束超过保留时长的生成记录 */
function pruneNightmareRunRecords(key: string): NightmareRunRecord[] {
	const records = nightmareRunRecords.get(key) ?? [];
	const now = Date.now();
	const alive = records.filter(
		(record) => record.running || now - record.settledAt < NIGHTMARE_RUN_RECORD_TTL_MS,
	);
	if (alive.length > 0) nightmareRunRecords.set(key, alive);
	else nightmareRunRecords.delete(key);
	return alive;
}

/** 在截止时间前等待 Promise，超时返回 null */
async function waitWithinDeadline<T>(promise: Promise<T>, deadline: number): Promise<T | null> {
	const remaining = deadline - Date.now();
	if (remaining <= 0) return null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), remaining);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

/**
 * 409 后的等待策略：
 * 1. 本应用更早发起的生成仍在进行：等待它们结束（服务锁随后释放，可直接重新提交）；
 * 2. 无本应用进行中任务（手机 App 或其他客户端占用）：轮询 /info 直到空闲。
 * 返回 true 表示可以重新提交，false 表示等待超时。
 */
async function waitForNightmareBusyRelease(
	busyDetail: string,
	runKey: string,
	baseEndpoint: string,
	authorization: string,
	selfId: number,
	deadline: number,
	onProgress?: (progress: AvatarProgress) => void,
): Promise<boolean> {
	// 只等待更早发起的请求，避免多个并发请求在 409 后互相等待形成死锁
	const others = pruneNightmareRunRecords(runKey).filter(
		(item) => item.running && item.id < selfId,
	);
	if (others.length > 0) {
		logger.info("[Avatar]", "Nightmare 忙碌，等待本应用进行中的渲染结束", { count: others.length });
		onProgress?.({ statusText: "Nightmare 正在渲染上一项任务，等待完成后继续…" });
		const settled = await waitWithinDeadline(
			Promise.allSettled(others.map((item) => item.promise)),
			deadline,
		);
		return !!settled && Date.now() < deadline;
	}
	logger.info("[Avatar]", "Nightmare 忙碌且无本应用进行中任务，轮询等待空闲", { detail: busyDetail });
	onProgress?.({ statusText: "Nightmare 正在渲染其他任务，等待空闲后继续…" });
	return waitForNightmareIdle(baseEndpoint, authorization, { deadline, onProgress });
}

/** 解析 Nightmare /run 成功响应并下载结果图片 */
async function finishNightmareRun(
	res: AvatarHttpResult,
	baseEndpoint: string,
	authorization: string,
	params: ImageGenerateRequest,
	modelId: string,
	seed: number,
	onProgress?: (progress: AvatarProgress) => void,
): Promise<AvatarGenerateResult> {
	const json = asRecord(parseJsonSafe(res.text));
	if (!json) throw new Error(`Nightmare 返回了无法识别的结果：${extractErrorDetail(res.text)}`);
	if (typeof json.error === "string" && json.error.trim()) {
		throw new Error(`Nightmare 生成失败：${json.error.trim()}`);
	}
	const results = Array.isArray(json.results)
		? json.results
				.map((item) => asRecord(item))
				.filter((item): item is Record<string, unknown> => !!item)
		: [];
	const result =
		results.find((item) => item.kind === "image" && typeof item.url === "string") ??
		results.find((item) => typeof item.url === "string");
	const resultUrl = typeof result?.url === "string" ? result.url.trim() : "";
	if (!resultUrl) throw new Error("Nightmare 未返回图片结果");

	onProgress?.({ statusText: "下载生成结果…" });
	// /run 返回的 results[].url 是相对地址，需要拼接服务地址后携带令牌下载
	const absoluteUrl = /^https?:\/\//i.test(resultUrl)
		? resultUrl
		: `${baseEndpoint}${resultUrl.startsWith("/") ? "" : "/"}${resultUrl}`;
	const imageRes = await avatarHttpRequest(
		"GET",
		absoluteUrl,
		undefined,
		DEFAULT_TIMEOUT_SECS,
		undefined,
		authorization,
	);
	if (!imageRes.ok) {
		throw new Error(`下载 Nightmare 生成图片失败（HTTP ${imageRes.status}）：${extractErrorDetail(imageRes.text)}`);
	}
	const dataUrl = await imageBytesToAvatarDataUrl(imageRes.bytes, imageRes.contentType || "image/png", params);
	logger.info("[Avatar] Nightmare 生成完成", { model: modelId, bytes: imageRes.bytes.length, seed });
	return { dataUrl, seed };
}

async function generateWithNightmare(
	config: AvatarConfig,
	endpoint: string,
	params: ImageGenerateRequest,
	onProgress?: (progress: AvatarProgress) => void,
): Promise<AvatarGenerateResult> {
	const token = resolveNightmareToken(config);
	if (!token) throw new Error("请先在 设置 → 角色头像 中填写 Nightmare API 令牌");
	const authorization = `Bearer ${token}`;
	// 允许 endpoint 为粘贴的完整 API 链接，统一取根地址拼接接口路径
	const baseEndpoint = parseNightmareEndpoint(endpoint).endpoint;

	onProgress?.({ statusText: "读取 Nightmare 模型列表…" });
	const models = await fetchNightmareModels(endpoint, token);
	// Wan 系列为视频模型，不能用于图片生成
	const imageModels = models.filter((item) => item.family?.toUpperCase() !== "WAN");
	const wantedModel = config.nightmareModel.trim();
	const model = wantedModel ? imageModels.find((item) => item.id === wantedModel) : imageModels[0];
	if (!model) {
		throw new Error(
			wantedModel
				? `Nightmare 未安装图像模型「${wantedModel}」，请检查设置或在手机端下载`
				: "Nightmare 未安装可用的图像模型，请先在手机端下载",
		);
	}

	const seed = resolveSeed(params.seed);
	const selectedModel = model;
	const body: Record<string, unknown> = {
		flow: params.referenceImageDataUrl ? "img2img" : "txt2img",
		model: selectedModel.id,
		prompt: params.prompt,
		negative: params.negativePrompt,
		seed,
		steps: params.steps,
		cfg: params.cfgScale,
	};
	// SDXL / SDXL Swap / Anima 画布固定，只能通过 aspect 选择画幅；其余模型直接传宽高
	if (NIGHTMARE_FIXED_CANVAS_FAMILIES.has((selectedModel.family ?? "").toUpperCase())) {
		body.aspect = nearestNightmareAspect(params.width, params.height);
	} else {
		body.width = params.width;
		body.height = params.height;
	}
	if (params.referenceImageDataUrl) {
		const parsed = parseDataUrlBytes(params.referenceImageDataUrl);
		if (!parsed) throw new Error("参考图格式无效，无法进行图生图");
		body.denoise = params.denoiseStrength ?? DEFAULT_IMG2IMG_DENOISE;
		body.images = { image: encodeBase64(parsed.bytes) };
	}

	const runKey = `${baseEndpoint}\u0000${token}`;
	// 随机种子（-1）视为同一次生成请求，固定种子按种子区分
	const runSignature = JSON.stringify({
		...body,
		seed: params.seed >= 0 ? seed : "random",
	});
	const recordId = ++nightmareRunRecordSeq;
	const deadline = Date.now() + NIGHTMARE_TIMEOUT_SECS * 1000;
	const runPromise = runNightmareGeneration();
	const record: NightmareRunRecord = {
		id: recordId,
		signature: runSignature,
		promise: runPromise,
		running: true,
		settledAt: 0,
	};
	nightmareRunRecords.set(runKey, [...pruneNightmareRunRecords(runKey), record]);
	const settleRecord = (result?: AvatarGenerateResult) => {
		record.running = false;
		record.settledAt = Date.now();
		if (result) record.result = result;
	};
	void runPromise.then(
		(result) => settleRecord(result),
		() => settleRecord(),
	);
	try {
		return await runPromise;
	} finally {
		pruneNightmareRunRecords(runKey);
	}

	async function runNightmareGeneration(): Promise<AvatarGenerateResult> {
		for (;;) {
			// 已有同参数生成在进行或刚完成：直接接上其结果，避免重复渲染或 409
			const reusable = pruneNightmareRunRecords(runKey)
				.filter(
					(item) =>
						item.id !== recordId &&
						item.signature === runSignature &&
						(item.running || item.result),
				)
				.sort((a, b) => b.id - a.id)[0];
			if (reusable?.result) {
				logger.info("[Avatar]", "Nightmare 接上刚完成的同参数生成结果");
				return reusable.result;
			}
			if (reusable) {
				logger.info("[Avatar]", "Nightmare 已有相同生成进行中，等待接上结果");
				onProgress?.({ statusText: "Nightmare 正在渲染相同任务，等待接上结果…" });
				try {
					const reused = await waitWithinDeadline(reusable.promise, deadline);
					if (reused) return reused;
				} catch (error) {
					logger.warn("[Avatar]", "接上 Nightmare 进行中生成失败，改为重新提交:", error);
				}
				if (Date.now() >= deadline) {
					throw new Error("Nightmare 生成超时：等待已有渲染结果超时");
				}
				continue;
			}

			const remainingSecs = Math.ceil((deadline - Date.now()) / 1000);
			if (remainingSecs <= 0) {
				throw new Error("Nightmare 生成超时：等待渲染任务完成超时");
			}
			onProgress?.({ statusText: `Nightmare 生成中（${selectedModel.label || selectedModel.id}）…` });
			const res = await avatarHttpRequest(
				"POST",
				`${baseEndpoint}/run`,
				body,
				remainingSecs,
				undefined,
				authorization,
			);
			if (res.ok) {
				return finishNightmareRun(res, baseEndpoint, authorization, params, selectedModel.id, seed, onProgress);
			}
			if (res.status !== 409) {
				throw new Error(`Nightmare 生成失败（HTTP ${res.status}）：${extractErrorDetail(res.text)}`);
			}

			// 409：已有渲染占用服务（本应用上一请求、手机 App 或其他客户端），等待/接上后重新提交
			const busyDetail = extractErrorDetail(res.text);
			logger.warn("[Avatar]", "Nightmare 收到 409，已有渲染进行中", { detail: busyDetail });
			const released = await waitForNightmareBusyRelease(
				busyDetail,
				runKey,
				baseEndpoint,
				authorization,
				recordId,
				deadline,
				onProgress,
			);
			if (!released) {
				throw new Error(`Nightmare 生成失败（HTTP 409）：${busyDetail}（等待已有渲染完成超时）`);
			}
		}
	}
}

/** 上传图生图参考图到 ComfyUI，返回 LoadImage 可用的图片名 */
async function uploadComfyReferenceImage(endpoint: string, dataUrl: string): Promise<string> {
	const parsed = parseDataUrlBytes(dataUrl);
	if (!parsed) throw new Error("参考图格式无效，无法上传到 ComfyUI");
	const ext = parsed.mime.includes("png") ? "png" : "jpg";
	const filename = `proofreader_ref_${Date.now()}.${ext}`;
	const boundary = `----proofreader${Math.random().toString(16).slice(2)}`;
	const encoder = new TextEncoder();
	const head = encoder.encode(
		`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${filename}"\r\nContent-Type: ${parsed.mime}\r\n\r\n`,
	);
	const tail = encoder.encode(
		`\r\n--${boundary}\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n--${boundary}\r\nContent-Disposition: form-data; name="type"\r\n\r\ninput\r\n--${boundary}--\r\n`,
	);
	const bytes = concatUint8Arrays(head, parsed.bytes, tail);
	const res = await avatarHttpRequest(
		"POST",
		`${endpoint}/upload/image`,
		undefined,
		DEFAULT_TIMEOUT_SECS,
		{ bytes, contentType: `multipart/form-data; boundary=${boundary}` },
	);
	if (!res.ok) {
		throw new Error(`上传参考图到 ComfyUI 失败（HTTP ${res.status}）：${extractErrorDetail(res.text)}`);
	}
	const json = asRecord(parseJsonSafe(res.text));
	const name = typeof json?.name === "string" ? json.name.trim() : "";
	if (!name) throw new Error("ComfyUI 上传参考图未返回文件名");
	const subfolder = typeof json?.subfolder === "string" ? json.subfolder.trim() : "";
	return subfolder ? `${subfolder}/${name}` : name;
}

async function fetchComfyCheckpoints(endpoint: string): Promise<string[]> {
	const res = await avatarHttpRequest("GET", `${endpoint}/object_info/CheckpointLoaderSimple`, undefined, 15);
	if (!res.ok) throw new Error(`获取 ComfyUI 模型列表失败（HTTP ${res.status}）`);
	const data = asRecord(parseJsonSafe(res.text));
	const node = asRecord(data?.CheckpointLoaderSimple);
	const input = asRecord(node?.input);
	const required = asRecord(input?.required);
	const ckptName = required?.ckpt_name;
	if (!Array.isArray(ckptName) || !Array.isArray(ckptName[0])) return [];
	return (ckptName[0] as unknown[]).filter((item): item is string => typeof item === "string");
}

/**
 * 从 ComfyUI 历史结果中挑选成品图片：
 * 优先正式输出节点（SaveImage，type=output），跳过上传的参考图及其预览（PreviewImage，type=temp），
 * 避免自定义工作流中的参考图预览被误当成品返回；没有正式输出时再回退到首个非参考图预览。
 */
export function findFirstImage(entry: ComfyHistoryEntry, excludedReference?: string): ComfyImageRef | null {
	const outputs = entry.outputs;
	if (!outputs) return null;
	const excludedBase = excludedReference?.trim().split("/").pop() ?? "";
	const isReferenceImage = (image: ComfyImageRef) =>
		image.filename.startsWith("proofreader_ref_") ||
		(!!excludedBase && (image.filename === excludedReference || image.filename === excludedBase));
	const candidates: ComfyImageRef[] = [];
	for (const nodeOutput of Object.values(outputs)) {
		const images = nodeOutput?.images;
		if (!Array.isArray(images)) continue;
		for (const image of images) {
			if (!image || typeof image.filename !== "string" || !image.filename) continue;
			if (isReferenceImage(image)) continue;
			candidates.push(image);
		}
	}
	if (candidates.length === 0) return null;
	return candidates.find((image) => image.type === "output") ?? candidates[0];
}

/**
 * Web 端调用 LocalDream /generate：读取 SSE 流并实时解析 progress / complete / error。
 * 返回与普通请求一致的结果结构（SSE 成功时把 complete 载荷包装为 JSON 结果）；
 * 非流式响应（如 400 JSON 错误体）按原始字节返回交由上层统一报错。
 */
async function fetchLocalDreamStreaming(
	endpoint: string,
	body: Record<string, unknown>,
	timeoutSecs: number,
	onStep: (step: number, totalSteps: number) => void,
): Promise<AvatarHttpResult> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutSecs * 1000);
	try {
		const response = await fetch(`${endpoint}/generate`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
			body: JSON.stringify(body),
			signal: controller.signal,
		});
		const contentType = response.headers.get("content-type") ?? "";
		const isSse = contentType.toLowerCase().includes("text/event-stream");
		if (!response.ok || !isSse) {
			const bytes = new Uint8Array(await response.arrayBuffer());
			return {
				status: response.status,
				ok: response.ok,
				contentType,
				bytes,
				text: new TextDecoder().decode(bytes),
			};
		}
		const state: { complete: LocalDreamCompletePayload | null; errorMessage: string } = {
			complete: null,
			errorMessage: "",
		};
		const parser = createIncrementalSseParser((payload) => {
			const record = asRecord(payload);
			if (!record) return;
			const type = typeof record.type === "string" ? record.type : "";
			if (type === "error" || typeof record.error === "string") {
				state.errorMessage = pickErrorMessage(record) || "未知错误";
				return;
			}
			if (type === "progress") {
				const step = typeof record.step === "number" ? record.step : Number.NaN;
				const totalRaw = record.total_steps ?? record.totalSteps;
				const total = typeof totalRaw === "number" ? totalRaw : Number.NaN;
				if (Number.isFinite(step) && Number.isFinite(total)) onStep(step, total);
				return;
			}
			if (type === "complete" && typeof record.image === "string") {
				state.complete = record as unknown as LocalDreamCompletePayload;
			}
		});
		const reader = response.body?.getReader();
		if (!reader) {
			parser.feed(await response.text());
			parser.flush();
		} else {
			const decoder = new TextDecoder();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (value) parser.feed(decoder.decode(value, { stream: true }));
			}
			const tail = decoder.decode();
			if (tail) parser.feed(tail);
			parser.flush();
		}
		if (state.errorMessage) throw new Error(`LocalDream 生成失败：${state.errorMessage}`);
		if (!state.complete) throw new Error("LocalDream 未返回完整图片结果");
		const text = JSON.stringify(state.complete);
		const bytes = new TextEncoder().encode(text);
		return { status: response.status, ok: true, contentType: "application/json", bytes, text };
	} finally {
		clearTimeout(timer);
	}
}

/** 原始字节请求体（用于 multipart 上传参考图） */
interface AvatarRawRequest {
	bytes: Uint8Array;
	contentType: string;
}

/** 发起 HTTP 请求：真实桌面/移动端经 Rust 代理，Web 端走浏览器 fetch */
async function avatarHttpRequest(
	method: "GET" | "POST",
	url: string,
	body: unknown,
	timeoutSecs = DEFAULT_TIMEOUT_SECS,
	raw?: AvatarRawRequest,
	authorization?: string,
): Promise<AvatarHttpResult> {
	if (shouldUseRustProxy()) {
		const response = await invoke<TauriProxyResponse>("avatar_http_request", {
			method,
			url,
			body: raw || body === undefined ? null : JSON.stringify(body),
			bodyBase64: raw ? encodeBase64(raw.bytes) : null,
			contentType: raw ? raw.contentType : null,
			timeoutSecs,
			authorization: authorization ?? null,
		});
		const bytes = decodeBase64(response.bodyBase64);
		return {
			status: response.status,
			ok: response.status >= 200 && response.status < 300,
			contentType: response.contentType ?? "",
			bytes,
			text: new TextDecoder().decode(bytes),
		};
	}

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutSecs * 1000);
	try {
		const headers: Record<string, string> = {};
		if (raw) headers["Content-Type"] = raw.contentType;
		else if (body !== undefined) headers["Content-Type"] = "application/json";
		if (authorization) headers.Authorization = authorization;
		const response = await fetch(url, {
			method,
			headers: Object.keys(headers).length > 0 ? headers : undefined,
			body: raw
				? new Blob([raw.bytes.slice().buffer as ArrayBuffer], { type: raw.contentType })
				: body === undefined
					? undefined
					: JSON.stringify(body),
			signal: controller.signal,
		});
		const bytes = new Uint8Array(await response.arrayBuffer());
		return {
			status: response.status,
			ok: response.ok,
			contentType: response.headers.get("content-type") ?? "",
			bytes,
			text: new TextDecoder().decode(bytes),
		};
	} finally {
		clearTimeout(timer);
	}
}

/** 是否走 Rust 代理：Web 构建或非 Tauri 浏览器环境直接 fetch */
function shouldUseRustProxy(): boolean {
	return getBuildTarget() !== "web";
}

function resolveSeed(seed: number): number {
	if (!Number.isFinite(seed) || seed < 0) return Math.floor(Math.random() * 2_147_483_647);
	return Math.floor(seed);
}

function createClientId(): string {
	const cryptoObj = globalThis.crypto as Crypto | undefined;
	if (cryptoObj && typeof cryptoObj.randomUUID === "function") return cryptoObj.randomUUID();
	return `proofreader-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJsonSafe(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function asRecord(value: unknown): Record<string, unknown> | null {
	if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
	return null;
}

function pickErrorMessage(value: unknown): string {
	if (typeof value === "string") return value;
	const record = asRecord(value);
	if (!record) return "";
	for (const key of ["message", "error", "detail", "msg"]) {
		const item = record[key];
		if (typeof item === "string" && item.trim()) return item;
		if (item && typeof item === "object") {
			const nested = pickErrorMessage(item);
			if (nested) return nested;
		}
	}
	return "";
}

function extractErrorDetail(text: string): string {
	const trimmed = text.trim();
	if (!trimmed) return "空响应";
	const parsed = parseJsonSafe(trimmed);
	const message = pickErrorMessage(parsed);
	if (message) return message;
	return trimmed.slice(0, 300);
}

function decodeBase64(base64: string): Uint8Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

/** 解析 base64 图片 data URL；非 base64 或损坏时返回 null */
function parseDataUrlBytes(dataUrl: string): { mime: string; bytes: Uint8Array } | null {
	const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(dataUrl.trim());
	if (!match || !match[2]) return null;
	const mime = (match[1] || "image/jpeg").trim().toLowerCase();
	try {
		return { mime, bytes: decodeBase64(match[3]) };
	} catch {
		return null;
	}
}

function concatUint8Arrays(...parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const result = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

/** 将 LocalDream 返回的原始 RGB 像素转为保持比例的 JPEG data URL */
function rawRgbToAvatarDataUrl(
	base64: string,
	width: number,
	height: number,
	channels: number,
	options: ImageGenerateRequest,
): string {
	const bytes = decodeBase64(base64);
	const bpp = channels === 4 ? 4 : 3;
	if (width <= 0 || height <= 0 || bytes.length < width * height * bpp) {
		throw new Error("LocalDream 返回的图片数据不完整");
	}
	const source = document.createElement("canvas");
	source.width = width;
	source.height = height;
	const ctx = source.getContext("2d");
	if (!ctx) throw new Error("当前环境不支持 Canvas，无法处理头像图片");
	const imageData = ctx.createImageData(width, height);
	for (let i = 0, src = 0, dst = 0; i < width * height; i++, src += bpp, dst += 4) {
		imageData.data[dst] = bytes[src];
		imageData.data[dst + 1] = bytes[src + 1];
		imageData.data[dst + 2] = bytes[src + 2];
		imageData.data[dst + 3] = bpp === 4 ? bytes[src + 3] : 255;
	}
	ctx.putImageData(imageData, 0, 0);
	return resizeToAvatarDataUrl(source, width, height, options);
}

/** 将 ComfyUI 返回的图片字节转为保持比例的 JPEG data URL */
async function imageBytesToAvatarDataUrl(
	bytes: Uint8Array,
	contentType: string,
	options: ImageGenerateRequest,
): Promise<string> {
	const blob = new Blob([bytes.buffer as ArrayBuffer], { type: contentType || "image/png" });
	const objectUrl = URL.createObjectURL(blob);
	try {
		const image = await loadImage(objectUrl);
		return resizeToAvatarDataUrl(image, image.naturalWidth, image.naturalHeight, options);
	} finally {
		URL.revokeObjectURL(objectUrl);
	}
}

function loadImage(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const image = new Image();
		image.onload = () => resolve(image);
		image.onerror = () => reject(new Error("生成结果图片解码失败"));
		image.src = src;
	});
}

/** 将任意尺寸图片按原始比例缩放（默认长边 384；封面受最大宽高约束）并编码为 JPEG data URL */
function resizeToAvatarDataUrl(
	source: CanvasImageSource,
	width: number,
	height: number,
	options: ImageGenerateRequest,
): string {
	if (width <= 0 || height <= 0) throw new Error("生成结果图片尺寸无效");
	const constraints = [
		options.outputMaxSide ? options.outputMaxSide / Math.max(width, height) : 1,
		options.outputMaxWidth ? options.outputMaxWidth / width : 1,
		options.outputMaxHeight ? options.outputMaxHeight / height : 1,
	];
	const scale = Math.min(1, ...constraints);
	const targetWidth = Math.max(1, Math.round(width * scale));
	const targetHeight = Math.max(1, Math.round(height * scale));
	const canvas = document.createElement("canvas");
	canvas.width = targetWidth;
	canvas.height = targetHeight;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("当前环境不支持 Canvas，无法处理图片");
	ctx.fillStyle = "#ffffff";
	ctx.fillRect(0, 0, targetWidth, targetHeight);
	ctx.drawImage(source, 0, 0, width, height, 0, 0, targetWidth, targetHeight);
	return canvas.toDataURL("image/jpeg", options.jpegQuality ?? 0.86);
}
