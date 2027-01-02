// ============================================================
// 模型能力档案：统一按模型类型决定提示词格式、分块策略与能力边界
// ============================================================
import type { LocalModelConfig, ModelTaskType } from "../types";
import { useLocalModelStore } from "../stores/localModelStore";

/** 模型类型手动设置：auto 表示自动推断 */
export type ModelTypePreference = "auto" | ModelTaskType;

/** 模型类型展示名 */
export const MODEL_TYPE_LABELS: Record<ModelTaskType, string> = {
	general: "通用模型",
	correction: "纠错专用模型",
};

/** 纠错专用模型的原生单轮输入前缀（训练格式，不接受 system 指令） */
export const CORRECTION_PROMPT_PREFIX = "文本纠错：\n";

/** 纠错模型单次请求的最大字数（1.5B 模型超过约 300 字容易截断/复读） */
export const CORRECTION_CHUNK_MAX_CHARS = 220;

export type ModelPromptFormat = "chat" | "correction-native";
export type ModelTypeSource = "override" | "metadata" | "inferred" | "default";

/** 模型能力档案 */
export interface ModelProfile {
	/** 最终生效的任务类型 */
	type: ModelTaskType;
	/** 展示名 */
	typeLabel: string;
	/** 类型来源：用户手动覆盖 / Rust 元数据 / 名称推断 / 默认通用 */
	typeSource: ModelTypeSource;
	/** 校对消息格式 */
	promptFormat: ModelPromptFormat;
	/** 是否支持校对之外的功能（角色扮演、续写、事件抽取等） */
	supportsGeneralTasks: boolean;
	/** 是否允许用户自定义校对 Prompt（纠错专用模型固定原生格式） */
	allowCustomProofreadPrompt: boolean;
	/** 单次请求建议最大字数（undefined 表示不分块） */
	maxCharsPerRequest?: number;
}

const GENERAL_PROFILE: ModelProfile = {
	type: "general",
	typeLabel: MODEL_TYPE_LABELS.general,
	typeSource: "default",
	promptFormat: "chat",
	supportsGeneralTasks: true,
	allowCustomProofreadPrompt: true,
};

const CORRECTION_PROFILE: ModelProfile = {
	type: "correction",
	typeLabel: MODEL_TYPE_LABELS.correction,
	typeSource: "metadata",
	promptFormat: "correction-native",
	supportsGeneralTasks: false,
	allowCustomProofreadPrompt: false,
	maxCharsPerRequest: CORRECTION_CHUNK_MAX_CHARS,
};

function isModelTaskType(value: unknown): value is ModelTaskType {
	return value === "general" || value === "correction";
}

/** 根据模型元数据/文件名推断任务类型（仅纠错模型命名会被识别，其余按通用模型） */
export function inferModelTypeFromMetadata(input: {
	modelType?: string;
	family?: string;
	filename?: string;
	name?: string;
	id?: string;
}): ModelTaskType {
	if (isModelTaskType(input.modelType)) return input.modelType;
	if ((input.family ?? "").toLowerCase() === "correction") return "correction";
	const fingerprint = [input.id ?? "", input.name ?? "", input.filename ?? ""].join(" ").toLowerCase();
	if (/correction|errorcorrector|纠错/.test(fingerprint)) return "correction";
	return "general";
}

/** 生成覆盖标签的 key（按来源与模型标识隔离，避免不同模型互相影响） */
export function modelTypeOverrideKey(source: "builtin" | "external", modelId: string): string {
	return `${source}:${modelId}`;
}

/** 更新覆盖标签（选中 auto 时删除对应键） */
export function updateModelTypeOverrides(
	localConfig: LocalModelConfig,
	key: string,
	preference: ModelTypePreference,
): Record<string, ModelTaskType> {
	const next = { ...(localConfig.modelTypeOverrides ?? {}) };
	if (preference === "auto") {
		delete next[key];
	} else {
		next[key] = preference;
	}
	return next;
}

interface ModelProfileSelection {
	key: string | null;
	preference: ModelTypePreference;
	profile: ModelProfile;
}

