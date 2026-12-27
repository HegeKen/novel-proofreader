// ============================================================
// 角色头像生成设置 — 远程 ComfyUI / LocalDream 服务与绘制参数
// ============================================================
import { useCallback, useState } from "react";
import { useAvatarConfigStore } from "../../stores/avatarConfigStore";
import type { AvatarServiceType, AvatarShotType } from "../../types";
import {
	AVATAR_SHOT_OPTIONS,
	getAvatarShotOption,
	isAvatarServiceConfigured,
	normalizeAvatarEndpoint,
	resolveAvatarDimensions,
	resolveEndpointForServiceChange,
	testAvatarService,
} from "../../utils/avatarGenerator";
import { logger } from "../../utils/logger";
import { Button, Field, Input, Segmented, Select, Textarea } from "../ui";
import { Icons } from "../Icons";

const SERVICE_OPTIONS = [
	{ value: "comfyui", label: "ComfyUI" },
	{ value: "localdream", label: "LocalDream" },
];

const SHOT_OPTIONS = AVATAR_SHOT_OPTIONS.map((item) => ({ value: item.value, label: item.label }));

const LOCAL_DREAM_SCHEDULERS = [
	{ value: "dpm", label: "DPM++ 2M" },
	{ value: "dpm_karras", label: "DPM++ 2M + Karras" },
	{ value: "dpm_sde", label: "DPM++ 2M SDE" },
	{ value: "dpm_sde_karras", label: "DPM++ 2M SDE + Karras" },
	{ value: "euler_a", label: "Euler A" },
	{ value: "euler_a_karras", label: "Euler A + Karras" },
	{ value: "euler", label: "Euler" },
	{ value: "euler_karras", label: "Euler + Karras" },
	{ value: "lcm", label: "LCM" },
];

