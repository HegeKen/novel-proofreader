// ============================================================
// 复选框 / 单选 — Radix Checkbox & RadioGroup 封装
// ============================================================
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { CheckIcon } from "@radix-ui/react-icons";
import { cn } from "../../utils/cn";

export function Checkbox({ className, ...props }: CheckboxPrimitive.CheckboxProps) {
	return (
		<CheckboxPrimitive.Root className={cn("ui-checkbox", className)} {...props}>
			<CheckboxPrimitive.Indicator>
				<CheckIcon width={12} height={12} />
			</CheckboxPrimitive.Indicator>
		</CheckboxPrimitive.Root>
	);
}

export const RadioGroup = RadioGroupPrimitive.Root;

export function RadioDot({ className, ...props }: RadioGroupPrimitive.RadioGroupItemProps) {
	return <RadioGroupPrimitive.Item className={cn("ui-radio", className)} {...props} />;
}
