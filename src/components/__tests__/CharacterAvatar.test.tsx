// ============================================================
// CharacterAvatar 测试 — 主业务点击优先，无主操作时点击头像放大预览
// ============================================================
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CharacterAvatar } from "../CharacterAvatar";
import { AvatarLightbox } from "../AvatarLightbox";
import { useAvatarPreviewStore } from "../../utils/avatarPreview";

const avatarDataUrl = "data:image/jpeg;base64,AAAA";

describe("CharacterAvatar 头像点击行为", () => {
	beforeEach(() => {
		useAvatarPreviewStore.setState({ image: null });
	});

	it("点击头像图片打开全局大图预览，并阻止触发外层点击", () => {
		const onParentClick = vi.fn();
		render(
			<div>
				<div onClick={onParentClick}>
					<CharacterAvatar character={{ name: "林雪", gender: "female", avatar: avatarDataUrl }} />
				</div>
				<AvatarLightbox />
			</div>,
		);
		fireEvent.click(screen.getByAltText("林雪的头像"));
		expect(onParentClick).not.toHaveBeenCalled();
		expect(screen.getByRole("dialog")).toBeTruthy();
		// 缩略图与预览大图各一张
		expect(screen.getAllByAltText("林雪的头像")).toHaveLength(2);
		expect(document.querySelector(".avatar-lightbox-img")).toBeTruthy();
	});

	it("无头像时点击仍走原有 onClick 回调，不打开预览弹窗", () => {
		const onClick = vi.fn();
		render(
			<CharacterAvatar
				character={{ name: "林雪", gender: "female" }}
				onClick={onClick}
			/>,
		);
		fireEvent.click(screen.getByText("林"));
		expect(onClick).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("存在主操作回调时优先执行回调，不打开头像预览", () => {
		const onClick = vi.fn();
		render(
			<>
				<CharacterAvatar
					character={{ name: "林雪", gender: "female", avatar: avatarDataUrl }}
					onClick={onClick}
				/>
				<AvatarLightbox />
			</>,
		);
		fireEvent.click(screen.getByAltText("林雪的头像"));
		expect(onClick).toHaveBeenCalledTimes(1);
		expect(useAvatarPreviewStore.getState().image).toBeNull();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("关闭预览时，有头像的点击与无头像一致并交给外层主操作", () => {
		const onParentClick = vi.fn();
		render(
			<div onClick={onParentClick}>
				<CharacterAvatar
					character={{ name: "林雪", gender: "female", avatar: avatarDataUrl }}
					previewable={false}
				/>
			</div>,
		);
		const image = screen.getByAltText("林雪的头像");
		expect(image.closest(".char-avatar")?.classList.contains("char-avatar--previewable")).toBe(false);
		fireEvent.click(image);
		expect(onParentClick).toHaveBeenCalledTimes(1);
		expect(useAvatarPreviewStore.getState().image).toBeNull();
		expect(screen.queryByRole("button")).toBeNull();
	});
});
