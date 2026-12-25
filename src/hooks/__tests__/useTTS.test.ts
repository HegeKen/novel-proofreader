// ============================================================
// useTTS Hook 单元测试
// 用 renderHook 驱动朗读控制逻辑，mock 播放器与 TTS/AI 侧通道，
// 验证播放/暂停/停止、情感朗读流水线、取消与凭据校验
// ============================================================
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const ttsMock = vi.hoisted(() => {
	interface SentenceLike {
		index: number;
		paragraphIndex: number;
		text: string;
		isPlaying: boolean;
		isCompleted: boolean;
	}
	interface DialogueLike {
		character: string;
		text: string;
		paragraphIndex: number;
	}

	const ttsPlayers: MockTTSPlayer[] = [];
	const scriptPlayers: MockScriptTTSPlayer[] = [];

	class MockTTSPlayer {
		config: unknown;
		paused = false;
		sentences: SentenceLike[] = [];
		onUpdate?: (sentences: SentenceLike[]) => void;
		onComplete?: () => void;
		constructor(config: unknown) {
			this.config = config;
			ttsPlayers.push(this);
		}
		setOnUpdate = vi.fn((cb: (sentences: SentenceLike[]) => void) => {
			this.onUpdate = cb;
		});
		setOnComplete = vi.fn((cb: () => void) => {
			this.onComplete = cb;
		});
		updateConfig = vi.fn((config: unknown) => {
			this.config = config;
		});
		loadText = vi.fn(async (_textOrParagraphs: string | string[], _startParaIndex?: number) => {});
		play = vi.fn(async () => {});
		pause = vi.fn(() => {
			this.paused = true;
		});
		resume = vi.fn(() => {
			this.paused = false;
		});
		stop = vi.fn(() => {});
		skipToPrev = vi.fn(() => {});
		skipToNext = vi.fn(() => {});
		getPaused = vi.fn(() => this.paused);
		getCurrentIndex = vi.fn(() => 0);
		getCurrentParagraphIndex = vi.fn(() => 0);
	}

	class MockScriptTTSPlayer {
		config: unknown;
		paused = false;
		dialogues: DialogueLike[] = [];
		onUpdate?: () => void;
		onComplete?: () => void;
		constructor(config: unknown) {
			this.config = config;
			scriptPlayers.push(this);
		}
		setOnUpdate = vi.fn((cb: () => void) => {
			this.onUpdate = cb;
		});
		setOnComplete = vi.fn((cb: () => void) => {
			this.onComplete = cb;
		});
		addDialogueStream = vi.fn(
			async (_character: string, _text: string, _paragraphIndex: number, _prompt?: string, _speed?: number, _localSpeakerRefPath?: string) => {},
		);
		markStreamComplete = vi.fn(() => {});
		stop = vi.fn(() => {});
		pause = vi.fn(() => {
			this.paused = true;
		});
		resume = vi.fn(() => {
			this.paused = false;
		});
		getIsPaused = vi.fn(() => this.paused);
		skipToPrev = vi.fn(() => {});
		skipToNext = vi.fn(() => {});
		getCurrentIndex = vi.fn(() => 0);
		getCurrentParagraphIndex = vi.fn(() => 0);
		getDialogues = vi.fn(() => this.dialogues);
	}

	return { ttsPlayers, scriptPlayers, MockTTSPlayer, MockScriptTTSPlayer };
});

vi.mock("../../utils/ttsService", () => ({
	TTSPlayer: ttsMock.MockTTSPlayer,
	ScriptTTSPlayer: ttsMock.MockScriptTTSPlayer,
}));

const aiMocks = vi.hoisted(() => ({
	sendChatCompletion: vi.fn(),
	parseBatchParagraphEmotionResult: vi.fn(),
}));

vi.mock("../../utils/aiClient", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/aiClient")>();
	return {
		...actual,
		sendChatCompletion: aiMocks.sendChatCompletion,
		parseBatchParagraphEmotionResult: aiMocks.parseBatchParagraphEmotionResult,
	};
});

const localTtsMocks = vi.hoisted(() => ({
	isTauriRuntime: vi.fn(() => false),
	ensureLocalTtsReady: vi.fn(async () => ({ port: 18800, started_secs: 0 })),
	ensureVoiceDesignReady: vi.fn(async () => ({ port: 18801, started_secs: 0 })),
}));

vi.mock("../../utils/localTts", () => localTtsMocks);

