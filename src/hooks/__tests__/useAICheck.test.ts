// ============================================================
// useAICheck Hook 单元测试
// 用 renderHook 驱动校对流程，隔离网络请求，验证批次切分、
// 并发上限、取消传播、状态流转与错误落盘
// ============================================================
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const aiMocks = vi.hoisted(() => ({
	sendChatCompletionAuto: vi.fn(),
}));

vi.mock("../../utils/aiClient", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/aiClient")>();
	return { ...actual, sendChatCompletionAuto: aiMocks.sendChatCompletionAuto };
});

const serviceMocks = vi.hoisted(() => ({
	startProofreadService: vi.fn().mockResolvedValue(undefined),
	stopProofreadService: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../utils/androidService", () => serviceMocks);

// 隔离 IndexedDB：jsdom 未实现，安全存储初始化会抛错
vi.mock("../../utils/secureStorage", () => ({
	secureStorageSet: vi.fn(),
	secureStorageGet: vi.fn(() => ""),
	preloadSecureStorage: vi.fn(async () => {}),
}));

import { useAICheck } from "../useAICheck";
import { useNovelStore } from "../../stores/novelStore";
import { useConfigStore } from "../../stores/configStore";
import { useProofreadStore, proofreadResultKey } from "../../stores/proofreadStore";
import { useProofreadMetaStore } from "../../stores/proofreadMetaStore";
import { useCharacterStore } from "../../stores/characterStore";

const NOVEL_ID = "novel-1";
const CHAPTER_ID = 7;

/** 写入当前章节（content 按换行切段） */
function setChapter(content: string): void {
	useNovelStore.setState({
		novels: [
			{
				id: NOVEL_ID,
				name: "测试小说",
				fullText: content,
				importedAt: 0,
				chapters: [],
			},
		],
		currentNovelId: NOVEL_ID,
		chapters: [
			{
				id: CHAPTER_ID,
				title: "第一章",
				startIndex: 0,
				endIndex: content.length,
				content,
			},
		],
		currentChapterIndex: 0,
	});
}

/** 设置并发配置 */
function setParallel(enable: boolean, max: number): void {
	useConfigStore.setState((state) => ({
		proofreadConfig: {
			...state.proofreadConfig,
			enableParallelProcessing: enable,
			maxConcurrentBatches: max,
		},
	}));
}

/** 等待微任务与定时器队列排空 */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** 读取指定段落的校对结果 */
function paragraphOf(index: number) {
	const novelId = useNovelStore.getState().currentNovelId;
	return useProofreadStore.getState().results[proofreadResultKey(novelId, CHAPTER_ID)]?.[index];
}

beforeEach(() => {
	aiMocks.sendChatCompletionAuto.mockReset();
	serviceMocks.startProofreadService.mockClear();
	serviceMocks.stopProofreadService.mockClear();
	useProofreadStore.getState().clearAllResults();
	useProofreadMetaStore.setState({ dictionary: {} });
	useCharacterStore.setState({ novelCharacters: {}, novelEvents: {} });
	setParallel(true, 4);
	setChapter("第一段内容够长了吧。\n第二段内容够长了吧。\n第三段内容够长了吧。\n第四段内容够长了吧。");
});

afterEach(() => {
	useProofreadStore.getState().clearAllResults();
});

describe("useAICheck 段落模式", () => {
	it("两两配对发送请求，成功后标记所有段落完成", async () => {
		aiMocks.sendChatCompletionAuto.mockResolvedValue("[]");
		const onLineChecking = vi.fn();
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkChapter("line", 0, onLineChecking);
		});

		// 4 个非空段落 → 2 次双段落请求
		expect(aiMocks.sendChatCompletionAuto).toHaveBeenCalledTimes(2);
		expect(paragraphOf(0)?.status).toBe("done");
		expect(paragraphOf(3)?.status).toBe("done");
		// 结束时清除单行检测状态
		expect(onLineChecking).toHaveBeenLastCalledWith(null);
		expect(serviceMocks.stopProofreadService).toHaveBeenCalled();
	});

	it("startFrom 之前的段落直接标记完成且不参与请求", async () => {
		aiMocks.sendChatCompletionAuto.mockResolvedValue("[]");
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkChapter("line", 2);
		});

		expect(aiMocks.sendChatCompletionAuto).toHaveBeenCalledTimes(1);
		expect(paragraphOf(0)?.status).toBe("done");
		expect(paragraphOf(1)?.status).toBe("done");
		expect(paragraphOf(2)?.status).toBe("done");
		expect(paragraphOf(3)?.status).toBe("done");
	});

	it("过短段落跳过请求直接完成", async () => {
		setChapter("好。\n第二段内容够长了吧。");
		aiMocks.sendChatCompletionAuto.mockResolvedValue("[]");
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkChapter("line");
		});

		// 第 1 段过短不请求，仅第 2 段单独请求
		expect(aiMocks.sendChatCompletionAuto).toHaveBeenCalledTimes(1);
		expect(paragraphOf(0)?.status).toBe("done");
		expect(paragraphOf(1)?.status).toBe("done");
	});

	it("并发上限为 1 时逐个发送请求", async () => {
		setChapter(
			[
				"第一段内容够长了吧。",
				"第二段内容够长了吧。",
				"第三段内容够长了吧。",
				"第四段内容够长了吧。",
				"第五段内容够长了吧。",
				"第六段内容够长了吧。",
				"第七段内容够长了吧。",
				"第八段内容够长了吧。",
			].join("\n"),
		);
		setParallel(true, 1);
		const pending: Array<(value: string) => void> = [];
		aiMocks.sendChatCompletionAuto.mockImplementation(
			() => new Promise<string>((resolve) => pending.push(resolve)),
		);

		const { result } = renderHook(() => useAICheck());
		let run!: Promise<void>;

		await act(async () => {
			run = result.current.checkChapter("line");
			await flush();
		});

		// 第一个请求尚未返回，第二次请求不得发出
		expect(aiMocks.sendChatCompletionAuto).toHaveBeenCalledTimes(1);

		await act(async () => {
			// 逐个放行请求，直到 4 个配对任务全部完成
			let guard = 0;
			while (guard < 8) {
				pending.shift()?.("[]");
				await flush();
				guard++;
			}
			await run;
		});

		expect(aiMocks.sendChatCompletionAuto).toHaveBeenCalledTimes(4);
		expect(paragraphOf(7)?.status).toBe("done");
	});
});

