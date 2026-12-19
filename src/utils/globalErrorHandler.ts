// ============================================================
// 全局异常捕获 — 兜底捕获未被 ErrorBoundary 覆盖的异常
// 覆盖同步未捕获错误与未处理的 Promise 拒绝，统一写入日志并提示用户
// ============================================================
import { logger } from "./logger";

/** 同一错误在节流窗口内只提示一次，避免错误风暴刷屏 */
const NOTIFY_THROTTLE_MS = 5000;

let lastNotifyAt = 0;
let installed = false;

function notifyUser(message: string) {
	const now = Date.now();
	if (now - lastNotifyAt < NOTIFY_THROTTLE_MS) return;
	lastNotifyAt = now;
	// 动态引入避免与 uiStore 形成模块初始化期循环依赖
	void import("../stores/uiStore").then(({ useUIStore }) => {
		useUIStore.getState().showToast(message, "error");
	});
}

function normalizeReason(reason: unknown): unknown {
	if (reason instanceof Error) {
		return { name: reason.name, message: reason.message, stack: reason.stack };
	}
	return reason;
}

export function installGlobalErrorHandler(): void {
	if (installed) return;
	installed = true;

	window.addEventListener("error", (event) => {
		logger.errorGeneric("[GlobalError]", event.error ?? event.message, {
			source: event.filename,
			line: event.lineno,
			column: event.colno,
		});
		// 资源加载错误没有 error 对象，不提示用户以免干扰正常操作
		if (event.error) {
			notifyUser("发生未预期的错误，详情见日志");
		}
	});

	window.addEventListener("unhandledrejection", (event) => {
		logger.errorGeneric("[UnhandledRejection]", normalizeReason(event.reason));
		// 阻止浏览器默认的 "Uncaught (in promise)" 重复输出
		event.preventDefault();
		notifyUser("操作失败，详情见日志");
	});
}

/** 仅供测试：重置安装状态 */
export function resetGlobalErrorHandlerForTest(): void {
	installed = false;
	lastNotifyAt = 0;
}
