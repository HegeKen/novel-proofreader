import type { ReactNode } from "react";

interface EmptyStateProps {
	icon: ReactNode;
	message: string;
	hint?: string;
	className?: string;
}

export function EmptyState({ icon, message, hint, className }: EmptyStateProps) {
	return (
		<div className={`ui-empty${className ? ` ${className}` : ""}`}>
			<span className="ui-empty-icon">{icon}</span>
			<p className="ui-empty-title">{message}</p>
			{hint && <p className="ui-empty-hint">{hint}</p>}
		</div>
	);
}
