// ============================================================
// 加载指示器
// ============================================================
import { cn } from "../../utils/cn";

export function Spinner({ className }: { className?: string }) {
	return <span className={cn("ui-spinner", className)} role="status" aria-label="加载中" />;
}