const emotionMocks = vi.hoisted(() => ({
	analyzeParagraphLocally: vi.fn(),
	isLocalEmotionReady: vi.fn(),
}));

vi.mock("../../utils/localEmotionAnalysis", () => ({
	analyzeParagraphLocally: emotionMocks.analyzeParagraphLocally,
}));

vi.mock("../../utils/localEmotion", () => ({
	isLocalEmotionReady: emotionMocks.isLocalEmotionReady,
}));

const androidMocks = vi.hoisted(() => ({
	startTtsService: vi.fn().mockResolvedValue(undefined),
	stopTtsService: vi.fn().mockResolvedValue(undefined),
	updateTtsNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../utils/androidService", () => androidMocks);

// 隔离 IndexedDB：jsdom 未实现，安全存储初始化会抛错
vi.mock("../../utils/secureStorage", () => ({
	secureStorageSet: vi.fn(),
	secureStorageGet: vi.fn(() => ""),
	preloadSecureStorage: vi.fn(async () => {}),
}));

import { useTTS } from "../useTTS";
import type { ParagraphEmotionResult } from "../../utils/aiClient";
import type { TTSConfig } from "../../types";
import { useNovelStore } from "../../stores/novelStore";
import { useConfigStore } from "../../stores/configStore";
import { useCharacterStore } from "../../stores/characterStore";
import { useAIConfigStore } from "../../stores/aiConfigStore";
import { useUIStore } from "../../stores/uiStore";

const NOVEL_ID = "novel-1";

/** 等待微任务与定时器队列排空 */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** 写入当前章节（content 按换行切段） */
function setChapter(content = "第一段内容。\n第二段内容。", title = "第一章"): void {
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
				id: 1,
				title,
				startIndex: 0,
				endIndex: content.length,
				content,
			},
		],
		currentChapterIndex: 0,
	});
}

/** 合并更新 TTS 配置 */
function setTtsConfig(patch: Partial<TTSConfig>): void {
	useConfigStore.setState((state) => ({ ttsConfig: { ...state.ttsConfig, ...patch } }));
}

/** 构造一段情感分析结果 */
function makeEmotionResult(speaker: string, text: string): ParagraphEmotionResult {
	return {
		characters: [speaker],
		segments: [{ type: "dialogue", speaker, emotion: "平静", tone: "平静", text }],
	};
}

beforeEach(() => {
	ttsMock.ttsPlayers.length = 0;
	ttsMock.scriptPlayers.length = 0;
	aiMocks.sendChatCompletion.mockReset();
	aiMocks.parseBatchParagraphEmotionResult.mockReset();
	emotionMocks.analyzeParagraphLocally.mockReset();
	emotionMocks.isLocalEmotionReady.mockReset();
	emotionMocks.isLocalEmotionReady.mockResolvedValue(true);
	androidMocks.startTtsService.mockClear();
	androidMocks.stopTtsService.mockClear();
	androidMocks.updateTtsNotification.mockClear();
	localTtsMocks.isTauriRuntime.mockReturnValue(false);
	localTtsMocks.ensureLocalTtsReady.mockClear();
	localTtsMocks.ensureVoiceDesignReady.mockClear();

	setChapter();
	useConfigStore.setState((state) => ({
		ttsConfig: {
			...state.ttsConfig,
			provider: "local",
			localEmotionEnabled: false,
			localSpeakerTrackingEnabled: true,
			localRollingAnalysisEnabled: true,
			apiKey: "",
			characterVoices: {},
			voice: "冰糖",
			speed: 5,
		},
	}));
	useAIConfigStore.setState((state) => ({
		aiConfig: { ...state.aiConfig, apiKey: "" },
	}));
	useCharacterStore.setState({ novelCharacters: {}, novelEvents: {} });
	useUIStore.setState({ toastMessages: [] });
});

