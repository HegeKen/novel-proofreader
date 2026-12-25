// ============================================================
// 设置中心弹窗测试 — 云端厂商线路选项（公共 / Token Plan / Coding Plan）
// ============================================================
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../utils/secureStorage", () => ({
	secureStorageSet: vi.fn(),
	secureStorageGet: vi.fn(() => ""),
	preloadSecureStorage: vi.fn(),
}));

import { ConfigModal } from "../ConfigModal";

/** Base URL 输入框（占位符唯一） */
function getBaseUrlInput(): HTMLInputElement {
	return screen.getByPlaceholderText("https://api.deepseek.com/v1") as HTMLInputElement;
}

/** 线路分段控件（仅支持多线路的厂商渲染） */
function getRouteSegmented(): HTMLElement | null {
	return document.querySelector(".cfg-route-segmented");
}

/** 点击指定线路分段项 */
function clickRoute(label: string) {
	const segmented = getRouteSegmented();
	expect(segmented).toBeTruthy();
	fireEvent.click(within(segmented as HTMLElement).getByText(label));
}

describe("云端厂商线路选项", () => {
	it("无套餐线路的厂商不显示线路选择", () => {
		render(<ConfigModal open onClose={() => {}} />);
		// 默认提供商为 DeepSeek，不展示线路分段控件
		expect(getRouteSegmented()).toBeNull();
		// 五家有套餐线路的厂商卡片带标记，其余没有
		expect(document.querySelectorAll(".cfg-provider-badge").length).toBe(5);
	});

	it("通义千问切换线路时自动替换 Base URL", () => {
		render(<ConfigModal open onClose={() => {}} />);
		fireEvent.click(screen.getByText("通义千问"));

		const input = getBaseUrlInput();
		expect(getRouteSegmented()).toBeTruthy();
		expect(input.value).toBe("https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");

		clickRoute("Token Plan");
		expect(input.value).toBe("https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");

		clickRoute("Coding Plan");
		expect(input.value).toBe("https://coding.dashscope.aliyuncs.com/v1");

		clickRoute("公共");
		expect(input.value).toBe("https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");
	});

	it("手动修改过 Base URL 时切换线路不覆盖", () => {
		render(<ConfigModal open onClose={() => {}} />);
		fireEvent.click(screen.getByText("通义千问"));

		const input = getBaseUrlInput();
		fireEvent.change(input, { target: { value: "https://example.com/v1" } });

		clickRoute("Token Plan");
		expect(input.value).toBe("https://example.com/v1");
	});

	it("小米 MiMo 与智谱 GLM 提供各自套餐线路", () => {
		render(<ConfigModal open onClose={() => {}} />);

		fireEvent.click(screen.getByText("Xiaomi MiMo"));
		expect(getBaseUrlInput().value).toBe("https://api.xiaomimimo.com/v1");
		clickRoute("Token Plan");
		expect(getBaseUrlInput().value).toBe("https://token-plan-cn.xiaomimimo.com/v1");

		fireEvent.click(screen.getByText("智谱GLM"));
		// GLM 只有 Coding Plan 一条套餐线路
		expect(within(getRouteSegmented() as HTMLElement).queryByText("Token Plan")).toBeNull();
		clickRoute("Coding Plan");
		expect(getBaseUrlInput().value).toBe("https://open.bigmodel.cn/api/coding/paas/v4");
	});

	it("腾讯混元与 MiniMax 提供各自套餐线路", () => {
		render(<ConfigModal open onClose={() => {}} />);

		// 混元：公共线路为混元控制台，Token Plan 走腾讯云 TokenHub 专属端点
		fireEvent.click(screen.getByText("腾讯混元"));
		expect(getBaseUrlInput().value).toBe("https://api.hunyuan.cloud.tencent.com/v1");
		clickRoute("Token Plan");
		expect(getBaseUrlInput().value).toBe("https://tokenhub.tencentmaas.com/plan/v3");

		// MiniMax：Token Plan 与公共线路共用端点，仅切换线路标记与说明
		fireEvent.click(screen.getByText("MiniMax"));
		expect(getBaseUrlInput().value).toBe("https://api.minimax.cn/v1");
		clickRoute("Token Plan");
		expect(getBaseUrlInput().value).toBe("https://api.minimax.cn/v1");
		expect(within(getRouteSegmented() as HTMLElement).getByText("Token Plan")).toBeTruthy();
	});
});
