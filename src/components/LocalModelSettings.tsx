// ============================================================
// 本地大模型配置面板（云端 / Ollama 外部服务 / 内置模型）
// ============================================================
import { useState, useEffect, useCallback, useMemo } from "react";
import { useAIConfigStore } from "../stores/aiConfigStore";
import { useLocalModelStore } from "../stores/localModelStore";
import type { BuiltinModelInfo } from "../stores/localModelStore";
import { useUIStore } from "../stores/uiStore";
import { isAndroidPlatform } from "../utils/mobile";
import { logger } from "../utils/logger";
import {
	MODEL_TYPE_LABELS,
	getModelTypeSelection,
	inferModelTypeFromMetadata,
	updateModelTypeOverrides,
} from "../utils/modelProfile";
import type { ModelTypePreference } from "../utils/modelProfile";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { Icons } from "./Icons";
import { Badge, Button, Checkbox, Field, IconButton, Input, Select } from "./ui";

/** 单个推荐外部模型 */
interface RecommendedModel {
	name: string;
	size: string;
	desc: string;
}

/** 推荐外部模型分组 */
interface RecommendedModelGroup {
	title: string;
	hint: string;
	models: readonly RecommendedModel[];
}

/** 预置模型家族元信息 */
interface FamilyMeta {
	name: string;
	hint: string;
}

/** 预置模型家族元信息（与 Rust 侧 family 字段对应） */
const PRESET_FAMILY_META: Record<string, FamilyMeta> = {
	qwen: { name: "Qwen 家族", hint: "阿里通义千问，中文校对与长文本首选" },
	gemma: { name: "Gemma 家族", hint: "谷歌开源，多语言通用" },
	glm: { name: "GLM 家族", hint: "智谱 AI，中文长文理解优秀" },
	deepseek: { name: "DeepSeek 家族", hint: "深度求索，推理能力突出" },
	minicpm: { name: "MiniCPM 家族", hint: "面壁智能，端侧高效中文模型" },
	yi: { name: "Yi 家族", hint: "零一万物，中文语感自然" },
	llama: { name: "Llama 家族", hint: "Meta 开源，多语言通用" },
	correction: { name: "中文纠错专用", hint: "针对错别字与病句专项训练" },
	imported: { name: "其他模型", hint: "用户导入或未归类模型" },
};

/** 家族展示顺序（与 Rust 预置列表顺序一致） */
const PRESET_FAMILY_ORDER: readonly string[] = Object.keys(PRESET_FAMILY_META);

/** 记忆上次查看的预置模型家族 */
const PRESET_FAMILY_STORAGE_KEY = "novel-proofreader-preset-family";

/** 模型类型手动设置选项 */
const MODEL_TYPE_OPTIONS = [
	{ value: "auto", label: "自动推断" },
	{ value: "general", label: MODEL_TYPE_LABELS.general },
	{ value: "correction", label: MODEL_TYPE_LABELS.correction },
] as const;

