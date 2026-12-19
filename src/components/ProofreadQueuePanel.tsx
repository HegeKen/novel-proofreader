// ============================================================
// 批量校对队列 — 紧凑章节选择列表 + 任务进度
// ============================================================
import { useRef, useState } from "react";
import { useNovelStore } from "../stores/novelStore";
import { useProofreadMetaStore } from "../stores/proofreadMetaStore";
import { useAICheck } from "../hooks/useAICheck";
import { useChapterTitleSuggestion } from "../hooks/useChapterTitleSuggestion";
import { Icons } from "./Icons";
import { Button, Checkbox, IconButton, Progress } from "./ui";
import { isDefaultChapterTitle } from "../utils/chapterSplit";
import { logger } from "../utils/logger";

export function ProofreadQueuePanel() {
	const queue = useProofreadMetaStore((s) => s.proofreadQueue);
	const currentTaskId = useProofreadMetaStore((s) => s.currentProofreadingTaskId);
	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const chapters = useNovelStore((s) => s.chapters);
	const currentChapterIndex = useNovelStore((s) => s.currentChapterIndex);
	const addToQueue = useProofreadMetaStore((s) => s.addToProofreadQueue);
	const removeFromQueue = useProofreadMetaStore((s) => s.removeFromProofreadQueue);
	const updateQueueItemStatus = useProofreadMetaStore((s) => s.updateQueueItemStatus);
	const clearQueue = useProofreadMetaStore((s) => s.clearProofreadQueue);
	const setCurrentProofreadingTaskId = useProofreadMetaStore((s) => s.setCurrentProofreadingTaskId);

	const [selectedChapters, setSelectedChapters] = useState<number[]>([]);
	const [isRunning, setIsRunning] = useState(false);
	/** 用户是否请求停止队列（中断后队列项保持待处理，不标为完成） */
	const cancelRequestedRef = useRef(false);

	// 章节名推荐（复用共享 hook）
	const {
		suggestingChapterId,
		chapterTitleSuggestions,
		handleSuggestChapterTitle,
		handleApplyChapterTitle,
		handleCloseSuggestions,
	} = useChapterTitleSuggestion();

	const { checkChapter, cancelCheck } = useAICheck();

	// 选择/取消选择章节
	const toggleChapterSelection = (chapterId: number) => {
		setSelectedChapters((prev) =>
			prev.includes(chapterId)
				? prev.filter((id) => id !== chapterId)
				: [...prev, chapterId]
		);
	};

	// 全选/取消全选
	const toggleSelectAll = () => {
		if (selectedChapters.length === chapters.length) {
			setSelectedChapters([]);
		} else {
			setSelectedChapters(chapters.map((ch) => ch.id));
		}
	};

	// 添加选中章节到队列
	const handleAddToQueue = () => {
		if (selectedChapters.length === 0) return;
		const items = selectedChapters
			.map((chapterId) => {
				const chapter = chapters.find((ch) => ch.id === chapterId);
				return chapter
					? {
							chapterId: chapter.id,
							chapterTitle: chapter.title,
							novelId: currentNovelId || "",
					  }
					: null;
			})
			.filter((item): item is { chapterId: number; chapterTitle: string; novelId: string } => item !== null);
		addToQueue(items);
		setSelectedChapters([]);
	};

	// 处理队列中的任务
	const processQueue = async () => {
		if (isRunning || queue.length === 0) return;
		cancelRequestedRef.current = false;
		setIsRunning(true);

		for (const item of queue) {
			if (cancelRequestedRef.current) break;
			if (item.status !== "pending") continue;

			setCurrentProofreadingTaskId(item.id);
			updateQueueItemStatus(item.id, "running");

			try {
				// 从 store 实时读取章节列表，避免闭包捕获过期快照
				const latestState = useNovelStore.getState();
				// 队列项属于其他小说时跳过，避免在错误的小说上执行校对
				if (item.novelId && item.novelId !== latestState.currentNovelId) {
					updateQueueItemStatus(item.id, "error", "队列项属于其他小说，请切换到对应小说后重试");
					continue;
				}
				// 切换到对应章节
				const chapterIndex = latestState.chapters.findIndex((ch) => ch.id === item.chapterId);
				if (chapterIndex < 0) {
					updateQueueItemStatus(item.id, "error", "未找到对应章节，可能已重新断章");
					continue;
				}
				latestState.setCurrentChapterIndex(chapterIndex);
				await new Promise((resolve) => setTimeout(resolve, 500));

				// 执行校对
				await checkChapter("chapter", 0);
				// 被用户中断：保留待处理状态，不能误标为已完成
				if (cancelRequestedRef.current) {
					updateQueueItemStatus(item.id, "pending");
					break;
				}
				updateQueueItemStatus(item.id, "done");
			} catch (error) {
				logger.errorGeneric("[ProofreadQueue]", "章节校对失败:", item.chapterTitle, error);
				updateQueueItemStatus(item.id, "error", error instanceof Error ? error.message : "Unknown error");
			}
		}

		cancelRequestedRef.current = false;
		setCurrentProofreadingTaskId(null);
		setIsRunning(false);
	};

	/** 停止队列：中断当前章节请求，后续章节保持待处理 */
	const handleCancelQueue = () => {
		cancelRequestedRef.current = true;
		cancelCheck();
	};

	// 获取队列统计
	const pendingCount = queue.filter((item) => item.status === "pending").length;
	const runningCount = queue.filter((item) => item.status === "running").length;
	const doneCount = queue.filter((item) => item.status === "done").length;
	const errorCount = queue.filter((item) => item.status === "error").length;

	// 已完成（成功 + 失败）占队列总数的百分比
	const finishedCount = doneCount + errorCount;
	const progressPercent = queue.length > 0 ? Math.round((finishedCount / queue.length) * 100) : 0;

	return (
		<div className="queue-panel">
			{/* 队列概览：紧凑统计 + 进度条 */}
			<div className="queue-overview">
				<div className="queue-stats">
					<span className="queue-stat">
						<Icons.clock size={12} />
						<strong>{pendingCount}</strong>
						<span>待处理</span>
					</span>
					<span className="queue-stat">
						<Icons.loader2 size={12} className={runningCount > 0 ? "spin" : undefined} />
						<strong>{runningCount}</strong>
						<span>进行中</span>
					</span>
					<span className="queue-stat">
						<Icons.checkCircle size={12} />
						<strong>{doneCount}</strong>
						<span>已完成</span>
					</span>
					<span className="queue-stat">
						<Icons.alertCircle size={12} />
						<strong>{errorCount}</strong>
						<span>失败</span>
					</span>
				</div>
				<div className="queue-progress">
					<Progress value={progressPercent} />
					<span className="queue-progress-text">
						{finishedCount}/{queue.length} · {progressPercent}%
					</span>
				</div>
			</div>

			{/* 章节选择列表 */}
			<div className="queue-section">
				<div className="queue-section-head">
					<label className="queue-select-all">
						<Checkbox
							checked={selectedChapters.length === chapters.length && chapters.length > 0}
							onCheckedChange={toggleSelectAll}
						/>
						<span>全选</span>
					</label>
					<span className="queue-section-meta">
						已选 {selectedChapters.length}/{chapters.length}
					</span>
				</div>

				<div className="queue-chapters">
					{chapters.map((chapter, index) => {
						const hasNoTitle = isDefaultChapterTitle(chapter.title);
						const isSuggesting = suggestingChapterId === chapter.id;
						const suggestions = chapterTitleSuggestions[chapter.id] ?? [];
						const showSuggestions = suggestingChapterId === chapter.id && suggestions.length > 0;

						return (
							<div key={chapter.id} className="queue-chapter-block">
								<div
									className={`queue-chapter${selectedChapters.includes(chapter.id) ? " is-selected" : ""}${index === currentChapterIndex ? " is-current" : ""}`}
								>
									<Checkbox
										checked={selectedChapters.includes(chapter.id)}
										onCheckedChange={() => toggleChapterSelection(chapter.id)}
										aria-label={`选择章节 ${chapter.title}`}
									/>
									<span className="queue-chapter-index">{index + 1}</span>
									<span className="queue-chapter-title" title={chapter.title}>
										{chapter.title}
									</span>
									{index === currentChapterIndex && (
										<span className="queue-chapter-tag">当前</span>
									)}
									{hasNoTitle && (
										<IconButton
											size="sm"
											label="AI 推荐章节名"
											disabled={isSuggesting}
											onClick={() => handleSuggestChapterTitle(chapter.id, index)}
										>
											<Icons.sparkle size={13} />
										</IconButton>
									)}
								</div>
								{showSuggestions && (
									<div className="queue-suggestions">
										<div className="queue-suggestions-head">
											<span>AI 推荐章节名</span>
											<IconButton
												size="sm"
												label="关闭推荐"
												onClick={() => handleCloseSuggestions(chapter.id)}
											>
												<Icons.x size={13} />
											</IconButton>
										</div>
										{suggestions.map((title, idx) => (
											<button
												key={idx}
												type="button"
												className="queue-suggestion"
												onClick={() => handleApplyChapterTitle(chapter.id, title)}
											>
												{title}
											</button>
										))}
									</div>
								)}
							</div>
						);
					})}
				</div>
			</div>

			{/* 任务队列：紧凑行 */}
			{queue.length > 0 && (
				<div className="queue-section">
					<div className="queue-section-head">
						<span className="queue-section-title">任务队列</span>
						<span className="queue-section-meta">{queue.length} 项</span>
					</div>
					<div className="queue-tasks">
						{queue.map((item) => (
							<div
								key={item.id}
								className={`queue-task is-${item.status}${currentTaskId === item.id ? " is-current" : ""}`}
							>
								<span className="queue-task-icon">
									{item.status === "pending" && <Icons.circle size={13} />}
									{item.status === "running" && <Icons.loader2 size={13} className="spin" />}
									{item.status === "done" && <Icons.checkCircle size={13} />}
									{item.status === "error" && <Icons.alertTriangle size={13} />}
								</span>
								<span className="queue-task-title" title={item.chapterTitle}>
									{item.chapterTitle}
								</span>
								<span className="queue-task-state">
									{item.status === "pending" ? "待处理" :
										item.status === "running" ? "进行中" :
										item.status === "done" ? "已完成" : "失败"}
								</span>
								<IconButton
									size="sm"
									label="从队列移除"
									onClick={() => removeFromQueue(item.id)}
								>
									<Icons.x size={13} />
								</IconButton>
								{item.status === "error" && item.errorMessage && (
									<span className="queue-task-error">{item.errorMessage}</span>
								)}
							</div>
						))}
					</div>
				</div>
			)}

			{/* 底部操作 */}
			<div className="queue-actions">
				<Button
					size="sm"
					variant="ghost"
					onClick={clearQueue}
					disabled={queue.length === 0}
				>
					<Icons.trash2 size={14} />
					清空队列
				</Button>
				<span className="queue-actions-spacer" />
				<Button
					size="sm"
					variant="secondary"
					onClick={handleAddToQueue}
					disabled={selectedChapters.length === 0}
				>
					<Icons.plus size={14} />
					添加选中 ({selectedChapters.length})
				</Button>
				<Button
					size="sm"
					variant="primary"
					onClick={isRunning ? handleCancelQueue : processQueue}
					disabled={!isRunning && pendingCount === 0}
					title={isRunning ? "停止队列，当前章节保持待处理" : "开始批量校对"}
				>
					<Icons.play size={14} />
					{isRunning ? "停止校对" : `开始校对 (${pendingCount})`}
				</Button>
			</div>
		</div>
	);
}
