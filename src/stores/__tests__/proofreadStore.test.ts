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

	it("段落索引与数组下标对齐，更新原始索引不会产生重复或错位结果", () => {
		const store = useProofreadStore.getState();
		store.setResults(3, [makeResult(3, "第一段"), makeResult(5, "第二段")], "novel-a");
		const key = proofreadResultKey("novel-a", 3);
		let list = useProofreadStore.getState().results[key];
		expect(list).toHaveLength(6);
		expect(list[3].originalText).toBe("第一段");
		expect(list[5].originalText).toBe("第二段");

		useProofreadStore.getState().updateParagraphResult(3, 5, { status: "done" }, "novel-a");
		list = useProofreadStore.getState().results[key];
		expect(list[3].originalText).toBe("第一段");
		expect(list[3].status).toBe("pending");
		expect(list[5].originalText).toBe("第二段");
		expect(list[5].status).toBe("done");
		expect(list.filter((r) => r.status === "done")).toHaveLength(1);
	});

	it("启动清理时规范化历史重复结果，按 paragraphIndex 保留最后一条", () => {
		const key = proofreadResultKey("novel-a", 7);
		useProofreadStore.setState({
			results: {
				[key]: [
					{ ...makeResult(3, "第一段"), status: "done" },
					{ ...makeResult(5, "第二段"), status: "done" },
					{ ...makeResult(3, "第一段"), status: "pending" },
				],
			},
		});
		useProofreadStore.getState().resetStaleCheckingStatuses();
		const list = useProofreadStore.getState().results[key];
		expect(list).toHaveLength(6);
		expect(list[3].status).toBe("pending");
		expect(list[5].status).toBe("done");
	});
});
