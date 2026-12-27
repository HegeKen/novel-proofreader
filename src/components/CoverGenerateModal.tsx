// ============================================================
// 小说封面生成弹窗 — 按世界观概述/标签与提及角色头像生成 2:3 竖版封面并应用
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAvatarConfigStore } from "../stores/avatarConfigStore";
import type { CharacterInfo } from "../types";
import {
	buildCoverPrompt,
	buildCoverReferenceCandidates,
	COVER_MAX_HEIGHT,
	COVER_MAX_WIDTH,
	findCharactersMentionedInOverview,
	generateImage,
	isAvatarServiceConfigured,
	LOCAL_DREAM_REFERENCE_MAX_SIDE,
	normalizeAvatarEndpoint,
	resolveCoverDimensions,
} from "../utils/avatarGenerator";
import type { CoverPromptSource, CoverReferenceCandidate } from "../utils/avatarGenerator";
import { logger } from "../utils/logger";
import { Button, Dialog, Field, Input, Textarea } from "./ui";
import { Icons } from "./Icons";

/** 封面使用角色头像作参考时的去噪强度：仅保留人物基本外观，大幅重绘场景与构图，避免直接复刻参考图 */
const COVER_REF_DENOISE = 0.9;

interface Props {
	open: boolean;
	onClose: () => void;
	novel: CoverPromptSource;
	/** 当前小说角色列表，用于识别世界观概述中提及的角色并取其头像作参考 */
	characters?: CharacterInfo[];
	currentCover?: string;
	onApply: (dataUrl: string) => void;
}

/** 关闭时整体卸载内部状态，保证下次打开重新按小说信息初始化提示词 */
export function CoverGenerateModal({ open, ...rest }: Props) {
	if (!open) return null;
	return <CoverGenerateModalContent {...rest} />;
}

