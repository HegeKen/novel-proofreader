// ============================================================
// 安全存储（AES-GCM / 降级明文 / 旧数据迁移）测试
// ============================================================
import { describe, it, expect, beforeEach, vi } from "vitest";
import "fake-indexeddb/auto";

const STORAGE_PREFIX = "secure-";

/**
 * jsdom 的 crypto.subtle 在部分环境存在，但行为与真实 WebCrypto 不一致。
 * 这里按需移除 subtle 来覆盖「非安全上下文降级」分支。
 */
function disableSubtle() {
	Object.defineProperty(crypto, "subtle", {
		configurable: true,
		get: () => undefined,
	});
}

/** 清空模块缓存并重新导入，确保 memoryCache / initPromise 等模块级状态复位 */
async function freshModule() {
	vi.resetModules();
	return await import("../secureStorage");
}

/** 等待异步写盘完成（secureStorageSet 是同步 API + 异步落盘） */
async function flushAsyncWrites() {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("secureStorage", () => {
	beforeEach(() => {
		localStorage.clear();
		disableSubtle();
	});

	it("安全上下文下可识别加密能力", async () => {
		// 恢复原生 subtle 后能力判定应为 true（若运行环境原生就没有则跳过）
		Reflect.deleteProperty(crypto, "subtle");
		const mod = await freshModule();
		expect(mod.isSecureStorageEncrypted()).toBe(
			typeof crypto !== "undefined" && typeof crypto.subtle !== "undefined",
		);
	});

	it("非安全上下文降级为明文存储并可同步读回", async () => {
		const mod = await freshModule();
		expect(mod.secureStorageSet("api-key", "sk-test-123")).toBe(true);
		await flushAsyncWrites();
		expect(mod.secureStorageGet("api-key")).toBe("sk-test-123");
		expect(localStorage.getItem(`${STORAGE_PREFIX}api-key`)).toBe("sk-test-123");
	});

	it("写入后同步读取命中内存缓存，不依赖落盘完成", async () => {
		const mod = await freshModule();
		mod.secureStorageSet("fast", "value");
		// 不等待落盘，直接读
		expect(mod.secureStorageGet("fast")).toBe("value");
	});

	it("preload 后可从已落盘数据恢复", async () => {
		const first = await freshModule();
		first.secureStorageSet("reload", "persisted-value");
		await flushAsyncWrites();

		// 模拟刷新页面：模块状态清零后重新 preload
		const second = await freshModule();
		expect(second.secureStorageGet("reload")).toBe(null);
		await second.preloadSecureStorage();
		expect(second.secureStorageGet("reload")).toBe("persisted-value");
	});

	it("读取不存在的键返回 null", async () => {
		const mod = await freshModule();
		expect(mod.secureStorageGet("missing")).toBe(null);
	});

	it("空字符串作为值可正常存取（用于清空配置）", async () => {
		const mod = await freshModule();
		mod.secureStorageSet("cleared", "");
		await flushAsyncWrites();
		expect(mod.secureStorageGet("cleared")).toBe("");
	});

	it("secureStorageSetAsync 返回写入结果", async () => {
		const mod = await freshModule();
		await expect(mod.secureStorageSetAsync("async-key", "async-value")).resolves.toBe(true);
		expect(mod.secureStorageGet("async-key")).toBe("async-value");
	});

	it("非安全上下文读取带密文标记的记录时返回 null，不把密文当明文", async () => {
		// 构造历史密文：jsdom 无 subtle，无法真正加密，因此模拟带 enc1: 标记的记录
		localStorage.setItem(`${STORAGE_PREFIX}ciphered`, "enc1:AAAA");
		const mod = await freshModule();
		await mod.preloadSecureStorage();
		// 无法解密时必须返回 null，绝不能把 base64 密文当作 API Key 使用
		expect(mod.secureStorageGet("ciphered")).toBe(null);
	});

	it("多个键互不干扰", async () => {
		const mod = await freshModule();
		mod.secureStorageSet("k1", "v1");
		mod.secureStorageSet("k2", "v2");
		mod.secureStorageSet("k3", "v3");
		await flushAsyncWrites();
		expect(mod.secureStorageGet("k1")).toBe("v1");
		expect(mod.secureStorageGet("k2")).toBe("v2");
		expect(mod.secureStorageGet("k3")).toBe("v3");
	});
});
