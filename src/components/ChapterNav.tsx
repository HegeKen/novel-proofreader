// ============================================================
// 章节导航侧栏（支持分卷小说）
// ============================================================
import { useEffect, useRef, forwardRef, useState, useCallback } from "react";
import { useNovelStore } from "../stores/novelStore";
import { useUIStore } from "../stores/uiStore";
import { EmptyState } from "./EmptyState";
import { Icons } from "./Icons";
import { useSwipeGesture } from "../hooks/useSwipeGesture";
import { useChapterTitleSuggestion } from "../hooks/useChapterTitleSuggestion";
import type { Chapter } from "../types";
import { logger } from "../utils/logger";
import { splitChapters, isDefaultChapterTitle } from "../utils/chapterSplit";
import { Button } from "./Button";
import { Tooltip } from "./ui/tooltip";

const ChapterItem = forwardRef<HTMLButtonElement, {
	chapter: Chapter;
	index: number;
	isActive: boolean;
	onSelect: () => void;
	hasNoTitle?: boolean;
	isSuggesting?: boolean;
	showSuggestions?: boolean;
	chapterTitleSuggestions?: string[];
	onSuggestTitle?: () => void;
	onApplyTitle?: (title: string) => void;
	onCloseSuggestions?: () => void;
}>(({
	chapter,
	index,
	isActive,
	onSelect,
	hasNoTitle = false,
	isSuggesting = false,
	showSuggestions = false,
	chapterTitleSuggestions = [],
	onSuggestTitle,
	onApplyTitle,
	onCloseSuggestions
}, ref) => {
	const proofreadStatus = useNovelStore((s) => s.proofreadStatus);
	const toggleProofreadStatus = useNovelStore((s) => s.toggleProofreadStatus);
	const isProofread = proofreadStatus[chapter.id] ?? false;

	const swipeHandlers = useSwipeGesture({
		onSwipeLeft: () => toggleProofreadStatus(chapter.id),
		onSwipeRight: () => toggleProofreadStatus(chapter.id),
		threshold: 60,
	});

	return (
		<div className="chapter-row">
			<button
				ref={ref}
				className={`chapter-row-btn${isActive ? " is-active" : ""}${isProofread ? " is-proofread" : ""}`}
				onClick={onSelect}
				onTouchStart={swipeHandlers.onTouchStart}
				onTouchMove={swipeHandlers.onTouchMove}
				onTouchEnd={swipeHandlers.onTouchEnd}
				title={`${chapter.title}${isProofread ? " (已校对)" : ""}`}
			>
				<span className="chapter-row-index">{index + 1}</span>
				<span className="chapter-row-body">
					<span className="chapter-row-title">{chapter.title}</span>
					<span className="chapter-row-meta">
						{chapter.content.replace(/\s/g, "").length} 字
					</span>
				</span>
				{isProofread && <Icons.circleCheckBig size={14} className="chapter-row-check" />}
				{hasNoTitle && (
					<span
						className={`chapter-row-ai${isSuggesting ? " is-loading" : ""}`}
						onClick={(e) => {
							e.stopPropagation();
							onSuggestTitle?.();
						}}
						role="button"
						tabIndex={0}
						aria-label="AI 推荐章节名"
						onKeyDown={(e) => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								e.stopPropagation();
								onSuggestTitle?.();
							}
						}}
					>
						<Icons.sparkle size={13} />
					</span>
				)}
			</button>
			{showSuggestions && (
				<div className="chapter-suggest">
					<div className="chapter-suggest-head">
						<span>AI 推荐章节名</span>
						<button
							className="chapter-suggest-close"
							onClick={(e) => {
								e.stopPropagation();
								onCloseSuggestions?.();
							}}
							aria-label="关闭推荐"
						>
							<Icons.x size={13} />
						</button>
					</div>
					{chapterTitleSuggestions.map((title, idx) => (
						<button
							key={idx}
							className="chapter-suggest-item"
							onClick={(e) => {
								e.stopPropagation();
								onApplyTitle?.(title);
							}}
						>
							{title}
						</button>
					))}
				</div>
			)}
		</div>
	);
});

