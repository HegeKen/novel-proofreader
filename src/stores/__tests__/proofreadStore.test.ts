// ============================================================
// proofreadStore 单元测试
// 覆盖按小说隔离的结果键、持久化字段与错误处理动作
// ============================================================
import { describe, it, expect, beforeEach } from "vitest";
import { useProofreadStore, proofreadResultKey, flushProofreadResultWrites } from "../proofreadStore";
import { useNovelStore } from "../novelStore";
import type { ParagraphResult } from "../../types";

function makeResult(index: number, text: string): ParagraphResult {
	return { paragraphIndex: index, originalText: text, errors: [], status: "pending" };
}

describe("proofreadStore 小说隔离", () => {
	beforeEach(() => {
		useProofreadStore.getState().clearAllResults();
		useNovelStore.setState({ currentNovelId: "novel-a" });
	});

	it("不同小说的同名章节序号互不影响", () => {
		const store = useProofreadStore.getState();
		store.setResults(3, [makeResult(0, "A 的第一段")], "novel-a");
		store.setResults(3, [makeResult(0, "B 的第一段")], "novel-b");

		const results = useProofreadStore.getState().results;
		expect(results[proofreadResultKey("novel-a", 3)][0].originalText).toBe("A 的第一段");
		expect(results[proofreadResultKey("novel-b", 3)][0].originalText).toBe("B 的第一段");
	});

	it("未显式传 novelId 时写入当前小说的结果", () => {
		useProofreadStore.getState().updateParagraphResult(5, 0, { status: "checking" });
		const key = proofreadResultKey("novel-a", 5);
		expect(useProofreadStore.getState().results[key][0].status).toBe("checking");
	});

	it("持久化只包含结果，不含动画与高亮等瞬时状态", () => {
		useProofreadStore.getState().setApplyAnimation({
			chapterId: 3,
			paragraphIndex: 0,
			phase: "replacing",
		});
		// 写入有防抖，先立即落盘再校验
		flushProofreadResultWrites();
		const raw = localStorage.getItem("novel-proofreader-proofread-results");
		expect(raw).toBeTruthy();
		const parsed = JSON.parse(raw ?? "{}");
		expect(parsed.state).toHaveProperty("results");
		expect(parsed.state).not.toHaveProperty("applyAnimation");
	});
});
