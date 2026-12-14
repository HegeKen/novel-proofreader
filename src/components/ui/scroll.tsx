// ============================================================
// 滚动区域 — Radix ScrollArea 封装
// ============================================================
import type { ReactNode } from "react";
import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area";
import { cn } from "../../utils/cn";

export interface ScrollAreaProps {
	children: ReactNode;
	className?: string;
	viewportClassName?: string;
}

export function ScrollArea({ children, className, viewportClassName }: ScrollAreaProps) {
	return (
		<ScrollAreaPrimitive.Root className={cn("ui-scroll", className)} type="hover">
			<ScrollAreaPrimitive.Viewport className={cn("ui-scroll-viewport", viewportClassName)}>
				{children}
			</ScrollAreaPrimitive.Viewport>
			<ScrollAreaPrimitive.Scrollbar className="ui-scroll-bar ui-scroll-bar--vertical" orientation="vertical">
				<ScrollAreaPrimitive.Thumb className="ui-scroll-thumb" />
			</ScrollAreaPrimitive.Scrollbar>
			<ScrollAreaPrimitive.Corner />
		</ScrollAreaPrimitive.Root>
	);
}
