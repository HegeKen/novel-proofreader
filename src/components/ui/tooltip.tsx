// ============================================================
// 提示气泡 — Radix Tooltip 封装
// 使用前需在应用根部包裹 TooltipProvider
// ============================================================
import type { ReactNode } from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";

export function TooltipProvider({ children }: { children: ReactNode }) {
	return (
		<TooltipPrimitive.Provider delayDuration={260} skipDelayDuration={120}>
			{children}
		</TooltipPrimitive.Provider>
	);
}

export interface TooltipProps {
	content: ReactNode;
	children: ReactNode;
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	/** 是否作为子元素属性的补充，默认 true */
	asChild?: boolean;
}

export function Tooltip({ content, children, side = "top", align = "center", asChild = true }: TooltipProps) {
	if (!content) return <>{children}</>;

	return (
		<TooltipPrimitive.Root>
			<TooltipPrimitive.Trigger asChild={asChild}>{children}</TooltipPrimitive.Trigger>
			<TooltipPrimitive.Portal>
				<TooltipPrimitive.Content className="ui-tooltip" side={side} align={align} sideOffset={6}>
					{content}
				</TooltipPrimitive.Content>
			</TooltipPrimitive.Portal>
		</TooltipPrimitive.Root>
	);
}
