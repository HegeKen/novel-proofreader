// ============================================================
// 跨小说全文搜索组件（浮层结果列表 + 键盘导航）
// ============================================================
import { useState, useCallback, useEffect, useRef } from "react";
import { useNovelStore } from "../stores/novelStore";
import { useUIStore } from "../stores/uiStore";
import { useProofreadStore } from "../stores/proofreadStore";
import { splitParagraphs, splitChapters } from "../utils/chapterSplit";
import { registerBackHandler } from "../utils/mobileBack";
import { Icons } from "./Icons";
import { Button } from "./Button";
import { IconButton, Input } from "./ui";

export interface SearchResult {
	novelId: string;
	novelName: string;
	chapterIndex: number;
	chapterTitle: string;
	paragraphIndex: number;
	lineNumber: number;
	text: string;
	matchStart: number;
	matchEnd: number;
}

export function GlobalSearch() {
	const [showSearch, setShowSearch] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
	const [currentMatchIndex, setCurrentMatchIndex] = useState(0);
	const inputRef = useRef<HTMLInputElement>(null);
	const resultsRef = useRef<HTMLDivElement>(null);

	// Android 返回键：关闭搜索面板
	useEffect(() => {
		return registerBackHandler(() => {
			if (!showSearch) return false;
			setShowSearch(false);
			return true;
		});
	}, [showSearch]);

	const novels = useNovelStore((s) => s.novels);
	const selectNovel = useNovelStore((s) => s.selectNovel);
	const setChapters = useNovelStore((s) => s.setChapters);
	const setCurrentChapterIndex = useNovelStore((s) => s.setCurrentChapterIndex);
	const setReadingMode = useUIStore((s) => s.setReadingMode);
	const setHighlightedParagraph = useProofreadStore((s) => s.setHighlightedParagraph);

	// 执行跨小说搜索
	const performSearch = useCallback((query: string) => {
		if (!query.trim()) {
			setSearchResults([]);
			return;
		}

		const results: SearchResult[] = [];
		const lowerQuery = query.toLowerCase();

		novels.forEach((novel) => {
			if (!novel.fullText) return;

			// 分割章节（复用与主界面一致的 splitChapters，保证标题/章节边界一致）
			const chapters = splitChapters(novel.fullText);

			chapters.forEach((chapter, chapterIndex) => {
				const paragraphs = splitParagraphs(chapter.content);
				const chapterTitle = chapter.title;

				let cumulativeLineNumber = 0; // 累计行号（从章节开始计算）

				paragraphs.forEach((para, paraIndex) => {
					const lowerPara = para.toLowerCase();
					const matchIndex = lowerPara.indexOf(lowerQuery);
					if (matchIndex >= 0) {
						// 计算匹配位置在当前段落中的行号（基于换行符）
						const textBeforeMatch = para.slice(0, matchIndex);
						const linesBeforeMatch = (textBeforeMatch.match(/\n/g) || []).length;
						const lineNumber = cumulativeLineNumber + linesBeforeMatch + 1; // +1 是因为行号从1开始

						// 提取上下文
						const contextStart = Math.max(0, matchIndex - 30);
						const contextEnd = Math.min(para.length, matchIndex + query.length + 30);
						const contextText = (contextStart > 0 ? "..." : "") +
							para.slice(contextStart, contextEnd) +
							(contextEnd < para.length ? "..." : "");

						results.push({
							novelId: novel.id,
							novelName: novel.name,
							chapterIndex,
							chapterTitle,
							paragraphIndex: paraIndex,
							lineNumber,
							text: contextText,
							matchStart: contextStart > 0 ? matchIndex - contextStart : matchIndex,
							matchEnd: matchIndex - contextStart + query.length,
						});
					}

					// 更新累计行号
					cumulativeLineNumber += (para.match(/\n/g) || []).length + 1;
				});
			});
		});

		setSearchResults(results);
		setCurrentMatchIndex(0);
	}, [novels]);

	// 处理搜索结果点击
	const handleResultClick = useCallback((result: SearchResult) => {
		// 选择小说
		selectNovel(result.novelId);

		// 加载章节（复用与主界面一致的 splitChapters，保证章节 ID/标题一致）
		const novel = novels.find((n) => n.id === result.novelId);
		if (novel && novel.fullText) {
			const chapters = splitChapters(novel.fullText);

			setChapters(chapters.map((ch, i) => ({ ...ch, id: i })));

			// 设置当前章节
			setCurrentChapterIndex(result.chapterIndex);

			// 设置高亮段落索引（这会触发 ReaderPanel 的滚动）
			setHighlightedParagraph(result.paragraphIndex);

			// 切换到校对模式（非阅读模式）以显示高亮效果
			setReadingMode(false);
			setShowSearch(false);
		}
	}, [novels, selectNovel, setChapters, setCurrentChapterIndex, setReadingMode, setHighlightedParagraph]);

	// 键盘导航：上下键移动高亮项
	const moveMatch = useCallback((delta: number) => {
		setCurrentMatchIndex((prev) => {
			const next = prev + delta;
			if (next < 0 || next >= searchResults.length) return prev;
			return next;
		});
	}, [searchResults.length]);

	// 快捷键处理
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key === "f") {
				e.preventDefault();
				setShowSearch(true);
			}
			if (e.key === "Escape" && showSearch) {
				setShowSearch(false);
			}
		};

		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [showSearch]);

	// 自动聚焦
	useEffect(() => {
		if (showSearch && inputRef.current) {
			inputRef.current.focus();
		}
	}, [showSearch]);

	// 高亮项变化时滚动到可视区域
	useEffect(() => {
		if (!showSearch) return;
		const container = resultsRef.current;
		if (!container) return;
		const item = container.querySelector<HTMLElement>(`[data-index="${currentMatchIndex}"]`);
		item?.scrollIntoView({ block: "nearest" });
	}, [showSearch, currentMatchIndex, searchResults.length]);

	// 输入框内的键盘导航：↑↓ 切换高亮，Enter 打开当前结果
	const handleInputKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLInputElement>) => {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				moveMatch(1);
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				moveMatch(-1);
			} else if (e.key === "Enter") {
				const target = searchResults[currentMatchIndex];
				if (target) handleResultClick(target);
			}
		},
		[moveMatch, searchResults, currentMatchIndex, handleResultClick],
	);

	return (
		<>
			<Button
				variant="ghost"
				size="sm"
				onClick={() => setShowSearch(true)}
				title="跨小说搜索 (Ctrl+F)"
				icon={<Icons.search size={15} />}
			>
				全局搜索
			</Button>

			{showSearch && (
				<div className="search-layer">
					{/* 点击遮罩关闭 */}
					<div
						className="search-layer-scrim"
						onClick={() => setShowSearch(false)}
					/>

					<div
						className="search-float"
						role="dialog"
						aria-modal="true"
						aria-label="跨小说全文搜索"
					>
						<div className="search-float-head">
							<span className="search-float-title">
								<Icons.search size={14} />
								跨小说全文搜索
							</span>
							<IconButton
								size="sm"
								label="关闭搜索"
								onClick={() => setShowSearch(false)}
							>
								<Icons.close size={14} />
							</IconButton>
						</div>

						<div className="search-field">
							<Icons.search size={14} className="search-field-icon" />
							<Input
								ref={inputRef}
								inputSize="sm"
								className="search-field-input"
								placeholder="搜索所有已导入的小说…"
								value={searchQuery}
								onChange={(e) => {
									setSearchQuery(e.target.value);
									performSearch(e.target.value);
								}}
								onKeyDown={handleInputKeyDown}
								aria-label="搜索关键词"
							/>
							{searchQuery && (
								<IconButton
									size="sm"
									label="清空搜索"
									className="search-field-clear"
									onClick={() => {
										setSearchQuery("");
										performSearch("");
									}}
								>
									<Icons.x size={13} />
								</IconButton>
							)}
						</div>

						<div className="search-meta">
							找到 {searchResults.length} 个匹配结果
						</div>

						<div className="search-results" ref={resultsRef}>
							{searchResults.length === 0 ? (
								<div className="search-empty">
									<Icons.search size={20} />
									<span>{searchQuery ? "未找到匹配结果" : "输入关键词开始搜索"}</span>
								</div>
							) : (
								searchResults.map((result, index) => (
									<button
										key={index}
										type="button"
										data-index={index}
										className={`search-result${index === currentMatchIndex ? " is-active" : ""}`}
										onClick={() => handleResultClick(result)}
									>
										<span className="search-result-head">
											<span className="search-result-novel" title={result.novelName}>
												{result.novelName}
											</span>
											<span className="search-result-chapter" title={result.chapterTitle}>
												<Icons.book size={12} />
												<span className="truncate">{result.chapterTitle}</span>
											</span>
											<span className="search-result-line">行 {result.lineNumber}</span>
										</span>
										<span className="search-result-text">
											{result.text.slice(0, result.matchStart)}
											<span className="search-mark">
												{result.text.slice(result.matchStart, result.matchEnd)}
											</span>
											{result.text.slice(result.matchEnd)}
										</span>
									</button>
								))
							)}
						</div>

						{searchResults.length > 0 && (
							<div className="search-footer">
								<IconButton
									size="sm"
									label="上一个匹配"
									onClick={() => moveMatch(-1)}
									disabled={currentMatchIndex === 0}
								>
									<Icons.chevronUp size={14} />
								</IconButton>
								<span className="search-footer-count">
									{currentMatchIndex + 1} / {searchResults.length}
								</span>
								<IconButton
									size="sm"
									label="下一个匹配"
									onClick={() => moveMatch(1)}
									disabled={currentMatchIndex === searchResults.length - 1}
								>
									<Icons.chevronDown size={14} />
								</IconButton>
								<span className="search-footer-hint">↑↓ 切换 · Enter 打开 · Esc 关闭</span>
							</div>
						)}
					</div>
				</div>
			)}
		</>
	);
}