describe("useTTS 基础播放控制", () => {
	it("挂载但未开始朗读时不拉起朗读服务、不更新通知栏", () => {
		renderHook(() => useTTS());
		expect(androidMocks.startTtsService).not.toHaveBeenCalled();
		expect(androidMocks.updateTtsNotification).not.toHaveBeenCalled();
	});

	it("开始朗读后启动服务并同步通知栏标题", async () => {
		const { result } = renderHook(() => useTTS());

		await act(async () => {
			result.current.handleTTSToggle();
			await flush();
		});

		expect(androidMocks.startTtsService).toHaveBeenCalled();
		expect(androidMocks.updateTtsNotification).toHaveBeenCalledWith("第一章", true);
	});

	it("首次点击播放时创建播放器并加载非空段落", () => {
		const { result } = renderHook(() => useTTS());

		act(() => {
			result.current.handleTTSToggle();
		});

		const player = ttsMock.ttsPlayers[0];
		expect(player).toBeTruthy();
		expect(player.loadText).toHaveBeenCalledWith(["第一段内容。", "第二段内容。"]);
		expect(player.play).toHaveBeenCalled();
		expect(result.current.ttsPlaying).toBe(true);
		expect(androidMocks.startTtsService).toHaveBeenCalled();
	});

	it("播放中再次点击切换为暂停", () => {
		const { result } = renderHook(() => useTTS());

		act(() => {
			result.current.handleTTSToggle();
		});
		act(() => {
			result.current.handleTTSToggle();
		});

		expect(ttsMock.ttsPlayers[0].pause).toHaveBeenCalled();
		expect(result.current.ttsPlaying).toBe(false);
		expect(androidMocks.stopTtsService).toHaveBeenCalled();
	});

	it("暂停状态点击后继续播放", () => {
		const { result } = renderHook(() => useTTS());

		act(() => {
			result.current.handleTTSToggle();
		});
		const player = ttsMock.ttsPlayers[0];
		player.paused = true;
		act(() => {
			result.current.setTtsPlaying(false);
		});
		act(() => {
			result.current.handleTTSToggle();
		});

		expect(player.resume).toHaveBeenCalled();
		expect(result.current.ttsPlaying).toBe(true);
	});

	it("从指定段落开始播放", () => {
		const { result } = renderHook(() => useTTS());

		act(() => {
			result.current.startTTSFromParagraph(1);
		});

		const player = ttsMock.ttsPlayers[0];
		expect(player.loadText).toHaveBeenCalledWith(["第一段内容。", "第二段内容。"], 1);
		expect(player.play).toHaveBeenCalled();
		expect(result.current.ttsPlaying).toBe(true);
	});

	it("上一段/下一段转发给播放器", () => {
		const { result } = renderHook(() => useTTS());

		act(() => {
			result.current.handleTTSToggle();
		});
		const player = ttsMock.ttsPlayers[0];
		act(() => {
			result.current.handleTTSPrev();
			result.current.handleTTSNext();
		});

		expect(player.skipToPrev).toHaveBeenCalled();
		expect(player.skipToNext).toHaveBeenCalled();
	});

	it("停止会关闭播放器并复位所有播放状态", () => {
		const { result } = renderHook(() => useTTS());

		act(() => {
			result.current.handleTTSToggle();
		});
		const player = ttsMock.ttsPlayers[0];

		act(() => {
			result.current.handleTTSStop();
		});

		expect(player.stop).toHaveBeenCalled();
		expect(result.current.ttsPlaying).toBe(false);
		expect(result.current.ttsHighlightedPara).toBe(-1);
		expect(androidMocks.stopTtsService).toHaveBeenCalled();
	});

	it("本地引擎首次播放会预热常驻服务", async () => {
		localTtsMocks.isTauriRuntime.mockReturnValue(true);
		const { result } = renderHook(() => useTTS());

		await act(async () => {
			result.current.handleTTSToggle();
			await flush();
		});

		expect(localTtsMocks.ensureLocalTtsReady).toHaveBeenCalled();
	});
});

describe("useTTS 情感朗读凭据校验", () => {
	it("缺少凭据时提示并且不进入选择模式", () => {
		setTtsConfig({ provider: "cloud", apiKey: "", localEmotionEnabled: false });
		const toastSpy = vi.spyOn(useUIStore.getState(), "showToast");
		const { result } = renderHook(() => useTTS());

		act(() => {
			result.current.handleEnterStreamTTSSelectionMode();
		});

		expect(toastSpy).toHaveBeenCalledWith(expect.stringContaining("配置"), "warning");
		expect(result.current.isStreamTTSWaitingForStart).toBe(false);
		toastSpy.mockRestore();
	});

	it("具备本地情感模型时进入/退出流式选择模式", () => {
		setTtsConfig({ provider: "local", localEmotionEnabled: true });
		const { result } = renderHook(() => useTTS());

		act(() => {
			result.current.handleEnterStreamTTSSelectionMode();
		});
		expect(result.current.isStreamTTSWaitingForStart).toBe(true);

		act(() => {
			result.current.handleEnterStreamTTSSelectionMode();
		});
		expect(result.current.isStreamTTSWaitingForStart).toBe(false);
	});

	it("具备凭据时进入整段朗读选择模式", () => {
		setTtsConfig({ provider: "local", localEmotionEnabled: true });
		const { result } = renderHook(() => useTTS());

		act(() => {
			result.current.handleEnterBatchTTSSelectionMode();
		});

		expect(result.current.isBatchTTSWaitingForStart).toBe(true);
	});
});

