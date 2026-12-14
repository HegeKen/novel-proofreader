// ============================================================
// 浮层 — Radix Popover 封装（锚点定位 / 外部点击关闭）
// ============================================================
import type { ReactNode } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { cn } from "../../utils/cn";

export interface PopoverProps {
	trigger: ReactNode;
	children: ReactNode;
	align?: "start" | "center" | "end";
	side?: "top" | "right" | "bottom" | "left";
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	className?: string;
}

export function Popover({ trigger, children, align = "end", side = "bottom", open, onOpenChange, className }: PopoverProps) {
	return (
		<PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
			<PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Content
					className={cn("ui-popover", className)}
					align={align}
					side={side}
					sideOffset={6}
					collisionPadding={12}
				>
					{children}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}