/** 推荐外部模型列表（按模型家族分组，均可通过 Ollama 拉取） */
const RECOMMENDED_MODEL_GROUPS: readonly RecommendedModelGroup[] = [
	{
		title: "Qwen 家族",
		hint: "阿里通义千问，中文校对与长文本首选",
		models: [
			{ name: "qwen3:8b", size: "~5.2 GB", desc: "Qwen3 8B 通用版，长文本与角色分析更稳" },
			{ name: "qwen2.5:7b", size: "~4.4 GB", desc: "中文校对首选，平衡性能与精度" },
			{ name: "qwen3:4b-instruct-2507-q4_K_M", size: "~2.3 GB", desc: "Qwen3 非思考版，语义理解更强" },
			{ name: "qwen2.5:3b", size: "~1.8 GB", desc: "轻量快速，适合日常校对" },
			{ name: "qwen2.5:1.5b", size: "~0.9 GB", desc: "极轻量，适合简单错别字检测" },
			{ name: "qwen2.5:0.5b", size: "~0.4 GB", desc: "最小可用校对模型" },
			{ name: "huihui_ai/qwen2.5-abliterate:14b", size: "~8.4 GB", desc: "长文本增强版，适合整本分析" },
			{ name: "huihui_ai/qwen2.5-abliterate:7b", size: "~4.4 GB", desc: "中文校对增强版，兼顾长文本处理" },
			{ name: "huihui_ai/qwen3-abliterated:4b", size: "~2.3 GB", desc: "Qwen3 通用增强版，语义理解强" },
		],
	},
	{
		title: "Gemma 家族",
		hint: "谷歌开源，多语言轻量通用",
		models: [
			{ name: "gemma3:4b", size: "~3.3 GB", desc: "Gemma 3 4B，多语言理解与生成" },
			{ name: "gemma3:1b", size: "~0.8 GB", desc: "谷歌 Gemma 3 1B，多语言轻量通用" },
			{ name: "gemma3:270m", size: "~0.3 GB", desc: "谷歌 Gemma 3 极小模型，适合兜底" },
		],
	},
	{
		title: "GLM 家族",
		hint: "智谱 AI，中文长文理解优秀",
		models: [
			{ name: "glm4:9b", size: "~5.1 GB", desc: "智谱 GLM-4，中文长文理解好" },
		],
	},
	{
		title: "InternLM 家族",
		hint: "上海 AI Lab 书生模型",
		models: [
			{ name: "internlm2:7b", size: "~4.2 GB", desc: "中文对话自然，适合角色分析" },
		],
	},
	{
		title: "Yi 家族",
		hint: "零一万物，中文语感自然",
		models: [
			{ name: "yi:6b", size: "~3.2 GB", desc: "中文语感自然，适合角色语气分析" },
		],
	},
	{
		title: "DeepSeek 家族",
		hint: "深度求索，推理能力突出",
		models: [
			{ name: "deepseek-r1:7b", size: "~4.7 GB", desc: "R1 蒸馏推理模型，适合复杂语义分析" },
		],
	},
	{
		title: "Llama 家族",
		hint: "Meta 开源，多语言通用",
		models: [
			{ name: "llama3.1:8b", size: "~4.9 GB", desc: "Llama 3.1 8B，通用多语言，中文能力一般" },
		],
	},
] as const;

