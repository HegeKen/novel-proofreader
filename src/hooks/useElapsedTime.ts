// ============================================================
// 任务已耗时计时 Hook — 用于 AI 长任务进行中动态显示耗时
// ============================================================
import { useEffect, useState } from "react";

/**
 * 计时器：active 为 true 时每秒递增已耗时（秒），active 为 false 时归零。
 * @param active 任务是否进行中
 * @returns 已耗时秒数
 */
export function useElapsedTime(active: boolean): number {
	const [elapsed, setElapsed] = useState(0);

	useEffect(() => {
		if (!active) {
			// 微任务延迟置零，避免 effect 中同步 setState 触发级联渲染
			queueMicrotask(() => setElapsed(0));
			return;
		}
		const start = Date.now();
		// 立即显示 0 秒，之后每秒更新
		const interval = window.setInterval(() => {
			setElapsed(Math.floor((Date.now() - start) / 1000));
		}, 500);
		return () => {
			window.clearInterval(interval);
			setElapsed(0);
		};
	}, [active]);

	return elapsed;
}

/**
 * 带最终耗时的计时：active 为 true 时返回当前耗时，任务结束后保留最后一次耗时。
 * 用于最小化悬浮窗在任务完成/失败后仍能展示总用时。
 */
export function useTaskElapsed(active: boolean): { elapsed: number; lastElapsed: number } {
	const [state, setState] = useState({ elapsed: 0, lastElapsed: 0 });

	useEffect(() => {
		if (!active) return;
		const start = Date.now();
		const tick = () => {
			const t = Math.floor((Date.now() - start) / 1000);
			setState({ elapsed: t, lastElapsed: t });
		};
		// 微任务更新首帧，避免 effect 内同步 setState
		queueMicrotask(tick);
		const interval = window.setInterval(tick, 500);
		return () => {
			window.clearInterval(interval);
			const final = Math.floor((Date.now() - start) / 1000);
			// 结束后归零 elapsed 并保留最终耗时供悬浮窗展示
			queueMicrotask(() => setState({ elapsed: 0, lastElapsed: final }));
		};
	}, [active]);

	return state;
}

/**
 * 基于起止时间戳的计时：endedAt 为空时每 500ms 刷新，结束后返回固定用时。
 * 用于关系图谱等需要在组件卸载后继续追踪任务耗时的场景。
 */
export function useElapsedBetween(startedAt: number | null, endedAt: number | null): number {
	const [clock, setClock] = useState<{ key: number | null; now: number }>({ key: null, now: 0 });

	useEffect(() => {
		if (startedAt === null || endedAt !== null) return;
		const interval = window.setInterval(() => setClock({ key: startedAt, now: Date.now() }), 500);
		return () => window.clearInterval(interval);
	}, [startedAt, endedAt]);

	if (startedAt === null) return 0;
	// 仅当刷新时间戳属于当前任务时才采用，避免旧任务的秒数串到新任务
	const base = clock.key === startedAt ? clock.now : startedAt;
	const end = endedAt ?? Math.max(base, startedAt);
	return Math.max(0, Math.floor((end - startedAt) / 1000));
}