function resolveSelection(localConfig: LocalModelConfig): ModelProfileSelection {
	const overrides = localConfig.modelTypeOverrides ?? {};

	// 未启用本地模型或选择云端时，实际走云端通用模型
	if (!localConfig.enabled || localConfig.modelSource === "cloud") {
		return { key: null, preference: "auto", profile: { ...GENERAL_PROFILE } };
	}

	if (localConfig.modelSource === "local-external") {
		const key = modelTypeOverrideKey("external", localConfig.externalModel || "default");
		const explicit = overrides[key];
		if (isModelTaskType(explicit)) {
			const base = explicit === "correction" ? CORRECTION_PROFILE : GENERAL_PROFILE;
			return { key, preference: explicit, profile: { ...base, typeSource: "override" } };
		}
		const inferred = inferModelTypeFromMetadata({
			id: localConfig.externalModel,
			name: localConfig.externalModel,
		});
		const base = inferred === "correction" ? CORRECTION_PROFILE : GENERAL_PROFILE;
		return {
			key,
			preference: "auto",
			profile: { ...base, typeSource: inferred === "correction" ? "inferred" : "default" },
		};
	}

	if (localConfig.modelSource === "local-builtin") {
		const builtin = useLocalModelStore.getState().builtin;
		const all = [...builtin.presetModels, ...builtin.downloadedModels, ...builtin.importedModels];
		const loaded = builtin.loadedModelId
			? all.find((m) => m.id === builtin.loadedModelId)
			: undefined;
		// 模型尚未加载时按加载门控的默认选择推断，保证首轮请求也使用正确格式
		const candidate =
			loaded ??
			builtin.downloadedModels.find((m) => m.recommended) ??
			builtin.downloadedModels[0] ??
			builtin.importedModels[0];
		const modelId = loaded?.id ?? builtin.loadedModelId ?? candidate?.id ?? localConfig.builtinModelPath;
		const key = modelTypeOverrideKey("builtin", modelId || "default");
		const explicit = overrides[key];
		if (isModelTaskType(explicit)) {
			const base = explicit === "correction" ? CORRECTION_PROFILE : GENERAL_PROFILE;
			return { key, preference: explicit, profile: { ...base, typeSource: "override" } };
		}
		const metadataType = candidate?.model_type;
		const inferred = inferModelTypeFromMetadata({
			modelType: metadataType,
			family: candidate?.family,
			filename: candidate?.filename,
			name: candidate?.name,
			id: candidate?.id,
		});
		const base = inferred === "correction" ? CORRECTION_PROFILE : GENERAL_PROFILE;
		let typeSource: ModelTypeSource = "default";
		if (inferred === "correction") {
			typeSource = isModelTaskType(metadataType) || candidate?.family === "correction" ? "metadata" : "inferred";
		} else if (isModelTaskType(metadataType)) {
			typeSource = "metadata";
		}
		return { key, preference: "auto", profile: { ...base, typeSource } };
	}

	// 云端 API 模型默认按通用模型处理，不暴露类型覆盖
	return { key: null, preference: "auto", profile: { ...GENERAL_PROFILE } };
}

/** 解析当前生效的模型能力档案 */
export function resolveModelProfile(localConfig: LocalModelConfig): ModelProfile {
	return resolveSelection(localConfig).profile;
}

/** 读取当前模型的类型选择状态（供设置界面显示/修改） */
export function getModelTypeSelection(
	localConfig: LocalModelConfig,
): { key: string | null; preference: ModelTypePreference; profile: ModelProfile } {
	const selection = resolveSelection(localConfig);
	return {
		key: selection.key,
		preference: selection.preference,
		profile: selection.profile,
	};
}

/** 判断消息是否为纠错专用模型的原生单轮请求 */
export function isCorrectionNativeMessages(
	messages: ReadonlyArray<{ role: string; content: string }>,
): boolean {
	return (
		messages.length === 1 &&
		messages[0].role === "user" &&
		messages[0].content.startsWith(CORRECTION_PROMPT_PREFIX)
	);
}

/** 能力边界错误提示 */
export const CORRECTION_MODEL_CAPABILITY_ERROR =
	"当前模型为纠错专用模型，仅支持逐段校对，请在设置中切换通用模型后再使用该功能";
