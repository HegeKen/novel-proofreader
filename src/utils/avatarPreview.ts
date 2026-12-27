// ============================================================
// 头像大图预览状态 — 全局单例弹窗，确保从其他弹窗打开时位于最顶层
// ============================================================
import { create } from "zustand";

export interface AvatarPreviewImage {
	src: string;
	title: string;
	/** 点击头像时所在的弹窗容器，确保嵌套弹窗可正常关闭 */
	container: HTMLElement | null;
}

interface AvatarPreviewState {
	image: AvatarPreviewImage | null;
	show: (image: AvatarPreviewImage) => void;
	close: () => void;
}

export const useAvatarPreviewStore = create<AvatarPreviewState>((set) => ({
	image: null,
	show: (image) => set({ image }),
	close: () => set({ image: null }),
}));

/** 从任意界面打开头像大图预览 */
export function openAvatarPreview(image: Omit<AvatarPreviewImage, "container">): void {
	if (!image.src) return;
	const dialogs = document.querySelectorAll<HTMLElement>("[role='dialog']");
	useAvatarPreviewStore.getState().show({
		...image,
		container: dialogs.item(dialogs.length - 1),
	});
}
