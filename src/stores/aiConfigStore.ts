import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createDiskPersistedStorage } from "../utils/diskPersistence";
import type { AIConfig, AIProvider, LocalModelConfig } from "../types";
import { setLoggerEnabled } from "../utils/logger";
import { detectProvider } from "../utils/aiClient";
import { secureStorageSet, secureStorageGet, preloadSecureStorage } from "../utils/secureStorage";

interface AIConfigState {
	aiConfig: AIConfig;
	apiKeyMap: Partial<Record<AIProvider, string>>;
	localModelConfig: LocalModelConfig;

	setAIConfig: (config: Partial<AIConfig>) => void;
	setApiKeyForProvider: (provider: AIProvider, key: string) => void;
	getApiKeyForProvider: (provider: AIProvider) => string;
	setLocalModelConfig: (config: Partial<LocalModelConfig>) => void;
}

const DEFAULT_AI_CONFIG: AIConfig = {
	baseURL: "https://api.deepseek.com/v1",
	apiKey: "",
	model: "deepseek-flash",
	customHeaders: {},
	maxCharsPerRequest: 2000,
	enableLogging: true,
	apiFormat: "openai",
	route: "public",
};

const DEFAULT_LOCAL_MODEL_CONFIG: LocalModelConfig = {
	modelSource: "cloud",
	externalEndpoint: "http://localhost:11434",
	externalApiKey: "",
	externalModel: "qwen2.5:7b",
	builtinModelPath: "",
	builtinContextSize: 4096,
	gpuLayers: -1,
	enabled: false,
};

export const useAIConfigStore = create<AIConfigState>()(
	persist(
		(set, get) => ({
			aiConfig: DEFAULT_AI_CONFIG,
			apiKeyMap: {},
			localModelConfig: DEFAULT_LOCAL_MODEL_CONFIG,

			setAIConfig: (config) =>
				set((state) => {
					const next = { ...state.aiConfig, ...config };
					setLoggerEnabled(next.enableLogging);
					return { aiConfig: next };
				}),

			setApiKeyForProvider: (provider, key) => {
				secureStorageSet(`apiKey-${provider}`, key);
				set((state) => ({
					apiKeyMap: { ...state.apiKeyMap, [provider]: key },
				}));
			},

			getApiKeyForProvider: (provider) => {
				const state = get();
				const secureKey = secureStorageGet(`apiKey-${provider}`);
				if (secureKey !== null) {
					if (state.apiKeyMap[provider] !== secureKey) {
						set((s) => ({
							apiKeyMap: { ...s.apiKeyMap, [provider]: secureKey },
						}));
					}
					return secureKey;
				}
				return state.apiKeyMap[provider] ?? "";
			},

			setLocalModelConfig: (config) =>
				set((state) => ({
					localModelConfig: { ...state.localModelConfig, ...config },
				})),
		}),
		{
			name: "novel-proofreader-ai-config",
			storage: createDiskPersistedStorage(),
			partialize: (state) => ({
				aiConfig: { ...state.aiConfig, apiKey: "" },
				apiKeyMap: {},
				localModelConfig: state.localModelConfig,
			}),
			onRehydrateStorage: () => async (state) => {
				if (state) {
					setLoggerEnabled(state.aiConfig.enableLogging);
					await preloadSecureStorage();
					const providers: AIProvider[] = ['openai', 'deepseek', 'siliconflow', 'mimo', 'qwen', 'glm', 'hunyuan', 'minimax', 'openrouter', 'lmstudio', 'ollama', 'vllm', 'custom'];
					const currentProvider = detectProvider(state.aiConfig.baseURL);
					const nextApiKeyMap = { ...state.apiKeyMap };
					let restoredKey = "";
					for (const provider of providers) {
						const savedKey = secureStorageGet(`apiKey-${provider}`);
						if (savedKey) {
							nextApiKeyMap[provider] = savedKey;
							if (provider === currentProvider) restoredKey = savedKey;
						}
					}
					// 通过 setState 恢复 apiKeyMap 与当前 provider 的 apiKey，
					// 触发组件重新渲染，避免启动后 AI 功能提示"请设置 AI Key"
					useAIConfigStore.setState({
						apiKeyMap: nextApiKeyMap,
						aiConfig: { ...state.aiConfig, apiKey: restoredKey || state.aiConfig.apiKey },
					});
				}
			},
		},
	),
);
