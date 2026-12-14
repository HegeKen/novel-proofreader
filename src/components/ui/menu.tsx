// ============================================================
// 下拉菜单 — Radix DropdownMenu 封装
// ============================================================
import type { ReactNode } from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { cn } from "../../utils/cn";

export interface MenuItem {
	label: string;
	icon?: ReactNode;
	onSelect: () => void;
	danger?: boolean;
	disabled?: boolean;
	/** 在条目上方插入分隔线 */
	separatorBefore?: boolean;
}

export interface DropdownMenuProps {
	trigger: ReactNode;
	items: MenuItem[];
	align?: "start" | "center" | "end";
	side?: "top" | "right" | "bottom" | "left";
	className?: string;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}

export function DropdownMenu({
	trigger,
	items,
	align = "end",
	side = "bottom",
	className,
	open,
	onOpenChange,
}: DropdownMenuProps) {
	return (
		<DropdownMenuPrimitive.Root open={open} onOpenChange={onOpenChange}>
			<DropdownMenuPrimitive.Trigger asChild>{trigger}</DropdownMenuPrimitive.Trigger>
			<DropdownMenuPrimitive.Portal>
				<DropdownMenuPrimitive.Content
					className={cn("ui-menu", className)}
					align={align}
					side={side}
					sideOffset={6}
					collisionPadding={12}
				>
					{items.map((item, index) => (
						<div key={`${item.label}-${index}`}>
							{item.separatorBefore && <DropdownMenuPrimitive.Separator className="ui-menu-separator" />}
							<DropdownMenuPrimitive.Item
								className={cn("ui-menu-item", item.danger && "ui-menu-item--danger")}
								disabled={item.disabled}
								onSelect={item.onSelect}
							>
								{item.icon}
								<span>{item.label}</span>
							</DropdownMenuPrimitive.Item>
						</div>
					))}
				</DropdownMenuPrimitive.Content>
			</DropdownMenuPrimitive.Portal>
		</DropdownMenuPrimitive.Root>
	);
}
