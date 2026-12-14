// ============================================================
// 输入框 / 文本域 — 统一 .ui-input / .ui-textarea
// ============================================================
import { forwardRef } from "react";
import type { InputHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cn } from "../../utils/cn";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
	inputSize?: "sm" | "md";
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
	{ className, inputSize = "md", ...props },
	ref,
) {
	return <input ref={ref} className={cn("ui-input", inputSize === "sm" && "ui-input--sm", className)} {...props} />;
});

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement>;

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
	{ className, ...props },
	ref,
) {
	return <textarea ref={ref} className={cn("ui-textarea", className)} {...props} />;
});
