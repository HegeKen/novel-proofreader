import "./lib/backend/runtime";
import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/index.css";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { preloadSecureStorage } from "./utils/secureStorage";
import { installGlobalErrorHandler } from "./utils/globalErrorHandler";
import { logger } from "./utils/logger";

installGlobalErrorHandler();

// 渲染前预热安全存储缓存：store 模块顶层（如 configStore 的 tts-api-key）
// 会同步调用 secureStorageGet，必须等加密数据解密入缓存后再加载 App，
// 否则首次读取返回 null 导致 API Key 瞬态丢失
async function bootstrap() {
	try {
		await preloadSecureStorage();
	} catch {
		// 预热失败不阻塞启动，各 store 的 onRehydrateStorage 会再次尝试
	}
	// 原生端：先加载全部 Store 并从磁盘恢复数据（会把旧版 localStorage 数据迁移后清空），
	// 再渲染 App，保证首屏即取到完整数据且不会以空状态触发写盘/清理逻辑
	let scheduleIdbMigration: (() => void) | null = null;
	try {
		const { isDiskPersistenceEnabled } = await import("./utils/diskPersistence");
		if (isDiskPersistenceEnabled()) {
			const registry = await import("./utils/storeDiskRegistry");
			await registry.restoreAllStoresFromDisk();
			scheduleIdbMigration = registry.scheduleIdbMigrationInBackground;
		}
	} catch (error) {
		logger.errorGeneric("[Bootstrap]", "启动时从磁盘恢复 Store 失败:", error);
	}
	// 动态导入 App，确保其依赖的 store 模块在缓存预热后才执行顶层读取
	const { default: App } = await import("./App");
	ReactDOM.createRoot(document.getElementById("root")!).render(
		<React.StrictMode>
			<ErrorBoundary>
				<App />
			</ErrorBoundary>
		</React.StrictMode>,
	);
	// IndexedDB 残留数据迁移放到首屏渲染之后后台执行，避免重启时逐条写盘阻塞启动
	scheduleIdbMigration?.();
}

bootstrap();
