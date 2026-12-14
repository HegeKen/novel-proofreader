// ============================================================
// 基础下拉选择 — Radix Select 封装
// 键盘导航 / 类型搜索 / 视口内自动定位；视觉为 .ui-select-*
// ============================================================
import { useState, type CSSProperties } from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Icons } from "../Icons";
import { cn } from "../../utils/cn";

export interface SelectOption {
	value: string;
	label: string;
}

export interface SelectProps {
	value: string;
	onChange: (value: string) => void;
	options: SelectOption[];
	placeholder?: string;
	className?: string;
	disabled?: boolean;
	style?: CSSProperties;
}

/** Radix Select 不允许空字符串 value，用哨兵值承接「空选项」 */
const EMPTY_VALUE = "__empty__";

function toRadixValue(value: string): string {
	return value === "" ? EMPTY_VALUE : value;
}

function fromRadixValue(value: string): string {
	return value === EMPTY_VALUE ? "" : value;
}

export function Select({
	value,
	onChange,
	options,
	placeholder = "请选择",
	className = "",
	disabled = false,
	style,
}: SelectProps) {
	// 仅在展开时挂载选项内容：Radix 在关闭状态仍会把全部 SelectItem 渲染进
	// 离屏 DocumentFragment，列表里大量 Select 时会造成严重卡顿
	const [open, setOpen] = useState(false);
	const selectedLabel = options.find((option) => option.value === value)?.label ?? placeholder;

	return (
		<div className={cn("ui-select", className)} style={style}>
			<SelectPrimitive.Root
				value={toRadixValue(value)}
				onValueChange={(next) => onChange(fromRadixValue(next))}
				open={open}
				onOpenChange={setOpen}
				disabled={disabled}
			>
				<SelectPrimitive.Trigger className="ui-select-trigger">
					<SelectPrimitive.Value placeholder={placeholder}>{selectedLabel}</SelectPrimitive.Value>
					<SelectPrimitive.Icon asChild>
						<Icons.chevronDown size={16} className="ui-select-chevron" />
					</SelectPrimitive.Icon>
				</SelectPrimitive.Trigger>
				{open && (
					<SelectPrimitive.Portal>
						<SelectPrimitive.Content
							className="ui-select-content"
							position="popper"
							sideOffset={6}
							collisionPadding={12}
						>
							<SelectPrimitive.Viewport>
								{options.map((option) => (
									<SelectPrimitive.Item
										key={option.value}
										value={toRadixValue(option.value)}
										className="ui-select-item"
									>
										<SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
										<SelectPrimitive.ItemIndicator className="ui-select-indicator">
											<Icons.check size={14} />
										</SelectPrimitive.ItemIndicator>
									</SelectPrimitive.Item>
								))}
							</SelectPrimitive.Viewport>
						</SelectPrimitive.Content>
					</SelectPrimitive.Portal>
				)}
			</SelectPrimitive.Root>
		</div>
	);
}
