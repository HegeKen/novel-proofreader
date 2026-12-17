// ============================================================
// 本地 TTS 配置：Qwen3-TTS GGUF + llama-server
// ============================================================
import { useCallback, useEffect, useRef, useState } from "react";
import { useConfigStore } from "../../stores/configStore";
import { useUIStore } from "../../stores/uiStore";
import type { LocalTTSEngine, TTSConfig } from "../../types";
import {
	downloadLocalMmproj,
	downloadLocalModel,
	ensureLocalTtsServer,
	formatBytes,
	getLocalTtsStatus,
	installLocalRuntime,
	isTauriRuntime,
	listenLocalTtsDownloadProgress,
	localPlaybackRate,
	stopLocalTtsServer,
	synthesizeLocalSpeech,
	type LocalTtsDownloadProgress,
	type LocalTtsStatus,
} from "../../utils/localTts";
import { playAudio } from "../../utils/ttsService";
import { Button, Field, Input, Progress, Select } from "../ui";
import { Icons } from "../Icons";
import { TTS_LANGUAGE_OPTIONS } from "./ttsLanguageOptions";
import { logger } from "../../utils/logger";
import { VoiceDesignTTSConfigSection } from "./VoiceDesignTTSConfigSection";

type BusyAction = "status" | "start" | "stop" | "model" | "mmproj" | "runtime" | "test" | null;

/** 单个 TTS 推荐模型 */
interface TTSModelRecommendation {
	name: string;
	desc: string;
	href: string;
	/** 内置引擎标识；无此字段表示需在应用外部署 */
	engine?: LocalTTSEngine;
}

/** 同类 TTS 模型推荐（内置引擎仅支持 Qwen3-TTS，其余需外部 OpenAI 兼容服务） */
const TTS_MODEL_RECOMMENDATIONS: readonly TTSModelRecommendation[] = [
	{
		name: "Qwen3-TTS Base",
		desc: "参考音频克隆音色，应用内置直接可用",
		href: "https://huggingface.co/ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF",
		engine: "qwen3-base",
	},
	{
		name: "Qwen3-TTS VoiceDesign",
		desc: "文字描述音色，应用内置直接可用",
		href: "https://huggingface.co/cstr/qwen3-tts-1.7b-voicedesign-GGUF",
		engine: "qwen3-voicedesign",
	},
	{
		name: "CosyVoice 2",
		desc: "中文多音色与方言，需自行部署为 OpenAI 兼容服务",
		href: "https://github.com/FunAudioLLM/CosyVoice",
	},
	{
		name: "IndexTTS-2",
		desc: "中文情感与韵律表现强，需自行部署",
		href: "https://github.com/index-tts/index-tts",
	},
	{
		name: "GPT-SoVITS",
		desc: "少量样本即可克隆音色，需自行部署",
		href: "https://github.com/RVC-Boss/GPT-SoVITS",
	},
	{
		name: "Fish Speech",
		desc: "多语言零样本克隆，需自行部署",
		href: "https://github.com/fishaudio/fish-speech",
	},
	{
		name: "Kokoro 82M",
		desc: "极小多语 TTS，适合低配设备，需自行部署",
		href: "https://huggingface.co/hexgrad/Kokoro-82M",
	},
	{
		name: "ChatTTS",
		desc: "对话式 TTS，语气自然，需自行部署",
		href: "https://github.com/2noise/ChatTTS",
	},
];

function errText(err: unknown): string {
	if (err instanceof Error) return err.message;
	if (typeof err === "string") return err;
	return JSON.stringify(err);
}

/** 路径行：输入框 + 选择按钮 */
function PathRow({
	value,
	placeholder,
	onChange,
	onPick,
	onBlur,
	pickLabel = "选择",
}: {
	value: string;
	placeholder: string;
	onChange: (value: string) => void;
	onPick?: () => void;
	onBlur?: () => void;
	pickLabel?: string;
}) {
	return (
		<div className="cfg-inline-row">
			<Input
				value={value}
				onChange={(e) => onChange(e.target.value)}
				onBlur={onBlur}
				placeholder={placeholder}
				title={value}
				spellCheck={false}
			/>
			{onPick && (
				<Button variant="secondary" onClick={onPick}>
					<Icons.import size={14} />
					{pickLabel}
				</Button>
			)}
		</div>
	);
}

