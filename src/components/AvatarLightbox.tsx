// ============================================================
// 头像大图预览弹窗 — 点击头像照片后放大查看完整画面
// ============================================================

import { Dialog } from "./ui";
import { useAvatarPreviewStore } from "../utils/avatarPreview";

/** 全局头像大图预览：由 App 挂载一次，可从任意弹窗或页面打开 */
export function AvatarLightbox() {
	const image = useAvatarPreviewStore((s) => s.image);
	const close = useAvatarPreviewStore((s) => s.close);
	if (!image) return null;
	return (
		<Dialog
			open
			onClose={close}
			title={image.title}
			size="xl"
			portalContainer={image.container ?? undefined}
			className="avatar-lightbox-dialog"
			overlayClassName="avatar-lightbox-overlay"
			bodyClassName="avatar-lightbox-body"
			headerExtra={<span className="avatar-lightbox-hint">点击遮罩或按 Esc 关闭</span>}
		>
			<img className="avatar-lightbox-img" src={image.src} alt={image.title} />
		</Dialog>
	);
}
