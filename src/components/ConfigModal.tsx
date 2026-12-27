// ============================================================
// 设置中心弹窗 — 顶部标签页 + 分组卡片 + 底部固定操作栏
// ============================================================
import { useState, useCallback, useMemo, type ReactNode } from "react";
import { useAIConfigStore } from "../stores/aiConfigStore";
import { useConfigStore } from "../stores/configStore";
import type { AIProvider, AIRouteId, ApiFormat, ModelSource } from "../types";
import { cn } from "../utils/cn";
import { Icons } from "./Icons";
import {
	Button,
	Dialog,
	Field,
	IconButton,
	Input,
	Segmented,
	Switch,
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "./ui";
import { AITestSection } from "./config/AITestSection";
import { BalanceSection } from "./config/BalanceSection";
import { APIUsageSection } from "./config/APIUsageSection";
import { ProofreadSettingsSection } from "./config/ProofreadSettingsSection";
import { TTSConfigSection } from "./config/TTSConfigSection";
import { AvatarSettingsSection } from "./config/AvatarSettingsSection";
import { LocalEmotionConfigSection } from "./config/LocalEmotionConfigSection";
import { DataManagementSection } from "./config/DataManagementSection";
import { PromptSettingsSection } from "./config/PromptSettingsSection";
import { LocalModelSettings } from "./LocalModelSettings";
import type { PromptConfig } from "./config/promptConfig";
import { DEFAULTS as PROMPT_DEFAULTS } from "./config/promptConfig";
import { WordReplacementModal } from "./WordReplacementModal";
import { getLogHistory, clearLogHistory, type LogEntry } from "../utils/logger";
import { detectProvider, DUAL_FORMAT_PROVIDERS, ANTHROPIC_BASE_URLS } from "../utils/aiClient";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { getBuildTarget } from "../lib/backend/runtime";

const PROVIDERS: { value: AIProvider; label: string; logo: string }[] = [
	{ value: "openai", label: "OpenAI", logo: "https://avatars.githubusercontent.com/u/14957082?s=200&v=4" },
	{ value: "deepseek", label: "DeepSeek", logo: "https://sf-maas-uat-prod.oss-cn-shanghai.aliyuncs.com/Model_LOGO/DeepSeek.svg" },
	{ value: "siliconflow", label: "SiliconFlow", logo: "https://siliconflow.cn/logo-new.svg" },
	{ value: "mimo", label: "Xiaomi MiMo", logo: "https://aistudio.xiaomimimo.com/favicon.0619b0d2.png" },
	{ value: "qwen", label: "通义千问", logo: "https://img.alicdn.com/imgextra/i3/O1CN01JLF4IJ1yAv1ZE7bfQ_!!6000000006539-2-tps-180-48.png" },
	{ value: "glm", label: "智谱GLM", logo: "https://cdn.bigmodel.cn/static/logo/dark.svg" },
	{ value: "hunyuan", label: "腾讯混元", logo: "https://cloud.tencent.com/favicon.ico" },
	{ value: "minimax", label: "MiniMax", logo: "https://www.minimax.cn/favicon.ico" },
	{ value: "openrouter", label: "OpenRouter", logo: "https://mintcdn.com/openrouter-d02e98a0/ksNSeB_K7gD-BUDh/assets/logo-v2-dark.svg?fit=max&auto=format&n=ksNSeB_K7gD-BUDh&q=85&s=8ba2f49b11cd9839c37dd03c62537ebd" },
	{ value: "custom", label: "自定义", logo: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="%236b7280" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"%3E%3Cpath d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"%3E%3C/path%3E%3Ccircle cx="12" cy="12" r="3"%3E%3C/circle%3E%3C/svg%3E' },
];

/** 单条线路预设（公共线路 + 厂商套餐线路） */
interface ProviderRouteOption {
	id: AIRouteId;
	label: string;
	baseUrl: string;
	/** 线路说明，显示在线路选择控件下方 */
	hint: string;
}

interface ProviderPreset {
	baseUrl: string;
	model: string;
	/** 多线路选项（仅提供 Token Plan / Coding Plan 套餐的厂商），首项为公共线路 */
	routes?: ProviderRouteOption[];
}

const PRESETS: Record<AIProvider, ProviderPreset> = {
	openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o" },
	deepseek: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash" },
	siliconflow: { baseUrl: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V4-Flash" },
	mimo: {
		baseUrl: "https://api.xiaomimimo.com/v1",
		model: "mimo-v2.6-flash",
		routes: [
			{ id: "public", label: "公共", baseUrl: "https://api.xiaomimimo.com/v1", hint: "按量付费线路，使用 sk- 开头的 API Key。" },
			{ id: "token-plan", label: "Token Plan", baseUrl: "https://token-plan-cn.xiaomimimo.com/v1", hint: "Token Plan 固定订阅线路，需使用套餐专属 API Key（个人 tp- / 团队 ttp- 开头）。" },
		],
	},
	qwen: {
		baseUrl: "https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
		model: "qwen3.8-flash",
		routes: [
			{ id: "public", label: "公共", baseUrl: "https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", hint: "按量付费 / 试用线路，使用百炼标准 API Key。" },
			{ id: "token-plan", label: "Token Plan", baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", hint: "百炼 Token Plan 套餐专属端点，需使用套餐专属 API Key。" },
			{ id: "coding-plan", label: "Coding Plan", baseUrl: "https://coding.dashscope.aliyuncs.com/v1", hint: "百炼 Coding Plan 套餐专属端点，需使用套餐专属 API Key。" },
		],
	},
	glm: {
		baseUrl: "https://open.bigmodel.cn/api/paas/v4/",
		model: "glm-5.3",
		routes: [
			{ id: "public", label: "公共", baseUrl: "https://open.bigmodel.cn/api/paas/v4/", hint: "按量付费线路，使用开放平台 API Key。" },
			{ id: "coding-plan", label: "Coding Plan", baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4", hint: "GLM Coding Plan 套餐专属端点，需使用套餐专属 API Key。" },
		],
	},
	hunyuan: {
		baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
		model: "hunyuan-turbos-latest",
		routes: [
			{ id: "public", label: "公共", baseUrl: "https://api.hunyuan.cloud.tencent.com/v1", hint: "按量付费线路，使用混元控制台创建的 API Key。" },
			{ id: "token-plan", label: "Token Plan", baseUrl: "https://tokenhub.tencentmaas.com/plan/v3", hint: "腾讯云 TokenHub Token Plan（含 Hy Token Plan）套餐专属端点，需使用套餐专属 API Key。" },
		],
	},
	minimax: {
		baseUrl: "https://api.minimax.cn/v1",
		model: "MiniMax-M3",
		routes: [
			{ id: "public", label: "公共", baseUrl: "https://api.minimax.cn/v1", hint: "按量付费线路，使用开放平台 API Key。" },
			{ id: "token-plan", label: "Token Plan", baseUrl: "https://api.minimax.cn/v1", hint: "Token Plan 订阅线路，端点与公共线路相同，但需使用 sk-cp- 开头的订阅 Key（与按量计费 Key 不互通）。" },
		],
	},
	openrouter: { baseUrl: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-flash" },
	lmstudio: { baseUrl: "http://localhost:1234/v1", model: "" },
	ollama: { baseUrl: "http://localhost:11434/v1", model: "llama3.1" },
	vllm: { baseUrl: "http://localhost:8000/v1", model: "" },
	custom: { baseUrl: "", model: "" },
};

/** 归一化 Base URL，便于比较线路预设（去尾斜杠 + 小写） */
function normalizeBaseUrl(url: string): string {
	return url.replace(/\/+$/, "").toLowerCase();
}

/** 打开弹窗时解析线路：先按 Base URL 匹配预设，未命中再回退到保存值（仅当前厂商支持多线路时有效） */
function resolveRoute(provider: AIProvider, baseUrl: string, saved?: AIRouteId): AIRouteId {
	const routes = PRESETS[provider].routes;
	if (!routes) return "public";
	const current = normalizeBaseUrl(baseUrl);
	const matched = routes.filter((r) => normalizeBaseUrl(r.baseUrl) === current);
	if (matched.length > 0) {
		// 多条线路共用同一端点（如 MiniMax Token Plan）时，优先保留保存的线路选择
		return matched.some((r) => r.id === saved) ? saved! : matched[0].id;
	}
	return routes.some((r) => r.id === saved) ? saved! : "public";
}

/** 推理模型来源选项 */
const SOURCE_OPTIONS: readonly { value: ModelSource; label: string; hint: string }[] = [
	{ value: "cloud", label: "云端 API", hint: "DeepSeek / OpenAI 等" },
	{ value: "local-external", label: "本地服务", hint: "Ollama / LM Studio" },
	{ value: "local-builtin", label: "内置模型", hint: "Rust 原生推理" },
];

const API_FORMAT_OPTIONS = [
	{ value: "openai", label: "OpenAI 格式" },
	{ value: "anthropic", label: "Anthropic 格式" },
];

interface ConfigState {
	provider: AIProvider;
	baseUrl: string;
	apiKey: string;
	model: string;
	enableLogging: boolean;
	apiFormat: ApiFormat;
	route: AIRouteId;
}

export type ConfigTab = "ai" | "proofread" | "tts" | "avatar" | "emotion" | "data" | "dev";

/** 标签页取值（情感分析已合并进「语音朗读」） */
type PanelTab = Exclude<ConfigTab, "emotion">;

interface Props {
	open: boolean;
	onClose: () => void;
	/** 打开时默认展示的标签页 */
	initialTab?: ConfigTab;
}

/** 提供商图标：加载失败时退化为首字母标记 */
function ProviderLogo({ src, label }: { src: string; label: string }) {
	const [failed, setFailed] = useState(false);
	if (failed) return <span className="cfg-provider-mono">{label.charAt(0)}</span>;
	return <img src={src} alt="" className="cfg-provider-logo" onError={() => setFailed(true)} />;
}

function ConfigModalContent({
	initialConfig,
	apiKeyMap,
	onSave,
	onClose,
	promptConfig,
	onSavePrompt,
	initialTab = "ai",
}: {
	initialConfig: ConfigState;
	apiKeyMap: Partial<Record<AIProvider, string>>;
	onSave: (config: ConfigState) => void;
	onClose: () => void;
	promptConfig: PromptConfig;
	onSavePrompt: (config: PromptConfig) => void;
	initialTab?: ConfigTab;
}) {
	const [config, setConfig] = useState<ConfigState>(initialConfig);
	const localModelConfig = useAIConfigStore((s) => s.localModelConfig);
	const setLocalModelConfig = useAIConfigStore((s) => s.setLocalModelConfig);
	const updateProofreadConfig = useConfigStore((s) => s.updateProofreadConfig);
	const modelSource = localModelConfig.modelSource;
	/** Web 端无法加载本地模型，仅保留云端 API */
	const isWebBuild = getBuildTarget() === "web";
	const effectiveSource: ModelSource = isWebBuild ? "cloud" : modelSource;

	/** 切换推理模型来源 */
	const handleSourceChange = useCallback((source: ModelSource) => {
		setLocalModelConfig({ modelSource: source, enabled: source !== "cloud" });
		// 本地推理吞吐有限，切换到本地来源时校对并发默认降为 1（用户可在校对引擎设置中自行提高）
		if (source !== "cloud") {
			updateProofreadConfig({ maxConcurrentBatches: 1 });
		}
	}, [setLocalModelConfig, updateProofreadConfig]);
	const [showApiKey, setShowApiKey] = useState(false);
	const [activeTab, setActiveTab] = useState<PanelTab>(initialTab === "emotion" ? "tts" : initialTab);
	const [logRefresh, setLogRefresh] = useState(0);
	const [showWordReplacementModal, setShowWordReplacementModal] = useState(false);
	const [promptState, setPromptState] = useState<PromptConfig>(promptConfig);
	const logs = useMemo(() => {
		void logRefresh;
		return config.enableLogging ? getLogHistory() : [];
	}, [config.enableLogging, logRefresh]);
	const { copiedId, copy: copyToClipboard } = useCopyToClipboard();

	const handleCopyLog = useCallback(async (log: LogEntry) => {
		const logText = `[${new Date(log.timestamp).toLocaleString("zh-CN")}] [${log.level.toUpperCase()}] [${log.category}] ${log.message}${log.data ? "\n" + JSON.stringify(log.data, null, 2) : ""}`;
		await copyToClipboard(log.id, logText);
	}, [copyToClipboard]);

	const handleCopyAllLogs = useCallback(async () => {
		const allLogs = logs.map(log => `[${new Date(log.timestamp).toLocaleString("zh-CN")}] [${log.level.toUpperCase()}] [${log.category}] ${log.message}${log.data ? "\n" + JSON.stringify(log.data, null, 2) : ""}`).join("\n\n");
		await copyToClipboard("all", allLogs);
	}, [logs, copyToClipboard]);

	const handleClearLogs = useCallback(() => {
		clearLogHistory();
		setLogRefresh((prev) => prev + 1);
	}, []);

	const handleProviderChange = useCallback((p: AIProvider) => {
		setConfig((prev) => {
			if (prev.provider === p) return prev;
			return {
				...prev,
				provider: p,
				baseUrl: PRESETS[p].baseUrl,
				model: PRESETS[p].model,
				apiKey: apiKeyMap[p] ?? "",
				route: "public",
				// 切换后的提供商若不支持 Anthropic 格式，则回退到 OpenAI 格式
				apiFormat: DUAL_FORMAT_PROVIDERS.has(p) ? prev.apiFormat : "openai",
			};
		});
	}, [apiKeyMap]);

	/** 切换 API 格式（Anthropic 格式的实际端点由请求层按提供商解析） */
	const handleApiFormatChange = useCallback((format: ApiFormat) => {
		setConfig((prev) => (prev.apiFormat === format ? prev : { ...prev, apiFormat: format }));
	}, []);

	/** 切换线路：当前地址仍是某条线路预设时自动替换，用户手动改过的地址保持不动 */
	const handleRouteChange = useCallback((routeId: string) => {
		setConfig((prev) => {
			const routes = PRESETS[prev.provider].routes;
			const next = routes?.find((r) => r.id === routeId);
			if (!next || next.id === prev.route) return prev;
			const current = normalizeBaseUrl(prev.baseUrl);
			const isPresetUrl = !current || routes!.some((r) => normalizeBaseUrl(r.baseUrl) === current);
			return {
				...prev,
				route: next.id,
				baseUrl: isPresetUrl ? next.baseUrl : prev.baseUrl,
			};
		});
	}, []);

	/** 当前提供商的线路选项（无套餐线路的厂商不展示） */
	const routeOptions = useMemo(() => PRESETS[config.provider].routes, [config.provider]);

	const canSave = activeTab === "ai" || activeTab === "proofread" || activeTab === "tts" || activeTab === "dev";

	const tabs: readonly { value: PanelTab; label: string; icon: ReactNode }[] = [
		{ value: "ai", label: "AI 模型", icon: <Icons.brain size={14} /> },
		{ value: "proofread", label: "校对设置", icon: <Icons.bolt size={14} /> },
		{ value: "tts", label: "语音朗读", icon: <Icons.volume size={14} /> },
		{ value: "avatar", label: "角色头像", icon: <Icons.sparkle size={14} /> },
		{ value: "data", label: "数据管理", icon: <Icons.server size={14} /> },
		{ value: "dev", label: "开发者工具", icon: <Icons.codeXml size={14} /> },
	];

	const footer = (
		<>
			<div className="cfg-footer-left">
				{activeTab === "proofread" && (
					<Button variant="outline" onClick={() => setPromptState(PROMPT_DEFAULTS)}>
						<Icons.reset size={14} />
						恢复默认 Prompt
					</Button>
				)}
				{activeTab === "tts" && (
					<Button variant="outline" onClick={() => setShowWordReplacementModal(true)}>
						<Icons.edit size={14} />
						管理替换规则
					</Button>
				)}
			</div>
			<div className="cfg-footer-right">
				<Button variant="secondary" onClick={onClose}>
					<Icons.x size={14} />
					关闭
				</Button>
				{canSave && (
					<Button variant="primary" onClick={() => {
						onSave(config);
						onSavePrompt(promptState);
					}}>
						<Icons.save size={14} />
						保存所有设置
					</Button>
				)}
			</div>
		</>
	);

	return (
		<Dialog
			open
			onClose={onClose}
			title="设置"
			icon={<Icons.settings size={16} />}
			size="lg"
			bodyClassName="cfg-body"
			footerAlign="between"
			footer={footer}
		>
			<Tabs
				value={activeTab}
				onValueChange={(value) => setActiveTab(value as PanelTab)}
				className="cfg-root"
			>
				<TabsList variant="line" className="cfg-tabs" aria-label="设置分类">
					{tabs.map((tab) => (
						<TabsTrigger key={tab.value} value={tab.value}>
							{tab.icon}
							<span>{tab.label}</span>
						</TabsTrigger>
					))}
				</TabsList>

				{/* ── AI 模型 ───────────────────────────────────── */}
				<TabsContent value="ai" className="cfg-pane">
					{!isWebBuild && (
						<div className="cfg-group">
							<div className="cfg-group-head">
								<div className="cfg-group-heading">
									<div className="cfg-group-title"><Icons.server size={14} />推理模型来源</div>
									<p className="cfg-group-desc">决定校对与情感分析调用哪里的模型：云端 API、本机外部服务，或应用内置的推理引擎。</p>
								</div>
							</div>
							<div className="cfg-group-body">
								<div className="cfg-provider-grid">
									{SOURCE_OPTIONS.map((option) => (
										<button
											key={option.value}
											type="button"
											aria-pressed={modelSource === option.value}
											className={cn("cfg-provider-card", "cfg-provider-card--stack", modelSource === option.value && "is-active")}
											onClick={() => handleSourceChange(option.value)}
										>
											<span className="cfg-provider-name">{option.label}</span>
											<span className="cfg-provider-hint">{option.hint}</span>
										</button>
									))}
								</div>
							</div>
						</div>
					)}

					{effectiveSource === "cloud" ? (
						<>
							<div className="cfg-group">
								<div className="cfg-group-head">
									<div className="cfg-group-heading">
										<div className="cfg-group-title">模型提供商</div>
										<p className="cfg-group-desc">选择服务商后会自动填入对应的 Base URL 与默认模型，仍可手动修改。</p>
									</div>
								</div>
								<div className="cfg-group-body">
									<div className="cfg-provider-grid">
										{PROVIDERS.map((provider) => {
											// 有套餐线路的厂商在卡片上标记，提示支持 Token Plan / Coding Plan
											const planLabels = PRESETS[provider.value].routes
												?.filter((r) => r.id !== "public")
												.map((r) => r.label) ?? [];
											return (
												<button
													key={provider.value}
													type="button"
													aria-pressed={config.provider === provider.value}
													className={cn("cfg-provider-card", config.provider === provider.value && "is-active")}
													onClick={() => handleProviderChange(provider.value)}
												>
													<ProviderLogo src={provider.logo} label={provider.label} />
													<span className="cfg-provider-name">{provider.label}</span>
													{planLabels.length > 0 && (
														<span className="cfg-provider-badge">{planLabels.join(" / ")}</span>
													)}
												</button>
											);
										})}
									</div>
								</div>
							</div>

							<div className="cfg-group">
								<div className="cfg-group-head">
									<div className="cfg-group-heading">
										<div className="cfg-group-title"><Icons.brain size={14} />API 配置</div>
										<p className="cfg-group-desc">密钥仅保存在本机，不会上传到任何第三方服务器。</p>
									</div>
								</div>
								<div className="cfg-group-body">
									{routeOptions && routeOptions.length > 0 && (
										<Field label="线路" hint={routeOptions.find((r) => r.id === config.route)?.hint}>
											<Segmented
												className="cfg-route-segmented"
												value={config.route}
												onChange={handleRouteChange}
												options={routeOptions.map((r) => ({ value: r.id, label: r.label }))}
											/>
										</Field>
									)}
									<Field label="Base URL" hint="OpenAI 兼容接口的根地址，末尾多余的斜杠会被自动去除。">
										<Input
											value={config.baseUrl}
											onChange={(e) => setConfig((prev) => ({ ...prev, baseUrl: e.target.value }))}
											placeholder="https://api.deepseek.com/v1"
											autoComplete="off"
											spellCheck={false}
										/>
									</Field>
									<Field label="API Key" htmlFor="cfg-ai-api-key">
										<div className="cfg-secret">
											<Input
												id="cfg-ai-api-key"
												type={showApiKey ? "text" : "password"}
												value={config.apiKey}
												onChange={(e) => setConfig((prev) => ({ ...prev, apiKey: e.target.value }))}
												placeholder="sk-..."
												autoComplete="new-password"
												spellCheck={false}
											/>
											<IconButton
												size="sm"
												className="cfg-secret-toggle"
												label={showApiKey ? "隐藏密钥" : "显示密钥"}
												onClick={() => setShowApiKey((prev) => !prev)}
											>
												{showApiKey ? <Icons.eyeOff size={14} /> : <Icons.eye size={14} />}
											</IconButton>
										</div>
									</Field>
									<Field label="模型名称" hint="填写服务商提供的模型标识，例如 deepseek-flash。">
										<Input
											value={config.model}
											onChange={(e) => setConfig((prev) => ({ ...prev, model: e.target.value }))}
											placeholder="deepseek-flash"
											autoComplete="off"
											spellCheck={false}
										/>
									</Field>
									{DUAL_FORMAT_PROVIDERS.has(config.provider) && (
										<Field
											label="API 格式"
											hint={`实际请求：${config.apiFormat === "anthropic"
												? `${ANTHROPIC_BASE_URLS[config.provider] ?? config.baseUrl.replace(/\/+$/, "")}/messages`
												: `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`}`}
										>
											<Segmented
												value={config.apiFormat}
												onChange={(value) => handleApiFormatChange(value as ApiFormat)}
												options={API_FORMAT_OPTIONS}
											/>
										</Field>
									)}
								</div>
							</div>

							<BalanceSection baseUrl={config.baseUrl} apiKey={config.apiKey} />
							<AITestSection config={config} />
						</>
					) : (
						<LocalModelSettings />
					)}
				</TabsContent>

				{/* ── 校对引擎 ──────────────────────────────────── */}
				<TabsContent value="proofread" className="cfg-pane">
					<ProofreadSettingsSection />
					<PromptSettingsSection
						prompts={promptState}
						onChange={(key, value) => setPromptState((prev) => ({ ...prev, [key]: value }))}
					/>
				</TabsContent>

				{/* ── 语音朗读 ──────────────────────────────────── */}
				<TabsContent value="tts" className="cfg-pane">
					<TTSConfigSection />
					{!isWebBuild && <LocalEmotionConfigSection />}
					<WordReplacementModal open={showWordReplacementModal} onClose={() => setShowWordReplacementModal(false)} />
				</TabsContent>

				{/* ── 角色头像 ──────────────────────────────────── */}
				<TabsContent value="avatar" className="cfg-pane">
					<AvatarSettingsSection />
				</TabsContent>

				{/* ── 数据管理 ──────────────────────────────────── */}
				<TabsContent value="data" className="cfg-pane">
					<DataManagementSection />
					<APIUsageSection />
				</TabsContent>

				{/* ── 开发者工具 ────────────────────────────────── */}
				<TabsContent value="dev" className="cfg-pane">
					<div className="cfg-group">
						<div className="cfg-group-head">
							<div className="cfg-group-heading">
								<div className="cfg-group-title"><Icons.laptop size={14} />调试选项</div>
								<p className="cfg-group-desc">调试日志会记录请求、响应与错误详情，仅建议在排查问题时开启。</p>
							</div>
						</div>
						<div className="cfg-group-body">
							<Field inline label="开启调试日志" hint="关闭时不会保留任何运行日志" htmlFor="cfg-enable-logging">
								<Switch
									id="cfg-enable-logging"
									checked={config.enableLogging}
									onCheckedChange={(checked) => setConfig((prev) => ({ ...prev, enableLogging: checked }))}
								/>
							</Field>
						</div>
					</div>

					<div className="cfg-group">
						<div className="cfg-group-head">
							<div className="cfg-group-heading">
								<div className="cfg-group-title"><Icons.punctuation size={14} />运行日志</div>
								<p className="cfg-group-desc">按时间倒序展示最近的运行记录，可单条复制或整体清空。</p>
							</div>
							{config.enableLogging && logs.length > 0 && (
								<div className="cfg-group-actions">
									<Button size="sm" variant="secondary" onClick={handleCopyAllLogs}>
										{copiedId === "all" ? <Icons.check size={12} /> : <Icons.copy size={12} />}
										{copiedId === "all" ? "已复制" : "复制全部"}
									</Button>
									<Button size="sm" variant="secondary" onClick={handleClearLogs}>
										<Icons.trash2 size={12} />
										清空
									</Button>
								</div>
							)}
						</div>
						<div className="cfg-group-body">
							{!config.enableLogging && (
								<p className="cfg-hint">开启「调试日志」后，此处将显示运行日志。</p>
							)}
							{config.enableLogging && logs.length === 0 && (
								<div className="cfg-empty">
									<Icons.punctuation size={20} />
									<span>暂无日志记录</span>
								</div>
							)}
							{config.enableLogging && logs.length > 0 && (
								<div className="cfg-logs">
									{logs.map((log) => (
										<div key={log.id} className="cfg-log-item">
											<div className="cfg-log-head">
												<span className={cn("cfg-log-level", `cfg-log-level--${log.level}`)}>
													{log.level === "error" ? "✗" : log.level === "warn" ? "⚠" : log.level === "info" ? "i" : "•"}
												</span>
												<span className="cfg-log-category">{log.category}</span>
												<span className="cfg-log-time">{new Date(log.timestamp).toLocaleString("zh-CN")}</span>
												<IconButton size="sm" label="复制日志" onClick={() => handleCopyLog(log)}>
													{copiedId === log.id ? <Icons.check size={12} /> : <Icons.copy size={12} />}
												</IconButton>
											</div>
											<div className="cfg-log-message">{log.message}</div>
											{log.data && (
												<pre className="cfg-log-data">{JSON.stringify(log.data, null, 2)}</pre>
											)}
										</div>
									))}
								</div>
							)}
						</div>
					</div>

					<div className="cfg-group">
						<div className="cfg-group-head">
							<div className="cfg-group-heading">
								<div className="cfg-group-title"><Icons.info size={14} />关于</div>
								<p className="cfg-group-desc">当前应用版本信息。</p>
							</div>
						</div>
						<div className="cfg-group-body">
							<span className="cfg-kv">版本 <b>{__APP_VERSION__}</b></span>
						</div>
					</div>
				</TabsContent>
			</Tabs>
		</Dialog>
	);
}

export function ConfigModal({ open, onClose, initialTab = "ai" }: Props) {
	const aiConfig = useAIConfigStore((s) => s.aiConfig);
	const setAIConfig = useAIConfigStore((s) => s.setAIConfig);
	const apiKeyMap = useAIConfigStore((s) => s.apiKeyMap);
	const setApiKeyForProvider = useAIConfigStore((s) => s.setApiKeyForProvider);
	const promptConfig = useConfigStore((s) => s.promptConfig);
	const setPromptConfig = useConfigStore((s) => s.setPromptConfig);

	const provider = detectProvider(aiConfig.baseURL);
	const initialConfig: ConfigState = {
		provider,
		baseUrl: aiConfig.baseURL,
		apiKey: apiKeyMap[provider] ?? aiConfig.apiKey,
		model: aiConfig.model,
		enableLogging: aiConfig.enableLogging,
		apiFormat: aiConfig.apiFormat ?? "openai",
		// 优先按 Base URL 匹配线路，未命中再取保存的线路（仅当前厂商支持多线路时有效）
		route: resolveRoute(provider, aiConfig.baseURL, aiConfig.route),
	};

	const handleSave = useCallback((config: ConfigState) => {
		setApiKeyForProvider(config.provider, config.apiKey);
		setAIConfig({
			baseURL: config.baseUrl.replace(/\/+$/, ""),
			apiKey: config.apiKey,
			model: config.model,
			enableLogging: config.enableLogging,
			apiFormat: config.apiFormat,
			route: config.route,
		});
		onClose();
	}, [setApiKeyForProvider, setAIConfig, onClose]);

	const handleSavePrompt = useCallback((config: typeof promptConfig) => {
		setPromptConfig(config);
	}, [setPromptConfig]);

	if (!open) return null;

	return (
		<ConfigModalContent
			key={open ? "open" : "closed"}
			initialTab={initialTab}
			initialConfig={initialConfig}
			apiKeyMap={apiKeyMap}
			onSave={handleSave}
			onClose={onClose}
			promptConfig={promptConfig}
			onSavePrompt={handleSavePrompt}
		/>
	);
}
