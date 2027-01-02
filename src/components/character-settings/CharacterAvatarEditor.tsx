// ============================================================
// 角色头像编辑区 — 外部导入（可裁切）/ AI 生成 / 移除（编辑与新建角色共用）
// ============================================================
import { useCallback, useRef, useState, type ChangeEvent } from "react";
import type { AvatarShotType, CharacterInfo } from "../../types";
import { useUIStore } from "../../stores/uiStore";
import { Icons } from "../Icons";
import { AvatarCropModal } from "../AvatarCropModal";
import { AvatarGenerateModal } from "../AvatarGenerateModal";
import { CharacterAvatar } from "../CharacterAvatar";
import { Button, Select } from "../ui";
import { AVATAR_SHOT_OPTIONS } from "../../utils/avatarGenerator";
import {
	AVATAR_IMPORT_MAX_SIDE,
	readAvatarFromFile,
	readAvatarImportSource,
	validateAvatarImportFile,
} from "../../utils/avatarImport";
import { logger } from "../../utils/logger";

type AvatarPatch = Partial<Pick<CharacterInfo, "avatar" | "avatarShots">>;

interface PendingAvatarImport {
	file: File;
	dataUrl: string;
	width: number;
	height: number;
}

interface Props {
	character: Partial<CharacterInfo>;
	onApply: (patch: AvatarPatch) => void;
	/** 编辑既有角色时传入：导入成功后立即同步角色数据并覆盖磁盘图片，无需再点保存 */
	onImported?: (patch: AvatarPatch) => void | Promise<void>;
}

