// ============================================================
// 进度条 — Radix Progress 封装
// ============================================================
import * as ProgressPrimitive from "@radix-ui/react-progress";
import { cn } from "../../utils/cn";

export interface ProgressProps {
	/** 0 ~ 100 */
	value: number;
	className?: string;
}

export function Progress({ value, className }: ProgressProps) {
	const clamped = Math.max(0, Math.min(100, value));
	return (
		<ProgressPrimitive.Root className={cn("ui-progress", className)} value={clamped}>
			<ProgressPrimitive.Indicator
				className="ui-progress-indicator"
				style={{ transform: `translateX(-${100 - clamped}%)` }}
			/>
		</ProgressPrimitive.Root>
	);
}
