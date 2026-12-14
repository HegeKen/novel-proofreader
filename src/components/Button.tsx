// ============================================================
// 响应式按钮 — 移动端自动收敛为图标按钮
// 变体由 ui/button（CVA）统一管理
// ============================================================
import type { ReactNode, ButtonHTMLAttributes } from "react";
import { useMobile } from "../hooks/useMobile";
import { Button as UiButton } from "./ui/button";
import { cn } from "../utils/cn";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: "default" | "primary" | "secondary" | "outline" | "ghost" | "danger";
	size?: "sm" | "md" | "lg";
	/** 按钮图标（移动端始终显示） */
	icon?: ReactNode;
	/** 是否强制隐藏文字 */
	hideText?: boolean;
	/** 是否强制显示文字 */
	showText?: boolean;
}

export function Button({
	variant = "default",
	size = "md",
	icon,
	children,
	hideText,
	showText,
	className,
	...props
}: ButtonProps) {
	const { isMobile } = useMobile();
	const shouldHideText = hideText ?? (isMobile && !showText);
	const uiVariant = variant === "default" ? "primary" : variant;

	return (
		<UiButton
			variant={uiVariant}
			size={size}
			className={cn(!children && "ui-btn--icon", className)}
			{...props}
		>
			{icon}
			{children && !shouldHideText && <span className="ui-btn-label">{children}</span>}
		</UiButton>
	);
}
