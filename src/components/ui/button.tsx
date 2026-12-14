// ============================================================
// 基础按钮 — CVA 变体管理，视觉由 .ui-btn 原语层统一提供
// ============================================================
import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../utils/cn";

const buttonVariants = cva("ui-btn", {
	variants: {
		variant: {
			primary: "ui-btn--primary",
			secondary: "",
			outline: "ui-btn--outline",
			ghost: "ui-btn--ghost",
			danger: "ui-btn--danger",
		},
		size: {
			sm: "ui-btn--sm",
			md: "",
			lg: "ui-btn--lg",
		},
		block: {
			true: "ui-btn--block",
		},
	},
	defaultVariants: {
		variant: "secondary",
		size: "md",
	},
});

export interface UiButtonProps
	extends ButtonHTMLAttributes<HTMLButtonElement>,
		VariantProps<typeof buttonVariants> {}

export function Button({ variant, size, block, className, type = "button", ...props }: UiButtonProps) {
	return (
		<button
			type={type}
			className={cn(buttonVariants({ variant, size, block }), className)}
			{...props}
		/>
	);
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	size?: "sm" | "md";
	/** 无障碍标签，图标按钮必填 */
	label: string;
}

/** 纯图标按钮：固定方形尺寸，悬停显示底色 */
export function IconButton({ size = "md", label, className, type = "button", ...props }: IconButtonProps) {
	return (
		<button
			type={type}
			aria-label={label}
			title={label}
			className={cn("ui-icon-btn", size === "sm" && "ui-icon-btn--sm", className)}
			{...props}
		/>
	);
}