const VolumeItem = ({
	volume,
	chapters,
	currentChapterIndex,
	isExpanded,
	onToggleExpand,
	onChapterSelect,
	directChapters,
	suggestingChapterId,
	chapterTitleSuggestions,
	onSuggestChapterTitle,
	onApplyChapterTitle,
	onCloseSuggestions,
}: {
	volume: Chapter;
	chapters: Chapter[];
	currentChapterIndex: number;
	isExpanded: boolean;
	onToggleExpand: () => void;
	onChapterSelect?: () => void;
	directChapters?: Chapter[];
	suggestingChapterId?: number | null;
	chapterTitleSuggestions?: Record<number, string[]>;
	onSuggestChapterTitle?: (chapterId: number, chapterIndex: number) => void;
	onApplyChapterTitle?: (chapterId: number, chapterIndex: number, title: string) => void;
	onCloseSuggestions?: (chapterId: number) => void;
}) => {
	const setCurrentChapterIndex = useNovelStore((s) => s.setCurrentChapterIndex);
	const proofreadStatus = useNovelStore((s) => s.proofreadStatus);

	const volumeChapters = directChapters ?? chapters.filter((ch) => ch.parentId === volume.id && !ch.isVolume);
	const allProofread = volumeChapters.length > 0 && volumeChapters.every((ch) => proofreadStatus[ch.id]);

	return (
		<div className="chapter-volume">
			<button
				className={`chapter-volume-btn${allProofread ? " is-proofread" : ""}`}
				onClick={onToggleExpand}
				title={`${volume.title}${allProofread ? " (全部已校对)" : ""}`}
				aria-expanded={isExpanded}
			>
				<Icons.chevronRight
					size={14}
					className={`chapter-volume-chevron${isExpanded ? " is-expanded" : ""}`}
				/>
				<span className="chapter-volume-title">{volume.title}</span>
				{allProofread && <Icons.circleCheckBig size={14} className="chapter-row-check" />}
			</button>
			{isExpanded && (
				<div className="chapter-volume-items">
					{volumeChapters.map((ch, volIdx) => {
						const isActive = ch.id === currentChapterIndex;
						const hasNoTitle = isDefaultChapterTitle(ch.title);
						const isSuggesting = suggestingChapterId === ch.id;
						const showSuggestions =
							suggestingChapterId === ch.id && (chapterTitleSuggestions?.[ch.id]?.length ?? 0) > 0;
						return (
							<ChapterItem
								key={ch.id}
								chapter={ch}
								index={volIdx}
								isActive={isActive}
								hasNoTitle={hasNoTitle}
								isSuggesting={isSuggesting}
								showSuggestions={showSuggestions}
								chapterTitleSuggestions={chapterTitleSuggestions?.[ch.id] || []}
								onSelect={() => {
									setCurrentChapterIndex(ch.id);
									if (onChapterSelect) {
										onChapterSelect();
									}
								}}
								onSuggestTitle={() => onSuggestChapterTitle?.(ch.id, volIdx)}
								onApplyTitle={(title) => onApplyChapterTitle?.(ch.id, volIdx, title)}
								onCloseSuggestions={() => onCloseSuggestions?.(ch.id)}
							/>
						);
					})}
				</div>
			)}
		</div>
	);
};