export function CharacterAvatarEditor({ character, onApply, onImported }: Props) {
	const [showAvatarModal, setShowAvatarModal] = useState(false);
	const [importShotType, setImportShotType] = useState<AvatarShotType>("portrait");
	const [isImportingAvatar, setIsImportingAvatar] = useState(false);
	const [pendingImport, setPendingImport] = useState<PendingAvatarImport | null>(null);
	const avatarFileInputRef = useRef<HTMLInputElement>(null);

	/** 选择本地图片后先读取原图与尺寸，弹出裁切弹窗再写入头像 */
	const handleAvatarFileChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		// 允许重复选择同一文件
		event.target.value = "";
		if (!file) return;
		const validationError = validateAvatarImportFile(file);
		if (validationError) {
			useUIStore.getState().showToast(validationError, "warning");
			return;
		}
		setIsImportingAvatar(true);
		try {
			const source = await readAvatarImportSource(file);
			setPendingImport({ file, ...source });
		} catch (error) {
			logger.errorGeneric("[CharacterAvatarEditor]", "读取待导入图片失败:", error);
			useUIStore.getState().showToast("图片读取失败，请更换图片重试", "error");
		} finally {
			setIsImportingAvatar(false);
		}
	}, []);

	/** 写入导入结果到当前头像与对应画面类型，编辑态立即同步并落盘 */
	const finalizeImport = useCallback(async (dataUrl: string, messages: { saved: string; pending: string }) => {
		const patch: AvatarPatch = {
			avatar: dataUrl,
			avatarShots: { ...(character.avatarShots ?? {}), [importShotType]: dataUrl },
		};
		onApply(patch);
		if (onImported) await onImported(patch);
		useUIStore.getState().showToast(onImported ? messages.saved : messages.pending, "success");
		setPendingImport(null);
	}, [character.avatarShots, importShotType, onApply, onImported]);

	const handleCropConfirm = useCallback(async (dataUrl: string) => {
		setIsImportingAvatar(true);
		try {
			await finalizeImport(dataUrl, {
				saved: "头像已裁切并保存",
				pending: "头像已裁切，点击保存后生效",
			});
		} catch (error) {
			logger.errorGeneric("[CharacterAvatarEditor]", "保存裁切头像失败:", error);
			useUIStore.getState().showToast("头像导入失败，请更换图片重试", "error");
		} finally {
			setIsImportingAvatar(false);
		}
	}, [finalizeImport]);

	const handleUseOriginal = useCallback(async () => {
		if (!pendingImport) return;
		setIsImportingAvatar(true);
		try {
			const dataUrl = await readAvatarFromFile(pendingImport.file, AVATAR_IMPORT_MAX_SIDE);
			await finalizeImport(dataUrl, {
				saved: "头像已替换并保存",
				pending: "头像已导入，点击保存后生效",
			});
		} catch (error) {
			logger.errorGeneric("[CharacterAvatarEditor]", "导入头像失败:", error);
			useUIStore.getState().showToast("头像导入失败，请更换图片重试", "error");
		} finally {
			setIsImportingAvatar(false);
		}
	}, [finalizeImport, pendingImport]);

	const handleCancelCrop = useCallback(() => {
		if (!isImportingAvatar) setPendingImport(null);
	}, [isImportingAvatar]);

	return (
		<>
			<div className="char-avatar-edit">
				<CharacterAvatar
					character={character}
					className="char-avatar char-avatar--preview"
				/>
				<div className="char-avatar-edit-actions">
					<input
						ref={avatarFileInputRef}
						type="file"
						accept="image/jpeg,image/png,image/webp,image/gif,image/bmp"
						className="sr-only"
						onChange={(e) => void handleAvatarFileChange(e)}
						aria-label="选择本地头像图片"
					/>
					<div className="char-avatar-edit-buttons">
						<Button
							variant="secondary"
							size="sm"
							onClick={() => avatarFileInputRef.current?.click()}
							disabled={isImportingAvatar}
						>
							{isImportingAvatar
								? <Icons.loader2 size={14} className="animate-spin" />
								: <Icons.upload size={14} />}
							<span>{isImportingAvatar ? "导入中…" : "导入图片"}</span>
						</Button>
						<div className="char-avatar-import-group">
							<span className="char-avatar-import-label">导入为</span>
							<Select
								className="char-avatar-import-type"
								value={importShotType}
								onChange={(value) => setImportShotType(value as AvatarShotType)}
								options={AVATAR_SHOT_OPTIONS.map((option) => ({
									value: option.value,
									label: option.label,
								}))}
							/>
						</div>
						<Button
							variant="secondary"
							size="sm"
							onClick={() => setShowAvatarModal(true)}
							disabled={!character.name?.trim()}
						>
							<Icons.sparkle size={14} />
							<span>AI 生成头像</span>
						</Button>
						{character.avatar && (
							<Button
								variant="ghost"
								size="sm"
								onClick={() => {
									const patch: AvatarPatch = { avatar: undefined, avatarShots: undefined };
									onApply(patch);
									void onImported?.(patch);
								}}
							>
								<Icons.trash2 size={14} />
								<span>移除头像</span>
							</Button>
						)}
					</div>
					<p className="char-hint">
						支持导入本地 JPG / PNG / WebP / GIF / BMP 图片，选择后可拖动、缩放裁切画面或整图导入；保留原始/超分分辨率（长边上限 2048），并作为后续图生图参考。也可使用 设置 → 角色头像 中配置的 ComfyUI / LocalDream / Nightmare 服务生成；点击头像可放大预览
					</p>
				</div>
			</div>
			<AvatarCropModal
				open={!!pendingImport}
				imageUrl={pendingImport?.dataUrl ?? null}
				imageWidth={pendingImport?.width ?? 0}
				imageHeight={pendingImport?.height ?? 0}
				shotType={importShotType}
				busy={isImportingAvatar}
				onCancel={handleCancelCrop}
				onConfirm={handleCropConfirm}
				onUseOriginal={handleUseOriginal}
			/>
			<AvatarGenerateModal
				open={showAvatarModal}
				onClose={() => setShowAvatarModal(false)}
				character={character}
				currentAvatar={character.avatar}
				onApply={(dataUrl, generatedShotType) => {
					const patch: AvatarPatch = {
						avatar: dataUrl,
						avatarShots: { ...(character.avatarShots ?? {}), [generatedShotType]: dataUrl },
					};
					onApply(patch);
					void onImported?.(patch);
				}}
			/>
		</>
	);
}
