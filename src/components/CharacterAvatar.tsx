// ============================================================
// 角色头像：姓氏首字 + 性别色调；角色缺失时显示占位文字
// ============================================================
import type { CharacterInfo } from "../types";

interface CharacterAvatarProps {
	character?: CharacterInfo | null;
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
	onClick?: (e: React.MouseEvent) => void;
}

export function CharacterAvatar({
	character,
	className = "char-avatar",
	size,
	fallback = "?",
	fallbackClass = "other",
	textClassName,
	onClick,
}: CharacterAvatarProps) {
	const text = character ? character.name.charAt(0) : fallback;
	const classes = [className, size ? `char-avatar--${size}` : "", character ? character.gender : fallbackClass]
		.filter(Boolean)
		.join(" ");
	return (
		<span className={classes + (onClick ? " clickable" : "")} onClick={onClick}>
			{textClassName ? <span className={textClassName}>{text}</span> : text}
		</span>
	);
}