export function LocalModelSettings() {
	const localModelConfig = useAIConfigStore((s) => s.localModelConfig);
	const setLocalModelConfig = useAIConfigStore((s) => s.setLocalModelConfig);
	const { state: localState, checkService, fetchModels, testInference, builtin, refreshBuiltinStatus, downloadBuiltinModel, loadBuiltinModel, unloadBuiltinModel, deleteBuiltinModel, importBuiltinModel, openModelsDir, listenDownloadProgress } = useLocalModelStore();
	const [selectedModel, setSelectedModel] = useState(localModelConfig.externalModel);
	const [previousExternalModel, setPreviousExternalModel] = useState(localModelConfig.externalModel);
	const { copiedId: copiedCmd, copy: copyCmd } = useCopyToClipboard();
	const showToast = useUIStore((s) => s.showToast);
	const [presetFamily, setPresetFamily] = useState<string>(() => {
		try {
			return localStorage.getItem(PRESET_FAMILY_STORAGE_KEY) ?? "";
		} catch {
			return "";
		}
	});

	// 预置模型按家族分组
	const presetModels = builtin.presetModels;
	const presetGroups = useMemo(() => {
		const groups = new Map<string, { meta: FamilyMeta; models: BuiltinModelInfo[] }>();
		for (const model of presetModels) {
			const key = model.family || "imported";
			const meta = PRESET_FAMILY_META[key] ?? { name: key, hint: "" };
			const group = groups.get(key);
			if (group) {
				group.models.push(model);
			} else {
				groups.set(key, { meta, models: [model] });
			}
		}
		return [...groups.entries()]
			.sort(([a], [b]) => {
				const ai = PRESET_FAMILY_ORDER.indexOf(a);
				const bi = PRESET_FAMILY_ORDER.indexOf(b);
				return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
			})
			.map(([family, group]) => ({
				family,
				meta: group.meta,
				models: [...group.models].sort((a, b) => a.size_mb - b.size_mb),
			}));
	}, [presetModels]);

	// 当前展示的家族：优先使用记忆值，失效时回退到第一个家族
	const activeFamily = presetGroups.some((group) => group.family === presetFamily)
		? presetFamily
		: presetGroups[0]?.family ?? "";
	const activePresetGroups = useMemo(
		() => presetGroups.filter((group) => group.family === activeFamily),
		[presetGroups, activeFamily],
	);

	const handleFamilyChange = useCallback((value: string) => {
		setPresetFamily(value);
		try {
			localStorage.setItem(PRESET_FAMILY_STORAGE_KEY, value);
		} catch {
			// 存储不可用时仅保留本次会话内的选择
		}
	}, []);

	const presetTotal = presetGroups.reduce((sum, g) => sum + g.models.length, 0);

	// 当选中本地外部服务时，自动检测服务并获取模型列表
	useEffect(() => {
		if (localModelConfig.enabled && localModelConfig.modelSource === "local-external") {
			checkService(localModelConfig.externalEndpoint, localModelConfig.externalApiKey || undefined).then((ok) => {
				if (ok) fetchModels(localModelConfig.externalEndpoint, localModelConfig.externalApiKey || undefined);
			});
		}
	}, [localModelConfig.enabled, localModelConfig.modelSource, localModelConfig.externalEndpoint, localModelConfig.externalApiKey, checkService, fetchModels]);

	// 内置模型：挂载时拉取状态并监听下载进度
	useEffect(() => {
		let active = true;
		let cleanup: (() => void) | undefined;
		if (localModelConfig.enabled && localModelConfig.modelSource === "local-builtin") {
			refreshBuiltinStatus();
			void listenDownloadProgress().then((fn) => {
				if (active) {
					cleanup = fn;
				} else {
					fn();
				}
			});
		}
		return () => {
			active = false;
			cleanup?.();
		};
	}, [localModelConfig.enabled, localModelConfig.modelSource, refreshBuiltinStatus, listenDownloadProgress]);

	// 外部配置变化时同步草稿选择，避免在 Effect 中级联更新状态
	if (previousExternalModel !== localModelConfig.externalModel) {
		setPreviousExternalModel(localModelConfig.externalModel);
		setSelectedModel(localModelConfig.externalModel);
	}

	const handleRefresh = useCallback(async () => {
		const ok = await checkService(localModelConfig.externalEndpoint, localModelConfig.externalApiKey || undefined);
		if (ok) {
			await fetchModels(localModelConfig.externalEndpoint, localModelConfig.externalApiKey || undefined);
			showToast("本地服务连接正常", "success");
		} else {
			showToast(localState.errorMessage || "无法连接到本地服务，请确认已启动", "error");
		}
	}, [localModelConfig.externalEndpoint, localModelConfig.externalApiKey, checkService, fetchModels, showToast, localState.errorMessage]);

	const handleTestModel = useCallback(async () => {
		if (!selectedModel) return;
		const ok = await testInference(localModelConfig.externalEndpoint, selectedModel, localModelConfig.externalApiKey || undefined);
		if (ok) {
			setLocalModelConfig({ externalModel: selectedModel });
			showToast(`模型 ${selectedModel} 测试通过`, "success");
		} else {
			showToast(localState.errorMessage || "模型测试失败", "error");
		}
	}, [selectedModel, localModelConfig.externalEndpoint, localModelConfig.externalApiKey, testInference, setLocalModelConfig, showToast, localState.errorMessage]);

	const handleCopyCmd = useCallback(async (cmd: string) => {
		try {
			await copyCmd(cmd, cmd);
		} catch {
			showToast("复制失败", "error");
		}
	}, [copyCmd, showToast]);

	const handleDownloadBuiltin = useCallback(async (id: string) => {
		const ok = await downloadBuiltinModel(id);
		if (ok) {
			showToast("模型下载完成", "success");
		} else {
			showToast("模型下载失败，请检查网络", "error");
		}
	}, [downloadBuiltinModel, showToast]);

	const handleLoadBuiltin = useCallback(async (id: string) => {
		const ok = await loadBuiltinModel(id, localModelConfig.builtinContextSize, localModelConfig.gpuLayers);
		if (ok) {
			showToast("模型加载完成", "success");
		} else {
			showToast("模型加载失败", "error");
		}
	}, [loadBuiltinModel, localModelConfig.builtinContextSize, localModelConfig.gpuLayers, showToast]);

	const handleUnloadBuiltin = useCallback(async () => {
		await unloadBuiltinModel();
		showToast("模型已卸载", "info");
	}, [unloadBuiltinModel, showToast]);

	const handleDeleteBuiltin = useCallback(async (id: string) => {
		if (!confirm("确定要删除该模型文件吗？删除后需要重新下载。")) return;
		await deleteBuiltinModel(id);
		showToast("模型文件已删除", "info");
	}, [deleteBuiltinModel, showToast]);

	/** 导入本地 GGUF 模型 */
	const handleImportBuiltin = useCallback(async () => {
		try {
			const { open } = await import("@tauri-apps/plugin-dialog");
			const selected = await open({
				multiple: false,
				filters: [{ name: "GGUF 模型", extensions: ["gguf"] }],
			});
			if (!selected || typeof selected !== "string") return;
			const ok = await importBuiltinModel(selected);
			if (ok) {
				showToast("模型导入成功", "success");
			} else {
				showToast("模型导入失败", "error");
			}
		} catch (err) {
			logger.errorGeneric("[LocalModel]", "打开模型文件选择器失败:", err);
			showToast("无法打开文件选择器", "error");
		}
	}, [importBuiltinModel, showToast]);

	/** 在文件管理器中打开模型存储目录 */
	const handleOpenModelsDir = useCallback(async () => {
		const ok = await openModelsDir();
		if (ok) {
			showToast("已打开模型目录", "info");
		} else {
			showToast("打开目录失败，路径: " + (builtin.modelsDir ?? "未知"), "error");
		}
	}, [openModelsDir, builtin.modelsDir, showToast]);

	const source = localModelConfig.modelSource;
	const sys = builtin.systemInfo;
	const isAndroid = isAndroidPlatform();
	const modelTypeSelection = getModelTypeSelection(localModelConfig);

	const handleModelTypeChange = useCallback(
		(preference: ModelTypePreference) => {
			if (!modelTypeSelection.key) return;
			setLocalModelConfig({
				modelTypeOverrides: updateModelTypeOverrides(
					localModelConfig,
					modelTypeSelection.key,
					preference,
				),
			});
		},
		[localModelConfig, modelTypeSelection.key, setLocalModelConfig],
	);

	return (
		<div className="cfg-model">
			{/* ========== 本地外部服务配置 ========== */}
			{source === "local-external" && (
				<>
					{/* 服务状态 */}
					<Field label="服务状态">
						<div className="cfg-status-row">
							<span
								className={`cfg-status-dot ${
									localState.status === "ready"
										? "is-ok"
										: localState.status === "connecting" || localState.status === "loading"
											? "is-warn"
											: "is-error"
								}`}
							/>
							<span className="cfg-status-text">
								{localState.status === "ready" && "服务运行中"}
								{localState.status === "connecting" && "正在连接…"}
								{localState.status === "loading" && "模型推理测试中…"}
								{localState.status === "error" && (localState.errorMessage || "服务异常")}
								{localState.status === "idle" && "未检测"}
							</span>
							<Button size="sm" variant="secondary" onClick={handleRefresh} disabled={localState.status === "connecting"}>
								<Icons.reset size={14} />
								刷新
							</Button>
						</div>
					</Field>

					{/* 服务地址 */}
					<Field label="服务地址" hint="Ollama 默认 http://localhost:11434，LM Studio 默认 http://localhost:1234">
						<Input
							type="text"
							value={localModelConfig.externalEndpoint}
							onChange={(e) => setLocalModelConfig({ externalEndpoint: e.target.value })}
							placeholder="http://localhost:11434"
							spellCheck={false}
						/>
					</Field>

					{/* API Key（可选，LM Studio 启用鉴权时必填） */}
					<Field label="API Key（可选）" hint="LM Studio 在「Server → Require API Key」开启后需填写对应密钥">
						<Input
							type="password"
							value={localModelConfig.externalApiKey}
							onChange={(e) => setLocalModelConfig({ externalApiKey: e.target.value })}
							placeholder="服务未启用鉴权时留空"
							autoComplete="new-password"
						/>
					</Field>

					{/* 模型选择 */}
					<Field
						label="模型"
						hint={localState.loadedModel ? `当前已加载模型：${localState.loadedModel}` : undefined}
					>
						<div className="cfg-inline-row">
							<Select
								className="cfg-model-select"
								value={selectedModel}
								onChange={(v) => setSelectedModel(v)}
								options={localState.availableModels.length === 0
									? [{ value: "", label: "暂无可用模型" }]
									: localState.availableModels.map((m) => ({ value: m, label: m }))
								}
							/>
							<Button
								variant="secondary"
								onClick={handleTestModel}
								disabled={!selectedModel || localState.status === "loading"}
							>
								{localState.status === "loading" ? (
									<><Icons.loader2 size={14} className="spin" />测试中</>
								) : (
									<><Icons.play size={14} />测试</>
								)}
							</Button>
						</div>
					</Field>

					{/* 模型类型 */}
					<Field
						label="模型类型"
						hint="自动推断会按模型名称识别常见纠错模型；识别不准确时可手动指定"
					>
						<Select
							value={modelTypeSelection.preference}
							onChange={(v) => handleModelTypeChange(v as ModelTypePreference)}
							options={[...MODEL_TYPE_OPTIONS]}
						/>
						<div className="cfg-hint">
							当前识别：{modelTypeSelection.profile.typeLabel}
							{modelTypeSelection.profile.type === "correction"
								? "（仅支持逐段校对，固定使用「文本纠错：\\n原文」原生格式，自定义校对 Prompt 不生效）"
								: "（支持全部 AI 功能）"}
						</div>
					</Field>

					{/* 推荐模型 */}
					<Field label="推荐模型">
						<div className="cfg-model-list">
							{RECOMMENDED_MODEL_GROUPS.map((group) => (
								<div key={group.title} className="cfg-model-group">
									<div className="cfg-model-group-head">
										<div className="cfg-model-group-title">{group.title}</div>
										<div className="cfg-model-group-hint">{group.hint}</div>
									</div>
									{group.models.map((m) => {
										const pullCmd = `ollama pull ${m.name}`;
										return (
											<div key={m.name} className="cfg-model-item">
												<div className="cfg-model-item-main">
													<div className="cfg-model-item-name">
														{m.name}{" "}
														<span className="cfg-model-item-size">{m.size}</span>
													</div>
													<div className="cfg-model-item-desc">{m.desc}</div>
												</div>
												<Button
													size="sm"
													variant="secondary"
													onClick={() => handleCopyCmd(pullCmd)}
													title={pullCmd}
												>
													{copiedCmd === pullCmd ? <Icons.check size={12} /> : <Icons.copy size={12} />}
													复制命令
												</Button>
											</div>
										);
									})}
								</div>
							))}
						</div>
						<p className="cfg-hint">
							提示：请先安装{" "}
							<a className="cfg-link" href="https://ollama.ai" target="_blank" rel="noreferrer">
								Ollama
							</a>{" "}
							并运行 <code>ollama serve</code>，然后执行上方命令下载模型。
						</p>
					</Field>
				</>
			)}

			{/* ========== 内置模型配置 ========== */}
			{source === "local-builtin" && (
				<>
					{/* 引擎状态 */}
					<Field label="引擎状态">
						<div className="cfg-status-row">
							<span
								className={`cfg-status-dot ${builtin.engineReady ? "is-ok" : "is-warn"}`}
							/>
							<span className="cfg-status-text">
								{builtin.engineReady
									? "推理引擎就绪"
									: isAndroid
										? "Android 端暂不支持内置推理引擎，请使用云端 API 或本地外部服务"
										: "当前编译未启用推理引擎（cargo build --features local-llm）"}
							</span>
							<Button size="sm" variant="secondary" onClick={() => refreshBuiltinStatus()}>
								<Icons.reset size={14} />
								刷新
							</Button>
						</div>
					</Field>

					{/* 引擎就绪后才显示详细配置；未启用时仅保留上方提示 */}
					{builtin.engineReady && (
						<>
							{/* 日志静默开关 */}
							<Field label="日志设置">
								<div className="cfg-check-row">
									<Checkbox
										id="cfg-silent-llama-logs"
										checked={builtin.silentLlamaLogs}
										onCheckedChange={(checked) =>
											useLocalModelStore.setState({
												builtin: { ...useLocalModelStore.getState().builtin, silentLlamaLogs: checked === true },
											})
										}
									/>
									<label className="cfg-check-label" htmlFor="cfg-silent-llama-logs">
										静默 llama.cpp 详细日志（仅保留输入输出结果）
									</label>
								</div>
							</Field>

							{/* 系统资源 */}
							{sys && (
								<div className="cfg-model-system-info">
									<div className="cfg-model-system-row">
										<Icons.monitor size={14} className="cfg-model-sys-icon" />
										内存 {sys.total_memory_mb} MB · 磁盘可用 {sys.disk_available_mb} MB
									</div>
									{sys.disk_available_mb < 2048 && (
										<div className="cfg-note cfg-note--warn">
											磁盘空间不足，建议清理空间后再下载模型。
										</div>
									)}
								</div>
							)}

							{/* 模型类型 */}
							<Field
								label="模型类型"
								hint={
									builtin.loadedModelId
										? "自动推断会按模型元数据/名称识别常见纠错模型；识别不准确时可手动指定"
										: "加载内置模型后可手动修正识别结果"
								}
							>
								<Select
									value={modelTypeSelection.preference}
									onChange={(v) => handleModelTypeChange(v as ModelTypePreference)}
									options={[...MODEL_TYPE_OPTIONS]}
									disabled={!builtin.loadedModelId}
								/>
								<div className="cfg-hint">
									当前识别：{modelTypeSelection.profile.typeLabel}
									{modelTypeSelection.profile.type === "correction"
										? "（仅支持逐段校对，固定使用「文本纠错：\\n原文」原生格式，自定义校对 Prompt 不生效）"
										: "（支持全部 AI 功能）"}
								</div>
							</Field>

							{/* 内置模型列表（按家族分组） */}
							<Field label="预置模型（按家族分类）">
								<div className="cfg-model-family-row">
									<Select
										value={activeFamily}
										onChange={handleFamilyChange}
										options={presetGroups.map((group) => ({
											value: group.family,
											label: `${group.meta.name}（${group.models.length}）`,
										}))}
										placeholder="选择模型家族"
										disabled={presetGroups.length === 0}
										className="cfg-model-family-select"
									/>
									<span className="cfg-hint">{presetModels.length} 个模型</span>
								</div>
								<div className="cfg-model-list">
									{activePresetGroups.map((group) => (
										<div key={group.family} className="cfg-model-group">
											<div className="cfg-model-group-head">
												<div className="cfg-model-group-title">
													{group.meta.name}
													<span className="cfg-badge-count">{group.models.length}</span>
												</div>
												{group.meta.hint && <div className="cfg-model-group-hint">{group.meta.hint}</div>}
											</div>
											{group.models.map((m) => {
												const isDownloaded = builtin.downloadedModels.some((d) => d.id === m.id);
												const isLoaded = builtin.loadedModelId === m.id;
												const isDownloading = m.id in builtin.downloading;
												const progress = builtin.downloading[m.id] ?? 0;

												return (
													<div
														key={m.id}
														className={`cfg-model-item${isLoaded ? " is-loaded" : ""}`}
													>
														<div className="cfg-model-item-main">
															<div className="cfg-model-item-name">
																{m.name}{" "}
																<span className="cfg-model-item-size">
																	{Math.round(m.size_mb / 1024 * 10) / 10} GB
																</span>
																{m.recommended && (
																	<Badge tone="accent">推荐</Badge>
																)}
															</div>
															<div className="cfg-model-item-desc">{m.description}</div>
															{isDownloading && (
																<div className="cfg-progress-track">
																	<div
																		className="cfg-progress-bar"
																		style={{ width: `${progress}%` }}
																	/>
																</div>
															)}
														</div>
														<div className="cfg-model-actions">
															{!isDownloaded && (
																<Button
																	size="sm"
																	variant="secondary"
																	disabled={isDownloading}
																	onClick={() => handleDownloadBuiltin(m.id)}
																>
																	{isDownloading ? (
																		<>{progress}%</>
																	) : (
																		<><Icons.download size={12} />下载</>
																	)}
																</Button>
															)}
															{isDownloaded && !isLoaded && (
																<Button
																	size="sm"
																	variant="secondary"
																	onClick={() => handleLoadBuiltin(m.id)}
																	disabled={builtin.loading}
																>
																	{builtin.loading ? "加载中…" : "加载模型"}
																</Button>
															)}
															{isLoaded && (
																<Button size="sm" variant="secondary" onClick={handleUnloadBuiltin}>
																	卸载
																</Button>
															)}
															{isDownloaded && (
																<IconButton
																	size="sm"
																	className="cfg-icon-danger"
																	label="删除模型"
																	onClick={() => handleDeleteBuiltin(m.id)}
																>
																	<Icons.trash2 size={12} />
																</IconButton>
															)}
														</div>
													</div>
												);
											})}
										</div>
									))}
									{presetTotal === 0 && (
										<div className="cfg-hint">
											暂无可用的预置模型
										</div>
									)}
								</div>
							</Field>

							{/* 导入本地模型 */}
							<Field
								label={<>导入模型{builtin.modelsDir && (
									<span className="cfg-label-hint">存储目录: {builtin.modelsDir}</span>
								)}</>}
							>
								<div className="cfg-inline-row">
									<Button
										variant="secondary"
										onClick={handleImportBuiltin}
										disabled={builtin.importing}
									>
										{builtin.importing ? (
											<><Icons.loader2 size={14} className="spin" />导入中</>
										) : (
											<><Icons.upload size={14} />导入本地 GGUF 模型</>
										)}
									</Button>
									{builtin.modelsDir && (
										<Button
											variant="secondary"
											onClick={handleOpenModelsDir}
											title="在文件管理器中打开模型存储目录"
										>
											<Icons.externalLink size={14} />打开文件夹
										</Button>
									)}
									<span className="cfg-hint">
										选择已下载的 .gguf 文件导入
									</span>
								</div>
							</Field>

							{/* 已导入模型 */}
							{builtin.importedModels.length > 0 && (
								<Field label="已导入模型">
									<div className="cfg-model-list">
										{builtin.importedModels.map((m) => {
											const isLoaded = builtin.loadedModelId === m.id;
											const importedType = inferModelTypeFromMetadata({
												modelType: m.model_type,
												family: m.family,
												filename: m.filename,
												name: m.name,
												id: m.id,
											});
											return (
												<div
													key={m.id}
													className={`cfg-model-item${isLoaded ? " is-loaded" : ""}`}
												>
													<div className="cfg-model-item-main">
														<div className="cfg-model-item-name">
															{m.name}
															<Badge tone={importedType === "correction" ? "warning" : "neutral"}>
																{MODEL_TYPE_LABELS[importedType]}
															</Badge>
															<span className="cfg-model-item-size cfg-model-item-size--spaced">
																{Math.round(m.size_mb / 1024 * 10) / 10} GB
															</span>
														</div>
														<div className="cfg-model-item-desc">{m.description}</div>
													</div>
													<div className="cfg-model-actions">
														{!isLoaded && (
															<Button
																size="sm"
																variant="secondary"
																onClick={() => handleLoadBuiltin(m.id)}
																disabled={builtin.loading}
															>
																{builtin.loading ? "加载中…" : "加载模型"}
															</Button>
														)}
														{isLoaded && (
															<Button size="sm" variant="secondary" onClick={handleUnloadBuiltin}>
																卸载
															</Button>
														)}
														<IconButton
															size="sm"
															className="cfg-icon-danger"
															label="删除模型"
															onClick={() => handleDeleteBuiltin(m.id)}
														>
															<Icons.trash2 size={12} />
														</IconButton>
													</div>
												</div>
											);
										})}
									</div>
								</Field>
							)}
						</>
					)}
				</>
			)}
		</div>
	);
}