describe("useAICheck 章节模式", () => {
	it("按字符数切分批次并标记段落完成", async () => {
		// 两个超过 450 字的段落 → 各自成为一批
		setChapter(`${"甲".repeat(300)}\n${"乙".repeat(300)}`);
		aiMocks.sendChatCompletionAuto.mockResolvedValue("[]");
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkChapter("chapter");
		});

		expect(aiMocks.sendChatCompletionAuto).toHaveBeenCalledTimes(2);
		expect(paragraphOf(0)?.status).toBe("done");
		expect(paragraphOf(1)?.status).toBe("done");
	});

	it("请求失败时把网络错误写入段落", async () => {
		setChapter("第一段内容够长了吧。\n第二段内容够长了吧。");
		aiMocks.sendChatCompletionAuto.mockRejectedValue(new Error("网络炸了"));
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkChapter("chapter");
		});

		const para = paragraphOf(0);
		expect(para?.status).toBe("error");
		expect(para?.errorMessage).toBe("网络炸了");
		expect(para?.errors[0]?.errorType).toBe("network");
	});
});

describe("useAICheck 取消", () => {
	it("cancelCheck 中断进行中的请求并把段落重置为 pending", async () => {
		setChapter("第一段内容够长了吧。\n第二段内容够长了吧。");
		let capturedSignal: AbortSignal | undefined;
		aiMocks.sendChatCompletionAuto.mockImplementation(
			(_messages: unknown, _aiConfig: unknown, _localConfig: unknown, signal?: AbortSignal) => {
				capturedSignal = signal;
				return new Promise<string>((_resolve, reject) => {
					signal?.addEventListener("abort", () =>
						reject(new DOMException("aborted", "AbortError")),
					);
				});
			},
		);

		const { result } = renderHook(() => useAICheck());
		let run!: Promise<void>;

		await act(async () => {
			run = result.current.checkChapter("line");
			await flush();
		});

		expect(paragraphOf(0)?.status).toBe("checking");

		await act(async () => {
			result.current.cancelCheck();
			await run;
		});

		expect(capturedSignal?.aborted).toBe(true);
		// 取消后不残留 checking，也不写入错误
		expect(paragraphOf(0)?.status).toBe("pending");
		expect(paragraphOf(1)?.status).toBe("pending");
		expect(paragraphOf(0)?.errors).toHaveLength(0);
	});
});

describe("useAICheck 单行校对", () => {
	it("成功时标记 done 并清理单行检测状态", async () => {
		setChapter("第一段内容够长了吧。\n\n第三段内容够长了吧。");
		aiMocks.sendChatCompletionAuto.mockResolvedValue("[]");
		const setSingleCheckingLine = vi.fn();
		const onComplete = vi.fn();
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkSingleLine(2, setSingleCheckingLine, onComplete);
		});

		expect(aiMocks.sendChatCompletionAuto).toHaveBeenCalledTimes(1);
		expect(paragraphOf(2)?.status).toBe("done");
		expect(setSingleCheckingLine).toHaveBeenLastCalledWith(null);
		expect(onComplete).toHaveBeenCalled();
	});

	it("空段落不发请求，直接回调完成", async () => {
		setChapter("第一段内容够长了吧。\n\n第三段内容够长了吧。");
		const setSingleCheckingLine = vi.fn();
		const onComplete = vi.fn();
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkSingleLine(1, setSingleCheckingLine, onComplete);
		});

		expect(aiMocks.sendChatCompletionAuto).not.toHaveBeenCalled();
		expect(setSingleCheckingLine).toHaveBeenCalledWith(null);
		expect(onComplete).toHaveBeenCalled();
	});

	it("越界索引不发请求", async () => {
		const setSingleCheckingLine = vi.fn();
		const onComplete = vi.fn();
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkSingleLine(99, setSingleCheckingLine, onComplete);
		});

		expect(aiMocks.sendChatCompletionAuto).not.toHaveBeenCalled();
		expect(onComplete).toHaveBeenCalled();
	});

	it("请求失败时写入 error 状态", async () => {
		setChapter("第一段内容够长了吧。");
		aiMocks.sendChatCompletionAuto.mockRejectedValue(new Error("请求超时"));
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkSingleLine(0, vi.fn());
		});

		expect(paragraphOf(0)?.status).toBe("error");
		expect(paragraphOf(0)?.errorMessage).toBe("请求超时");
	});

	it("取消导致的中断不写入错误状态", async () => {
		setChapter("第一段内容够长了吧。");
		aiMocks.sendChatCompletionAuto.mockRejectedValue(
			new DOMException("aborted", "AbortError"),
		);
		const { result } = renderHook(() => useAICheck());

		await act(async () => {
			await result.current.checkSingleLine(0, vi.fn());
		});

		expect(paragraphOf(0)?.status).toBe("pending");
		expect(paragraphOf(0)?.errorMessage).toBeUndefined();
	});
});