function StatusItem({
	label,
	ok,
	detail,
}: {
	label: string;
	ok: boolean;
	detail: string;
}) {
	return (
		<div className="cfg-status-row">
			<span className={ok ? "cfg-status-dot is-ok" : "cfg-status-dot is-missing"} />
			<span className="cfg-status-label">{label}</span>
			<span className="cfg-status-detail" title={detail}>
				{detail || (ok ? "已就绪" : "未检测到")}
			</span>
		</div>
	);
}

/** 本地引擎选择：Base（llama.cpp 参考音频克隆）/ VoiceDesign（CrispASR 文字音色描述） */
export function LocalTTSConfigSection() {
	const ttsConfig = useConfigStore((s) => s.ttsConfig);
	const updateTTSConfig = useConfigStore((s) => s.updateTTSConfig);
	const isVoiceDesign = ttsConfig.localEngine === "qwen3-voicedesign";

	return (
		<>
			<div className="cfg-group">
				<div className="cfg-group-head">
					<div className="cfg-group-heading">
						<div className="cfg-group-title"><Icons.brain size={14} />本地引擎</div>
						<p className="cfg-group-desc">
							{isVoiceDesign
								? "无需参考音频，直接输入音色描述；需要 talker + tokenizer/codec 两个 GGUF。"
								: "用参考音频克隆音色；只需主模型 + mmproj，运行时为 llama-server。"}
						</p>
					</div>
				</div>
				<div className="cfg-group-body">
					<Field label="引擎">
						<Select
							value={ttsConfig.localEngine}
							onChange={(value) => updateTTSConfig({ localEngine: value as "qwen3-base" | "qwen3-voicedesign" })}
							options={[
								{ value: "qwen3-base", label: "Qwen3-TTS Base（llama.cpp，参考音频克隆）" },
								{ value: "qwen3-voicedesign", label: "Qwen3-TTS VoiceDesign（CrispASR，文字描述音色）" },
							]}
						/>
					</Field>
				</div>
			</div>
			{isVoiceDesign ? <VoiceDesignTTSConfigSection /> : <BaseLocalTTSConfigSection />}
		</>
	);
}

