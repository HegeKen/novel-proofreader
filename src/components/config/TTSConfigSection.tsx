// ============================================================
// 语音朗读（TTS）设置 — 引擎选择、云端音色、语速音量与音频缓存
// ============================================================
import { useCallback, useState } from "react";
import { useConfigStore } from "../../stores/configStore";
import { Button, Field, IconButton, Input, Select, Slider, Switch, Textarea } from "../ui";
import { Icons } from "../Icons";
import { LocalTTSConfigSection } from "./LocalTTSConfigSection";
import { ExternalTTSConfigSection } from "./ExternalTTSConfigSection";
import { VOICE_DESIGN_PRESETS, MIMO_VOICE_OPTIONS } from "../../utils/ttsVoice";
import { DIALECT_LABELS } from "../../utils/emotionLexicon";
import { getBuildTarget } from "../../lib/backend/runtime";

const TTS_PROVIDER_OPTIONS = [
	{ value: "local", label: "本地内置模型（离线，无需 API Key）" },
	{ value: "external", label: "外部本地 TTS 服务（OpenAI 兼容）" },
	{ value: "cloud", label: "小米 MiMo 云端 TTS" },
];

const CLOUD_VOICE_MODE_OPTIONS = [
	{ value: "preset", label: "预置音色" },
	{ value: "voicedesign", label: "音色设计（文字描述）" },
	{ value: "voiceclone", label: "音色复刻（参考音频）" },
];

