// ============================================================
// 移动端返回键调度 — 处理器优先级栈与 App 级兜底
// ============================================================
import { logger } from "./logger";

/** 返回处理器：返回 true 表示已消费本次返回 */
export type BackHandler = () => boolean;

/** 后注册的处理器优先（用于弹窗、面板等层级较深的界面） */
const handlers: BackHandler[] = [];

/** App 级兜底处理器（只在所有局部处理器都未消费时执行） */
let fallbackHandler: BackHandler | null = null;

/** 注册返回处理器，返回取消注册函数 */
export function registerBackHandler(handler: BackHandler): () => void {
	handlers.push(handler);
	return () => {
		const index = handlers.lastIndexOf(handler);
		if (index >= 0) handlers.splice(index, 1);
	};
}

/** 设置 App 级兜底处理器（同一时间只保留一个） */
export function setFallbackBackHandler(handler: BackHandler | null): void {
	fallbackHandler = handler;
}

/** 依次执行处理器，返回本次返回是否已被消费 */
export function runBackHandlers(): boolean {
	for (let i = handlers.length - 1; i >= 0; i -= 1) {
		try {
			if (handlers[i]()) return true;
		} catch (error) {
			logger.errorGeneric("[Back]", "返回处理器执行失败:", error);
		}
	}
	if (!fallbackHandler) return false;
	try {
		return fallbackHandler();
	} catch (error) {
		logger.errorGeneric("[Back]", "兜底返回处理器执行失败:", error);
		return false;
	}
}

/** 清空全部处理器（测试用） */
export function resetBackHandlers(): void {
	handlers.length = 0;
	fallbackHandler = null;
}
