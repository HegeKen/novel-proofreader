import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNovelStore } from "../stores/novelStore";
import { useConfigStore } from "../stores/configStore";
import { useCharacterStore } from "../stores/characterStore";
import { useAIConfigStore } from "../stores/aiConfigStore";
import { useUIStore } from "../stores/uiStore";
import { getNonEmptyParagraphs } from "../utils/chapterSplit";
import { TTSPlayer, ScriptTTSPlayer, type TTSSentence } from "../utils/ttsService";
import {
	sendChatCompletion,
	detectProvider,
	READING_MODE_TTS_ENHANCE_SYSTEM_PROMPT,
	READING_MODE_BATCH_TTS_ENHANCE_SYSTEM_PROMPT,
	buildReadingModeTTSEnhanceUserPrompt,
	buildReadingModeBatchTTSEnhanceUserPrompt,
	parseBatchParagraphEmotionResult,
	type ParagraphEmotionResult,
	type ChatMessage,
} from "../utils/aiClient";
import { logger, clipForLog } from "../utils/logger";
import { startTtsService, stopTtsService, updateTtsNotification } from "../utils/androidService";
import { ensureLocalTtsReady, ensureVoiceDesignReady, isTauriRuntime } from "../utils/localTts";
import { analyzeParagraphLocally } from "../utils/localEmotionAnalysis";
import { LocalSpeakerTracker } from "../utils/emotionAnalysis";
import { isLocalEmotionReady } from "../utils/localEmotion";
import { buildVoiceDesignInstruction, externalVoiceForGender } from "../utils/ttsVoice";

// 本地整段朗读每次只预分析少量段落，首批完成即可开始合成与播放
const LOCAL_ROLLING_ANALYSIS_WINDOW = 4;

