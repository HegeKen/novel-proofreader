// ============================================================
// 角色头像生成弹窗 — 编辑提示词、调用 ComfyUI / LocalDream / Nightmare 并预览应用
// ============================================================
import { useCallback, useEffect, useRef, useState } from "react";
import type { AvatarShotType, CharacterInfo } from "../types";
import { useAvatarConfigStore } from "../stores/avatarConfigStore";
import {
	AVATAR_SHOT_OPTIONS,
	buildAvatarPrompt,
	findImg2ImgReference,
	generateAvatar,
	getAvatarServiceLabel,
	getAvatarShotOption,
	isAvatarServiceConfigured,
	normalizeAvatarEndpoint,
	resolveAvatarDimensions,
	resolveImg2ImgDenoise,
} from "../utils/avatarGenerator";
import { logger } from "../utils/logger";
import { CharacterAvatar } from "./CharacterAvatar";
import { openAvatarPreview } from "../utils/avatarPreview";
import { Button, Dialog, Field, Input, Segmented, Textarea } from "./ui";
import { Icons } from "./Icons";

interface Props {
	open: boolean;
	onClose: () => void;
	character: Partial<CharacterInfo>;
	currentAvatar?: string;
	/** 应用生成结果时一并回传对应画面类型，便于保存各类型生成图作为后续图生图参考 */
	onApply: (dataUrl: string, shotType: AvatarShotType) => void;
}

/** 关闭时整体卸载内部状态，保证下次打开重新按角色档案初始化提示词 */
export function AvatarGenerateModal({ open, ...rest }: Props) {
	if (!open) return null;
	return <AvatarGenerateModalContent {...rest} />;
}

