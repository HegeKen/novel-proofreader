// ============================================================
// 表单字段 — 标签 / 说明 / 错误 / 控件布局
// ============================================================
import type { ReactNode } from "react";
import { cn } from "../../utils/cn";

export interface FieldProps {
	label?: ReactNode;
	hint?: ReactNode;
	error?: ReactNode;
	htmlFor?: string;
	className?: string;
	/** 标签与控件左右排布（用于开关类设置项） */
	inline?: boolean;
	children: ReactNode;
}

export function Field({ label, hint, error, htmlFor, className, inline, children }: FieldProps) {
	if (inline) {
		return (
			<div className={cn("ui-field", className)}>
				<div className="ui-field-row">
					<div className="ui-field-label-stack">
						{label && (
							<label className="ui-field-label" htmlFor={htmlFor}>
								{label}
							</label>
						)}
						{hint && <span className="ui-field-hint">{hint}</span>}
					</div>
					{children}
				</div>
				{error && <span className="ui-field-error">{error}</span>}
			</div>
		);
	}

	return (
		<div className={cn("ui-field", className)}>
			{label && (
				<label className="ui-field-label" htmlFor={htmlFor}>
					{label}
				</label>
			)}
			{children}
			{hint && <span className="ui-field-hint">{hint}</span>}
			{error && <span className="ui-field-error">{error}</span>}
		</div>
	);
}
