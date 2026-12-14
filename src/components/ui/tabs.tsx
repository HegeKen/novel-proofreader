// ============================================================
// 选项卡 — Radix Tabs 封装（键盘左右切换 / ARIA 语义）
// ============================================================
import type { ReactNode } from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import { cn } from "../../utils/cn";

export const Tabs = TabsPrimitive.Root;

export interface TabsListProps extends TabsPrimitive.TabsListProps {
	variant?: "segmented" | "line";
}

export function TabsList({ variant = "segmented", className, ...props }: TabsListProps) {
	return (
		<TabsPrimitive.List
			className={cn("ui-tabs-list", variant === "line" && "ui-tabs-list--line", className)}
			{...props}
		/>
	);
}

export function TabsTrigger({
	className,
	...props
}: TabsPrimitive.TabsTriggerProps) {
	return <TabsPrimitive.Trigger className={cn("ui-tabs-trigger", className)} {...props} />;
}

export function TabsContent({ className, ...props }: TabsPrimitive.TabsContentProps) {
	return <TabsPrimitive.Content className={cn("ui-tabs-content", className)} {...props} />;
}

/** 简易标签项：图标 + 文案 */
export function TabLabel({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
	return (
		<>
			{icon}
			<span>{children}</span>
		</>
	);
}
