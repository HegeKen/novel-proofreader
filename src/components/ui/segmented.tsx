// ============================================================
// 分段控件 — Radix ToggleGroup（单选）
// ============================================================
import * as ToggleGroupPrimitive from "@radix-ui/react-toggle-group";
import { cn } from "../../utils/cn";

export interface SegmentedOption {
	value: string;
	label: string;
	icon?: React.ReactNode;
}

export interface SegmentedProps {
	value: string;
	onChange: (value: string) => void;
	options: SegmentedOption[];
	className?: string;
	disabled?: boolean;
}

export function Segmented({ value, onChange, options, className, disabled }: SegmentedProps) {
	return (
		<ToggleGroupPrimitive.Root
			type="single"
			value={value}
			onValueChange={(next) => {
				if (next) onChange(next);
			}}
			disabled={disabled}
			className={cn("ui-segmented", className)}
		>
			{options.map((option) => (
				<ToggleGroupPrimitive.Item
					key={option.value}
					value={option.value}
					className="ui-segmented-item"
				>
					{option.icon}
					<span>{option.label}</span>
				</ToggleGroupPrimitive.Item>
			))}
		</ToggleGroupPrimitive.Root>
	);
}
