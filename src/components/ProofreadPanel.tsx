// ============================================================
// 右侧校对区（带按行检测 + 采纳动画）
// ============================================================
import { useState, useCallback, useRef, useMemo, useEffect } from "react";
import { useNovelStore } from "../stores/novelStore";
import { useProofreadStore, proofreadResultKey } from "../stores/proofreadStore";
import { useTtsStore } from "../stores/ttsStore";
import { useAIConfigStore } from "../stores/aiConfigStore";
import { useLocalModelStore } from "../stores/localModelStore";
import { useAICheck } from "../hooks/useAICheck";
import { locateTextWithFallback } from "../utils/proofreadPipeline";
import { findWhitespaceInsensitive } from "../utils/textSearch";
import { EmptyState } from "./EmptyState";
import { getNonEmptyParagraphs, splitParagraphs, getChapterDisplayTitle, buildParagraphIndexMap } from "../utils/chapterSplit";
import { Icons } from "./Icons";
import { Badge, Button, Dialog, IconButton, Progress, Segmented, Spinner } from "./ui";
import { IgnoredWordsManager } from "./IgnoredWordsManager";
import { ProofreadQueuePanel } from "./ProofreadQueuePanel";
import { PeakHourBanner } from "./PeakHourBanner";
import { useUIStore } from "../stores/uiStore";
import {
	buildProofreadReport,
	renderReportMarkdown,
	renderReportCsv,
	buildReportFileName,
} from "../utils/proofreadReport";
import { exportToFile } from "../utils/fileExport";
import {
	listChapterSnapshots,
	deleteSnapshot,
	type ProofreadSnapshot,
} from "../utils/proofreadSnapshot";
import { logger } from "../utils/logger";
import { registerBackHandler } from "../utils/mobileBack";
import { resolveModelProfile } from "../utils/modelProfile";

import type { ToastMessage } from "./Toast";
import type { CheckGranularity, ProofreadError, ParagraphResult } from "../types";


const ERROR_TYPE_LABELS: Record<string, { icon: keyof typeof Icons; label: string }> = {
	typo: { icon: "typo", label: "错别字" },
	format: { icon: "grammar", label: "排版" },
	grammar: { icon: "grammar", label: "病句" },
	punctuation: { icon: "punctuation", label: "标点" },
	variant: { icon: "sparkle", label: "变体字" },
	network: { icon: "alertCircle", label: "网络错误" },
};

/** 采纳动画时长（ms） */
const ANIM_OLD_MS = 600;
const ANIM_REPLACE_MS = 300;
const ANIM_NEW_MS = 1200;

