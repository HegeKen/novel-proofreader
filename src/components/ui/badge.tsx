// ============================================================
// 徽章 — 状态/类型标记
// ============================================================
import type { ReactNode } from "react";
import { cn } from "../../utils/cn";

export type BadgeTone = "neutral" | "accent" | "success" | "danger" | "warning";

export interface BadgeProps {
	tone?: BadgeTone;
	children: ReactNode;
	className?: string;
}

export function Badge({ tone = "neutral", children, className }: BadgeProps) {
	return (
		<span className={cn("ui-badge", tone !== "neutral" && `ui-badge--${tone}`, className)}>
			{children}
		</span>
	);
}
