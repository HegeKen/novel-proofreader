// ============================================================
// 角色头像：展示已生成图片或姓氏首字；独立点击可预览，主业务操作优先
// ============================================================
import type { CharacterInfo } from "../types";
import { openAvatarPreview } from "../utils/avatarPreview";

interface CharacterAvatarProps {
	character?: Partial<CharacterInfo> | null;
	/** 尺寸/场景样式类，默认 char-avatar；其他模块仍可传入自己的类名 */
	className?: string;
	/** 预设尺寸（char-avatar--sm / --md / --lg） */
	size?: "sm" | "md" | "lg";
	/** 无角色时显示的占位文字 */
	fallback?: string;
	/** 无角色时的性别兜底类（默认 other） */
	fallbackClass?: string;
	/** 名字首字的文字样式类（不传则直接渲染文字，不包裹 span） */
	textClassName?: string;
	/** 是否允许独立点击图片放大预览；存在主要业务操作时应传 false */
	previewable?: boolean;
	onClick?: (e: React.MouseEvent) => void;
}

export function CharacterAvatar({
	character,
	className = "char-avatar",
	size,
	fallback = "?",
	fallbackClass = "other",
	textClassName,
	previewable = true,
	onClick,
}: CharacterAvatarProps) {
	const name = character?.name ?? "";
	const avatar = character?.avatar;
	// 显式业务点击始终优先；无业务点击时才允许头像独立放大
	const canPreview = Boolean(avatar && previewable && !onClick);
	const text = name ? name.charAt(0) : fallback;
	const classes = [
		className,
		size ? `char-avatar--${size}` : "",
		character ? character.gender ?? "other" : fallbackClass,
		avatar ? "char-avatar--has-image" : "",
		canPreview ? "char-avatar--previewable" : "",
	]
		.filter(Boolean)
		.join(" ");

	const handleClick = (event: React.MouseEvent) => {
		if (canPreview && avatar) {
			// 没有主要点击用途时，图片点击默认放大预览
			event.stopPropagation();
			event.preventDefault();
			openAvatarPreview({ src: avatar, title: `${name || "角色"}的头像` });
			return;
		}
		onClick?.(event);
	};

	return (
		<span
			className={classes + (canPreview || onClick ? " clickable" : "")}
			onClick={canPreview || onClick ? handleClick : undefined}
			onKeyDown={(event) => {
				if (!canPreview || !avatar || (event.key !== "Enter" && event.key !== " ")) return;
				event.stopPropagation();
				event.preventDefault();
				openAvatarPreview({ src: avatar, title: `${name || "角色"}的头像` });
			}}
			role={canPreview ? "button" : undefined}
			tabIndex={canPreview ? 0 : undefined}
			aria-label={canPreview ? `放大查看${name || "角色"}的头像` : undefined}
			title={canPreview ? "点击放大预览头像" : undefined}
		>
			{avatar ? (
				<img className="char-avatar-img" src={avatar} alt={name ? `${name}的头像` : "角色头像"} />
			) : textClassName ? (
				<span className={textClassName}>{text}</span>
			) : (
				text
			)}
		</span>
	);
}
