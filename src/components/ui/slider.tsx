// ============================================================
// 滑块 — Radix Slider 封装（拖动 / 键盘步进）
// ============================================================
import * as SliderPrimitive from "@radix-ui/react-slider";
import { cn } from "../../utils/cn";

export interface SliderProps extends SliderPrimitive.SliderProps {
	className?: string;
}

export function Slider({ className, ...props }: SliderProps) {
	return (
		<SliderPrimitive.Root className={cn("ui-slider", className)} {...props}>
			<SliderPrimitive.Track className="ui-slider-track">
				<SliderPrimitive.Range className="ui-slider-range" />
			</SliderPrimitive.Track>
			{(props.value ?? props.defaultValue ?? [0]).map((_, index) => (
				<SliderPrimitive.Thumb key={index} className="ui-slider-thumb" />
			))}
		</SliderPrimitive.Root>
	);
}