function AvatarGenerateModalContent({ onClose, character, currentAvatar, onApply }: Omit<Props, "open">) {
	const avatarConfig = useAvatarConfigStore((s) => s.avatarConfig);
	const [initialPrompts] = useState(() =>
		buildAvatarPrompt(character, avatarConfig.stylePrompt, avatarConfig.negativePrompt),
	);
	const [prompt, setPrompt] = useState(initialPrompts.prompt);
	const [negativePrompt, setNegativePrompt] = useState(initialPrompts.negativePrompt);
	const [shotType, setShotType] = useState<AvatarShotType>(avatarConfig.shotType ?? "portrait");
	const [seedInput, setSeedInput] = useState(() => (avatarConfig.seed >= 0 ? String(avatarConfig.seed) : "-1"));
	const [isGenerating, setIsGenerating] = useState(false);
	const [statusText, setStatusText] = useState("");
	const [stepProgress, setStepProgress] = useState<{ step: number; totalSteps: number } | null>(null);
	const [elapsedSec, setElapsedSec] = useState(0);
	const [resultDataUrl, setResultDataUrl] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	// 本角色各画面类型已生成的图片（含本次弹窗内刚生成但尚未应用的），用于其他画面类型图生图参考
	const [generatedShots, setGeneratedShots] = useState<Partial<Record<AvatarShotType, string>>>(
		() => ({ ...(character.avatarShots ?? {}) }),
	);
	// 每次生成递增，丢弃关闭弹窗或重新生成后返回的过期结果
	const runIdRef = useRef(0);

	useEffect(() => {
		if (!isGenerating) return;
		const startedAt = Date.now();
		const timer = setInterval(() => {
			setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
		}, 1000);
		return () => clearInterval(timer);
	}, [isGenerating]);

	const configured = isAvatarServiceConfigured(avatarConfig);
	const endpoint = normalizeAvatarEndpoint(avatarConfig.endpoint);
	const serviceLabel = getAvatarServiceLabel(avatarConfig.service);
	const shotOption = getAvatarShotOption(shotType);
	const dimensions = resolveAvatarDimensions(avatarConfig, shotType);
	// 已生成过其他画面类型（或角色已有头像）时自动切换为图生图
	const reference = findImg2ImgReference(generatedShots, shotType, currentAvatar ?? character.avatar);
	const referenceLabel = reference?.shotType ? getAvatarShotOption(reference.shotType).label : "当前头像";
	// 与参考图景别不同时提高去噪强度，避免构图被参考图带偏到错误景别
	const denoise = resolveImg2ImgDenoise(shotType, reference?.shotType);
	// 应用按钮文案按画面类型区分：仅头像生成时叫「保存头像」，其余类型为「保存图片」
	const applyLabel = shotType === "portrait" ? "保存头像" : "保存图片";

	const handleShotTypeChange = useCallback((value: AvatarShotType) => {
		setShotType(value);
		// 切换画面类型后清空上一类型的结果，避免误应用与当前类型不符的图片
		setResultDataUrl(null);
		setError(null);
	}, []);

	const handleGenerate = useCallback(async () => {
		if (!configured || isGenerating || !prompt.trim()) return;
		const runId = ++runIdRef.current;
		const parsedSeed = Number.parseInt(seedInput, 10);
		const referenceImage = reference?.dataUrl;
		setIsGenerating(true);
		setElapsedSec(0);
		setStepProgress(null);
		setStatusText(referenceImage ? "准备参考图生图…" : "准备生成…");
		setError(null);
		setResultDataUrl(null);
		try {
			const result = await generateAvatar(
				avatarConfig,
				{
					prompt: prompt.trim(),
					negativePrompt: negativePrompt.trim(),
					seed: Number.isFinite(parsedSeed) ? parsedSeed : -1,
					shotType,
					referenceShotType: reference?.shotType,
					steps: avatarConfig.steps,
					cfgScale: avatarConfig.cfgScale,
					referenceImage,
				},
				(progress) => {
					if (runId !== runIdRef.current) return;
					if (progress.statusText) setStatusText(progress.statusText);
					if (typeof progress.step === "number" && typeof progress.totalSteps === "number") {
						setStepProgress({ step: progress.step, totalSteps: progress.totalSteps });
					}
				},
			);
			if (runId !== runIdRef.current) return;
			setResultDataUrl(result.dataUrl);
			// 立即记录该类型已生成图，之后切换其他画面类型即可用这张图作图生图参考
			setGeneratedShots((prev) => ({ ...prev, [shotType]: result.dataUrl }));
			setStatusText("生成完成");
		} catch (genError) {
			if (runId !== runIdRef.current) return;
			const message = genError instanceof Error ? genError.message : String(genError);
			logger.errorGeneric("[Avatar]", "生成角色头像失败:", genError);
			setError(message);
		} finally {
			if (runId === runIdRef.current) {
				setIsGenerating(false);
				setStepProgress(null);
			}
		}
	}, [avatarConfig, configured, isGenerating, negativePrompt, prompt, reference, seedInput, shotType]);

	const handleClose = useCallback(() => {
		runIdRef.current += 1;
		setIsGenerating(false);
		onClose();
	}, [onClose]);

	const handleApply = useCallback(() => {
		if (!resultDataUrl) return;
		onApply(resultDataUrl, shotType);
		runIdRef.current += 1;
		setIsGenerating(false);
		onClose();
	}, [onApply, onClose, resultDataUrl, shotType]);

	const previewAvatar = resultDataUrl ?? currentAvatar;
	const displayName = character.name?.trim() || "角色";

	return (
		<>
		<Dialog
			open
			onClose={handleClose}
			title={`为 ${displayName} 生成头像`}
			icon={<Icons.sparkle size={16} />}
			size="md"
			footer={
				<>
					<Button variant="ghost" onClick={handleClose}>
						<Icons.x size={14} />
						<span>取消</span>
					</Button>
					{resultDataUrl ? (
						<>
							<Button variant="secondary" onClick={handleGenerate} disabled={isGenerating}>
								<Icons.refresh size={14} />
								<span>{isGenerating ? "生成中…" : "重新生成"}</span>
							</Button>
							<Button variant="primary" onClick={handleApply} disabled={isGenerating}>
								<Icons.check size={14} />
								<span>{applyLabel}</span>
							</Button>
						</>
					) : (
						<Button
							variant="primary"
							onClick={handleGenerate}
							disabled={!configured || isGenerating || !prompt.trim()}
						>
							{isGenerating ? <Icons.loader2 size={14} className="animate-spin" /> : <Icons.sparkle size={14} />}
							<span>{isGenerating ? "生成中…" : "开始生成"}</span>
						</Button>
					)}
				</>
			}
		>
			<div className="avatar-gen-layout">
				<div className="avatar-gen-preview-wrap">
					<div className="avatar-gen-preview">
						{previewAvatar ? (
							<img
								className="avatar-gen-preview-img"
								src={previewAvatar}
								alt="角色头像预览"
								title="点击放大预览"
								onClick={() => openAvatarPreview({ src: previewAvatar, title: `${displayName}的头像` })}
							/>
						) : (
							<CharacterAvatar character={character} className="char-avatar char-avatar--lg" />
						)}
						{isGenerating && (
							<div className="avatar-gen-overlay">
								<Icons.loader2 size={22} className="animate-spin" />
								<span>{statusText || "生成中…"}</span>
								{stepProgress && stepProgress.totalSteps > 0 && (
									<div
										className="avatar-gen-progress"
										role="progressbar"
										aria-label="生成进度"
										aria-valuemin={0}
										aria-valuemax={stepProgress.totalSteps}
										aria-valuenow={stepProgress.step}
									>
										<div
											className="avatar-gen-progress-bar"
											style={{
												width: `${Math.min(100, Math.round((stepProgress.step / stepProgress.totalSteps) * 100))}%`,
											}}
										/>
									</div>
								)}
								<span className="avatar-gen-elapsed">{elapsedSec}s</span>
							</div>
						)}
					</div>
					<p className="avatar-gen-meta">
						{serviceLabel} · {shotOption.label} · {dimensions.width}×{dimensions.height} · {avatarConfig.steps} 步 · CFG {avatarConfig.cfgScale}
						{reference ? " · 图生图" : ""}
					</p>
					{resultDataUrl && !isGenerating && shotType !== "portrait" && (
						<p className="avatar-gen-hint">结果会保留完整画面比例；角色卡片中的圆形头像将居中裁切显示。</p>
					)}
					{resultDataUrl && !isGenerating && (
						<p className="avatar-gen-hint">点击「{applyLabel}」后需在编辑表单中保存角色才会生效。</p>
					)}
				</div>

				<div className="avatar-gen-form">
					{!configured && (
						<div className="avatar-gen-alert">
							请先在 设置 → 角色头像 中完成 {serviceLabel} 服务配置（服务地址{avatarConfig.service === "nightmare" ? "与 API 令牌" : ""}不能为空）。
						</div>
					)}
					<Field
						label="画面类型"
						hint={`构图约束（自动加在正向提示词首尾）：${shotOption.promptLead}；${shotOption.promptAddon}`}
					>
						<Segmented
							value={shotType}
							onChange={(value) => handleShotTypeChange(value as AvatarShotType)}
							options={AVATAR_SHOT_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
						/>
					</Field>
					{reference ? (
						<div className="avatar-gen-reference">
							<img
								src={reference.dataUrl}
								alt={`图生图参考图：${referenceLabel}`}
								title="点击放大预览"
								onClick={() =>
									openAvatarPreview({ src: reference.dataUrl, title: `参考图 · ${referenceLabel}` })
								}
							/>
							<div className="avatar-gen-reference-text">
								<span className="avatar-gen-reference-title">
									图生图模式 · 参考图：{referenceLabel}
								</span>
								<span className="avatar-gen-reference-desc">
									已生成过照片，当前画面类型将参考该照片的人物外观与服饰生成（去噪强度{" "}
									{Math.round(denoise * 100)}%，景别不同会自动提高以重绘构图）。
								</span>
							</div>
						</div>
					) : (
						<p className="avatar-gen-hint">
							首次生成使用文生图；任一画面类型生成完成后，其余画面类型会自动改为以已生成照片作参考的图生图。
						</p>
					)}
					<Field label="正向提示词" hint="拟真写实风格已预填，可自由增删服饰、表情、光线等描述">
						<Textarea
							value={prompt}
							onChange={(e) => setPrompt(e.target.value)}
							rows={4}
							placeholder="描述角色外貌、服饰、场景等"
							disabled={isGenerating}
						/>
					</Field>
					<Field
						label="反向提示词"
						hint={shotOption.negativeAddon ? `画面类型排除项：${shotOption.negativeAddon}` : undefined}
					>
						<Textarea
							value={negativePrompt}
							onChange={(e) => setNegativePrompt(e.target.value)}
							rows={2}
							placeholder="不希望出现的内容"
							disabled={isGenerating}
						/>
					</Field>
					<Field label="种子" hint="-1 表示每次随机，固定值可复现同一张图">
						<Input
							type="number"
							min={-1}
							value={seedInput}
							onChange={(e) => setSeedInput(e.target.value)}
							disabled={isGenerating}
						/>
					</Field>
					{error && (
						<div className="avatar-gen-error" role="alert">
							<Icons.x size={14} />
							<span>{error}</span>
						</div>
					)}
					<p className="avatar-gen-endpoint" title={endpoint}>{endpoint || "未配置服务地址"}</p>
				</div>
			</div>
		</Dialog>
		</>
	);
}