describe("useTTS 情感朗读流水线", () => {
	it("逐段情感分析后按角色入队并标记流结束", async () => {
		setTtsConfig({ provider: "local", localEmotionEnabled: true });
		useCharacterStore.setState({
			novelCharacters: {
				[NOVEL_ID]: [{ id: "char-1", name: "小明", gender: "male", localVoiceRefPath: "/tts/characters/novel-1/char-1.wav" }],
			},
		});
		emotionMocks.analyzeParagraphLocally.mockImplementation(async (text: string) =>
			makeEmotionResult("小明", text),
		);
		const { result } = renderHook(() => useTTS());

		await act(async () => {
			await result.current.handleEnhancedChapterTTS();
		});

		const script = ttsMock.scriptPlayers[0];
		expect(script).toBeTruthy();
		expect(script.addDialogueStream).toHaveBeenCalledTimes(2);
		expect(script.addDialogueStream).toHaveBeenNthCalledWith(
			1,
			"小明",
			"第一段内容。",
			0,
			undefined,
			undefined,
			"/tts/characters/novel-1/char-1.wav",
		);
		expect(script.markStreamComplete).toHaveBeenCalled();
		expect(result.current.paragraphEmotionCache.size).toBe(2);
		const tracker = emotionMocks.analyzeParagraphLocally.mock.calls[0][3];
		expect(tracker).toBeDefined();
		expect(emotionMocks.analyzeParagraphLocally.mock.calls[1][3]).toBe(tracker);
	});

	it("关闭角色追踪时不再向本地分析传递共享状态", async () => {
		setTtsConfig({
			provider: "local",
			localEmotionEnabled: true,
			localSpeakerTrackingEnabled: false,
		});
		emotionMocks.analyzeParagraphLocally.mockImplementation(async (text: string) =>
			makeEmotionResult("小明", text),
		);
		const { result } = renderHook(() => useTTS());

		await act(async () => {
			await result.current.handleEnhancedChapterTTS();
		});

		expect(emotionMocks.analyzeParagraphLocally).toHaveBeenCalledTimes(2);
		for (const call of emotionMocks.analyzeParagraphLocally.mock.calls) {
			expect(call[3]).toBeUndefined();
		}
	});

	it("分析途中停止不会提交缓存", async () => {
		setTtsConfig({ provider: "local", localEmotionEnabled: true });
		let resolveAnalysis!: (value: ParagraphEmotionResult | null) => void;
		emotionMocks.analyzeParagraphLocally.mockImplementation(
			() =>
				new Promise<ParagraphEmotionResult | null>((resolve) => {
					resolveAnalysis = resolve;
				}),
		);
		const { result } = renderHook(() => useTTS());

		let run!: Promise<void>;
		await act(async () => {
			run = result.current.handleEnhancedChapterTTS();
			await flush();
		});
		expect(ttsMock.scriptPlayers).toHaveLength(1);
		const script = ttsMock.scriptPlayers[0];

		act(() => {
			result.current.handleTTSStop();
		});
		await act(async () => {
			resolveAnalysis(makeEmotionResult("小明", "第一段内容。"));
			await run;
		});

		expect(script.stop).toHaveBeenCalled();
		expect(script.markStreamComplete).not.toHaveBeenCalled();
		expect(result.current.paragraphEmotionCache.size).toBe(0);
	});

	it("本地滚动预分析在首批四段后即开始入队", async () => {
		setChapter(Array.from({ length: 9 }, (_, index) => `第${index + 1}段。`).join("\n"));
		setTtsConfig({
			provider: "local",
			localEmotionEnabled: true,
			localSpeakerTrackingEnabled: false,
			localRollingAnalysisEnabled: true,
		});
		let releaseRolling!: () => void;
		emotionMocks.analyzeParagraphLocally.mockImplementation(async (text: string) => {
			if (text === "第5段。") {
				await new Promise<void>((resolve) => {
					releaseRolling = resolve;
				});
			}
			return makeEmotionResult("小明", text);
		});
		const { result } = renderHook(() => useTTS());

		let run!: Promise<void>;
		await act(async () => {
			run = result.current.handleBatchEnhancedChapterTTS(0);
			await flush();
		});

		const script = ttsMock.scriptPlayers[0];
		expect(emotionMocks.analyzeParagraphLocally).toHaveBeenCalledTimes(5);
		expect(script.addDialogueStream).toHaveBeenCalledTimes(4);
		expect(script.markStreamComplete).not.toHaveBeenCalled();

		await act(async () => {
			releaseRolling();
			await run;
		});
		expect(emotionMocks.analyzeParagraphLocally).toHaveBeenCalledTimes(9);
		expect(script.addDialogueStream).toHaveBeenCalledTimes(9);
		expect(script.markStreamComplete).toHaveBeenCalled();
	});

	it("关闭滚动预分析时仍等待本地全章分析完成", async () => {
		setChapter(Array.from({ length: 6 }, (_, index) => `第${index + 1}段。`).join("\n"));
		setTtsConfig({
			provider: "local",
			localEmotionEnabled: true,
			localSpeakerTrackingEnabled: false,
			localRollingAnalysisEnabled: false,
		});
		let releaseLast!: () => void;
		emotionMocks.analyzeParagraphLocally.mockImplementation(async (text: string) => {
			if (text === "第6段。") {
				await new Promise<void>((resolve) => {
					releaseLast = resolve;
				});
			}
			return makeEmotionResult("小明", text);
		});
		const { result } = renderHook(() => useTTS());

		let run!: Promise<void>;
		await act(async () => {
			run = result.current.handleBatchEnhancedChapterTTS(0);
			await flush();
		});

		const script = ttsMock.scriptPlayers[0];
		expect(emotionMocks.analyzeParagraphLocally).toHaveBeenCalledTimes(6);
		expect(script.addDialogueStream).not.toHaveBeenCalled();

		await act(async () => {
			releaseLast();
			await run;
		});
		expect(script.addDialogueStream).toHaveBeenCalledTimes(6);
		expect(script.markStreamComplete).toHaveBeenCalled();
	});

	it("整段朗读使用 AI 批量分析结果逐段入队", async () => {
		setTtsConfig({ provider: "local", localEmotionEnabled: false });
		useAIConfigStore.setState((state) => ({
			aiConfig: { ...state.aiConfig, apiKey: "sk-test" },
		}));
		aiMocks.sendChatCompletion.mockResolvedValue("{}");
		aiMocks.parseBatchParagraphEmotionResult.mockReturnValue(
			new Map([[0, makeEmotionResult("小明", "第一段内容。")]]),
		);
		const { result } = renderHook(() => useTTS());

		await act(async () => {
			await result.current.handleBatchEnhancedChapterTTS(0);
		});

		expect(aiMocks.sendChatCompletion).toHaveBeenCalledTimes(1);
		const script = ttsMock.scriptPlayers[0];
		expect(script.addDialogueStream).toHaveBeenCalledTimes(2);
		// 第 1 段有情感结果 → 按角色；第 2 段无结果 → 旁白兜底
		expect(script.addDialogueStream).toHaveBeenNthCalledWith(2, "旁白", "第二段内容。", 1, undefined, undefined, undefined);
		expect(script.markStreamComplete).toHaveBeenCalled();
	});

	it("整段分析结果为空时提示失败并退出", async () => {
		setTtsConfig({ provider: "local", localEmotionEnabled: false });
		useAIConfigStore.setState((state) => ({
			aiConfig: { ...state.aiConfig, apiKey: "sk-test" },
		}));
		aiMocks.sendChatCompletion.mockResolvedValue("{}");
		aiMocks.parseBatchParagraphEmotionResult.mockReturnValue(new Map());
		const toastSpy = vi.spyOn(useUIStore.getState(), "showToast");
		const { result } = renderHook(() => useTTS());

		await act(async () => {
			await result.current.handleBatchEnhancedChapterTTS(0);
		});

		expect(toastSpy).toHaveBeenCalledWith(expect.stringContaining("情感分析失败"), "error");
		expect(result.current.isStreamTTSPlaying).toBe(false);
		expect(ttsMock.scriptPlayers[0].markStreamComplete).not.toHaveBeenCalled();
		toastSpy.mockRestore();
	});
});