function CoverGenerateModalContent({ onClose, novel, characters = [], currentCover, onApply }: Omit<Props, "open">) {
	const avatarConfig = useAvatarConfigStore((s) => s.avatarConfig);
	// 概述中提及的角色用于拼接提示词；参考图候选包含全部已生成头像的角色
	const mentionedCharacters = useMemo(
		() => findCharactersMentionedInOverview(novel.worldOverview ?? "", characters),
		[novel.worldOverview, characters],
	);
	const referenceCandidates = useMemo(
		() => buildCoverReferenceCandidates(novel.worldOverview ?? "", characters),
		[novel.worldOverview, characters],
	);
	const autoCandidates = useMemo(
		() => referenceCandidates.filter((item) => item.mentioned),
		[referenceCandidates],
	);
	const manualCandidates = useMemo(
		() => referenceCandidates.filter((item) => !item.mentioned),
		[referenceCandidates],
	);
	const [initialPrompts] = useState(() =>
		buildCoverPrompt(novel, avatarConfig.coverStylePrompt, avatarConfig.negativePrompt, mentionedCharacters),
	);
	const [prompt, setPrompt] = useState(initialPrompts.prompt);
	const [negativePrompt, setNegativePrompt] = useState(initialPrompts.negativePrompt);
	const [seedInput, setSeedInput] = useState(() => (avatarConfig.seed >= 0 ? String(avatarConfig.seed) : "-1"));
	// 默认选中自动匹配的第一个角色；匹配不准时可手动改选其他角色或不使用参考图
	const [selectedReferenceId, setSelectedReferenceId] = useState<string | null>(
		() => referenceCandidates.find((item) => item.mentioned)?.character.id ?? null,
	);
	const [isGenerating, setIsGenerating] = useState(false);
	const [statusText, setStatusText] = useState("");
	const [stepProgress, setStepProgress] = useState<{ step: number; totalSteps: number } | null>(null);
	const [elapsedSec, setElapsedSec] = useState(0);
	const [resultDataUrl, setResultDataUrl] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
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
	const serviceLabel = avatarConfig.service === "comfyui" ? "ComfyUI" : "LocalDream";
	const dimensions = resolveCoverDimensions(avatarConfig);
	const selectedReference = referenceCandidates.find((item) => item.character.id === selectedReferenceId) ?? null;
	const referenceHint = useMemo(() => {
		if (referenceCandidates.length === 0) return "暂无已生成头像的角色，将以文生图方式生成封面";
		if (!novel.worldOverview?.trim()) {
			return "尚未填写世界观概述，可在下方手动选择任意已生成头像的角色作为图生图参考；不选则按标签文生图";
		}
		if (autoCandidates.length > 0) {
			return "默认自动匹配世界观概述中提及的角色；若匹配不准，可在下方「手动选择」中改选任意角色头像，不选则文生图";
		}
		return "世界观概述中未匹配到已生成头像的角色，可在下方「手动选择」中指定参考角色；不选则按概述文生图";
	}, [autoCandidates.length, novel.worldOverview, referenceCandidates.length]);

	const renderReferenceChip = useCallback(
		({ character, image }: CoverReferenceCandidate) => (
			<button
				key={character.id}
				type="button"
				className={`cover-ref-chip ${selectedReferenceId === character.id ? "cover-ref-chip--active" : ""}`}
				onClick={() => setSelectedReferenceId(character.id)}
				disabled={isGenerating}
				title={`以 ${character.name} 的已生成头像作为封面参考`}
				aria-pressed={selectedReferenceId === character.id}
			>
				<img src={image} alt={`${character.name} 参考头像`} />
				<span>{character.name}</span>
			</button>
		),
		[isGenerating, selectedReferenceId],
	);

	const handleGenerate = useCallback(async () => {
		if (!configured || isGenerating || !prompt.trim()) return;
		const runId = ++runIdRef.current;
		const parsedSeed = Number.parseInt(seedInput, 10);
		const coverDims = resolveCoverDimensions(avatarConfig);
		setIsGenerating(true);
		setElapsedSec(0);
		setStepProgress(null);
		setStatusText("准备生成…");
		setError(null);
		setResultDataUrl(null);
		try {
			const result = await generateImage(
				avatarConfig,
				{
					prompt: prompt.trim(),
					negativePrompt: negativePrompt.trim(),
					seed: Number.isFinite(parsedSeed) ? parsedSeed : -1,
					width: coverDims.width,
					height: coverDims.height,
					steps: avatarConfig.steps,
					cfgScale: avatarConfig.cfgScale,
					aspectRatio: "2:3",
					outputMaxWidth: COVER_MAX_WIDTH,
					outputMaxHeight: COVER_MAX_HEIGHT,
					jpegQuality: 0.85,
					referenceImageDataUrl: selectedReference?.image,
					denoiseStrength: selectedReference ? COVER_REF_DENOISE : undefined,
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
			setStatusText("生成完成");
		} catch (genError) {
			if (runId !== runIdRef.current) return;
			const message = genError instanceof Error ? genError.message : String(genError);
			logger.errorGeneric("[Cover]", "生成小说封面失败:", genError);
			setError(message);
		} finally {
			if (runId === runIdRef.current) {
				setIsGenerating(false);
				setStepProgress(null);
			}
		}
	}, [avatarConfig, configured, isGenerating, negativePrompt, prompt, seedInput, selectedReference]);

	const handleClose = useCallback(() => {
		runIdRef.current += 1;
		setIsGenerating(false);
		onClose();
	}, [onClose]);

	const handleApply = useCallback(() => {
		if (!resultDataUrl) return;
		onApply(resultDataUrl);
		runIdRef.current += 1;
		setIsGenerating(false);
		onClose();
	}, [onApply, onClose, resultDataUrl]);

	const previewCover = resultDataUrl ?? currentCover;
	const novelTitle = novel.name?.trim() || "未命名小说";

	return (
		<Dialog
			open
			onClose={handleClose}
			title={`为《${novelTitle}》生成封面`}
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
								<span>使用这张封面</span>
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
				<div className="avatar-gen-preview-wrap cover-gen-wrap">
					<div className="avatar-gen-preview cover-gen-preview">
						{previewCover ? (
							<img src={previewCover} alt="小说封面预览" />
						) : (
							<Icons.sparkle size={30} />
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
						{serviceLabel} · 封面 2:3 · {dimensions.width}×{dimensions.height} · {avatarConfig.steps} 步 · CFG {avatarConfig.cfgScale}
					</p>
					{resultDataUrl && !isGenerating && (
						<p className="avatar-gen-hint">点击「使用这张封面」后立即保存，并在小说列表中展示。</p>
					)}
				</div>

				<div className="avatar-gen-form">
					{!configured && (
						<div className="avatar-gen-alert">
							请先在 设置 → 角色头像 中配置 {serviceLabel} 服务地址（当前为空）。
						</div>
					)}
					<Field label="参考角色头像（可手动选择）" hint={referenceHint}>
						{referenceCandidates.length > 0 ? (
							<div className="cover-ref-sections">
								<div className="cover-ref-group">
									<span className="cover-ref-group-label">参考方式</span>
									<div className="cover-ref-list">
										<button
											type="button"
											className={`cover-ref-chip ${selectedReferenceId === null ? "cover-ref-chip--active" : ""}`}
											onClick={() => setSelectedReferenceId(null)}
											disabled={isGenerating}
											aria-pressed={selectedReferenceId === null}
										>
											不使用参考图
										</button>
									</div>
								</div>
								{autoCandidates.length > 0 && (
									<div className="cover-ref-group">
										<span className="cover-ref-group-label">自动匹配 · 世界观概述中提及</span>
										<div className="cover-ref-list">{autoCandidates.map(renderReferenceChip)}</div>
									</div>
								)}
								{manualCandidates.length > 0 && (
									<div className="cover-ref-group">
										<span className="cover-ref-group-label">手动选择 · 其他已生成头像的角色</span>
										<div className="cover-ref-list cover-ref-list--scroll">
											{manualCandidates.map(renderReferenceChip)}
										</div>
									</div>
								)}
							</div>
						) : (
							<p className="avatar-gen-hint">
								{characters.length > 0
									? "当前角色都尚未生成头像，暂无可用的参考图，将以文生图方式生成封面。"
									: "尚未创建角色，暂无可用的参考图，将以文生图方式生成封面。"}
							</p>
						)}
					</Field>
					{selectedReference && (
						<div className="avatar-gen-reference">
							<img src={selectedReference.image} alt={`图生图参考图：${selectedReference.character.name}`} />
							<div className="avatar-gen-reference-text">
								<span className="avatar-gen-reference-title">
									图生图模式 · 参考角色：{selectedReference.character.name}
									{!selectedReference.mentioned && (
										<span className="cover-ref-manual-tag">手动选择</span>
									)}
								</span>
								<span className="avatar-gen-reference-desc">
									已传入该角色头像作参考，封面将参考其人物外观与服饰生成（去噪强度{" "}
									{Math.round(COVER_REF_DENOISE * 100)}%）。
									{avatarConfig.service === "localdream" &&
										` LocalDream 下参考图会自动压缩至长边不超过 ${LOCAL_DREAM_REFERENCE_MAX_SIDE} 像素`}
								</span>
							</div>
						</div>
					)}
					<Field
						label="正向提示词"
						hint="已拼接封面风格、世界观概述/标签，并约定在封面上方排布小说名、下方排布作者名"
					>
						<Textarea
							value={prompt}
							onChange={(e) => setPrompt(e.target.value)}
							rows={5}
							placeholder="描述封面的场景、主体与氛围"
							disabled={isGenerating}
						/>
					</Field>
					<Field label="反向提示词" hint="已排除水印/Logo/乱码字符与错字，保留对封面文字排版的约束">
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
	);
}
