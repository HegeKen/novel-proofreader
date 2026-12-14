// ============================================================
// 移动端返回键调度测试
// ============================================================
import { beforeEach, describe, expect, it } from "vitest";
import {
	registerBackHandler,
	resetBackHandlers,
	runBackHandlers,
	setFallbackBackHandler,
} from "../mobileBack";

describe("mobileBack", () => {
	beforeEach(() => {
		resetBackHandlers();
	});

	it("后注册的处理器优先，被消费后不再继续执行", () => {
		const calls: string[] = [];
		registerBackHandler(() => {
			calls.push("first");
			return true;
		});
		registerBackHandler(() => {
			calls.push("second");
			return true;
		});

		expect(runBackHandlers()).toBe(true);
		expect(calls).toEqual(["second"]);
	});

	it("未消费时继续向下执行", () => {
		const calls: string[] = [];
		registerBackHandler(() => {
			calls.push("first");
			return true;
		});
		registerBackHandler(() => {
			calls.push("second");
			return false;
		});

		expect(runBackHandlers()).toBe(true);
		expect(calls).toEqual(["second", "first"]);
	});

	it("取消注册后不再参与调度", () => {
		const unregister = registerBackHandler(() => true);
		unregister();
		expect(runBackHandlers()).toBe(false);
	});

	it("局部处理器都未消费时执行兜底处理器", () => {
		setFallbackBackHandler(() => true);
		registerBackHandler(() => false);
		expect(runBackHandlers()).toBe(true);
	});

	it("单个处理器抛错不影响后续处理器", () => {
		setFallbackBackHandler(() => true);
		registerBackHandler(() => {
			throw new Error("boom");
		});
		expect(runBackHandlers()).toBe(true);
	});
});
