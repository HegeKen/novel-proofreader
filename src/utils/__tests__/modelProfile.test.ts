// ============================================================
// 模型能力档案测试：类型标签优先级、提示格式与能力边界
// ============================================================
import { describe, it, expect, beforeEach } from "vitest";
import {
	CORRECTION_PROMPT_PREFIX,
	getModelTypeSelection,
	inferModelTypeFromMetadata,
	isCorrectionNativeMessages,
	modelTypeOverrideKey,
	resolveModelProfile,
	updateModelTypeOverrides,
} from "../modelProfile";
import { useLocalModelStore } from "../../stores/localModelStore";
import type { LocalModelConfig } from "../../types";
import type { BuiltinModelInfo } from "../../stores/localModelStore";

const baseLocal: LocalModelConfig = {
	modelSource: "cloud",
	externalEndpoint: "http://localhost:11434",
	externalApiKey: "",
	externalModel: "",
	builtinModelPath: "",
	builtinContextSize: 4096,
	gpuLayers: -1,
	enabled: false,
};

function modelInfo(overrides: Partial<BuiltinModelInfo>): BuiltinModelInfo {
	return {
		id: "test-model",
		name: "Test Model",
		family: "imported",
		filename: "test-model.gguf",
		url: "",
		size_mb: 100,
		description: "",
		recommended: false,
		...overrides,
	};
}

beforeEach(() => {
	const builtin = useLocalModelStore.getState().builtin;
	useLocalModelStore.setState({
		builtin: {
			...builtin,
			loadedModelId: null,
			presetModels: [],
			downloadedModels: [],
			importedModels: [],
		},
	});
});

describe("inferModelTypeFromMetadata", () => {
	it("识别元数据/family/文件名中的纠错模型", () => {
		expect(inferModelTypeFromMetadata({ modelType: "correction" })).toBe("correction");
		expect(inferModelTypeFromMetadata({ family: "correction" })).toBe("correction");
		expect(inferModelTypeFromMetadata({ filename: "chinese-text-correction-1.5b.Q4_K_M.gguf" })).toBe("correction");
		expect(inferModelTypeFromMetadata({ name: "中文纠错模型" })).toBe("correction");
	});

	it("普通模型默认为通用模型", () => {
		expect(inferModelTypeFromMetadata({ family: "qwen", filename: "Qwen3-14B-Q4_K_M.gguf" })).toBe("general");
		expect(inferModelTypeFromMetadata({})).toBe("general");
	});
});

describe("resolveModelProfile", () => {
	it("云端模型固定为通用模型", () => {
		const selection = getModelTypeSelection(baseLocal);
		expect(selection.key).toBeNull();
		expect(selection.profile.type).toBe("general");
		expect(selection.profile.promptFormat).toBe("chat");
	});

	it("内置纠错模型读取 Rust 元数据标签", () => {
		const correction = modelInfo({
			id: "chinese-text-correction-1.5b-q4_k_m",
			name: "Chinese Text Correction 1.5B",
			model_type: "correction",
			family: "correction",
			filename: "chinese-text-correction-1.5b.Q4_K_M.gguf",
		});
		const builtin = useLocalModelStore.getState().builtin;
		useLocalModelStore.setState({
			builtin: { ...builtin, loadedModelId: correction.id, presetModels: [correction] },
		});
		const profile = resolveModelProfile({
			...baseLocal,
			enabled: true,
			modelSource: "local-builtin",
		});
		expect(profile.type).toBe("correction");
		expect(profile.typeSource).toBe("metadata");
		expect(profile.allowCustomProofreadPrompt).toBe(false);
		expect(profile.maxCharsPerRequest).toBe(220);
		expect(profile.supportsGeneralTasks).toBe(false);
	});

	it("内置导入模型可按文件名推断，也可被手动标签覆盖", () => {
		const imported = modelInfo({
			id: "user-imported-chinese-text-correction-1.5b.Q4_K_M.gguf",
			name: "chinese-text-correction-1.5b.Q4_K_M",
			filename: "chinese-text-correction-1.5b.Q4_K_M.gguf",
		});
		const builtin = useLocalModelStore.getState().builtin;
		useLocalModelStore.setState({
			builtin: { ...builtin, loadedModelId: imported.id, importedModels: [imported] },
		});
		const local: LocalModelConfig = {
			...baseLocal,
			enabled: true,
			modelSource: "local-builtin",
		};
		expect(resolveModelProfile(local)).toMatchObject({ type: "correction", typeSource: "inferred" });

		const key = modelTypeOverrideKey("builtin", imported.id);
		const overridden: LocalModelConfig = {
			...local,
			modelTypeOverrides: updateModelTypeOverrides(local, key, "general"),
		};
		const selection = getModelTypeSelection(overridden);
		expect(selection.preference).toBe("general");
		expect(selection.profile).toMatchObject({ type: "general", typeSource: "override" });
	});

	it("未启用本地模型时忽略标签，按云端通用模型处理", () => {
		const local: LocalModelConfig = {
			...baseLocal,
			enabled: false,
			modelSource: "local-external",
			externalModel: "chinese-text-correction:1.5b",
			modelTypeOverrides: { "external:chinese-text-correction:1.5b": "correction" },
		};
		expect(resolveModelProfile(local)).toMatchObject({ type: "general", typeSource: "default" });
	});

	it("本地外部模型支持自动推断与手动覆盖", () => {
		const local: LocalModelConfig = {
			...baseLocal,
			enabled: true,
			modelSource: "local-external",
			externalModel: "chinese-text-correction:1.5b",
		};
		expect(resolveModelProfile(local)).toMatchObject({ type: "correction", typeSource: "inferred" });

		const key = modelTypeOverrideKey("external", local.externalModel);
		const overridden: LocalModelConfig = {
			...local,
			externalModel: "qwen2.5:7b",
		};
		const overriddenKey = modelTypeOverrideKey("external", overridden.externalModel);
		expect(key).not.toBe(overriddenKey);
		expect(
			resolveModelProfile({
				...overridden,
				modelTypeOverrides: { [overriddenKey]: "correction" },
			}),
		).toMatchObject({ type: "correction", typeSource: "override" });
	});
});

describe("模型类型辅助函数", () => {
	it("updateModelTypeOverrides 支持设置与恢复自动", () => {
		const key = "builtin:test-model";
		const set = updateModelTypeOverrides(baseLocal, key, "correction");
		expect(set).toEqual({ [key]: "correction" });
		const cleared = updateModelTypeOverrides({ ...baseLocal, modelTypeOverrides: set }, key, "auto");
		expect(cleared).toEqual({});
	});

	it("只将单轮原生纠错消息识别为纠错请求", () => {
		expect(
			isCorrectionNativeMessages([{ role: "user", content: `${CORRECTION_PROMPT_PREFIX}原文` }]),
		).toBe(true);
		expect(isCorrectionNativeMessages([{ role: "user", content: "普通对话" }])).toBe(false);
		expect(
			isCorrectionNativeMessages([
				{ role: "system", content: "你是助手" },
				{ role: "user", content: `${CORRECTION_PROMPT_PREFIX}原文` },
			]),
		).toBe(false);
	});
});
