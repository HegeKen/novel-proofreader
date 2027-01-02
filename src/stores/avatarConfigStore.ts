// ============================================================
// 角色头像生成配置 Store — 远程 ComfyUI / LocalDream / Nightmare 服务参数
// ============================================================
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createDiskPersistedStorage } from "../utils/diskPersistence";
import {
	DEFAULT_COMFYUI_ENDPOINT,
	DEFAULT_LOCAL_DREAM_ENDPOINT,
	DEFAULT_NIGHTMARE_ENDPOINT,
	normalizeAvatarEndpoint,
} from "../utils/avatarGenerator";
import type { AvatarConfig } from "../types";

export interface AvatarConfigState {
	avatarConfig: AvatarConfig;
	updateAvatarConfig: (patch: Partial<AvatarConfig>) => void;
}

export const DEFAULT_AVATAR_CONFIG: AvatarConfig = {
	service: "comfyui",
	endpoint: DEFAULT_COMFYUI_ENDPOINT,
	// 默认拟真写实风格，避免动漫标签
	stylePrompt:
		"photorealistic portrait photo, real person, natural skin texture, soft natural lighting, 50mm lens, sharp focus, high detail",
	negativePrompt:
		"anime, cartoon, illustration, 3d render, painting, drawing, doll, plastic skin, lowres, bad anatomy, bad hands, extra fingers, text, watermark, blurry",
	coverStylePrompt:
		"cinematic novel cover art, photorealistic, dramatic lighting, rich atmosphere, detailed scene, high detail",
	steps: 20,
	cfgScale: 7.5,
	width: 512,
	height: 512,
	shotType: "portrait",
	seed: -1,
	comfyCheckpoint: "",
	comfyWorkflowJson: "",
	localDreamScheduler: "dpm",
	nightmareToken: "",
	nightmareModel: "",
};

/** 旧版本默认的动漫风提示词，升级时替换为写实默认 */
const LEGACY_ANIME_STYLE_PROMPT =
	"anime style portrait, 1person, solo, upper body, soft lighting, detailed face, masterpiece, best quality";

export const useAvatarConfigStore = create<AvatarConfigState>()(
	persist(
		(set) => ({
			avatarConfig: DEFAULT_AVATAR_CONFIG,
			updateAvatarConfig: (patch) =>
				set((state) => ({ avatarConfig: { ...state.avatarConfig, ...patch } })),
		}),
		{
			name: "novel-proofreader-avatar-config",
			storage: createDiskPersistedStorage(),
			// 深合并：旧版本持久化数据缺少新字段时补齐默认值，并迁移旧动漫风默认提示词
			merge: (persisted, current) => {
				const saved = (persisted ?? {}) as Partial<AvatarConfigState>;
				const merged: AvatarConfig = { ...DEFAULT_AVATAR_CONFIG, ...(saved.avatarConfig ?? {}) };
				if (!merged.stylePrompt?.trim() || merged.stylePrompt.trim() === LEGACY_ANIME_STYLE_PROMPT) {
					merged.stylePrompt = DEFAULT_AVATAR_CONFIG.stylePrompt;
				}
				if (!merged.shotType) merged.shotType = "portrait";
				if (!merged.coverStylePrompt?.trim()) merged.coverStylePrompt = DEFAULT_AVATAR_CONFIG.coverStylePrompt;
				// 旧版本切换到 LocalDream 时不会自动替换默认 ComfyUI 地址，这里迁移为 LocalDream 默认地址
				if (
					merged.service === "localdream" &&
					normalizeAvatarEndpoint(merged.endpoint) === DEFAULT_COMFYUI_ENDPOINT
				) {
					merged.endpoint = DEFAULT_LOCAL_DREAM_ENDPOINT;
				}
				// Nightmare 同样避免沿用其他服务的默认地址
				if (
					merged.service === "nightmare" &&
					(normalizeAvatarEndpoint(merged.endpoint) === DEFAULT_COMFYUI_ENDPOINT ||
						normalizeAvatarEndpoint(merged.endpoint) === DEFAULT_LOCAL_DREAM_ENDPOINT)
				) {
					merged.endpoint = DEFAULT_NIGHTMARE_ENDPOINT;
				}
				return {
					...current,
					...saved,
					avatarConfig: merged,
				};
			},
		},
	),
);
