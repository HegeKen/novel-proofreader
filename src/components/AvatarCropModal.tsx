// ============================================================
// 头像导入裁切弹窗 — 按画面类型比例拖动 / 缩放裁切高清图片
// 确认后输出裁切区域的高清 JPEG，也支持整图不裁切直接导入
// ============================================================
import { useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import type { AvatarShotType } from "../types";
import { useUIStore } from "../stores/uiStore";
import { Button, Dialog, Slider } from "./ui";
import { Icons } from "./Icons";
import { getAvatarShotAspectRatio, getAvatarShotOption } from "../utils/avatarGenerator";
import {
	AVATAR_CROP_MAX_ZOOM,
	AVATAR_CROP_MIN_ZOOM,
	AVATAR_IMPORT_MAX_SIDE,
	cropAvatarImageToDataUrl,
	getAvatarCropBaseSize,
	resolveAvatarCropRect,
} from "../utils/avatarImport";
import { logger } from "../utils/logger";

interface Props {
	open: boolean;
	/** 待裁切图片的 data URL */
	imageUrl: string | null;
	imageWidth: number;
	imageHeight: number;
	/** 目标画面类型，决定裁切宽高比 */
	shotType: AvatarShotType;
	busy?: boolean;
	onCancel: () => void;
	onConfirm: (croppedDataUrl: string) => void | Promise<void>;
	onUseOriginal: () => void | Promise<void>;
}

/** 关闭时卸载内部状态，下次打开重新居中并重置缩放 */
export function AvatarCropModal({ open, imageUrl, ...rest }: Props) {
	if (!open || !imageUrl) return null;
	return <AvatarCropModalContent imageUrl={imageUrl} {...rest} />;
}

function AvatarCropModalContent({
	imageUrl,
	imageWidth,
	imageHeight,
	shotType,
	busy = false,
	onCancel,
	onConfirm,
	onUseOriginal,
}: Omit<Props, "open" | "imageUrl"> & { imageUrl: string }) {
	const safeWidth = Math.max(1, imageWidth);
	const safeHeight = Math.max(1, imageHeight);
	const shotOption = getAvatarShotOption(shotType);
	const aspectRatio = getAvatarShotAspectRatio(shotType);
	const baseSize = useMemo(
		() => getAvatarCropBaseSize(safeWidth, safeHeight, aspectRatio),
		[safeWidth, safeHeight, aspectRatio],
	);
	const [zoom, setZoom] = useState(AVATAR_CROP_MIN_ZOOM);
	const [center, setCenter] = useState({ x: safeWidth / 2, y: safeHeight / 2 });
	const [imageLoaded, setImageLoaded] = useState(false);
	const [loadError, setLoadError] = useState(false);
	const [dragging, setDragging] = useState(false);
	const stageRef = useRef<HTMLDivElement>(null);
	const imageRef = useRef<HTMLImageElement>(null);
	const dragRef = useRef<{
		pointerId: number;
		startX: number;
		startY: number;
		startCenterX: number;
		startCenterY: number;
	} | null>(null);

	const cropRect = useMemo(
		() => resolveAvatarCropRect(safeWidth, safeHeight, aspectRatio, zoom, center.x, center.y),
		[aspectRatio, center.x, center.y, safeHeight, safeWidth, zoom],
	);
	const outputScale = Math.min(1, AVATAR_IMPORT_MAX_SIDE / Math.max(cropRect.width, cropRect.height));
	const outputWidth = Math.max(1, Math.round(cropRect.width * outputScale));
	const outputHeight = Math.max(1, Math.round(cropRect.height * outputScale));

	const clampCenter = (centerX: number, centerY: number, nextZoom: number) => {
		const cropWidth = baseSize.width / nextZoom;
		const cropHeight = baseSize.height / nextZoom;
		return {
			x: Math.min(safeWidth - cropWidth / 2, Math.max(cropWidth / 2, centerX)),
			y: Math.min(safeHeight - cropHeight / 2, Math.max(cropHeight / 2, centerY)),
		};
	};

	const handleZoomChange = (values: number[]) => {
		const nextZoom = values[0];
		if (typeof nextZoom !== "number" || !Number.isFinite(nextZoom)) return;
		const clampedZoom = Math.min(AVATAR_CROP_MAX_ZOOM, Math.max(AVATAR_CROP_MIN_ZOOM, nextZoom));
		setZoom(clampedZoom);
		setCenter((prev) => clampCenter(prev.x, prev.y, clampedZoom));
	};

	const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (busy || !imageLoaded || loadError) return;
		event.currentTarget.setPointerCapture?.(event.pointerId);
		dragRef.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			startCenterX: center.x,
			startCenterY: center.y,
		};
		setDragging(true);
	};

	const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		const stageRect = stageRef.current?.getBoundingClientRect();
		if (!stageRect || stageRect.width <= 0) return;
		// 舞台宽度对应裁切框宽度，据此换算拖动距离到源图像素
		const imagePxPerCssPx = cropRect.width / stageRect.width;
		const next = clampCenter(
			drag.startCenterX - (event.clientX - drag.startX) * imagePxPerCssPx,
			drag.startCenterY - (event.clientY - drag.startY) * imagePxPerCssPx,
			zoom,
		);
		setCenter(next);
	};

	const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (dragRef.current?.pointerId !== event.pointerId) return;
		dragRef.current = null;
		setDragging(false);
		try {
			event.currentTarget.releasePointerCapture?.(event.pointerId);
		} catch {
			// 指针已释放时忽略
		}
	};

	const handleCancel = () => {
		if (!busy) onCancel();
	};

	const handleConfirm = async () => {
		if (busy || !imageLoaded || loadError) return;
		const image = imageRef.current;
		if (!image) {
			useUIStore.getState().showToast("图片尚未加载完成，请稍后重试", "warning");
			return;
		}
		try {
			const dataUrl = cropAvatarImageToDataUrl(image, cropRect, { maxSide: AVATAR_IMPORT_MAX_SIDE });
			await onConfirm(dataUrl);
		} catch (error) {
			logger.errorGeneric("[AvatarCropModal]", "裁切头像失败:", error);
			useUIStore.getState().showToast("头像裁切失败，请重试", "error");
		}
	};

	const stageStyle: CSSProperties = {
		aspectRatio: `${aspectRatio}`,
		width: `min(100%, calc(46dvh * ${aspectRatio}))`,
	};
	const imageStyle: CSSProperties = {
		width: `${(safeWidth / cropRect.width) * 100}%`,
		height: `${(safeHeight / cropRect.height) * 100}%`,
		left: `${(-cropRect.x / cropRect.width) * 100}%`,
		top: `${(-cropRect.y / cropRect.height) * 100}%`,
	};

	return (
		<Dialog
			open
			onClose={handleCancel}
			title={`裁切头像 · ${shotOption.label}（${shotOption.aspectRatio}）`}
			icon={<Icons.crop size={16} />}
			size="md"
			footer={
				<>
					<Button variant="ghost" onClick={handleCancel} disabled={busy}>
						<Icons.x size={14} />
						<span>取消</span>
					</Button>
					<Button variant="secondary" onClick={() => void onUseOriginal()} disabled={busy}>
						<span>整图不裁切</span>
					</Button>
					<Button
						variant="primary"
						onClick={() => void handleConfirm()}
						disabled={busy || !imageLoaded || loadError}
					>
						{busy ? <Icons.loader2 size={14} className="animate-spin" /> : <Icons.crop size={14} />}
						<span>{busy ? "处理中…" : "确认裁切"}</span>
					</Button>
				</>
			}
		>
			<div className="avatar-crop-body">
				<div className="avatar-crop-stage-wrap">
					{loadError ? (
						<p className="avatar-crop-error">图片加载失败，请重新选择图片</p>
					) : (
						<div
							ref={stageRef}
							className={`avatar-crop-stage ${dragging ? "avatar-crop-stage--dragging" : ""}`}
							style={stageStyle}
							onPointerDown={handlePointerDown}
							onPointerMove={handlePointerMove}
							onPointerUp={handlePointerEnd}
							onPointerCancel={handlePointerEnd}
						>
							<img
								ref={imageRef}
								src={imageUrl}
								alt="待导入图片预览"
								draggable={false}
								style={imageStyle}
								onLoad={() => setImageLoaded(true)}
								onError={() => setLoadError(true)}
							/>
							<div className="avatar-crop-grid" aria-hidden="true">
								<span />
								<span />
								<span />
								<span />
							</div>
						</div>
					)}
				</div>
				<div className="avatar-crop-controls">
					<div className="avatar-crop-zoom">
						<Icons.zoomIn size={14} />
						<Slider
							min={AVATAR_CROP_MIN_ZOOM}
							max={AVATAR_CROP_MAX_ZOOM}
							step={0.01}
							value={[zoom]}
							onValueChange={handleZoomChange}
							disabled={busy || !imageLoaded || loadError}
							aria-label="缩放比例"
						/>
						<span className="avatar-crop-zoom-value">{Math.round(zoom * 100)}%</span>
					</div>
					<p className="avatar-crop-info">
						{shotOption.label} · 裁切比例 {shotOption.aspectRatio} · 输出 {outputWidth}×{outputHeight} 像素
						（长边上限 {AVATAR_IMPORT_MAX_SIDE}）
					</p>
					<p className="avatar-gen-hint">
						拖动图片调整位置，滑动缩放选择主体；确认后仅裁切区域会写入头像并保留高清分辨率。也可以选择「整图不裁切」直接导入原图。
					</p>
				</div>
			</div>
		</Dialog>
	);
}