export function TTSConfigSection() {
	const ttsConfig = useConfigStore((s) => s.ttsConfig);
	const updateTTSConfig = useConfigStore((s) => s.updateTTSConfig);
	const [showApiKey, setShowApiKey] = useState(false);
	/** Web 端无法加载本地模型，仅保留云端 TTS */
	const isWebBuild = getBuildTarget() === "web";
	const provider = isWebBuild ? "cloud" : ttsConfig.provider;
	const providerOptions = isWebBuild
		? TTS_PROVIDER_OPTIONS.filter((option) => option.value === "cloud")
		: TTS_PROVIDER_OPTIONS;
	const isLocal = provider === "local";
	const isExternal = provider === "external";
	/** MiMo 云端是否使用文本音色设计模型 */
	const isCloudVoiceDesign = ttsConfig.cloudVoiceMode === "voicedesign";
	/** MiMo 云端是否使用音色复刻模型 */
	const isCloudVoiceClone = ttsConfig.cloudVoiceMode === "voiceclone";

	const handlePickCloneRef = useCallback(async () => {
		try {
			const { open } = await import("@tauri-apps/plugin-dialog");
			const selected = await open({
				multiple: false,
				filters: [{ name: "参考音频", extensions: ["mp3", "wav"] }],
			});
			if (typeof selected === "string") {
				updateTTSConfig({ cloudCloneRefPath: selected });
			}
		} catch {
			// 用户取消或运行环境不支持文件选择器时忽略
		}
	}, [updateTTSConfig]);

	return (
		<>
			{!isWebBuild && (
				<div className="cfg-group">
					<div className="cfg-group-head">
						<div className="cfg-group-heading">
							<div className="cfg-group-title"><Icons.volume size={14} />语音引擎</div>
							<p className="cfg-group-desc">
								{isLocal
									? "使用应用内置的本地模型引擎，响应速度取决于电脑性能，不产生 API 费用。"
									: isExternal
										? "连接你自行运行的 OpenAI 兼容 TTS 服务；应用只调用 /v1/audio/speech，不包含任何模型特定代码。"
										: "使用 Xiaomi MiMo TTS API 将文本转换为语音，需要联网与 API Key。"}
							</p>
						</div>
					</div>
					<div className="cfg-group-body">
						<Field label="语音引擎">
							<Select
								value={provider}
								onChange={(value) => updateTTSConfig({ provider: value as "cloud" | "local" })}
								options={providerOptions}
							/>
						</Field>
					</div>
				</div>
			)}

			{isLocal ? (
				<LocalTTSConfigSection />
			) : isExternal ? (
				<ExternalTTSConfigSection />
			) : (
				<div className="cfg-group">
					<div className="cfg-group-head">
						<div className="cfg-group-heading">
							<div className="cfg-group-title"><Icons.volume size={14} />小米 MiMo 云端 TTS</div>
							<p className="cfg-group-desc">使用云端合成，支持预置音色、文字音色设计与参考音频复刻三种发声方式。</p>
						</div>
					</div>
					<div className="cfg-group-body">
						<Field label="MiMo API Key" htmlFor="cfg-tts-api-key">
							<div className="cfg-secret">
								<Input
									id="cfg-tts-api-key"
									type={showApiKey ? "text" : "password"}
									value={ttsConfig.apiKey}
									onChange={(e) => updateTTSConfig({ apiKey: e.target.value })}
									placeholder="输入 MiMo API Key"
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
						<Field label="Base URL">
							<Input
								value={ttsConfig.baseUrl}
								onChange={(e) => updateTTSConfig({ baseUrl: e.target.value })}
								placeholder="https://api.xiaomimimo.com/v1"
								spellCheck={false}
							/>
						</Field>
						<Field
							label="发声方式"
							hint={isCloudVoiceDesign
								? "使用 mimo-v2.5-tts-voicedesign，由文字描述实时生成音色；角色设置中填写了音色设计描述时优先使用角色描述。"
								: isCloudVoiceClone
									? "使用 mimo-v2.5-tts-voiceclone，根据参考音频复刻音色；复刻后仍支持方言与情绪标签。"
									: "使用 mimo-v2.5-tts 与下方预置音色。"}
						>
							<Select
								value={ttsConfig.cloudVoiceMode ?? "preset"}
								onChange={(value) =>
									updateTTSConfig({
										cloudVoiceMode: value as "preset" | "voicedesign" | "voiceclone",
									})
								}
								options={CLOUD_VOICE_MODE_OPTIONS}
							/>
						</Field>
						{isCloudVoiceDesign ? (
							<Field label="音色描述（音色设计必填）">
								<Textarea
									className="cfg-prompt-input"
									value={ttsConfig.voiceDesignInstruct}
									onChange={(e) => updateTTSConfig({ voiceDesignInstruct: e.target.value })}
									placeholder="例如：温柔、清澈的年轻女性声音，语速舒缓，适合小说叙述。"
									rows={3}
								/>
								<div className="cfg-presets">
									{VOICE_DESIGN_PRESETS.map((preset) => (
										<Button
											key={preset.label}
											size="sm"
											variant="outline"
											onClick={() => updateTTSConfig({ voiceDesignInstruct: preset.value })}
										>
											{preset.label}
										</Button>
									))}
								</div>
							</Field>
						) : isCloudVoiceClone ? (
							<Field
								label="参考音频（音色复刻必填）"
								hint="mp3 / wav，不超过 7.5MB；角色设置中生成过参考音频时优先使用角色参考。"
							>
								<div className="cfg-inline-row">
									<Input
										value={ttsConfig.cloudCloneRefPath ?? ""}
										onChange={(e) => updateTTSConfig({ cloudCloneRefPath: e.target.value })}
										placeholder="选择 mp3 / wav 音频样本（数秒即可）"
										title={ttsConfig.cloudCloneRefPath}
										spellCheck={false}
									/>
									<Button variant="secondary" onClick={handlePickCloneRef}>
										<Icons.import size={14} />
										选择
									</Button>
								</div>
							</Field>
						) : (
							<Field label="音色">
								<Select
									value={ttsConfig.voice}
									onChange={(value) => updateTTSConfig({ voice: value })}
									options={MIMO_VOICE_OPTIONS}
								/>
							</Field>
						)}
						<Field label="朗读方言">
							<Select
								value={ttsConfig.dialect}
								onChange={(value) => updateTTSConfig({ dialect: value })}
								options={[
									{ value: "", label: "普通话（无方言）" },
									...DIALECT_LABELS.map((dialect) => ({ value: dialect, label: dialect })),
								]}
							/>
						</Field>
						<a
							href="https://platform.xiaomimimo.com/docs/zh-CN/usage-guide/speech-synthesis-v2.5"
							target="_blank"
							rel="noopener noreferrer"
							className="cfg-link"
						>
							获取 MiMo API Key →
						</a>
					</div>
				</div>
			)}

			<div className="cfg-group">
				<div className="cfg-group-head">
					<div className="cfg-group-heading">
						<div className="cfg-group-title"><Icons.headphones size={14} />播放</div>
						<p className="cfg-group-desc">
							{isLocal || isExternal
								? "语速通过播放倍率实现，5 为原速。"
								: "5 为日常对话自然语速，3 为舒缓叙述，7 为激动急切。"}
						</p>
					</div>
				</div>
				<div className="cfg-group-body">
					<Field label={`语速（${ttsConfig.speed}）`}>
						<Slider
							min={1}
							max={10}
							step={1}
							value={[ttsConfig.speed]}
							onValueChange={(value) => updateTTSConfig({ speed: value[0] })}
							aria-label="语速"
						/>
					</Field>
					<Field label={`音量（${ttsConfig.volume}）`}>
						<Slider
							min={1}
							max={10}
							step={1}
							value={[ttsConfig.volume]}
							onValueChange={(value) => updateTTSConfig({ volume: value[0] })}
							aria-label="音量"
						/>
					</Field>
				</div>
			</div>

			<div className="cfg-group">
				<div className="cfg-group-head">
					<div className="cfg-group-heading">
						<div className="cfg-group-title"><Icons.cache size={14} />音频缓存</div>
						<p className="cfg-group-desc">段落情绪与朗读标签的生成方式（AI 大模型 / 本地离线模型）在下方「情感分析」中配置。</p>
					</div>
				</div>
				<div className="cfg-group-body">
					<Field
						inline
						label="启用音频缓存"
						hint="启用后，已生成的音频将被缓存，避免重复请求"
						htmlFor="cfg-audio-cache"
					>
						<Switch
							id="cfg-audio-cache"
							checked={ttsConfig.audioCacheEnabled}
							onCheckedChange={(checked) => updateTTSConfig({ audioCacheEnabled: checked })}
						/>
					</Field>
					{ttsConfig.audioCacheEnabled && (
						<Field
							inline
							label="启用缓存持久化"
							hint="缓存将保存到本地存储，重启后仍然有效"
							htmlFor="cfg-audio-cache-persistent"
						>
							<Switch
								id="cfg-audio-cache-persistent"
								checked={ttsConfig.audioCachePersistent}
								onCheckedChange={(checked) => updateTTSConfig({ audioCachePersistent: checked })}
							/>
						</Field>
					)}
				</div>
			</div>
		</>
	);
}