export function ProofreadPanel() {
	const aiConfig = useAIConfigStore((s) => s.aiConfig);
	const localModelConfig = useAIConfigStore((s) => s.localModelConfig);
	const builtinState = useLocalModelStore((s) => s.builtin);
	const chapters = useNovelStore((s) => s.chapters);
	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const currentChapterIndex = useNovelStore((s) => s.currentChapterIndex);
	// 回滚按章节 id 定位，避免章节顺序变化后索引错位
	const currentChapterId = useNovelStore(
		(s) => s.chapters[s.currentChapterIndex]?.id ?? 0,
	);
	const setCurrentChapterIndex = useNovelStore((s) => s.setCurrentChapterIndex);
	const replaceParagraphText = useNovelStore((s) => s.replaceParagraphText);
	const mergeParagraphs = useNovelStore((s) => s.mergeParagraphs);
	const saveCurrentNovel = useNovelStore((s) => s.saveCurrentNovel);
	const results = useProofreadStore((s) => s.results);
	const setResults = useProofreadStore((s) => s.setResults);
	const highlightedParagraph = useProofreadStore((s) => s.highlightedParagraph);
	const setHighlightedParagraph = useProofreadStore(
		(s) => s.setHighlightedParagraph,
	);
	const toggleErrorApplied = useProofreadStore((s) => s.toggleErrorApplied);
	const toggleErrorSkipped = useProofreadStore((s) => s.toggleErrorSkipped);
	const skipAllErrors = useProofreadStore((s) => s.skipAllErrors);
	const setApplyAnimation = useProofreadStore((s) => s.setApplyAnimation);
	const updateErrorIndices = useProofreadStore((s) => s.updateErrorIndices);

	const startLine = useProofreadStore((s) => s.startLine);
	const setStartLine = useProofreadStore((s) => s.setStartLine);
	const ttsPlaying = useTtsStore((s) => s.ttsPlaying);
	const ttsHighlightedPara = useTtsStore((s) => s.ttsHighlightedPara);

	const { checkChapter, cancelCheck, checkSingleLine } = useAICheck();
	const [granularity, setGranularity] = useState<CheckGranularity>("paragraph");
	const [checking, setChecking] = useState(false);
	const [singleCheckingLine, setSingleCheckingLine] = useState<number | null>(
		null,
	);
	const [showIgnoredWordsModal, setShowIgnoredWordsModal] = useState(false);
	const [showQueuePanel, setShowQueuePanel] = useState(false);
	const [showExportMenu, setShowExportMenu] = useState(false);
	const [showSnapshotsModal, setShowSnapshotsModal] = useState(false);
	const [snapshots, setSnapshots] = useState<ProofreadSnapshot[]>([]);

	/** 当前小说所有章节的累计问题数，用于决定是否允许导出报告 */
	const totalErrorCount = useMemo(() => {
		const prefix = `${currentNovelId ?? "none"}:`;
		return Object.entries(results).reduce(
			(sum, [key, paragraphResults]) =>
				key.startsWith(prefix)
					? sum + paragraphResults.reduce((n, r) => n + r.errors.length, 0)
					: sum,
			0,
		);
	}, [results, currentNovelId]);

	/** 工具条显示的当前生效模型（本地内置/本地服务模式不读取云端 aiConfig.model） */
	const activeModel = useMemo(() => {
		if (localModelConfig.enabled && localModelConfig.modelSource === "local-builtin") {
			const allModels = [
				...builtinState.presetModels,
				...builtinState.downloadedModels,
				...builtinState.importedModels,
			];
			const loaded = builtinState.loadedModelId
				? allModels.find((m) => m.id === builtinState.loadedModelId)
				: undefined;
			const label = loaded?.name || loaded?.filename || builtinState.loadedModelId || "内置模型（未加载）";
			const engineText = builtinState.engineReady ? "Rust 原生推理" : "Rust 原生推理（引擎不可用）";
			const typeText = resolveModelProfile(localModelConfig).typeLabel;
			return {
				label,
				isLocal: true,
				title: `当前模型：${label}\n模型类型：${typeText}\n模型来源：内置模型\n推理引擎：${engineText}`,
			};
		}
		if (localModelConfig.enabled && localModelConfig.modelSource === "local-external") {
			const label = localModelConfig.externalModel || "未选择本地模型";
			const typeText = resolveModelProfile(localModelConfig).typeLabel;
			return {
				label,
				isLocal: true,
				title: `当前模型：${label}\n模型类型：${typeText}\n模型来源：本地服务\n服务地址：${localModelConfig.externalEndpoint}`,
			};
		}
		return {
			label: aiConfig.model || "未配置模型",
			isLocal: false,
			title: `当前模型：${aiConfig.model}\n模型类型：通用模型\n接口：${aiConfig.baseURL}`,
		};
	}, [aiConfig.baseURL, aiConfig.model, builtinState, localModelConfig]);

	// Android 返回键：关闭校对页的浮层
	useEffect(() => {
		return registerBackHandler(() => {
			if (showIgnoredWordsModal) {
				setShowIgnoredWordsModal(false);
				return true;
			}
			if (showQueuePanel) {
				setShowQueuePanel(false);
				return true;
			}
			return false;
		});
	}, [showIgnoredWordsModal, showQueuePanel]);
	// 动画互斥：防止快速连续点击"采纳"
	const animatingRef = useRef(false);
	// 滚动容器 ref
	const proofreadContentRef = useRef<HTMLDivElement>(null);

	// 提示消息统一走全局 toast（appMetaStore），避免本地重复实现
	const addToast = useCallback((type: ToastMessage["type"], message: string) => {
		useUIStore.getState().showToast(message, type);
	}, []);
	const paragraphRefs = useRef<(HTMLDivElement | null)[]>([]);

	const chapter = chapters[currentChapterIndex];
	const chapterResults = useMemo(() => {
		if (!chapter) return [];
		return results[proofreadResultKey(currentNovelId, chapter.id)] ?? [];
	}, [chapter, results, currentNovelId]);
	const totalLines = chapter
		? getNonEmptyParagraphs(chapter.content).length
		: 0;

	// 建立过滤后索引到原始索引的映射
	const paragraphIndexMap = useMemo(() => {
		return chapter ? buildParagraphIndexMap(chapter.content) : [];
	}, [chapter]);

	// 确保始终有段落列表用于高亮匹配（与阅读区保持同步）
	const displayResults = useMemo(() => {
		if (!chapter) return [];

		// 获取过滤后的段落列表（与阅读区一致）
		const paragraphs = getNonEmptyParagraphs(chapter.content);

		// 预建原始索引 → 结果的 Map，避免对每个段落线性查找（O(n²)）
		const resultByIndex = new Map<number, ParagraphResult>();
		for (const r of chapterResults) {
			resultByIndex.set(r.paragraphIndex, r);
		}

		// 关键修复：基于 paragraphIndexMap 构建显示结果
		// 确保每个段落的 paragraphIndex 都是原始索引
		return paragraphs.map((p, filteredIndex) => {
			const originalIndex = paragraphIndexMap[filteredIndex];

			// 从 chapterResults 中查找对应的结果（使用原始索引匹配）
			const existing = resultByIndex.get(originalIndex);

			if (existing) {
				// 使用已有的结果，但更新文本为最新内容
				return {
					...existing,
					originalText: p,
				};
			}

			// 如果没有已有结果，创建新的 pending 状态
			return {
				paragraphIndex: originalIndex,
				originalText: p,
				errors: [],
				status: "pending" as const,
			};
		});
	}, [chapter, chapterResults, paragraphIndexMap]);

	// 只统计非空显示段落，避免空行占位结果把进度算到超过 100%
	const checkedLines = useMemo(() => {
		return displayResults.filter((r) => r.status === "done" || r.status === "error").length;
	}, [displayResults]);

	// 计算进度百分比
	const progressPercent = useMemo(() => {
		if (totalLines === 0) return 0;
		return Math.round((checkedLines / totalLines) * 100);
	}, [checkedLines, totalLines]);

	// 切换章节时，自动把段落列表以"待校对"状态渲染出来（如果没有已有结果）
	const lastChapterIdRef = useRef<number | null>(null);
	useEffect(() => {
		if (!chapter) {
			lastChapterIdRef.current = null;
			return;
		}
		if (lastChapterIdRef.current === chapter.id) return;
		lastChapterIdRef.current = chapter.id;
		// 切换章节时重置起始行，续校位置在点击「开始校对」时按已有结果推断
		setStartLine(null);
		// 如果该章节还没有校对结果，初始化为待校对列表（过滤掉空段落）
		const existing = useProofreadStore.getState().results[proofreadResultKey(currentNovelId, chapter.id)];
		if (!existing || existing.length === 0) {
			const paragraphs = getNonEmptyParagraphs(chapter.content);
			const initial = paragraphs.map((p, filteredIndex) => ({
				paragraphIndex: paragraphIndexMap[filteredIndex],
				originalText: p,
				errors: [],
				status: "pending" as const,
			}));
			setResults(chapter.id, initial);
		}
	}, [chapter?.id, paragraphIndexMap, chapter, setResults, setStartLine, currentNovelId]);



	const handleStartCheck = async () => {
		setChecking(true);
		// 将原始索引转换为过滤后索引
		const filteredStartLine = startLine !== null ? paragraphIndexMap.indexOf(startLine) : -1;
		let actualStartLine = filteredStartLine >= 0 ? filteredStartLine : 0;
		// 未手动指定起始行时，根据当前章节已有结果从首个未完成段落续校：
		// 异常退出后已检出的段落保持不变，避免点击开始校对时整章重跑并丢失已有错误
		if (filteredStartLine < 0 && chapter) {
			const existingResults =
				useProofreadStore.getState().results[proofreadResultKey(currentNovelId, chapter.id)] ?? [];
			const resultByIndex = new Map(existingResults.map((r) => [r.paragraphIndex, r]));
			const paragraphs = getNonEmptyParagraphs(chapter.content);
			let firstIncomplete = -1;
			let hasCompletedBefore = false;
			for (let i = 0; i < paragraphs.length; i++) {
				const originalIndex = paragraphIndexMap[i];
				const prev = resultByIndex.get(originalIndex);
				const isComplete =
					!!prev &&
					prev.originalText === paragraphs[i] &&
					(prev.status === "done" || prev.status === "error");
				if (!isComplete) {
					firstIncomplete = i;
					break;
				}
				hasCompletedBefore = true;
			}
			if (hasCompletedBefore && firstIncomplete > 0) {
				actualStartLine = firstIncomplete;
				addToast(
					"info",
					`已从上次中断位置（第 ${paragraphIndexMap[firstIncomplete] + 1} 段）继续检测`,
				);
			}
		}
		logger.proofread(`handleStartCheck 开始检测: granularity=${granularity}, startLine(原始)=${startLine ?? 0}, filteredStartLine=${actualStartLine}, totalLines=${totalLines}`);
		// line 粒度时同步当前检测行到 singleCheckingLine（与 checkSingleLine 的 UI 反馈一致）
		await checkChapter(granularity, actualStartLine, granularity === "line" ? setSingleCheckingLine : undefined);
		setChecking(false);
	};

	const handleSingleLineCheck = async (originalIndex: number, filteredIndex: number) => {
		if (checking || singleCheckingLine !== null) return;
		setSingleCheckingLine(filteredIndex);
		await checkSingleLine(originalIndex, () => setSingleCheckingLine(null));
	};

	/** 回滚：列出当前章节的整章快照 */
	const handleOpenSnapshots = useCallback(async () => {
		if (!currentNovelId) return;
		const list = await listChapterSnapshots(currentNovelId, currentChapterId);
		setSnapshots(list);
		setShowSnapshotsModal(true);
	}, [currentNovelId, currentChapterId]);

	/** 回滚：恢复章节正文到指定快照 */
	const handleRestoreSnapshot = useCallback(
		async (snapshot: ProofreadSnapshot) => {
			const restored = useNovelStore
				.getState()
				.restoreChapterSnapshotContent(snapshot.chapterId, snapshot.content);
			if (restored) {
				// 正文已恢复，校对结果随之失效
				useProofreadStore.getState().clearResults(snapshot.chapterId);
				snapshotSavedForChapterRef.current.delete(snapshot.chapterId);
				addToast("success", "已回滚到快照内容");
			} else {
				addToast("error", "回滚失败：找不到对应章节");
			}
			setShowSnapshotsModal(false);
		},
		[addToast],
	);

	/** 回滚：删除单条快照 */
	const handleDeleteSnapshot = useCallback(
		async (snapshotId: string) => {
			const ok = await deleteSnapshot(snapshotId);
			if (ok) {
				setSnapshots((prev) => prev.filter((s) => s.id !== snapshotId));
				addToast("success", "已删除快照");
			} else {
				addToast("error", "删除快照失败");
			}
		},
		[addToast],
	);

	/** 导出整本小说的校对报告（Markdown / CSV） */
	const handleExportReport = useCallback(
		async (format: "md" | "csv") => {
			const allResults = useProofreadStore.getState().results;
			const novelStore = useNovelStore.getState();
			const novel = novelStore.novels.find((n) => n.id === novelStore.currentNovelId);
			const novelName = novel?.name || novelStore.currentNovelId || "未命名小说";
			const report = buildProofreadReport(
				allResults,
				novelStore.currentNovelId,
				novelStore.chapters,
				novelName,
			);

			if (report.totalErrors === 0) {
				addToast("info", "当前没有可导出的校对问题");
				return;
			}

			const content = format === "md" ? renderReportMarkdown(report) : renderReportCsv(report);
			const fileName = buildReportFileName(novelName, format);
			const result = await exportToFile(content, fileName);
			if (result) {
				addToast("success", `已导出 ${report.totalErrors} 处问题的校对报告`);
			} else {
				addToast("error", "导出校对报告失败");
			}
		},
		[addToast],
	);

	// 滚动到指定段落
	const scrollToParagraph = useCallback((index: number) => {
		const el = paragraphRefs.current[index];
		const container = proofreadContentRef.current;

		logger.proofread(`scrollToParagraph: index=${index}, el=${!!el}, container=${!!container}`);
		
		if (!el || !container) {
			logger.ui(
				`scrollToParagraph failed: el=${!!el}, container=${!!container}, index=${index}`,
			);
			return;
		}

		// 使用 scrollIntoView 方法，这是最可靠的方式
		logger.proofread(`scrollToParagraph: calling scrollIntoView`);
		el.scrollIntoView({
			behavior: 'smooth',
			block: 'center',
			inline: 'nearest'
		});
	}, []);

	/** 返回顶部：选中第一个非空段落并滚动定位 */
	const handleScrollToTop = useCallback(() => {
		if (displayResults.length === 0) return;
		const targetIndex = displayResults[0].paragraphIndex;
		setHighlightedParagraph(targetIndex);
		if (!checking) {
			setStartLine(targetIndex);
		}
	}, [displayResults, checking, setHighlightedParagraph, setStartLine]);

	// 监听 highlightedParagraph 变化，自动滚动到对应段落
	useEffect(() => {
		if (highlightedParagraph === null) return;
		logger.proofread(`highlightedParagraph changed: ${highlightedParagraph}`);
		const timer = setTimeout(() => {
			scrollToParagraph(highlightedParagraph);
		}, 50);
		return () => clearTimeout(timer);
	}, [highlightedParagraph, scrollToParagraph]);

	// TTS 高亮段落变化时自动滚动
	useEffect(() => {
		if (ttsHighlightedPara === -1) return;
		logger.tts(
			`highlighted paragraph changed: ${ttsHighlightedPara}`,
		);
		const timer = setTimeout(() => {
			scrollToParagraph(ttsHighlightedPara);
		}, 50);
		return () => clearTimeout(timer);
	}, [ttsHighlightedPara, scrollToParagraph]);

	// 当切换章节时，重置高亮段落
	useEffect(() => {
		setHighlightedParagraph(null);
	}, [currentChapterIndex, setHighlightedParagraph]);

	// 切换章节时滚动到顶部
	useEffect(() => {
		const container = proofreadContentRef.current;
		if (container) {
			container.scrollTop = 0;
		}
	}, [currentChapterIndex]);

	/** 当前章节已生成过快照的章节 id 集合 */
	const snapshotSavedForChapterRef = useRef<Set<number>>(new Set());

	/** 采纳单个错误：高亮旧文本 → 替换 → 高亮新文本 */
	const handleApply = useCallback(
		(
			paraResult: (typeof chapterResults)[number],
			err: ProofreadError,
		) => {
			// 动画互斥：上一个动画还没结束时禁止操作
			if (animatingRef.current) return;

			// 通过 getState() 获取最新 chapter，避免闭包过期
			const state = useNovelStore.getState();
			const currentChapter = state.chapters[state.currentChapterIndex];
			if (!currentChapter) return;
			const chapterId = currentChapter.id;
			const paraIndex = paraResult.paragraphIndex;

			// 记录采纳前状态
			const beforeState = {
				currentNovelId: state.currentNovelId,
				currentChapterIndex: state.currentChapterIndex,
				chaptersLength: state.chapters.length,
				chapterId,
				paraIndex,
				action: err.applied ? '撤销' : '采纳',
				errorId: err.id,
				timestamp: Date.now()
			};
			logger.proofread('[handleApply] 采纳前状态:', JSON.stringify(beforeState, null, 2));

			// 如果已采纳则撤销（把文本换回去）
			if (err.applied) {
				const ok = replaceParagraphText(
					chapterId,
					paraIndex,
					err.correctedText,
					err.originalText,
					err.startIndex,
					err.endIndex,
				);
				toggleErrorApplied(chapterId, paraIndex, err.id); // 使用原始段落索引
				if (!ok) {
					// 撤销失败（原文已被修改），显示错误提示
					addToast("error", "撤销失败：原文已被修改");
				} else {
					addToast("success", "已撤销修改");
				}
				return;
			}

			// 首个错误被采纳前先保存整章快照，供后续整章回滚
			if (!err.applied && !snapshotSavedForChapterRef.current.has(chapterId)) {
				snapshotSavedForChapterRef.current.add(chapterId);
				void useNovelStore
					.getState()
					.saveChapterSnapshot(
						chapterId,
						chapterResults.reduce((n, r) => n + r.errors.length, 0),
					);
			}

			animatingRef.current = true;

			// 阶段 1：高亮旧文本（精确到错误位置）
			setApplyAnimation({
				chapterId,
				paragraphIndex: paraIndex, // 使用原始段落索引，与阅读区保持一致
				phase: "highlight-old",
				errorId: err.id,
				originalText: err.originalText,
				correctedText: err.correctedText,
				startIndex: err.startIndex,
				endIndex: err.endIndex,
			});
			setHighlightedParagraph(paraIndex);

			setTimeout(() => {
				// 阶段 2：替换文本
				setApplyAnimation({
					chapterId,
					paragraphIndex: paraIndex, // 使用原始段落索引，与阅读区保持一致
					phase: "replacing",
					errorId: err.id,
					originalText: err.originalText,
					correctedText: err.correctedText,
					startIndex: err.startIndex,
					endIndex: err.endIndex,
				});

				let replaced = replaceParagraphText(
					chapterId,
					paraIndex,
					err.originalText,
					err.correctedText,
					err.startIndex,
					err.endIndex,
				);
				logger.proofread(`采纳修改: chapterId=${chapterId}, paraIndex=${paraIndex}, original="${err.originalText}", corrected="${err.correctedText}", success=${replaced}`);

				// 当前段落替换失败时，跨段落 fallback 重新定位
				let actualParaIndex = paraIndex;
				if (!replaced) {
					const allParagraphs = splitParagraphs(currentChapter.content);
					const fallback = locateTextWithFallback(allParagraphs, paraIndex, err.originalText);
					if (fallback) {
						actualParaIndex = fallback.paragraphIndex;
						logger.proofread(`[fallback] 在段落 ${actualParaIndex} 中重新定位到 start=${fallback.start}, end=${fallback.end}`);
						replaced = replaceParagraphText(
							chapterId,
							actualParaIndex,
							err.originalText,
							err.correctedText,
							fallback.start,
							fallback.end,
						);
						// 跨段落定位成功，切换高亮到实际段落
						if (replaced) {
							setHighlightedParagraph(actualParaIndex);
						}
						// 错误状态记录归属原段落（err.id 中编码了 paraIndex），在归属段落标记采纳态
						toggleErrorApplied(chapterId, paraIndex, err.id);
						if (replaced) {
							const lengthDiff = err.correctedText.length - err.originalText.length;
							updateErrorIndices(chapterId, actualParaIndex, fallback.start, lengthDiff);
						}
					}
				} else {
					toggleErrorApplied(chapterId, paraIndex, err.id);
				}

				// 记录采纳后状态
				const afterState = useNovelStore.getState();
				logger.proofread('[handleApply] 采纳后状态:', JSON.stringify({
					currentNovelId: afterState.currentNovelId,
					currentChapterIndex: afterState.currentChapterIndex,
					chaptersLength: afterState.chapters.length,
					replaced,
					actualParaIndex,
					timestamp: Date.now()
				}, null, 2));

				// 更新同段落中剩余错误的索引（每次替换后都要更新，确保位置准确）
				if (replaced && actualParaIndex === paraIndex) {
					const lengthDiff = err.correctedText.length - err.originalText.length;
					updateErrorIndices(chapterId, paraIndex, err.startIndex, lengthDiff);
				}

				if (!replaced) {
					// 跨段落搜索后仍找不到，显示错误提示
					addToast("error", `采纳失败："${err.originalText}" 不在当前段落中`);
				} else {
					addToast("success", "已采纳修改");
					if (actualParaIndex !== paraIndex) {
						addToast("info", `已自动定位到第 ${actualParaIndex + 1} 段`);
					}
					saveCurrentNovel();
				}

				setTimeout(() => {
					// 阶段 3：高亮新文本（精确到替换后的位置）
					const newStartIndex = actualParaIndex !== paraIndex
						? (locateTextWithFallback(splitParagraphs(useNovelStore.getState().chapters[state.currentChapterIndex]?.content ?? ""), actualParaIndex, err.correctedText)?.start ?? 0)
						: err.startIndex;
					const newEndIndex = newStartIndex + err.correctedText.length;

					setApplyAnimation({
						chapterId,
						paragraphIndex: actualParaIndex,
						phase: "highlight-new",
						errorId: err.id,
						originalText: err.originalText,
						correctedText: err.correctedText,
						startIndex: newStartIndex,
						endIndex: newEndIndex,
					});

					setTimeout(() => {
						// 动画结束，解锁
						setApplyAnimation(null);
						animatingRef.current = false;
					}, ANIM_NEW_MS);
				}, ANIM_REPLACE_MS);
			}, ANIM_OLD_MS);
		},
		[
			chapterResults,
			replaceParagraphText,
			toggleErrorApplied,
			setApplyAnimation,
			setHighlightedParagraph,
			addToast,
			updateErrorIndices,
			saveCurrentNovel,
		],
	);

	/** 忽略/取消忽略单个错误 */
	const handleSkip = useCallback(
		(paraResult: (typeof chapterResults)[number], err: ProofreadError) => {
			const state = useNovelStore.getState();
			const currentChapter = state.chapters[state.currentChapterIndex];
			if (!currentChapter) {
				addToast("error", "无法忽略：未找到当前章节");
				return;
			}

			toggleErrorSkipped(currentChapter.id, paraResult.paragraphIndex, err.id);

			if (err.skipped) {
				addToast("success", "已取消忽略");
			} else {
				addToast("info", "已忽略此错误");
			}
		},
		[toggleErrorSkipped, addToast],
	);

	/** 批量采纳当前章节所有未处理错误（网络错误除外），从段落尾部向前替换避免索引偏移 */
	const handleApplyAll = useCallback(() => {
		const state = useNovelStore.getState();
		const currentChapter = state.chapters[state.currentChapterIndex];
		if (!currentChapter) return;
		const chapterId = currentChapter.id;

		let appliedCount = 0;
		let failedCount = 0;

		const chapterResultsNow = useProofreadStore.getState().results[proofreadResultKey(currentNovelId, chapterId)] ?? [];
		for (const para of chapterResultsNow) {
			// 从后往前替换，避免替换后同段落内前面错误的索引偏移
			const targets = para.errors
				.filter((e) => !e.applied && !e.skipped && e.errorType !== "network")
				.sort((a, b) => b.startIndex - a.startIndex);
			for (const err of targets) {
				let ok = replaceParagraphText(
					chapterId,
					para.paragraphIndex,
					err.originalText,
					err.correctedText,
					err.startIndex,
					err.endIndex,
				);
				// 当前段落替换失败时，跨段落 fallback 重新定位
				if (!ok) {
					const latestContent = useNovelStore.getState().chapters[state.currentChapterIndex]?.content ?? "";
					const fallback = locateTextWithFallback(splitParagraphs(latestContent), para.paragraphIndex, err.originalText);
					if (fallback) {
						ok = replaceParagraphText(
							chapterId,
							fallback.paragraphIndex,
							err.originalText,
							err.correctedText,
							fallback.start,
							fallback.end,
						);
					}
				}
				if (ok) {
					// 错误状态记录在检测时归属的段落，UI 也在该段落渲染采纳态；
					// 即使文本实际在其他段落完成替换，该段落的 errors 中也不存在同一错误 id，只需标记归属段落一次
					toggleErrorApplied(chapterId, para.paragraphIndex, err.id);
					appliedCount++;
				} else {
					failedCount++;
				}
			}
		}

		if (appliedCount === 0 && failedCount === 0) {
			addToast("info", "没有可批量采纳的错误");
			return;
		}
		saveCurrentNovel();
		if (failedCount > 0) {
			addToast("warning", `已批量采纳 ${appliedCount} 处修改，${failedCount} 处定位失败未采纳`);
		} else {
			addToast("success", `已批量采纳 ${appliedCount} 处修改`);
		}
	}, [replaceParagraphText, toggleErrorApplied, addToast, saveCurrentNovel, currentNovelId]);

	/** 批量忽略当前章节所有未处理错误 */
	const handleSkipAll = useCallback(() => {
		const state = useNovelStore.getState();
		const currentChapter = state.chapters[state.currentChapterIndex];
		if (!currentChapter) return;
		skipAllErrors(currentChapter.id);
		addToast("info", "已忽略当前章节所有未处理错误");
	}, [skipAllErrors, addToast]);

	/** 接受段落合并建议 */
	const handleAcceptMerge = useCallback(
		(paraResult: (typeof chapterResults)[number]) => {
			const mergeSuggestion = paraResult.mergeSuggestion;
			if (!mergeSuggestion || mergeSuggestion.applied) return;

			const state = useNovelStore.getState();
			const currentChapter = state.chapters[state.currentChapterIndex];
			if (!currentChapter) {
				addToast("error", "无法合并：未找到当前章节");
				return;
			}

			const chapterId = currentChapter.id;
			const firstIndex = paraResult.paragraphIndex;
			const secondIndex = mergeSuggestion.targetParagraphIndex;

			logger.proofread(`接受合并建议: chapterId=${chapterId}, firstIndex=${firstIndex}, secondIndex=${secondIndex}`);

			// 先保存合并前的结果引用，用于后续重建
			const oldResults = useProofreadStore.getState().results[proofreadResultKey(currentNovelId, chapterId)] || [];

			const success = mergeParagraphs(
			chapterId,
			firstIndex,
			secondIndex,
		);

			if (success) {
				addToast("success", "段落合并成功");

				// 合并成功后，重新构建校对结果：
				// 1. 获取合并后的章节内容
				const newState = useNovelStore.getState();
				const newChapter = newState.chapters[newState.currentChapterIndex];
				if (!newChapter) return;

				const newParagraphs = splitParagraphs(newChapter.content);

				// 2. 构建新的段落结果，保留原有的错误结果（如果段落仍然存在）
				const newResults: ParagraphResult[] = newParagraphs.map((para, newIdx) => {
					// 找到对应的旧结果：
					// - 如果 newIdx < firstIndex，索引不变
					// - 如果 newIdx === firstIndex，这是合并后的段落，合并两个旧结果
					// - 如果 newIdx > firstIndex，索引减1
					if (newIdx < firstIndex) {
						return oldResults[newIdx] || {
							paragraphIndex: newIdx,
							originalText: para,
							errors: [],
							status: para.trim() === "" ? "done" : "pending" as const,
						};
					} else if (newIdx === firstIndex) {
						// 合并后的段落：合并两个段落的错误，清除合并建议
						const result1 = oldResults[firstIndex];
						const result2 = oldResults[secondIndex];
						const allOldErrors = [
							...(result1?.errors || []),
							...(result2?.errors || []),
						];

						// 在合并后的文本中重新定位每个错误
						const mergedErrors: ProofreadError[] = [];
						for (const err of allOldErrors) {
							if (err.applied) continue; // 已采纳的跳过
							// 在合并后的段落中搜索 originalText
							const foundIdx = para.indexOf(err.originalText);
							if (foundIdx >= 0) {
								mergedErrors.push({
									...err,
									startIndex: foundIdx,
									endIndex: foundIdx + err.originalText.length,
									id: `err-${chapterId}-${newIdx}-${mergedErrors.length}`,
								});
							} else {
								// 空白不敏感搜索
								const wsMatch = findWhitespaceInsensitive(para, err.originalText);
								if (wsMatch) {
									mergedErrors.push({
										...err,
										startIndex: wsMatch.start,
										endIndex: wsMatch.end,
										id: `err-${chapterId}-${newIdx}-${mergedErrors.length}`,
									});
								}
								// 找不到就跳过，不添加无法定位的错误
							}
						}
						logger.proofread(`合并段落错误重定位: 原始错误数=${allOldErrors.length}, 重定位成功=${mergedErrors.length}`);
						return {
							paragraphIndex: newIdx,
							originalText: para,
							errors: mergedErrors,
							status: "pending" as const, // 标记为待重新检测
							mergeSuggestion: undefined,
						};
					} else {
						// 后续段落：通过文本匹配找到对应的旧结果（比固定偏移更鲁棒）
						const oldResult = oldResults.find(r => r && r.originalText === para);
						if (oldResult) {
							const updatedResult = {
								...oldResult,
								paragraphIndex: newIdx,
								originalText: para,
							};
							// 合并后后续段落索引前移1位，同步修正合并建议的目标段落索引
							if (updatedResult.mergeSuggestion && updatedResult.mergeSuggestion.targetParagraphIndex > firstIndex) {
								updatedResult.mergeSuggestion = {
									...updatedResult.mergeSuggestion,
									targetParagraphIndex: updatedResult.mergeSuggestion.targetParagraphIndex - 1,
								};
							}
							return updatedResult;
						}
						return {
							paragraphIndex: newIdx,
							originalText: para,
							errors: [],
							status: para.trim() === "" ? "done" : "pending" as const,
						};
					}
				});

				// 3. 更新校对结果
				setResults(chapterId, newResults);

				// 4. 重新校对合并后的段落
				setTimeout(() => {
					checkSingleLine(firstIndex, () => {});
				}, 300);
			} else {
				addToast("error", "段落合并失败");
			}
		},
		[mergeParagraphs, checkSingleLine, setResults, addToast, currentNovelId],
	);

	/** 拒绝段落合并建议（标记为已处理） */
	const handleRejectMerge = useCallback(
		(paraResult: (typeof chapterResults)[number]) => {
			const mergeSuggestion = paraResult.mergeSuggestion;
			if (!mergeSuggestion) return;

			// 直接清除合并建议
			const { updateParagraphResult } = useProofreadStore.getState();
			updateParagraphResult(chapter?.id ?? -1, paraResult.paragraphIndex, {
				...paraResult,
				mergeSuggestion: undefined,
			});
		},
		[chapter],
	);

	// 查找第一个未处理错误所在的段落索引
	const findFirstUnhandledErrorParagraph = useCallback(() => {
		if (!chapter) {
			logger.proofread(`findFirstUnhandledErrorParagraph: chapter is null`);
			return null;
		}
		logger.proofread(`findFirstUnhandledErrorParagraph: checking ${chapterResults.length} results`);
		for (const result of chapterResults) {
			const hasNormalUnhandledError = result.errors.some(
				(e) => !e.applied && !e.skipped,
			);
			if (hasNormalUnhandledError) {
				logger.proofread(`findFirstUnhandledErrorParagraph: found at index ${result.paragraphIndex}`);
				return result.paragraphIndex;
			}
		}
		logger.proofread(`findFirstUnhandledErrorParagraph: no unhandled errors found`);
		return null;
	}, [chapter, chapterResults]);

	// 查找第一个待处理的合并建议所在段落索引
	const findFirstPendingMergeParagraph = useCallback(() => {
		for (const result of chapterResults) {
			if (result.mergeSuggestion && !result.mergeSuggestion.applied) {
				return result.paragraphIndex;
			}
		}
		return null;
	}, [chapterResults]);

	// 待处理的合并建议数量
	const pendingMergeCount = useMemo(
		() => chapterResults.filter((r) => r.mergeSuggestion && !r.mergeSuggestion.applied).length,
		[chapterResults],
	);

	// 点击错误计数时跳转到第一个未处理错误的段落
	const handleErrorCountClick = useCallback(() => {
		logger.proofread(`handleErrorCountClick triggered`);
		const firstUnhandledIndex = findFirstUnhandledErrorParagraph();
		logger.proofread(`handleErrorCountClick: firstUnhandledIndex = ${firstUnhandledIndex}`);
		if (firstUnhandledIndex !== null) {
			logger.proofread(`handleErrorCountClick: calling setHighlightedParagraph(${firstUnhandledIndex})`);
			setHighlightedParagraph(firstUnhandledIndex);
		}
	}, [findFirstUnhandledErrorParagraph, setHighlightedParagraph]);

	// 当所有校对错误处理完毕后，点击跳转到第一个待处理的合并建议段落
	const handleMergeInfoClick = useCallback(() => {
		const mergeIndex = findFirstPendingMergeParagraph();
		if (mergeIndex !== null) {
			setHighlightedParagraph(mergeIndex);
		}
	}, [findFirstPendingMergeParagraph, setHighlightedParagraph]);

	if (!chapter) {
		return (
			<div className="proof-panel proof-panel--empty">
				<EmptyState icon={<Icons.search size={28} />} message="导入文件后可进行校对检测" />
			</div>
		);
	}

	// 统计口径与显示段落保持一致，避免空行/历史残留结果产生虚高问题数
	const normalErrors = displayResults.reduce(
		(sum, r) => sum + r.errors.length,
		0,
	);
	const remainingNormalErrors = displayResults.reduce(
		(sum, r) =>
			sum + r.errors.filter((e) => !e.applied && !e.skipped).length,
		0,
	);

	// 批量校对 / 单段检测进行中
	const busy = checking || singleCheckingLine !== null;
	const chapterTitle = getChapterDisplayTitle(chapter, currentChapterIndex);

	return (
		<div className="proof-panel notranslate" translate="no">
			<PeakHourBanner baseURL={activeModel.isLocal ? "" : aiConfig.baseURL} model={aiConfig.model} />

			{/* 顶部工具条：范围 / 起始 / 模型 / 统计 / 开始取消 */}
			<div className="proof-bar">
				<div className="proof-bar-row">
					<Segmented
						className="proof-range"
						value={granularity === "chapter" ? "chapter" : "paragraph"}
						onChange={(value) => setGranularity(value as CheckGranularity)}
						options={[
							{ value: "paragraph", label: "按段" },
							{ value: "chapter", label: "按章" },
						]}
						disabled={busy}
					/>
					{granularity !== "chapter" && totalLines > 0 && (
						<span className="proof-bar-start" title="检测起始段落">
							起始 #{startLine !== null ? startLine + 1 : "?"}
						</span>
					)}
					<span className="proof-bar-spacer" />
					<span
						className="proof-bar-model"
						title={activeModel.title}
					>
						<Icons.brain size={12} />
						<span className="truncate">{activeModel.label}</span>
					</span>
					<IconButton size="sm" label="返回顶部" onClick={handleScrollToTop}>
						<Icons.chevronUp size={15} />
					</IconButton>
					{chapters.length > 1 && (
						<>
							<IconButton
								size="sm"
								label={currentChapterIndex > 0 ? getChapterDisplayTitle(chapters[currentChapterIndex - 1], currentChapterIndex - 1) : "已是第一章"}
								disabled={currentChapterIndex <= 0}
								onClick={() => {
									saveCurrentNovel();
									setCurrentChapterIndex(currentChapterIndex - 1);
								}}
							>
								<Icons.skipBack size={15} />
							</IconButton>
							<IconButton
								size="sm"
								label={currentChapterIndex < chapters.length - 1 ? getChapterDisplayTitle(chapters[currentChapterIndex + 1], currentChapterIndex + 1) : "已是最后一章"}
								disabled={currentChapterIndex >= chapters.length - 1}
								onClick={() => {
									saveCurrentNovel();
									setCurrentChapterIndex(currentChapterIndex + 1);
								}}
							>
								<Icons.skipForward size={15} />
							</IconButton>
						</>
					)}
				</div>

				<div className="proof-bar-row">
					<div className="proof-stats">
						{normalErrors > 0 && (
							<button
								type="button"
								className="proof-stat"
								onClick={handleErrorCountClick}
								disabled={remainingNormalErrors === 0}
								title={remainingNormalErrors > 0 ? "定位到第一个未处理的问题" : "暂无未处理问题"}
							>
								<span className="proof-stat-value">{normalErrors}</span>
								<span className="proof-stat-label">个问题</span>
								{remainingNormalErrors < normalErrors && (
									<span className="proof-stat-sub">剩 {remainingNormalErrors}</span>
								)}
							</button>
						)}
						{remainingNormalErrors === 0 && pendingMergeCount > 0 && (
							<button
								type="button"
								className="proof-stat"
								onClick={handleMergeInfoClick}
								title="点击定位至合并建议段落"
							>
								<Icons.combine size={12} />
								<span className="proof-stat-label">{pendingMergeCount} 段可合并</span>
							</button>
						)}
					</div>
					<span className="proof-bar-spacer" />
					<div className="proof-bar-actions">
						<IconButton
							size="sm"
							label="批量校对队列"
							onClick={() => setShowQueuePanel(!showQueuePanel)}
						>
							<Icons.listTodo size={15} />
						</IconButton>
						<IconButton
							size="sm"
							label="整章快照回滚"
							onClick={() => void handleOpenSnapshots()}
						>
							<Icons.history size={15} />
						</IconButton>
						<IconButton
							size="sm"
							label="导出校对报告"
							onClick={() => setShowExportMenu(true)}
							disabled={totalErrorCount === 0}
						>
							<Icons.download size={15} />
						</IconButton>
						<IconButton
							size="sm"
							label="词典管理"
							onClick={() => setShowIgnoredWordsModal(true)}
						>
							<Icons.settings size={15} />
						</IconButton>
						{/* 批量校对或单行检测进行中：显示停止按钮，点击中断当前校对任务 */}
						{busy ? (
							<Button
								size="sm"
								variant="secondary"
								onClick={cancelCheck}
								title="停止当前校对任务"
							>
								<Icons.close size={14} />
								停止
							</Button>
						) : (
							<Button
								size="sm"
								variant="primary"
								onClick={handleStartCheck}
								title="开始校对"
							>
								<Icons.play size={14} />
								开始校对
							</Button>
						)}
					</div>
				</div>

				{(checking || checkedLines > 0) && (
					<div className="proof-progress">
						<Progress value={progressPercent} />
						<span className="proof-progress-text">
							{totalLines > 0 ? `已检测 ${checkedLines}/${totalLines}` : "尚未开始"}
						</span>
						<span className="proof-progress-percent">{progressPercent}%</span>
					</div>
				)}
			</div>

			{/* 校对报告导出：选择文件格式 */}
			<Dialog
				open={showExportMenu}
				onClose={() => setShowExportMenu(false)}
				title="导出校对报告"
				icon={<Icons.download size={16} />}
				size="sm"
			>
				<div className="proof-export-options">
					<button
						type="button"
						className="proof-export-option"
						onClick={() => {
							setShowExportMenu(false);
							void handleExportReport("md");
						}}
					>
						<Icons.fileText size={18} />
						<span>
							<strong>Markdown 报告</strong>
							<small>适合阅读与交付，含错误分布与问题清单</small>
						</span>
					</button>
					<button
						type="button"
						className="proof-export-option"
						onClick={() => {
							setShowExportMenu(false);
							void handleExportReport("csv");
						}}
					>
						<Icons.list size={18} />
						<span>
							<strong>CSV 表格</strong>
							<small>可导入 Excel 做统计与批量核对</small>
						</span>
					</button>
				</div>
			</Dialog>

			{/* 整章快照回滚 */}
			<Dialog
				open={showSnapshotsModal}
				onClose={() => setShowSnapshotsModal(false)}
				title="整章快照回滚"
				icon={<Icons.history size={16} />}
				size="md"
			>
				{snapshots.length === 0 ? (
					<p className="proof-snapshot-empty">
						当前章节还没有快照。采纳第一条修订时会自动保存一份修订前快照。
					</p>
				) : (
					<ul className="proof-snapshot-list">
						{snapshots.map((snapshot) => (
							<li key={snapshot.id} className="proof-snapshot-item">
								<div className="proof-snapshot-info">
									<strong>{snapshot.chapterTitle}</strong>
									<small>
										{new Date(snapshot.createdAt).toLocaleString("zh-CN", { hour12: false })}
										{snapshot.errorCount > 0 ? ` · 覆盖 ${snapshot.errorCount} 处问题` : ""}
									</small>
								</div>
								<div className="proof-snapshot-actions">
									<button
										type="button"
										className="ui-btn ui-btn--sm ui-btn--outline"
										onClick={() => void handleRestoreSnapshot(snapshot)}
									>
										回滚
									</button>
									<button
										type="button"
										className="ui-btn ui-btn--sm ui-btn--ghost"
										aria-label="删除快照"
										onClick={() => void handleDeleteSnapshot(snapshot.id)}
									>
										<Icons.trash2 size={14} />
									</button>
								</div>
							</li>
						))}
					</ul>
				)}
			</Dialog>

			{/* 忽略单词管理弹窗 */}
			{showIgnoredWordsModal && (
				<IgnoredWordsManager onClose={() => setShowIgnoredWordsModal(false)} />
			)}

			{/* 批量校对队列面板 */}
			<Dialog
				open={showQueuePanel}
				onClose={() => setShowQueuePanel(false)}
				title="批量校对队列"
				icon={<Icons.listTodo size={16} />}
				size="md"
				bodyClassName="queue-dialog-body"
			>
				<ProofreadQueuePanel />
			</Dialog>

			{/* 错误列表：按章节 → 段落分组 */}
			<div className="proof-list" ref={proofreadContentRef}>
				{displayResults.length === 0 ? (
					<EmptyState
						icon={<Icons.search size={28} />}
						message="点击「开始检测」对当前章节进行 AI 校对"
					/>
				) : (
					<>
						<div className="proof-group-head">
							<span className="proof-group-title">
								<Icons.book size={13} />
								<span className="truncate">{chapterTitle}</span>
							</span>
							<span className="proof-group-meta">
								{displayResults.length} 段 · {normalErrors} 问题
							</span>
						</div>

						{displayResults.map((paraResult, i) => (
							<div
								key={paraResult.paragraphIndex}
								ref={(el) => {
									paragraphRefs.current[paraResult.paragraphIndex] = el;
								}}
								className={`proof-para${ttsPlaying && ttsHighlightedPara === paraResult.paragraphIndex ? " is-tts" : ""}${highlightedParagraph === paraResult.paragraphIndex ? " is-active" : ""}`}
								onClick={() => {
									// 先清除再设置，确保 ReaderPanel 的 useEffect 一定触发滚动
									setHighlightedParagraph(null);
									setTimeout(() => {
										setHighlightedParagraph(paraResult.paragraphIndex);
									}, 0);
									// 点击段落时自动切换起始行到该段落
									if (!checking) {
										setStartLine(paraResult.paragraphIndex);
									}
								}}
							>
								<div className="proof-para-head">
									<span className="proof-para-index">
										#{paraResult.paragraphIndex + 1}
									</span>
									<p className="proof-para-text">
										{paraResult.originalText.length > 200
											? paraResult.originalText.slice(0, 200) + "…"
											: paraResult.originalText}
									</p>
									<Button
										size="sm"
										variant="ghost"
										className={`proof-para-check${paraResult.status === "checking" ? " is-checking" : ""}${paraResult.status === "done" && paraResult.errors.length === 0 ? " is-clean" : ""}${paraResult.status === "error" ? " is-failed" : ""}`}
										onClick={(e) => {
											e.stopPropagation();
											handleSingleLineCheck(paraResult.paragraphIndex, i);
										}}
										disabled={
											checking ||
											(singleCheckingLine !== null && singleCheckingLine !== i) ||
											paraResult.status === "checking"
										}
										title={
											paraResult.status === "checking" ? "检测中…" :
											paraResult.status === "error" ? "检测失败，点击重试" :
											paraResult.status === "done" && paraResult.errors.length === 0 ? "未发现问题，点击重新检测" :
											"检测此段"
										}
									>
										{paraResult.status === "checking" ? (
											<>
												<Spinner className="proof-spinner" />
												检测中
											</>
										) : paraResult.status === "error" ? (
											<>
												<Icons.error size={13} />
												重试
											</>
										) : paraResult.status === "done" && paraResult.errors.length === 0 ? (
											<>
												<Icons.check size={13} />
												无问题
											</>
										) : (
											<>
												<Icons.search size={13} />
												检测
											</>
										)}
									</Button>
								</div>

								{/* 检测状态已整合到检测按钮中，仅在有错误时渲染错误卡片 */}
								{paraResult.errors.length > 0 && (
									<div className="proof-errors">
										{paraResult.errors.map((err: ProofreadError) => {
											const typeInfo = ERROR_TYPE_LABELS[err.errorType];
											const IconComponent = typeInfo ? Icons[typeInfo.icon] : null;
											return (
												<div
													key={err.id}
													className={`proof-error is-${err.errorType}${err.applied ? " is-applied" : ""}${err.skipped ? " is-skipped" : ""}`}
												>
													<div className="proof-error-head">
														<Badge className={`proof-error-badge is-${err.errorType}`}>
															{IconComponent && <IconComponent size={11} />}
															<span>{typeInfo ? typeInfo.label : err.errorType}</span>
														</Badge>
														<span className="proof-error-loc">
															位置 {err.startIndex}–{err.endIndex}
														</span>
														{err.applied && <Badge tone="success">已采纳</Badge>}
														{err.skipped && <Badge>已忽略</Badge>}
													</div>
													<div className="proof-error-diff">
														<span className="proof-error-original">
															{err.originalText}
														</span>
														<Icons.chevronRight size={12} className="proof-error-arrow" />
														<span className="proof-error-fixed">
															{err.correctedText}
														</span>
													</div>
													{err.suggestion && (
														<p className="proof-error-note">
															<Icons.info size={12} />
															<span>{err.suggestion}</span>
														</p>
													)}
													<div className="proof-error-actions">
														<Button
															size="sm"
															variant="secondary"
															className={err.applied ? "proof-btn-undo" : "proof-btn-apply"}
															onClick={(e) => {
																e.stopPropagation();
																handleApply(paraResult, err);
															}}
														>
															{err.applied ? "撤销" : "采纳"}
														</Button>
														<Button
															size="sm"
															variant="ghost"
															onClick={(e) => {
																e.stopPropagation();
																handleSkip(paraResult, err);
															}}
														>
															{err.skipped ? "取消忽略" : "忽略"}
														</Button>
													</div>
												</div>
											);
										})}
									</div>
								)}

								{/* 段落合并建议 */}
								{paraResult.mergeSuggestion && !paraResult.mergeSuggestion.applied && (
									<div className="proof-merge">
										<div className="proof-merge-head">
											<Icons.combine size={13} />
											<span>段落合并建议</span>
										</div>
										<p className="proof-merge-reason">
											{paraResult.mergeSuggestion.reason || "AI建议将此段落与下一段合并"}
										</p>
										<div className="proof-merge-actions">
											<Button
												size="sm"
												variant="secondary"
												onClick={(e) => {
													e.stopPropagation();
													handleAcceptMerge(paraResult);
												}}
											>
												<Icons.combine size={13} />
												合并段落
											</Button>
											<Button
												size="sm"
												variant="ghost"
												onClick={(e) => {
													e.stopPropagation();
													handleRejectMerge(paraResult);
												}}
											>
												忽略
											</Button>
										</div>
									</div>
								)}
							</div>
						))}
					</>
				)}
			</div>

			{/* 底部批量操作 */}
			{remainingNormalErrors > 0 && (
				<div className="proof-footer">
					<span className="proof-footer-info">
						剩余 <strong>{remainingNormalErrors}</strong> 处未处理
					</span>
					<div className="proof-footer-actions">
						<Button
							size="sm"
							variant="secondary"
							onClick={handleSkipAll}
							disabled={busy}
							title="批量忽略当前章节所有未处理错误"
						>
							<Icons.eyeOff size={14} />
							全部忽略
						</Button>
						<Button
							size="sm"
							variant="primary"
							onClick={handleApplyAll}
							disabled={busy}
							title={`批量采纳当前章节所有未处理错误（共 ${remainingNormalErrors} 个）`}
						>
							<Icons.checkAll size={14} />
							全部采纳
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}