export function AvatarSettingsSection() {
	const avatarConfig = useAvatarConfigStore((s) => s.avatarConfig);
	const updateAvatarConfig = useAvatarConfigStore((s) => s.updateAvatarConfig);
	const [testing, setTesting] = useState(false);
	const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

	const handleTest = useCallback(async () => {
		setTesting(true);
		setTestResult(null);
		try {
			const message = await testAvatarService(avatarConfig);
			setTestResult({ ok: true, message });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			logger.errorGeneric("[Avatar]", "测试头像服务连接失败:", error);
			setTestResult({ ok: false, message });
		} finally {
			setTesting(false);
		}
	}, [avatarConfig]);

	const updateNumber = useCallback(
		(key: "steps" | "cfgScale" | "seed", raw: string, fallback: number, min?: number) => {
			const parsed = raw === "" ? NaN : Number(raw);
			if (!Number.isFinite(parsed)) {
				updateAvatarConfig({ [key]: fallback });
				return;
			}
			updateAvatarConfig({ [key]: min !== undefined ? Math.max(min, parsed) : parsed });
		},
		[updateAvatarConfig],
	);

	const updateBaseSize = useCallback(
		(raw: string) => {
			const parsed = raw === "" ? NaN : Number(raw);
			if (!Number.isFinite(parsed)) {
				updateAvatarConfig({ width: 512, height: 512 });
				return;
			}
			const size = Math.max(64, parsed);
			updateAvatarConfig({ width: size, height: size });
		},
		[updateAvatarConfig],
	);

	// 切换服务类型时，如果地址为空或仍是默认地址，则自动换成对应服务的默认地址；保留用户自定义地址
	const handleServiceChange = useCallback(
		(value: AvatarServiceType) => {
			const nextEndpoint = resolveEndpointForServiceChange(avatarConfig.endpoint, value);
			updateAvatarConfig({
				service: value,
				...(nextEndpoint ? { endpoint: nextEndpoint } : {}),
			});
		},
		[avatarConfig.endpoint, updateAvatarConfig],
	);

	const isComfy = avatarConfig.service === "comfyui";
	const shotOption = getAvatarShotOption(avatarConfig.shotType ?? "portrait");
	const previewDims = resolveAvatarDimensions(avatarConfig, avatarConfig.shotType ?? "portrait");
	const baseSize = Math.min(avatarConfig.width, avatarConfig.height);

	return (
		<>
			<div className="cfg-group">
				<div className="cfg-group-head">
					<div className="cfg-group-heading">
						<div className="cfg-group-title"><Icons.sparkle size={14} />头像生成服务</div>
						<p className="cfg-group-desc">
							在角色编辑表单中点击「AI 生成头像」，或在小说信息中点击「AI 生成封面」，调用远程图片生成服务绘制拟真角色图与小说封面；头像支持头像、半身照、全身照与三视图，结果保持原比例保存。本页所有修改会立即自动保存，重启应用后仍会保留。
						</p>
					</div>
				</div>
				<div className="cfg-group-body">
					<Field label="服务类型">
						<Segmented
							value={avatarConfig.service}
							onChange={(value) => handleServiceChange(value as AvatarServiceType)}
							options={SERVICE_OPTIONS}
						/>
					</Field>
					<Field
						label="服务地址"
						hint={
							isComfy
								? "如 http://192.168.1.100:8188。ComfyUI 需以 --listen 启动并开放局域网访问；本机可填 http://127.0.0.1:8188"
								: "如 http://127.0.0.1:8081。LocalDream 仅监听本机 127.0.0.1:8081，同设备直接填写即可；跨设备需先执行 adb forward tcp:8081 tcp:8081"
						}
						htmlFor="cfg-avatar-endpoint"
					>
						<Input
							id="cfg-avatar-endpoint"
							value={avatarConfig.endpoint}
							onChange={(e) => updateAvatarConfig({ endpoint: e.target.value })}
							onBlur={(e) => updateAvatarConfig({ endpoint: normalizeAvatarEndpoint(e.target.value) })}
							placeholder={isComfy ? "http://192.168.1.100:8188" : "http://127.0.0.1:8081"}
						/>
					</Field>
					<div className="cfg-avatar-test-row">
						<Button
							variant="secondary"
							size="sm"
							onClick={handleTest}
							disabled={testing || !isAvatarServiceConfigured(avatarConfig)}
						>
							{testing ? <Icons.loader2 size={14} className="animate-spin" /> : <Icons.bolt size={14} />}
							<span>{testing ? "测试中…" : "测试连接"}</span>
						</Button>
						{testResult && (
							<span className={`cfg-avatar-test-result ${testResult.ok ? "is-ok" : "is-error"}`}>
								{testResult.message}
							</span>
						)}
					</div>
				</div>
			</div>

			<div className="cfg-group">
				<div className="cfg-group-head">
					<div className="cfg-group-heading">
						<div className="cfg-group-title"><Icons.edit size={14} />提示词与画面参数</div>
						<p className="cfg-group-desc">
							默认拟真写实风格，风格前缀会与角色性别、身份、外貌等档案拼接为正向提示词；建议使用写实类 Checkpoint，并保留反向提示词中的 anime、cartoon 等排除项。
						</p>
					</div>
				</div>
				<div className="cfg-group-body">
					<Field
						label="默认画面类型"
						hint={`构图约束（置于正向提示词首尾）：${shotOption.promptLead}；可在生成弹窗中切换`}
					>
						<Segmented
							value={avatarConfig.shotType ?? "portrait"}
							onChange={(value) => updateAvatarConfig({ shotType: value as AvatarShotType })}
							options={SHOT_OPTIONS}
						/>
					</Field>
					<Field label="写实风格提示词前缀" htmlFor="cfg-avatar-style">
						<Textarea
							id="cfg-avatar-style"
							value={avatarConfig.stylePrompt}
							onChange={(e) => updateAvatarConfig({ stylePrompt: e.target.value })}
							rows={2}
							placeholder="如：photorealistic portrait photo, real person, natural skin texture"
						/>
					</Field>
					<Field label="反向提示词" htmlFor="cfg-avatar-negative">
						<Textarea
							id="cfg-avatar-negative"
							value={avatarConfig.negativePrompt}
							onChange={(e) => updateAvatarConfig({ negativePrompt: e.target.value })}
							rows={2}
							placeholder="如：anime, cartoon, illustration, lowres, bad anatomy, text, watermark"
						/>
					</Field>
					<Field
						label="小说封面风格提示词"
						hint="用于生成小说封面：自动拼接小说简介与标签，并约定在封面上方排布小说名、下方排布作者名，固定 2:3 竖版（输出不超过 360×520）"
						htmlFor="cfg-avatar-cover-style"
					>
						<Textarea
							id="cfg-avatar-cover-style"
							value={avatarConfig.coverStylePrompt ?? ""}
							onChange={(e) => updateAvatarConfig({ coverStylePrompt: e.target.value })}
							rows={2}
							placeholder="如：cinematic novel cover art, photorealistic, dramatic lighting"
						/>
					</Field>
					<div className="cfg-avatar-param-grid">
						<Field
							label="基准尺寸（短边）"
							hint={`当前画面约 ${previewDims.width}×${previewDims.height}`}
							htmlFor="cfg-avatar-width"
						>
							<Input
								id="cfg-avatar-width"
								type="number"
								min={64}
								max={2048}
								step={8}
								value={baseSize}
								onChange={(e) => updateBaseSize(e.target.value)}
							/>
						</Field>
						<Field label="步数" htmlFor="cfg-avatar-steps">
							<Input
								id="cfg-avatar-steps"
								type="number"
								min={1}
								max={150}
								value={avatarConfig.steps}
								onChange={(e) => updateNumber("steps", e.target.value, 8, 1)}
							/>
						</Field>
						<Field label="CFG" htmlFor="cfg-avatar-cfg">
							<Input
								id="cfg-avatar-cfg"
								type="number"
								min={0}
								max={30}
								step={0.5}
								value={avatarConfig.cfgScale}
								onChange={(e) => updateNumber("cfgScale", e.target.value, 1, 0)}
							/>
						</Field>
						<Field label="固定种子" hint="-1 表示每次随机" htmlFor="cfg-avatar-seed">
							<Input
								id="cfg-avatar-seed"
								type="number"
								min={-1}
								value={avatarConfig.seed}
								onChange={(e) => updateNumber("seed", e.target.value, -1, -1)}
							/>
						</Field>
					</div>
				</div>
			</div>

			{isComfy ? (
				<div className="cfg-group">
					<div className="cfg-group-head">
						<div className="cfg-group-heading">
							<div className="cfg-group-title"><Icons.server size={14} />ComfyUI 工作流</div>
							<p className="cfg-group-desc">
								不填工作流时使用内置 txt2img 工作流（已生成过一种画面类型后其余类型自动改用内置 img2img 工作流）；自定义模板需为 API 格式 JSON，支持占位符
							{" "}<code>{"{{prompt}}"}</code>、<code>{"{{negative_prompt}}"}</code>、<code>{"{{seed}}"}</code>、
							<code>{"{{width}}"}</code>、<code>{"{{height}}"}</code>、<code>{"{{steps}}"}</code>、
							<code>{"{{cfg}}"}</code>、<code>{"{{checkpoint}}"}</code>，图生图时还需使用
							{" "}<code>{"{{image}}"}</code>（上传后的参考图名）与 <code>{"{{denoise}}"}</code>（否则图生图回退为内置工作流）。
							</p>
						</div>
					</div>
					<div className="cfg-group-body">
						<Field label="Checkpoint 模型" hint="留空时自动选用 ComfyUI 中第一个可用的 Checkpoint；使用自定义工作流模板时忽略" htmlFor="cfg-avatar-checkpoint">
							<Input
								id="cfg-avatar-checkpoint"
								value={avatarConfig.comfyCheckpoint}
								onChange={(e) => updateAvatarConfig({ comfyCheckpoint: e.target.value })}
								placeholder="如：realisticVision_v51.safetensors"
							/>
						</Field>
						<Field label="自定义工作流模板（可选）" htmlFor="cfg-avatar-workflow">
							<Textarea
								id="cfg-avatar-workflow"
								value={avatarConfig.comfyWorkflowJson}
								onChange={(e) => updateAvatarConfig({ comfyWorkflowJson: e.target.value })}
								rows={5}
								placeholder='粘贴 ComfyUI「导出 (API)」得到的 JSON 工作流，例如 {"3":{"class_type":"KSampler","inputs":{"seed":"{{seed}}",...}}}'
							/>
						</Field>
					</div>
				</div>
			) : (
				<div className="cfg-group">
					<div className="cfg-group-head">
						<div className="cfg-group-heading">
							<div className="cfg-group-title"><Icons.server size={14} />LocalDream 参数</div>
							<p className="cfg-group-desc">
								LocalDream 在模型加载完成后于 127.0.0.1:8081 提供 HTTP 服务；宽高比会按当前画面类型自动换算（头像 1:1、半身 3:4、全身 2:3、三视图 16:9），NPU 模式下长边固定为 1024。已生成过一种画面类型后，其余画面类型自动向 LocalDream 传入参考图与去噪强度走图生图。
							</p>
						</div>
					</div>
					<div className="cfg-group-body">
						<Field label="采样调度器">
							<Select
								value={avatarConfig.localDreamScheduler}
								onChange={(value) => updateAvatarConfig({ localDreamScheduler: value })}
								options={LOCAL_DREAM_SCHEDULERS}
							/>
						</Field>
					</div>
				</div>
			)}
		</>
	);
}