export function BaseLocalTTSConfigSection() {
	const ttsConfig = useConfigStore((s) => s.ttsConfig);
	const updateTTSConfig = useConfigStore((s) => s.updateTTSConfig);
	const showToast = useUIStore((s) => s.showToast);

	const [status, setStatus] = useState<LocalTtsStatus | null>(null);
	const [busy, setBusy] = useState<BusyAction>(null);
	const [progress, setProgress] = useState<LocalTtsDownloadProgress | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const didAutoDetect = useRef(false);

	const refresh = useCallback(async () => {
		if (!isTauriRuntime()) return;
		const latest = await getLocalTtsStatus(useConfigStore.getState().ttsConfig);
		setStatus(latest);
	}, []);

	// 挂载时自动检测；若用户尚未填写路径，自动带入已下载的模型 / mmproj / 运行时
	useEffect(() => {
		let cancelled = false;
		(async () => {
			const latest = await getLocalTtsStatus(useConfigStore.getState().ttsConfig);
			if (cancelled) return;
			setStatus(latest);
			if (didAutoDetect.current || !latest) return;
			didAutoDetect.current = true;
			const cfg = useConfigStore.getState().ttsConfig;
			const patch: Partial<TTSConfig> = {};
			if (!cfg.localModelPath && latest.model_path) patch.localModelPath = latest.model_path;
			if (!cfg.localMmprojPath && latest.mmproj_path) patch.localMmprojPath = latest.mmproj_path;
			if (!latest.platform.startsWith("android") && !cfg.localBinaryPath && latest.binary_path) {
				patch.localBinaryPath = latest.binary_path;
			}
			if (Object.keys(patch).length > 0) {
				updateTTSConfig(patch);
				setStatus(await getLocalTtsStatus(useConfigStore.getState().ttsConfig));
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [updateTTSConfig]);

	// 下载进度事件
	useEffect(() => {
		let unlisten: (() => void) | undefined;
		listenLocalTtsDownloadProgress((p) => setProgress(p)).then((fn) => {
			unlisten = fn;
		});
		return () => unlisten?.();
	}, []);

	const runAction = useCallback(
		async (action: Exclude<BusyAction, null>, fn: () => Promise<void>) => {
			if (busy) return;
			setBusy(action);
			setActionError(null);
			try {
				await fn();
			} catch (err) {
				logger.errorGeneric("[LocalTTS]", "本地 TTS 操作失败:", err);
				const msg = errText(err);
				setActionError(msg);
				showToast(msg, "error", 8000);
			} finally {
				setBusy(null);
				setProgress(null);
			}
		},
		[busy, showToast],
	);

	const pickFile = useCallback(
		async (
			extensions: string[],
			name: string,
			onSelected: (path: string) => Promise<void> | void,
		) => {
			try {
				const { open } = await import("@tauri-apps/plugin-dialog");
				const selected = await open({
					multiple: false,
					...(extensions.length > 0 ? { filters: [{ name, extensions }] } : {}),
				});
				if (typeof selected === "string") {
					await onSelected(selected);
				}
			} catch (err) {
				logger.errorGeneric("[LocalTTS]", "打开文件选择器失败:", err);
				showToast("无法打开文件选择器", "error");
			}
		},
		[showToast],
	);

	const handlePickModel = useCallback(
		() =>
			pickFile(["gguf"], "Qwen3-TTS 主模型", async (path) => {
				updateTTSConfig({ localModelPath: path });
				const latest = await getLocalTtsStatus({ ...useConfigStore.getState().ttsConfig, localModelPath: path });
				setStatus(latest);
				if (latest?.mmproj_path) {
					updateTTSConfig({ localMmprojPath: latest.mmproj_path });
				}
				if (latest?.binary_path && !useConfigStore.getState().ttsConfig.localBinaryPath) {
					updateTTSConfig({ localBinaryPath: latest.binary_path });
				}
			}),
		[pickFile, updateTTSConfig],
	);

	const handlePickMmproj = useCallback(
		() =>
			pickFile(["gguf"], "mmproj 文件", (path) => {
				updateTTSConfig({ localMmprojPath: path });
				void refresh();
			}),
		[pickFile, updateTTSConfig, refresh],
	);

	const handlePickSpeaker = useCallback(
		() =>
			pickFile(["wav", "mp3", "m4a", "flac", "ogg"], "参考音频", (path) => {
				updateTTSConfig({ localSpeakerRefPath: path });
				void refresh();
			}),
		[pickFile, updateTTSConfig, refresh],
	);

	const handlePickBinary = useCallback(
		() =>
			pickFile([], "llama-server 可执行文件", (path) => {
				updateTTSConfig({ localBinaryPath: path });
				void refresh();
			}),
		[pickFile, updateTTSConfig, refresh],
	);

	const handleDownloadModel = useCallback(
		() =>
			runAction("model", async () => {
				const path = await downloadLocalModel();
				updateTTSConfig({ localModelPath: path });
				showToast("Qwen3-TTS 主模型下载完成", "success");
				await refresh();
			}),
		[runAction, updateTTSConfig, showToast, refresh],
	);

	const handleDownloadMmproj = useCallback(
		() =>
			runAction("mmproj", async () => {
				const path = await downloadLocalMmproj();
				updateTTSConfig({ localMmprojPath: path });
				showToast("配套 mmproj 下载完成", "success");
				await refresh();
			}),
		[runAction, updateTTSConfig, showToast, refresh],
	);

	const handleInstallRuntime = useCallback(
		() =>
			runAction("runtime", async () => {
				const path = await installLocalRuntime();
				updateTTSConfig({ localBinaryPath: path });
				showToast("llama-server 运行时安装完成", "success");
				await refresh();
			}),
		[runAction, updateTTSConfig, showToast, refresh],
	);

	const handleStart = useCallback(
		() =>
			runAction("start", async () => {
				const info = await ensureLocalTtsServer(useConfigStore.getState().ttsConfig);
				showToast(`本地朗读服务已启动（端口 ${info.port}）`, "success");
				await refresh();
			}),
		[runAction, showToast, refresh],
	);

	const handleStop = useCallback(
		() =>
			runAction("stop", async () => {
				await stopLocalTtsServer();
				showToast("本地朗读服务已停止", "info");
				await refresh();
			}),
		[runAction, showToast, refresh],
	);

	const handleTest = useCallback(
		() =>
			runAction("test", async () => {
				const cfg = useConfigStore.getState().ttsConfig;
				const buffer = await synthesizeLocalSpeech(
					"这是一段本地语音朗读测试，用于确认模型可以正常工作。",
					cfg,
				);
				await playAudio(buffer, undefined, {
					playbackRate: localPlaybackRate(cfg.speed),
					volume: Math.min(1, Math.max(0.05, cfg.volume / 10)),
				});
				await refresh();
			}),
		[runAction, refresh],
	);

	const modelReady = !!status?.model_path;
	const mmprojReady = !!status?.mmproj_path;
	const binaryReady = !!status?.binary_path;
	const serverRunning = !!status?.server_running;
	const isAndroid = status?.platform.startsWith("android") ?? false;
	const percent = progress && progress.total > 0
		? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
		: 0;

	// 推荐列表中的快捷下载：仅列出当前缺失的组件
	const missingActions: { label: string; onClick: () => void }[] = [];
	if (!modelReady) {
		missingActions.push({ label: busy === "model" ? "下载中…" : "下载主模型", onClick: handleDownloadModel });
	}
	if (!mmprojReady) {
		missingActions.push({ label: busy === "mmproj" ? "下载中…" : "下载 mmproj", onClick: handleDownloadMmproj });
	}
	if (!isAndroid && !binaryReady) {
		missingActions.push({ label: busy === "runtime" ? "安装中…" : "安装运行时", onClick: handleInstallRuntime });
	}

	return (
		<div className="cfg-group">
			<div className="cfg-group-head">
				<div className="cfg-group-heading">
					<div className="cfg-group-title"><Icons.bookAudio size={14} />Qwen3-TTS Base</div>
					<p className="cfg-group-desc">
						使用本地 Qwen3-TTS GGUF 模型朗读，无需联网与 API Key。首次启动需加载约 2.3GB 模型，之后逐句合成。
						本地 Base 模型不支持「音色设计」文本描述，角色音色请通过参考音频控制。
						{isAndroid && " Android 使用 APK 内置 llama-server，GPU 层数固定为 0，上下文最多 2048。"}
					</p>
				</div>
			</div>
			<div className="cfg-group-body">
				<div className="cfg-status-list">
					<StatusItem label="主模型" ok={modelReady} detail={status?.model_path || ""} />
					<StatusItem label="mmproj" ok={mmprojReady} detail={status?.mmproj_path || "缺少（必需）"} />
					<StatusItem label="运行时" ok={binaryReady} detail={isAndroid ? binaryReady ? "内置 llama-server（APK 原生库目录）" : "当前 APK 未内置 llama-server" : status?.binary_path || "未找到 llama-server"} />
					<StatusItem
						label="服务"
						ok={serverRunning}
						detail={serverRunning ? `运行中 · 端口 ${status?.server_port}` : "未启动（朗读时自动启动）"}
					/>
				</div>

				{(actionError || status?.error) && (
					<div className="cfg-note cfg-note--danger">
						<Icons.alertCircle size={14} />
						<span>{actionError || status?.error}</span>
					</div>
				)}

				{progress && (
					<div className="cfg-progress">
						<div className="cfg-progress-head">
							<span>
								{progress.kind === "model"
									? "正在下载 Qwen3-TTS 主模型"
									: progress.kind === "mmproj"
										? "正在下载 mmproj"
										: "正在下载 llama-server"}
							</span>
							<span>{percent}% · {formatBytes(progress.downloaded)} / {formatBytes(progress.total)}</span>
						</div>
						<Progress value={percent} />
					</div>
				)}

				<Field label="主模型（Qwen3-TTS GGUF）">
					<PathRow
						value={ttsConfig.localModelPath}
						placeholder="选择 Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf"
						onChange={(v) => updateTTSConfig({ localModelPath: v })}
						onPick={handlePickModel}
						onBlur={() => void refresh()}
					/>
					{!modelReady && (
						<Button variant="secondary" block disabled={!!busy} onClick={handleDownloadModel}>
							<Icons.download size={14} />
							{busy === "model" ? "下载中…" : "下载 Q8_0 主模型（约 1.7 GB）"}
						</Button>
					)}
				</Field>

				<Field label="配套 mmproj（必需）">
					<PathRow
						value={ttsConfig.localMmprojPath}
						placeholder="mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf"
						onChange={(v) => updateTTSConfig({ localMmprojPath: v })}
						onPick={handlePickMmproj}
						onBlur={() => void refresh()}
					/>
					{!mmprojReady && (
						<Button variant="secondary" block disabled={!!busy} onClick={handleDownloadMmproj}>
							<Icons.download size={14} />
							{busy === "mmproj" ? "下载中…" : "下载配套 mmproj（约 440 MB）"}
						</Button>
					)}
				</Field>

				<div className="cfg-grid-2">
					<Field
						label="参考音频（可选）"
						hint="建议 3–10 秒清晰、无背景音乐的单一说话人音频，可显著提升音色稳定性。"
					>
						<PathRow
							value={ttsConfig.localSpeakerRefPath}
							placeholder="留空则使用模型默认音色"
							onChange={(v) => updateTTSConfig({ localSpeakerRefPath: v })}
							onPick={handlePickSpeaker}
							onBlur={() => void refresh()}
						/>
					</Field>
					<Field label="合成语言">
						<Select
							value={ttsConfig.localLanguage}
							onChange={(value) => updateTTSConfig({ localLanguage: value })}
							options={TTS_LANGUAGE_OPTIONS}
						/>
					</Field>
				</div>

				{!isAndroid && (
					<Field label="llama-server 运行时">
						<PathRow
							value={ttsConfig.localBinaryPath}
							placeholder="留空自动检测（Homebrew / PATH / 自动安装）"
							onChange={(v) => updateTTSConfig({ localBinaryPath: v })}
							onPick={handlePickBinary}
							onBlur={() => void refresh()}
						/>
						{!binaryReady && (
							<Button variant="secondary" block disabled={!!busy} onClick={handleInstallRuntime}>
								<Icons.downloadCloud size={14} />
								{busy === "runtime" ? "下载中…" : "自动安装 llama-server（约 17 MB）"}
							</Button>
						)}
					</Field>
				)}

				<div className="cfg-subsection">
					<div className="cfg-subsection-head">同类 TTS 模型推荐</div>
					<div className="cfg-list">
						{TTS_MODEL_RECOMMENDATIONS.map((m) => {
							const engine = m.engine;
							const isCurrent = engine === ttsConfig.localEngine;
							return (
								<div key={m.name} className="cfg-list-row">
									<div className="cfg-list-main">
										<span className="cfg-list-title">
											<a href={m.href} target="_blank" rel="noreferrer">{m.name}</a>
											{engine && <span className="cfg-tag">内置</span>}
										</span>
										<span className="cfg-list-meta">{m.desc}</span>
									</div>
									<div className="cfg-list-actions">
										{engine ? (
											isCurrent ? (
												missingActions.length > 0 ? (
													missingActions.map((action) => (
														<Button
															key={action.label}
															size="sm"
															variant="secondary"
															disabled={!!busy}
															onClick={action.onClick}
														>
															<Icons.download size={12} />
															{action.label}
														</Button>
													))
												) : (
													<span className="cfg-tag cfg-tag--ok">已就绪</span>
												)
											) : (
												<Button
													size="sm"
													variant="secondary"
													disabled={!!busy}
													onClick={() => updateTTSConfig({ localEngine: engine })}
												>
													切换使用
												</Button>
											)
										) : (
											<>
												<a href={m.href} target="_blank" rel="noreferrer" className="ui-btn ui-btn--sm">
													<Icons.externalLink size={12} />
													获取模型
												</a>
												<Button
													size="sm"
													variant="secondary"
													onClick={() => {
														updateTTSConfig({ provider: "external" });
														showToast("已切换到外部 TTS 服务，请填写本地服务地址", "info");
													}}
												>
													切换使用
												</Button>
											</>
										)}
									</div>
								</div>
							);
						})}
					</div>
					<p className="cfg-hint">
						内置引擎仅支持 Qwen3-TTS；其余模型需自行部署为 OpenAI 兼容的 /v1/audio/speech 服务。
						点击「获取模型」前往项目页，「切换使用」会切到「外部本地 TTS 服务」并填写服务地址。
					</p>
				</div>

				<div className="cfg-actions">
					<Button variant="secondary" onClick={() => void refresh()} disabled={!!busy}>
						<Icons.refresh size={14} />
						{busy === "status" ? "检测中…" : "检测"}
					</Button>
					{serverRunning ? (
						<Button variant="secondary" onClick={handleStop} disabled={!!busy}>
							<Icons.xCircle size={14} />
							{busy === "stop" ? "停止中…" : "停止服务"}
						</Button>
					) : (
						<Button variant="secondary" onClick={handleStart} disabled={!!busy}>
							<Icons.play size={14} />
							{busy === "start" ? "加载模型中…" : "启动服务"}
						</Button>
					)}
					<Button
						variant="primary"
						onClick={handleTest}
						disabled={!!busy || !modelReady}
					>
						<Icons.volume size={14} />
						{busy === "test" ? "合成中…" : "试听"}
					</Button>
				</div>

				<p className="cfg-hint cfg-hint--mono">
					模型目录：{status?.models_dir || "—"}
					<br />
					服务日志：{status?.log_path || "—"}
					{isAndroid ? <> · GPU 层数：0（固定） · 上下文 ≤ 2048</> : ttsConfig.localGpuLayers >= 0 && <> · GPU 层数：{ttsConfig.localGpuLayers}</>}
				</p>
			</div>
		</div>
	);
}
