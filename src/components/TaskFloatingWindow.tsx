// ============================================================
// 长时间任务悬浮窗 — 弹窗最小化后展示任务状态与运行时长，点击恢复窗口
// ============================================================
import type { ReactNode } from "react";
import { Icons } from "./Icons";
import { formatElapsedTime } from "../utils/formatters";

export type TaskFloatingStatus = "running" | "success" | "error";

interface Props {
	/** 任务标题，如「AI 角色分析」 */
	title: string;
	/** 当前阶段或状态描述 */
	message?: string;
	/** 任务状态 */
	status: TaskFloatingStatus;
	/** 耗时（秒）：运行中显示已运行时长，结束后显示总用时 */
	elapsed?: number;
	/** 进度信息，total > 1 时展示进度条与计数 */
	progress?: { current: number; total: number };
	/** 标题前缀图标 */
	icon?: ReactNode;
	/** 点击悬浮窗恢复原窗口 */
	onRestore: () => void;
}

const STATUS_TEXT: Record<TaskFloatingStatus, string> = {
	running: "运行中",
	success: "已完成",
	error: "失败",
};

export function TaskFloatingWindow({
	title,
	message,
	status,
	elapsed,
	progress,
	icon,
	onRestore,
}: Props) {
	const statusText = STATUS_TEXT[status];
	const showProgress = !!progress && progress.total > 1;
	const percent = showProgress
		? Math.min(100, Math.max(0, (progress.current / progress.total) * 100))
		: 0;

	return (
		<button
			type="button"
			className={`task-float task-float--${status}`}
			onClick={onRestore}
			title="点击恢复原窗口"
			aria-label={`${title}，${statusText}${message ? `，${message}` : ""}，点击恢复原窗口`}
		>
			<span className="task-float-icon" aria-hidden="true">
				{status === "running" ? (
					<Icons.loader2 size={18} className="animate-spin" />
				) : status === "error" ? (
					<Icons.alertTriangle size={18} />
				) : (
					<Icons.checkCircle size={18} />
				)}
			</span>
			<span className="task-float-body">
				<span className="task-float-head">
					<span className="task-float-title">
						{icon}
						{title}
					</span>
					<span className="task-float-status">{statusText}</span>
				</span>
				{message && <span className="task-float-message">{message}</span>}
				{showProgress && (
					<span className="task-float-progress" aria-hidden="true">
						<span style={{ width: `${percent}%` }} />
					</span>
				)}
				<span className="task-float-meta">
					{elapsed !== undefined && (
						<span className="task-float-elapsed">
							<Icons.clock size={12} />
							{status === "running" ? "已运行" : "用时"} {formatElapsedTime(elapsed)}
						</span>
					)}
					{showProgress && (
						<span className="task-float-count">
							{progress.current}/{progress.total}
						</span>
					)}
					<span className="task-float-restore">
						点击恢复
						<Icons.chevronRight size={12} />
					</span>
				</span>
			</span>
		</button>
	);
}