export function useTTS() {
	const chapters = useNovelStore((s) => s.chapters);
	const currentChapterIndex = useNovelStore((s) => s.currentChapterIndex);
	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const getCharacters = useCharacterStore((s) => s.getCharacters);
	const getEvents = useCharacterStore((s) => s.getEvents);
	const ttsConfig = useConfigStore((s) => s.ttsConfig);
	// 本地朗读不依赖 MiMo API Key；云端朗读仍需配置
	const hasTtsCredentials = ttsConfig.provider !== "cloud" || !!ttsConfig.apiKey;
	// 本地情感分析开启后，段落情绪标注不再依赖 AI API Key
	const localEmotionEnabled = ttsConfig.localEmotionEnabled === true;
	const ttsCredentialHint = ttsConfig.provider === "cloud"
		? localEmotionEnabled
			? "TTS API Key"
			: "AI 与 TTS API Key"
		: localEmotionEnabled
			? "本地情感模型（设置 → 语音朗读 → 情感分析）"
			: "AI 模型";
	const promptConfig = useConfigStore((s) => s.promptConfig);
	const aiConfig = useAIConfigStore((s) => s.aiConfig);

	// 获取当前生效的 AI API Key：优先用 aiConfig.apiKey，
	// 兜底从 apiKeyMap/secureStorage 按 provider 取（重启后 aiConfig.apiKey 会被 persist 清空）
	const getEffectiveAiApiKey = useCallback((): string => {
		if (aiConfig.apiKey) return aiConfig.apiKey;
		const provider = detectProvider(aiConfig.baseURL);
		return useAIConfigStore.getState().getApiKeyForProvider(provider);
	}, [aiConfig.apiKey, aiConfig.baseURL]);

	/** 是否具备情感分析能力：本地模型 或 AI API Key */
	const hasEmotionAnalyzer = localEmotionEnabled || !!getEffectiveAiApiKey();

	/** 开始朗读前确认情感分析可用（本地模式检查模型是否已下载） */
	const ensureEmotionAnalyzerReady = useCallback(async (): Promise<boolean> => {
		if (localEmotionEnabled) {
			const ready = await isLocalEmotionReady();
			if (!ready) {
				useUIStore.getState().showToast(
					"本地情感模型未下载：请前往「设置 → 语音朗读 → 情感分析」下载模型",
					"warning",
					7000,
				);
			}
			return ready;
		}
		if (!getEffectiveAiApiKey()) {
			useUIStore.getState().showToast(
				"请先在设置中配置 AI 模型，或在「语音朗读 → 情感分析」启用本地离线模型",
				"warning",
				7000,
			);
			return false;
		}
		return true;
	}, [localEmotionEnabled, getEffectiveAiApiKey]);

	const [ttsPlaying, setTtsPlaying] = useState(false);
	const [ttsHighlightedPara, setTtsHighlightedPara] = useState(-1);
	const [ttsSentences, setTtsSentences] = useState<TTSSentence[]>([]);
	const [isStreamTTSPlaying, setIsStreamTTSPlaying] = useState(false);
	const [enhancedTTSPreparing, setEnhancedTTSPreparing] = useState(false);
	const [isStreamTTSWaitingForStart, setIsStreamTTSWaitingForStart] = useState(false);
	const [isBatchTTSWaitingForStart, setIsBatchTTSWaitingForStart] = useState(false);
	const [batchTTSPreparing, setBatchTTSPreparing] = useState(false);
	const [currentPlayingCharacter, setCurrentPlayingCharacter] = useState<string | undefined>(undefined);
	const [paragraphEmotionCache, setParagraphEmotionCache] = useState<Map<string, ParagraphEmotionResult>>(new Map());
	const [remainingSeconds, setRemainingSeconds] = useState(0);
	const [streamElapsedSeconds, setStreamElapsedSeconds] = useState(0);

	const ttsPlayerRef = useRef<TTSPlayer | null>(null);
	const scriptTTSRef = useRef<ScriptTTSPlayer | null>(null);
	const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const totalDurationRef = useRef(0);
	const isStreamActiveRef = useRef(false); // 同步标记：情感朗读是否仍在运行，用于阻断异步循环
	const streamElapsedRef = useRef(0); // 流式/整段朗读已播放时长（秒），暂停期间不累计

	// 计算文本的预计朗读时长（秒）
	const calculateDuration = useCallback((text: string): number => {
		const speed = ttsConfig.speed || 5;
		// 贴近现实语速：5=日常对话约220字/分钟，3=抒情叙述约160字/分钟，7=激动急切约280字/分钟
		const baseWpm = 220;
		const adjustedWpm = Math.round(baseWpm * (speed / 5));
		const charCount = text.length;
		const avgCharsPerWord = 2.5;
		const wordCount = charCount / avgCharsPerWord;
		return Math.max(1, Math.round((wordCount / adjustedWpm) * 60));
	}, [ttsConfig.speed]);

	// 计算总时长（存储到 ref）
	const updateTotalDuration = useCallback(() => {
		if (!ttsSentences.length) {
			totalDurationRef.current = 0;
			return;
		}

		const currentIndex = ttsPlayerRef.current?.getCurrentIndex() ?? 0;
		let total = 0;

		ttsSentences.forEach((sentence, index) => {
			if (index >= currentIndex) {
				total += calculateDuration(sentence.text);
			}
		});

		totalDurationRef.current = total;
	}, [ttsSentences, calculateDuration]);

	// 每秒更新剩余时长
	useEffect(() => {
		if (!ttsPlaying && !isStreamTTSPlaying) {
			if (timerRef.current) {
				clearInterval(timerRef.current);
				timerRef.current = null;
			}
			totalDurationRef.current = 0;
			return;
		}

		// 初始化总时长
		updateTotalDuration();

		timerRef.current = setInterval(() => {
			// 每秒递减剩余时长
			setRemainingSeconds(prev => {
				if (prev <= 0) {
					return 0;
				}
				return prev - 1;
			});
		}, 1000);

		return () => {
			if (timerRef.current) {
				clearInterval(timerRef.current);
				timerRef.current = null;
			}
		};
	}, [ttsPlaying, isStreamTTSPlaying, updateTotalDuration]);

	// 句子变化时重新计算总时长并更新剩余时长
	useEffect(() => {
		if (ttsPlaying || isStreamTTSPlaying) {
			updateTotalDuration();
			setRemainingSeconds(totalDurationRef.current);
		}
	}, [ttsSentences, ttsPlaying, isStreamTTSPlaying, updateTotalDuration]);

	// 播放状态变化时初始化剩余时长
	useEffect(() => {
		if (ttsPlaying || isStreamTTSPlaying) {
			updateTotalDuration();
			setRemainingSeconds(totalDurationRef.current);
		}
	}, [ttsPlaying, isStreamTTSPlaying, updateTotalDuration]);

	// 流式/整段朗读（长时间任务）已播放时长计时：每秒 +1，暂停期间不累计
	useEffect(() => {
		if (!isStreamTTSPlaying) {
			if (streamElapsedRef.current !== 0) {
				streamElapsedRef.current = 0;
				setStreamElapsedSeconds(streamElapsedRef.current);
			}
			return;
		}
		const interval = setInterval(() => {
			if (scriptTTSRef.current?.getIsPaused()) {
				return; // 暂停期间不计时
			}
			streamElapsedRef.current += 1;
			setStreamElapsedSeconds(streamElapsedRef.current);
		}, 1000);
		return () => clearInterval(interval);
	}, [isStreamTTSPlaying]);

	const chapter = chapters[currentChapterIndex];
	const paragraphs = useMemo(() => {
		return chapter
			? getNonEmptyParagraphs(chapter.content)
			: [];
	}, [chapter]);

	const getVoiceForCharacter = useCallback((characterName: string): string => {
		if (!currentNovelId) {
			return ttsConfig.provider === "external"
				? externalVoiceForGender(ttsConfig)
				: ttsConfig.voice || "冰糖";
		}
		const characters = getCharacters(currentNovelId);
		let matched = characters.find((c) => c.name.toLowerCase() === characterName.toLowerCase());
		if (!matched) {
			matched = characters.find((c) => c.aliases?.some(alias => alias.toLowerCase() === characterName.toLowerCase()));
		}
		if (ttsConfig.provider === "external") {
			return externalVoiceForGender(ttsConfig, matched?.gender);
		}
		return matched?.voice || ttsConfig.voice || "冰糖";
	}, [currentNovelId, getCharacters, ttsConfig]);

	const getVoiceDesignPromptForCharacter = useCallback((characterName: string): string | undefined => {
		if (!currentNovelId) return undefined;
		const characters = getCharacters(currentNovelId);
		let matched = characters.find((c) => c.name.toLowerCase() === characterName.toLowerCase());
		if (!matched) {
			matched = characters.find((c) => c.aliases?.some(alias => alias.toLowerCase() === characterName.toLowerCase()));
		}
		if (!matched) return undefined;
		// 有音色设计时补充性别、年龄与方言信息，使用 voicedesign 模型；
		// 只有 dialect 没有 voiceDesignPrompt → 返回 undefined，走普通 TTS 模型 + 音频标签
		return buildVoiceDesignInstruction(matched);
	}, [currentNovelId, getCharacters]);

	const getLocalSpeakerRefPathForCharacter = useCallback((characterName: string): string | undefined => {
		if (!currentNovelId) return undefined;
		const characters = getCharacters(currentNovelId);
		let matched = characters.find((c) => c.name.toLowerCase() === characterName.toLowerCase());
		if (!matched) {
			matched = characters.find((c) => c.aliases?.some(alias => alias.toLowerCase() === characterName.toLowerCase()));
		}
		return matched?.localVoiceRefPath;
	}, [currentNovelId, getCharacters]);

	const getDialectForCharacter = useCallback((characterName: string): string | undefined => {
		if (!currentNovelId) return undefined;
		const characters = getCharacters(currentNovelId);
		let matched = characters.find((c) => c.name.toLowerCase() === characterName.toLowerCase());
		if (!matched) {
			matched = characters.find((c) => c.aliases?.some(alias => alias.toLowerCase() === characterName.toLowerCase()));
		}
		return matched?.dialect;
	}, [currentNovelId, getCharacters]);

	/** 根据角色 dialect 合并到文本开头的标签中 */
	const applyDialectLabel = useCallback((speaker: string, text: string): string => {
		const dialect = getDialectForCharacter(speaker);
		if (!dialect) return text;
		// 如果已有相同方言标签则不重复添加
		if (text.startsWith(`(${dialect},`) || text.startsWith(`(${dialect})`)) return text;
		// 解析开头的 (标签) 并合并方言进去
		const match = text.match(/^\(([^)]+)\)/);
		if (match) {
			// (标签1,标签2) → (方言,标签1,标签2)
			return `(${dialect},${match[1]})${text.slice(match[0].length)}`;
		}
		// 没有标签，直接添加 (方言)
		return `(${dialect})${text}`;
	}, [getDialectForCharacter]);

	const analyzeParagraphEmotion = useCallback(async (
		paraIndex: number,
		paraText: string,
		allParagraphs: string[],
		speakerTracker?: LocalSpeakerTracker,
	): Promise<ParagraphEmotionResult | null> => {
		const configuredCharacters = currentNovelId ? getCharacters(currentNovelId).map(c => ({
			name: c.name,
			aliases: c.aliases || [],
			voice: c.voice,
			role: c.role,
			relationTerms: c.relationTerms || [],
			dialect: c.dialect,
		})) : [];

		// 本地情感分析：完全离线，不依赖 AI Key；用前两段作为上文（与模型训练时的双句输入一致）
		if (localEmotionEnabled) {
			const contextBefore = allParagraphs.slice(Math.max(0, paraIndex - 2), paraIndex).join("\n");
			return analyzeParagraphLocally(paraText, contextBefore, configuredCharacters, speakerTracker);
		}

		const effectiveKey = getEffectiveAiApiKey();
		if (!effectiveKey) return null;
		const contextBefore = paraIndex > 0 ? allParagraphs[paraIndex - 1] : '';
		const contextAfter = paraIndex < allParagraphs.length - 1 ? allParagraphs[paraIndex + 1] : '';

		const currentChapter = chapters[currentChapterIndex];
		const chapterTitle = currentChapter?.title || '';

		const relevantEvents = currentNovelId ? getEvents(currentNovelId).filter(evt => {
			if (!evt.chapter || !chapterTitle) return false;
			const eventChapterName = evt.chapter.replace(/^第[\d一二三四五六七八九十百千万零〇]+卷[·\s]?/, "").trim();
			const chapterDotIndex = chapterTitle.indexOf("·");
			const currentChapterName = chapterDotIndex > 0 ? chapterTitle.slice(chapterDotIndex + 1).trim() : chapterTitle;
			// 章节名匹配
			const chapterMatched = eventChapterName.includes(currentChapterName) || currentChapterName.includes(eventChapterName);
			if (!chapterMatched) return false;
			// 若事件记录了所属卷，且当前章节属于某卷，则卷也必须匹配（避免跨卷同名章节误匹配）
			if (evt.volume) {
				const currentVolume = chapterDotIndex > 0 ? chapterTitle.slice(0, chapterDotIndex).trim() : "";
				if (currentVolume && !evt.volume.includes(currentVolume) && !currentVolume.includes(evt.volume)) {
					return false;
				}
			}
			return true;
		}).slice(0, 10) : [];

		try {
			const messages: ChatMessage[] = [
				{ role: 'system', content: promptConfig.readingModeTts || READING_MODE_TTS_ENHANCE_SYSTEM_PROMPT },
				{ role: 'user', content: buildReadingModeTTSEnhanceUserPrompt(paraText, contextBefore, contextAfter, configuredCharacters, relevantEvents) }
			];
			const response = await sendChatCompletion(messages, { ...aiConfig, apiKey: effectiveKey });
			const jsonMatch = response.match(/\{[\s\S]*\}/);
			if (jsonMatch) return JSON.parse(jsonMatch[0]) as ParagraphEmotionResult;
			return null;
		} catch {
			return null;
		}
	}, [aiConfig, getEffectiveAiApiKey, localEmotionEnabled, currentNovelId, getCharacters, promptConfig.readingModeTts, getEvents, chapters, currentChapterIndex]);

	/** 一次性分析从 startPara 至章节结束的所有段落（对话角色判断 + 情感分析），返回 段落索引 → 分析结果 */
	const analyzeBatchParagraphEmotion = useCallback(async (
		startPara: number,
		allParagraphs: string[],
		shouldCancel?: () => boolean,
		options: { endPara?: number; speakerTracker?: LocalSpeakerTracker } = {},
	): Promise<Map<number, ParagraphEmotionResult>> => {
		const emptyResult = new Map<number, ParagraphEmotionResult>();
		const configuredCharacters = currentNovelId ? getCharacters(currentNovelId).map(c => ({
			name: c.name,
			aliases: c.aliases || [],
			voice: c.voice,
			role: c.role,
			relationTerms: c.relationTerms || [],
			dialect: c.dialect,
		})) : [];

		// 本地情感分析：逐段离线推理（单段约 0.2–0.5 秒），复用前两段作为上文
		if (localEmotionEnabled) {
			const localResults = new Map<number, ParagraphEmotionResult>();
			const endPara = Math.min(options.endPara ?? allParagraphs.length, allParagraphs.length);
			for (let i = startPara; i < endPara; i++) {
				if (shouldCancel?.()) break;
				const context = allParagraphs.slice(Math.max(0, i - 2), i).join("\n");
				const result = await analyzeParagraphLocally(allParagraphs[i], context, configuredCharacters, options.speakerTracker);
				if (result?.segments?.length) localResults.set(i, result);
			}
			logger.tts(`本地情感分析完成：${localResults.size} 个段落（${startPara + 1}–${endPara}）`);
			return localResults;
		}

		const effectiveKey = getEffectiveAiApiKey();
		if (!effectiveKey) return emptyResult;

		const targetParagraphs = allParagraphs.slice(startPara);
		if (targetParagraphs.length === 0) return emptyResult;

		const currentChapter = chapters[currentChapterIndex];
		const chapterTitle = currentChapter?.title || '';

		const relevantEvents = currentNovelId ? getEvents(currentNovelId).filter(evt => {
			if (!evt.chapter || !chapterTitle) return false;
			const eventChapterName = evt.chapter.replace(/^第[\d一二三四五六七八九十百千万零〇]+卷[·\s]?/, "").trim();
			const chapterDotIndex = chapterTitle.indexOf("·");
			const currentChapterName = chapterDotIndex > 0 ? chapterTitle.slice(chapterDotIndex + 1).trim() : chapterTitle;
			// 章节名匹配
			const chapterMatched = eventChapterName.includes(currentChapterName) || currentChapterName.includes(eventChapterName);
			if (!chapterMatched) return false;
			// 若事件记录了所属卷，且当前章节属于某卷，则卷也必须匹配（避免跨卷同名章节误匹配）
			if (evt.volume) {
				const currentVolume = chapterDotIndex > 0 ? chapterTitle.slice(0, chapterDotIndex).trim() : "";
				if (currentVolume && !evt.volume.includes(currentVolume) && !currentVolume.includes(evt.volume)) {
					return false;
				}
			}
			return true;
		}).slice(0, 10) : [];

		let aiResponse = "";
		try {
			const messages: ChatMessage[] = [
				{ role: 'system', content: promptConfig.readingModeTtsBatch || READING_MODE_BATCH_TTS_ENHANCE_SYSTEM_PROMPT },
				{ role: 'user', content: buildReadingModeBatchTTSEnhanceUserPrompt(targetParagraphs, startPara, configuredCharacters, relevantEvents) }
			];
			aiResponse = await sendChatCompletion(messages, { ...aiConfig, apiKey: effectiveKey });
			const parsed = parseBatchParagraphEmotionResult(aiResponse);
			if (parsed && parsed.size > 0) {
				logger.tts(`批量情感分析成功：${parsed.size} 个段落（起始段 ${startPara}）`);
				return parsed;
			}
			logger.tts("批量情感分析：AI 响应无法解析为段落结果", clipForLog(aiResponse));
			return emptyResult;
		} catch (err) {
			logger.tts("批量情感分析失败", { error: err instanceof Error ? err.message : String(err) }, "AI回复:", clipForLog(aiResponse));
			return emptyResult;
		}
	}, [aiConfig, getEffectiveAiApiKey, localEmotionEnabled, currentNovelId, getCharacters, promptConfig.readingModeTtsBatch, getEvents, chapters, currentChapterIndex]);

	/** 本地朗读：提前拉起常驻服务，避免第一句静默等待模型加载 */
	const warmUpLocalTts = useCallback(() => {
		if (ttsConfig.provider !== "local" || !isTauriRuntime()) return;
		const ensureServer = ttsConfig.localEngine === "qwen3-voicedesign"
			? ensureVoiceDesignReady
			: ensureLocalTtsReady;
		ensureServer(ttsConfig)
			.then((info) => {
				logger.tts("[LocalTTS] 本地朗读服务已就绪", { port: info.port });
				if (info.started_secs === 0) {
					useUIStore.getState().showToast("本地朗读模型已就绪", "success", 2500);
				}
			})
			.catch((err) => {
				// 用户在加载确认弹窗中选择取消，静默跳过预热
				if (err instanceof DOMException && err.name === "AbortError") return;
				const msg = err instanceof Error ? err.message : String(err);
				logger.warn("[LocalTTS] 本地朗读服务启动失败", msg);
				useUIStore.getState().showToast(`本地朗读模型加载失败：${msg}`, "error", 8000);
			});
	}, [ttsConfig]);

	const handleTTSToggle = useCallback(() => {
		if (ttsPlaying) {
			if (ttsPlayerRef.current) {
				ttsPlayerRef.current.pause();
				setTtsPlaying(false);
				stopTtsService().catch((err) => logger.warn("[TTS]", "停止朗读服务失败:", err));
			}
		} else if (isStreamTTSPlaying) {
			if (scriptTTSRef.current) {
				if (scriptTTSRef.current.getIsPaused()) scriptTTSRef.current.resume();
				else scriptTTSRef.current.pause();
			}
		} else {
			if (isStreamTTSWaitingForStart) setIsStreamTTSWaitingForStart(false);
			if (isBatchTTSWaitingForStart) setIsBatchTTSWaitingForStart(false);
			if (scriptTTSRef.current) {
				isStreamActiveRef.current = false;
				scriptTTSRef.current.stop();
				scriptTTSRef.current = null;
				setIsStreamTTSPlaying(false);
				setEnhancedTTSPreparing(false);
				setBatchTTSPreparing(false);
			}
			warmUpLocalTts();
			if (!ttsPlayerRef.current) {
				ttsPlayerRef.current = new TTSPlayer(ttsConfig);
				ttsPlayerRef.current.setOnUpdate((sentences) => {
					setTtsSentences(sentences);
					if (ttsPlayerRef.current) {
						setTtsHighlightedPara(ttsPlayerRef.current.getCurrentParagraphIndex());
					}
				});
				ttsPlayerRef.current.setOnComplete(() => {
					setTtsPlaying(false);
					setTtsHighlightedPara(-1);
					stopTtsService().catch((err) => logger.warn("[TTS]", "停止朗读服务失败:", err));
				});
				ttsPlayerRef.current.loadText(paragraphs);
				ttsPlayerRef.current.play();
				setTtsPlaying(true);
				startTtsService().catch((err) => logger.warn("[TTS]", "启动朗读服务失败:", err));
			} else if (ttsPlayerRef.current.getPaused()) {
				ttsPlayerRef.current.resume();
				setTtsPlaying(true);
				startTtsService().catch((err) => logger.warn("[TTS]", "启动朗读服务失败:", err));
			} else {
				ttsPlayerRef.current.updateConfig(ttsConfig);
				ttsPlayerRef.current.loadText(paragraphs);
				ttsPlayerRef.current.play();
				setTtsPlaying(true);
				startTtsService().catch((err) => logger.warn("[TTS]", "启动朗读服务失败:", err));
			}
		}
	}, [ttsPlaying, ttsConfig, paragraphs, isStreamTTSWaitingForStart, isBatchTTSWaitingForStart, isStreamTTSPlaying, warmUpLocalTts]);

	const handleTTSPrev = useCallback(() => {
		if (ttsPlayerRef.current) ttsPlayerRef.current.skipToPrev();
		else if (scriptTTSRef.current) scriptTTSRef.current.skipToPrev();
	}, []);

	const handleTTSNext = useCallback(() => {
		if (ttsPlayerRef.current) ttsPlayerRef.current.skipToNext();
		else if (scriptTTSRef.current) scriptTTSRef.current.skipToNext();
	}, []);

	const handleTTSStop = useCallback(() => {
		isStreamActiveRef.current = false;
		if (scriptTTSRef.current) { scriptTTSRef.current.stop(); scriptTTSRef.current = null; }
		if (ttsPlayerRef.current) { ttsPlayerRef.current.stop(); ttsPlayerRef.current = null; }
		setTtsPlaying(false);
		setTtsHighlightedPara(-1);
		setIsStreamTTSPlaying(false);
		setEnhancedTTSPreparing(false);
		setIsStreamTTSWaitingForStart(false);
		setIsBatchTTSWaitingForStart(false);
		setBatchTTSPreparing(false);
		setCurrentPlayingCharacter(undefined);
		stopTtsService().catch((err) => logger.warn("[TTS]", "停止朗读服务失败:", err));
	}, []);

	const startTTSFromParagraph = useCallback((startParaIndex: number) => {
		warmUpLocalTts();
		if (!ttsPlayerRef.current) {
			ttsPlayerRef.current = new TTSPlayer(ttsConfig);
			ttsPlayerRef.current.setOnUpdate((sentences) => {
				setTtsSentences(sentences);
				if (ttsPlayerRef.current) setTtsHighlightedPara(ttsPlayerRef.current.getCurrentParagraphIndex());
			});
			ttsPlayerRef.current.setOnComplete(() => { setTtsPlaying(false); setTtsHighlightedPara(-1); stopTtsService().catch((err) => logger.warn("[TTS]", "停止朗读服务失败:", err)); });
		}
		ttsPlayerRef.current.updateConfig(ttsConfig);
		ttsPlayerRef.current.loadText(paragraphs, startParaIndex);
		ttsPlayerRef.current.play();
		setTtsPlaying(true);
		startTtsService().catch((err) => logger.warn("[TTS]", "启动朗读服务失败:", err));
	}, [ttsConfig, paragraphs, warmUpLocalTts]);

	const handleEnterStreamTTSSelectionMode = useCallback(() => {
		if (isStreamTTSWaitingForStart) { setIsStreamTTSWaitingForStart(false); return; }
		if (!hasTtsCredentials || !hasEmotionAnalyzer || !chapter) {
			useUIStore.getState().showToast(`请先在设置中配置 ${ttsCredentialHint} 后使用情感朗读`, "warning");
			return;
		}
		if (ttsPlayerRef.current) { ttsPlayerRef.current.stop(); ttsPlayerRef.current = null; setTtsPlaying(false); setTtsHighlightedPara(-1); }
		if (scriptTTSRef.current) { scriptTTSRef.current.stop(); scriptTTSRef.current = null; setIsStreamTTSPlaying(false); setEnhancedTTSPreparing(false); }
		isStreamActiveRef.current = false;
		setIsStreamTTSWaitingForStart(true);
	}, [isStreamTTSWaitingForStart, hasTtsCredentials, hasEmotionAnalyzer, ttsCredentialHint, chapter]);

	/** 进入整段朗读选择模式：等待用户点击起始段落 */
	const handleEnterBatchTTSSelectionMode = useCallback(() => {
		if (isBatchTTSWaitingForStart) { setIsBatchTTSWaitingForStart(false); return; }
		if (!hasTtsCredentials || !hasEmotionAnalyzer || !chapter) {
			useUIStore.getState().showToast(`请先在设置中配置 ${ttsCredentialHint} 后使用整段朗读`, "warning");
			return;
		}
		if (ttsPlayerRef.current) { ttsPlayerRef.current.stop(); ttsPlayerRef.current = null; setTtsPlaying(false); setTtsHighlightedPara(-1); }
		if (scriptTTSRef.current) { scriptTTSRef.current.stop(); scriptTTSRef.current = null; setIsStreamTTSPlaying(false); setEnhancedTTSPreparing(false); }
		isStreamActiveRef.current = false;
		setIsStreamTTSWaitingForStart(false);
		setBatchTTSPreparing(false);
		setIsBatchTTSWaitingForStart(true);
	}, [isBatchTTSWaitingForStart, hasTtsCredentials, hasEmotionAnalyzer, ttsCredentialHint, chapter]);

	/**
	 * 整段朗读：AI 路径一次性分析至章节结束；本地路径可滚动预分析，
	 * 首批结果就绪后边播放边补充后续段落。
	 */
	const handleBatchEnhancedChapterTTS = useCallback(async (startFromParagraph?: number) => {
		if (!hasTtsCredentials || !hasEmotionAnalyzer || !chapter) {
			useUIStore.getState().showToast(`请先在设置中配置 ${ttsCredentialHint} 后使用整段朗读`, "warning");
			return;
		}
		if (!(await ensureEmotionAnalyzerReady())) return;
		if (ttsPlayerRef.current && ttsPlaying) { ttsPlayerRef.current.pause(); setTtsPlaying(false); setTtsHighlightedPara(-1); }
		if (scriptTTSRef.current) { scriptTTSRef.current.stop(); scriptTTSRef.current = null; }

		isStreamActiveRef.current = true;
		setBatchTTSPreparing(true);
		setIsStreamTTSPlaying(true);
		setIsBatchTTSWaitingForStart(false);

		try {
			const startPara = startFromParagraph ?? 0;
			const allParagraphs = getNonEmptyParagraphs(chapter.content);
			if (startPara >= allParagraphs.length) {
				useUIStore.getState().showToast("所选段落超出章节范围", "warning");
				isStreamActiveRef.current = false;
				setIsStreamTTSPlaying(false);
				setBatchTTSPreparing(false);
				return;
			}
			const allCharacters = new Set<string>();
			const newCache = new Map<string, ParagraphEmotionResult>();
			// 缓存 key 携带章节 ID，避免跨章节复用同一段落索引导致情感/角色标签串章
			const emotionCacheKey = (paraIdx: number) => `${chapter.id}:${paraIdx}`;

			const allNovelCharacters = currentNovelId ? getCharacters(currentNovelId) : [];
			const narratorCharacter = allNovelCharacters.find(c =>
				c.role === 'narrator' ||
				c.aliases?.some(a => a.includes('旁白')) ||
				c.relationTerms?.some(r => r.includes('旁白'))
			);
			const narratorName = narratorCharacter?.name || '旁白';

			const characterVoices: Record<string, string> = { ...ttsConfig.characterVoices };
			const customTTSConfig = { ...ttsConfig, characterVoices };
			const scriptTTS = new ScriptTTSPlayer(customTTSConfig);
			scriptTTSRef.current = scriptTTS;

			scriptTTS.setOnUpdate(() => {
				if (scriptTTSRef.current) {
					const currentPara = scriptTTSRef.current.getCurrentParagraphIndex();
					const currentDialogue = scriptTTSRef.current.getDialogues()[scriptTTSRef.current.getCurrentIndex()];
					setTtsHighlightedPara(currentPara);
					setCurrentPlayingCharacter(currentDialogue?.character);
				}
			});
			scriptTTS.setOnComplete(() => {
				setIsStreamTTSPlaying(false);
				setTtsHighlightedPara(-1);
				setEnhancedTTSPreparing(false);
				setBatchTTSPreparing(false);
				setCurrentPlayingCharacter(undefined);
				scriptTTSRef.current = null;
			});

			// ── 第一步：准备首批分析结果；本地滚动模式不等待分析到章节末尾 ──
			const rollingAnalysisEnabled = localEmotionEnabled && ttsConfig.localRollingAnalysisEnabled !== false;
			const speakerTracker = localEmotionEnabled && ttsConfig.localSpeakerTrackingEnabled !== false
				? new LocalSpeakerTracker()
				: undefined;
			const initialAnalysisEnd = rollingAnalysisEnabled
				? Math.min(allParagraphs.length, startPara + LOCAL_ROLLING_ANALYSIS_WINDOW)
				: allParagraphs.length;
			let analyzedUntil = initialAnalysisEnd;
			useUIStore.getState().showToast(
				rollingAnalysisEnabled
					? `正在预分析第 ${startPara + 1}–${initialAnalysisEnd} 段...`
					: `正在分析第 ${startPara + 1} 段至章节末尾...`,
				"info",
				6000,
			);
			const batchResults = await analyzeBatchParagraphEmotion(
				startPara,
				allParagraphs,
				() => !isStreamActiveRef.current,
				{ endPara: initialAnalysisEnd, speakerTracker },
			);
			if (!isStreamActiveRef.current) {
				scriptTTS.stop();
				scriptTTSRef.current = null;
				return;
			}
			if (batchResults.size === 0) {
				useUIStore.getState().showToast(
					localEmotionEnabled
						? "本地情感分析失败，请确认情感模型已下载后重试"
						: "整段情感分析失败，请检查 AI 配置后重试",
					"error",
				);
				isStreamActiveRef.current = false;
				setIsStreamTTSPlaying(false);
				setBatchTTSPreparing(false);
				scriptTTSRef.current = null;
				return;
			}
			const analyzedCount = batchResults.size;
			setBatchTTSPreparing(false);
			useUIStore.getState().showToast(
				rollingAnalysisEnabled
					? `首批 ${analyzedCount} 段已就绪，开始朗读并滚动分析后续段落`
					: `分析完成，开始逐段朗读（${analyzedCount} 段）`,
				"success",
				3000,
			);

			// ── 第二步：根据分析结果逐段发起 TTS 请求并播放 ──
			for (let i = startPara; i < allParagraphs.length; i++) {
				// 用户已关闭 → 立即退出循环，不再发起任何请求
				if (!isStreamActiveRef.current) break;

				// 首批用完后继续分析下一小段；播放器同时消费已入队音频，无需等待全章分析
				if (rollingAnalysisEnabled && i >= analyzedUntil) {
					const nextEnd = Math.min(
						allParagraphs.length,
						Math.max(i + 1, analyzedUntil + LOCAL_ROLLING_ANALYSIS_WINDOW),
					);
					const nextResults = await analyzeBatchParagraphEmotion(
						analyzedUntil,
						allParagraphs,
						() => !isStreamActiveRef.current,
						{ endPara: nextEnd, speakerTracker },
					);
					if (!isStreamActiveRef.current) break;
					nextResults.forEach((value, key) => batchResults.set(key, value));
					analyzedUntil = nextEnd;
				}

				let result: ParagraphEmotionResult | undefined;
				// 开启角色追踪时使用本轮新鲜结果，避免旧缓存中的“旁白”覆盖连续角色判断
				const cachedResult = speakerTracker ? undefined : paragraphEmotionCache.get(emotionCacheKey(i));
				if (cachedResult?.segments?.length) {
					result = cachedResult;
				} else {
					result = batchResults.get(i);
				}

				if (result?.segments?.length) {
					for (const segment of result.segments) {
						if (!isStreamActiveRef.current) break;
						const actualSpeaker = segment.speaker === '旁白' ? narratorName : segment.speaker;
						if (!characterVoices[actualSpeaker]) characterVoices[actualSpeaker] = getVoiceForCharacter(actualSpeaker);
						const dialectText = applyDialectLabel(actualSpeaker, segment.text);
						await scriptTTS.addDialogueStream(actualSpeaker, dialectText, i, getVoiceDesignPromptForCharacter(actualSpeaker), segment.speed, getLocalSpeakerRefPathForCharacter(actualSpeaker));
					}
					result.characters.forEach(c => allCharacters.add(c));
					if (result.characters.length === 0 && result.segments.length > 0) {
						result.segments.map(s => s.speaker).filter(s => s !== "旁白").forEach(s => allCharacters.add(s));
					}
					newCache.set(emotionCacheKey(i), result);
				} else {
					if (!characterVoices[narratorName]) characterVoices[narratorName] = getVoiceForCharacter(narratorName);
					const dialectText = applyDialectLabel(narratorName, allParagraphs[i]);
					await scriptTTS.addDialogueStream(narratorName, dialectText, i, undefined, undefined, getLocalSpeakerRefPathForCharacter(narratorName));
				}
			}

			// 用户已关闭 → 不更新缓存、不标记完成
			if (!isStreamActiveRef.current) {
				scriptTTS.stop();
				scriptTTSRef.current = null;
				return;
			}

			setParagraphEmotionCache(newCache);
			scriptTTS.markStreamComplete();

			if (currentNovelId) {
				const existingNames = new Set(getCharacters(currentNovelId).map(c => c.name.toLowerCase()));
				const existingAliases = new Set(getCharacters(currentNovelId).flatMap(c => (c.aliases || []).map(a => a.toLowerCase())));
				const newChars = Array.from(allCharacters).filter(name =>
					!existingNames.has(name.toLowerCase()) && !existingAliases.has(name.toLowerCase()) && name !== narratorName
				);
				if (newChars.length > 0) {
					logger.tts(`检测到 ${newChars.length} 个新角色`);
				}
			}
		} catch (err) {
			logger.errorGeneric("[TTS]", "批量情感朗读失败:", err);
			isStreamActiveRef.current = false;
			setIsStreamTTSPlaying(false);
			setBatchTTSPreparing(false);
			scriptTTSRef.current = null;
		}
	}, [chapter, ttsConfig, hasTtsCredentials, hasEmotionAnalyzer, ttsCredentialHint, localEmotionEnabled, ensureEmotionAnalyzerReady, ttsPlaying, getVoiceForCharacter, paragraphEmotionCache, analyzeBatchParagraphEmotion, getCharacters, currentNovelId, getVoiceDesignPromptForCharacter, getLocalSpeakerRefPathForCharacter, applyDialectLabel]);

	const handleEnhancedChapterTTS = useCallback(async (startFromParagraph?: number) => {
		if (!hasTtsCredentials || !hasEmotionAnalyzer || !chapter) {
			useUIStore.getState().showToast(`请先在设置中配置 ${ttsCredentialHint} 后使用情感朗读`, "warning");
			return;
		}
		if (!(await ensureEmotionAnalyzerReady())) return;
		if (ttsPlayerRef.current && ttsPlaying) { ttsPlayerRef.current.pause(); setTtsPlaying(false); setTtsHighlightedPara(-1); }
		if (scriptTTSRef.current) { scriptTTSRef.current.stop(); scriptTTSRef.current = null; }

		isStreamActiveRef.current = true;
		setEnhancedTTSPreparing(true);
		setIsStreamTTSPlaying(true);
		setIsStreamTTSWaitingForStart(false);

		try {
			const startPara = startFromParagraph ?? 0;
			const allParagraphs = getNonEmptyParagraphs(chapter.content);
			const speakerTracker = localEmotionEnabled && ttsConfig.localSpeakerTrackingEnabled !== false
				? new LocalSpeakerTracker()
				: undefined;
			const allCharacters = new Set<string>();
			const newCache = new Map<string, ParagraphEmotionResult>();
			// 缓存 key 携带章节 ID，避免跨章节复用同一段落索引导致情感/角色标签串章
			const emotionCacheKey = (paraIdx: number) => `${chapter.id}:${paraIdx}`;

			const allNovelCharacters = currentNovelId ? getCharacters(currentNovelId) : [];
			const narratorCharacter = allNovelCharacters.find(c =>
				c.role === 'narrator' ||
				c.aliases?.some(a => a.includes('旁白')) ||
				c.relationTerms?.some(r => r.includes('旁白'))
			);
			const narratorName = narratorCharacter?.name || '旁白';

			const characterVoices: Record<string, string> = { ...ttsConfig.characterVoices };
			const customTTSConfig = { ...ttsConfig, characterVoices };
			const scriptTTS = new ScriptTTSPlayer(customTTSConfig);
			scriptTTSRef.current = scriptTTS;

			scriptTTS.setOnUpdate(() => {
				if (scriptTTSRef.current) {
					const currentPara = scriptTTSRef.current.getCurrentParagraphIndex();
					const currentDialogue = scriptTTSRef.current.getDialogues()[scriptTTSRef.current.getCurrentIndex()];
					setTtsHighlightedPara(currentPara);
					setCurrentPlayingCharacter(currentDialogue?.character);
				}
			});
			scriptTTS.setOnComplete(() => {
				setIsStreamTTSPlaying(false);
				setTtsHighlightedPara(-1);
				setEnhancedTTSPreparing(false);
				setCurrentPlayingCharacter(undefined);
				scriptTTSRef.current = null;
			});

			for (let i = startPara; i < allParagraphs.length; i++) {
				// 用户已关闭 → 立即退出循环，不再发起任何请求
				if (!isStreamActiveRef.current) break;

				const cachedResult = speakerTracker ? undefined : paragraphEmotionCache.get(emotionCacheKey(i));
				if (cachedResult?.segments?.length) {
					for (const segment of cachedResult.segments) {
						if (!isStreamActiveRef.current) break;
						const actualSpeaker = segment.speaker === '旁白' ? narratorName : segment.speaker;
						if (!characterVoices[actualSpeaker]) characterVoices[actualSpeaker] = getVoiceForCharacter(actualSpeaker);
						const dialectText = applyDialectLabel(actualSpeaker, segment.text);
						await scriptTTS.addDialogueStream(actualSpeaker, dialectText, i, getVoiceDesignPromptForCharacter(actualSpeaker), segment.speed, getLocalSpeakerRefPathForCharacter(actualSpeaker));
					}
					cachedResult.characters.forEach(c => allCharacters.add(c));
					newCache.set(emotionCacheKey(i), cachedResult);
					continue;
				}

				// 用户已关闭 → 跳过 AI 请求
				if (!isStreamActiveRef.current) break;

				const result = await analyzeParagraphEmotion(i, allParagraphs[i], allParagraphs, speakerTracker);
				if (!isStreamActiveRef.current) break;

				if (result?.segments?.length) {
					for (const segment of result.segments) {
						if (!isStreamActiveRef.current) break;
						const actualSpeaker = segment.speaker === '旁白' ? narratorName : segment.speaker;
						if (!characterVoices[actualSpeaker]) characterVoices[actualSpeaker] = getVoiceForCharacter(actualSpeaker);
						const dialectText = applyDialectLabel(actualSpeaker, segment.text);
						await scriptTTS.addDialogueStream(actualSpeaker, dialectText, i, getVoiceDesignPromptForCharacter(actualSpeaker), segment.speed, getLocalSpeakerRefPathForCharacter(actualSpeaker));
					}
					result.characters.forEach(c => allCharacters.add(c));
					if (result.characters.length === 0 && result.segments.length > 0) {
						result.segments.map(s => s.speaker).filter(s => s !== "旁白").forEach(s => allCharacters.add(s));
					}
					newCache.set(emotionCacheKey(i), result);
				} else {
					if (!characterVoices[narratorName]) characterVoices[narratorName] = getVoiceForCharacter(narratorName);
					const dialectText = applyDialectLabel(narratorName, allParagraphs[i]);
					await scriptTTS.addDialogueStream(narratorName, dialectText, i, undefined, undefined, getLocalSpeakerRefPathForCharacter(narratorName));
				}
			}

			// 用户已关闭 → 不更新缓存、不标记完成
			if (!isStreamActiveRef.current) {
				scriptTTS.stop();
				scriptTTSRef.current = null;
				return;
			}

			setParagraphEmotionCache(newCache);
			scriptTTS.markStreamComplete();

			if (currentNovelId) {
				const existingNames = new Set(getCharacters(currentNovelId).map(c => c.name.toLowerCase()));
				const existingAliases = new Set(getCharacters(currentNovelId).flatMap(c => (c.aliases || []).map(a => a.toLowerCase())));
				const newChars = Array.from(allCharacters).filter(name =>
					!existingNames.has(name.toLowerCase()) && !existingAliases.has(name.toLowerCase()) && name !== narratorName
				);
				if (newChars.length > 0) {
					setIsStreamTTSPlaying(false);
					setEnhancedTTSPreparing(false);
					logger.tts(`检测到 ${newChars.length} 个新角色`);
				}
			}
		} catch (err) {
			logger.errorGeneric("[TTS]", "增强情感朗读失败:", err);
			isStreamActiveRef.current = false;
			setIsStreamTTSPlaying(false);
			setEnhancedTTSPreparing(false);
			scriptTTSRef.current = null;
		}
	}, [chapter, ttsConfig, hasTtsCredentials, hasEmotionAnalyzer, ttsCredentialHint, localEmotionEnabled, ensureEmotionAnalyzerReady, ttsPlaying, getVoiceForCharacter, paragraphEmotionCache, analyzeParagraphEmotion, getCharacters, currentNovelId, getVoiceDesignPromptForCharacter, getLocalSpeakerRefPathForCharacter, applyDialectLabel]);

	const ttsActive = ttsPlaying || isStreamTTSPlaying;
	const ttsWasActiveRef = useRef(false);

	// 仅在真正朗读时启动前台服务并更新通知栏；挂载或未朗读时不触碰服务，避免通知栏常驻
	useEffect(() => {
		if (!ttsActive) {
			// 朗读由进行变为停止（如流式朗读自然结束）时关闭服务
			if (ttsWasActiveRef.current) {
				ttsWasActiveRef.current = false;
				stopTtsService().catch((err) => logger.warn("[TTS]", "停止朗读服务失败:", err));
			}
			return;
		}
		ttsWasActiveRef.current = true;
		const title = chapter?.title || `第 ${currentChapterIndex + 1} 章`;
		// 等待服务启动后再更新标题与播放状态，避免更新早于服务创建
		startTtsService()
			.then(() => updateTtsNotification(title, true))
			.catch((err) => logger.warn("[TTS]", "启动朗读服务失败:", err));
	}, [ttsActive, chapter, chapter?.title, currentChapterIndex]);

	// 离开阅读面板时一并停止前台服务，避免通知栏残留
	useEffect(() => () => {
		if (ttsWasActiveRef.current) {
			ttsWasActiveRef.current = false;
			stopTtsService().catch((err) => logger.warn("[TTS]", "停止朗读服务失败:", err));
		}
	}, []);

	return {
		ttsPlaying,
		ttsHighlightedPara,
		ttsSentences,
		isStreamTTSPlaying,
		enhancedTTSPreparing,
		isStreamTTSWaitingForStart,
		isBatchTTSWaitingForStart,
		batchTTSPreparing,
		currentPlayingCharacter,
		paragraphEmotionCache,
		remainingSeconds,
		streamElapsedSeconds,
		handleTTSToggle,
		handleTTSPrev,
		handleTTSNext,
		handleTTSStop,
		startTTSFromParagraph,
		handleEnterStreamTTSSelectionMode,
		handleEnhancedChapterTTS,
		handleEnterBatchTTSSelectionMode,
		handleBatchEnhancedChapterTTS,
		setTtsPlaying,
		setTtsHighlightedPara,
		setIsStreamTTSWaitingForStart,
		setIsBatchTTSWaitingForStart,
		setParagraphEmotionCache,
		ttsPlayerRef,
		scriptTTSRef,
	};
}
