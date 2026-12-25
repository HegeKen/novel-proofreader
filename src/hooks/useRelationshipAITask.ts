// ============================================================
// 关系图谱 AI 长任务追踪 — 模块级状态与订阅 Hook
// 主弹窗最小化会卸载图谱组件，但 AI 请求仍会继续执行并写回 store；
// 任务状态托管在模块级，保证悬浮窗可实时展示状态、耗时与错误。
// ============================================================
import { useSyncExternalStore } from "react";

export type RelationshipAITaskKind = "generate" | "merge" | "layout";

export interface RelationshipAITaskState {
	kind: RelationshipAITaskKind;
	startedAt: number;
	endedAt: number | null;
	error: string | null;
}

let graphAITaskState: RelationshipAITaskState | null = null;
const graphAITaskListeners = new Set<() => void>();

function setGraphAITaskState(next: RelationshipAITaskState | null) {
	graphAITaskState = next;
	graphAITaskListeners.forEach((listener) => listener());
}

/** 启动一次图谱 AI 任务，返回本次任务的时间戳（用于结束时校验归属） */
export function startGraphAITask(kind: RelationshipAITaskKind): number {
	const startedAt = Date.now();
	setGraphAITaskState({ kind, startedAt, endedAt: null, error: null });
	return startedAt;
}

/** 结束图谱 AI 任务：仅当 kind 与 startedAt 匹配当前任务时更新 */
export function finishGraphAITask(kind: RelationshipAITaskKind, startedAt: number, error: string | null) {
	if (!graphAITaskState || graphAITaskState.kind !== kind || graphAITaskState.startedAt !== startedAt) return;
	setGraphAITaskState({ ...graphAITaskState, endedAt: Date.now(), error });
}

/** 订阅当前/最近一次关系图谱 AI 任务状态（含起止时间与错误） */
export function useRelationshipAITask(): RelationshipAITaskState | null {
	return useSyncExternalStore(
		(listener) => {
			graphAITaskListeners.add(listener);
			return () => graphAITaskListeners.delete(listener);
		},
		() => graphAITaskState,
		() => graphAITaskState,
	);
}
