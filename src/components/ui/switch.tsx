// ============================================================
// 开关 — Radix Switch 封装（替代手写 toggle-switch）
// ============================================================
import * as SwitchPrimitive from "@radix-ui/react-switch";
import { cn } from "../../utils/cn";

export interface SwitchProps extends SwitchPrimitive.SwitchProps {
	className?: string;
}

export function Switch({ className, ...props }: SwitchProps) {
	return (
		<SwitchPrimitive.Root className={cn("ui-switch", className)} {...props}>
			<SwitchPrimitive.Thumb className="ui-switch-thumb" />
		</SwitchPrimitive.Root>
	);
}
