// ============================================================
// 响应式按钮 — 移动端自动收敛为图标按钮
// 变体由 ui/button（CVA）统一管理
// ============================================================
import { useContext } from "react";
import type { ReactNode, ButtonHTMLAttributes } from "react";
import { useMobile } from "../hooks/useMobile";
import { Button as UiButton } from "./ui/button";
import { DialogFooterContext } from "./ui/dialog";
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
	const inDialogFooter = useContext(DialogFooterContext);
	// 只有显式传入 icon 时才收敛为纯图标：否则移动端会渲染出一个没有内容的空按钮
	const shouldHideText = Boolean(icon) && (hideText ?? (isMobile && !showText && !inDialogFooter));
	const showLabel = Boolean(children) && !shouldHideText;
	const uiVariant = variant === "default" ? "primary" : variant;
	// 图标态（文字被隐藏）时补可访问名称；调用方显式传入的 aria-label 优先
	const iconOnlyLabel = !showLabel && typeof children === "string" ? children : undefined;

	return (
		<UiButton
			variant={uiVariant}
			size={size}
			className={cn(!showLabel && "ui-btn--icon", className)}
			aria-label={props["aria-label"] ?? iconOnlyLabel}
			{...props}
		>
			{icon}
			{showLabel && <span className="ui-btn-label">{children}</span>}
		</UiButton>
	);
}