export function ChapterNav({
	onChapterSelect,
	onOpenCJKVariantScan,
}: { onChapterSelect?: () => void; onOpenCJKVariantScan?: () => void } = {}) {
	const chapters = useNovelStore((s) => s.chapters);
	const currentChapterIndex = useNovelStore((s) => s.currentChapterIndex);
	const setCurrentChapterIndex = useNovelStore((s) => s.setCurrentChapterIndex);
	const proofreadStatus = useNovelStore((s) => s.proofreadStatus);
	const hideProofread = useUIStore((s) => s.hideProofread);
	const setHideProofread = useUIStore((s) => s.setHideProofread);
	const chapterListRef = useRef<HTMLDivElement>(null);
	const activeItemRef = useRef<HTMLButtonElement>(null);

	const [userCollapsedVolumes, setUserCollapsedVolumes] = useState<Set<number>>(new Set());

	const proofreadCount = Object.values(proofreadStatus).filter(Boolean).length;

	// 计算每个卷是否应该展开（用户未折叠的卷默认展开）
	const getVolumeExpandedState = useCallback(
		(volumeId: number): boolean => {
			if (userCollapsedVolumes.has(volumeId)) {
				return false;
			}
			return true;
		},
		[userCollapsedVolumes],
	);

	// 切换卷展开状态
	const toggleVolumeExpand = useCallback(
		(volumeId: number) => {
			setUserCollapsedVolumes((prev) => {
				const newSet = new Set(prev);
				if (newSet.has(volumeId)) {
					newSet.delete(volumeId);
					logger.proofread(`[ChapterNav] 展开卷 ${volumeId}`);
				} else {
					newSet.add(volumeId);
					logger.proofread(`[ChapterNav] 折叠卷 ${volumeId}`);
				}
				return newSet;
			});
		},
		[],
	);

	// AI 章节名推荐（复用共享 hook）
	const {
		suggestingChapterId,
		chapterTitleSuggestions,
		handleSuggestChapterTitle,
		handleApplyChapterTitle,
		handleCloseSuggestions,
	} = useChapterTitleSuggestion();

	// 兼容 VolumeItem 的三参数签名（chapterIndex 仅用于定位，hook 内部按 chapterId 查找）
	const applyChapterTitle = useCallback(
		(chapterId: number, _chapterIndex: number, title: string) => {
			handleApplyChapterTitle(chapterId, title);
		},
		[handleApplyChapterTitle],
	);

	// 重新断章相关状态
	const [isResplitting, setIsResplitting] = useState(false);
	const novels = useNovelStore((s) => s.novels);
	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const setChapters = useNovelStore((s) => s.setChapters);

	// 重新断章处理函数
	const handleResplitChapters = useCallback(async () => {
		const currentNovel = novels.find((n) => n.id === currentNovelId);
		if (!currentNovel?.fullText) {
			useUIStore.getState().showToast("无法获取小说内容", "error");
			return;
		}

		setIsResplitting(true);
		try {
			logger.info("[ChapterNav] 重新断章开始");
			const newChapters = splitChapters(currentNovel.fullText);
			setChapters(newChapters);
			useUIStore.getState().showToast(`重新断章完成，共 ${newChapters.length} 章`, "success");
			logger.info("[ChapterNav] 重新断章完成", newChapters.length);
		} catch (error) {
			logger.errorGeneric("[ChapterNav] 重新断章失败:", error);
			useUIStore.getState().showToast("重新断章失败", "error");
		} finally {
			setIsResplitting(false);
		}
	}, [novels, currentNovelId, setChapters]);

	// 当当前章节变化时，滚动到 active 项并居中
	useEffect(() => {
		if (activeItemRef.current && chapterListRef.current) {
			const container = chapterListRef.current;
			const activeItem = activeItemRef.current;

			const containerRect = container.getBoundingClientRect();
			const itemRect = activeItem.getBoundingClientRect();

			const relativeTop = itemRect.top - containerRect.top;
			const targetScrollTop =
				container.scrollTop + relativeTop - container.offsetHeight / 2 + itemRect.height / 2;

			container.scrollTo({
				top: Math.max(0, targetScrollTop),
				behavior: "smooth",
			});
		}
	}, [currentChapterIndex]);

	if (chapters.length === 0) {
		return (
			<div className="chapter-nav">
				<header className="chapter-nav-header">
					<span className="chapter-nav-title">
						<Icons.list size={14} />
						章节
					</span>
				</header>
				<EmptyState icon={<Icons.list size={32} />} message="导入 TXT 文件后" hint="章节将在此列出" />
			</div>
		);
	}

	// 获取所有卷名
	const volumes = chapters.filter((ch) => ch.isVolume);
	// 获取没有父卷的章节（前言或独立章节）
	const standaloneChapters = chapters.filter((ch) => !ch.isVolume && ch.parentId === undefined);

	// 是否存在分卷
	const hasVolumes = volumes.length > 0;

	// 根据 hideProofread 过滤
	const filteredVolumes = hideProofread
		? volumes.filter((vol) => {
				const volumeChapters = chapters.filter((ch) => ch.parentId === vol.id && !ch.isVolume);
				return !volumeChapters.every((ch) => proofreadStatus[ch.id]);
			})
		: volumes;

	const filteredStandalone = hideProofread
		? standaloneChapters.filter((ch) => !proofreadStatus[ch.id])
		: standaloneChapters;

	// 所有章节（用于无分卷时的直接显示）
	const allNonVolumeChapters = chapters.filter((ch) => !ch.isVolume);
	const filteredAllChapters = hideProofread
		? allNonVolumeChapters.filter((ch) => !proofreadStatus[ch.id])
		: allNonVolumeChapters;

	// 计算显示的章节总数
	const totalDisplayed = hasVolumes
		? filteredStandalone.length +
			filteredVolumes.reduce((acc, vol) => {
				return acc + chapters.filter((ch) => ch.parentId === vol.id && !ch.isVolume).length;
			}, 0)
		: filteredAllChapters.length;

	return (
		<div className="chapter-nav">
			<header className="chapter-nav-header">
				<span className="chapter-nav-title">
					<Icons.list size={14} />
					章节
				</span>
				<div className="chapter-nav-meta">
					<span className="chapter-nav-count">
						{totalDisplayed}/{chapters.length}
					</span>
					{proofreadCount > 0 && (
						<Tooltip content={hideProofread ? "显示已校对章节" : "隐藏已校对章节"}>
							<button
								className={`chapter-nav-filter${hideProofread ? " is-on" : ""}`}
								onClick={() => setHideProofread(!hideProofread)}
								aria-label={hideProofread ? "显示已校对章节" : "隐藏已校对章节"}
							>
								<Icons.circleCheckBig size={13} />
								{hideProofread ? "显示" : "隐藏"}
							</button>
						</Tooltip>
					)}
				</div>
			</header>
			<div className="chapter-nav-actions">
				<Button
					variant="ghost"
					size="sm"
					onClick={onOpenCJKVariantScan}
					title="检查变体字、半角全角字符及繁体字"
					icon={<Icons.search size={14} />}
				>
					变体字
				</Button>
				<Button
					variant="ghost"
					size="sm"
					onClick={handleResplitChapters}
					disabled={isResplitting}
					title="重新识别章节标题并分割"
					icon={<Icons.refreshCw size={14} className={isResplitting ? "spin" : ""} />}
				>
					{isResplitting ? "断章中" : "重新断章"}
				</Button>
			</div>
			<div className="chapter-nav-list" ref={chapterListRef}>
				{hasVolumes ? (
					<>
						{filteredStandalone.length > 0 && (
							<VolumeItem
								key={0}
								volume={{ id: 0, title: "前言/序章", startIndex: 0, endIndex: 0, content: "", isVolume: true }}
								chapters={[]}
								currentChapterIndex={currentChapterIndex}
								isExpanded={getVolumeExpandedState(0)}
								onToggleExpand={() => toggleVolumeExpand(0)}
								onChapterSelect={onChapterSelect}
								directChapters={filteredStandalone}
								suggestingChapterId={suggestingChapterId}
								chapterTitleSuggestions={chapterTitleSuggestions}
								onSuggestChapterTitle={handleSuggestChapterTitle}
								onApplyChapterTitle={applyChapterTitle}
								onCloseSuggestions={handleCloseSuggestions}
							/>
						)}
						{filteredVolumes.map((vol) => {
							const chaptersToPass = hideProofread
								? chapters.filter((ch) => !proofreadStatus[ch.id])
								: chapters;
							return (
								<VolumeItem
									key={vol.id}
									volume={vol}
									chapters={chaptersToPass}
									currentChapterIndex={currentChapterIndex}
									isExpanded={getVolumeExpandedState(vol.id)}
									onToggleExpand={() => toggleVolumeExpand(vol.id)}
									onChapterSelect={onChapterSelect}
									suggestingChapterId={suggestingChapterId}
									chapterTitleSuggestions={chapterTitleSuggestions}
									onSuggestChapterTitle={handleSuggestChapterTitle}
									onApplyChapterTitle={applyChapterTitle}
									onCloseSuggestions={handleCloseSuggestions}
								/>
							);
						})}
					</>
				) : (
					filteredAllChapters.map((ch, index) => {
						const isActive = ch.id === currentChapterIndex;
						const hasNoTitle = isDefaultChapterTitle(ch.title);
						const isSuggesting = suggestingChapterId === ch.id;
						const showSuggestions =
							suggestingChapterId === ch.id && (chapterTitleSuggestions?.[ch.id]?.length ?? 0) > 0;
						return (
							<ChapterItem
								key={ch.id}
								ref={isActive ? activeItemRef : undefined}
								chapter={ch}
								index={index}
								isActive={isActive}
								hasNoTitle={hasNoTitle}
								isSuggesting={isSuggesting}
								showSuggestions={showSuggestions}
								chapterTitleSuggestions={chapterTitleSuggestions?.[ch.id] || []}
								onSelect={() => {
									setCurrentChapterIndex(ch.id);
									if (onChapterSelect) {
										onChapterSelect();
									}
								}}
								onSuggestTitle={() => handleSuggestChapterTitle(ch.id, index)}
								onApplyTitle={(title) => handleApplyChapterTitle(ch.id, title)}
								onCloseSuggestions={() => handleCloseSuggestions(ch.id)}
							/>
						);
					})
				)}
			</div>
		</div>
	);
}
