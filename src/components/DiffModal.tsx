// ============================================================
// 文本对比弹窗 - 精确到单字符高亮差异
// ============================================================
import { useState, useCallback, useMemo, useRef, useEffect } from "react";
import { useNovelStore } from "../stores/novelStore";
import { useUIStore } from "../stores/uiStore";
import { Icons } from "./Icons";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { Button } from "./Button";
import { Checkbox, IconButton } from "./ui";
import { diffLines, diffLinesFine, getDiffStats, type DiffLine } from "../utils/textDiff";
import { decodeTextBuffer } from "../utils/decodeText";
import { logger } from "../utils/logger";
import { useMobile } from "../hooks/useMobile";

interface Props {
	open: boolean;
	onClose: () => void;
}

/** 对比结果单批渲染行数（超出后点击「显示更多」继续加载） */
const DIFF_RENDER_STEP = 800;


export function DiffModal({ open, onClose }: Props) {
	const novels = useNovelStore((s) => s.novels);
	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const { isMobile } = useMobile();

	const [text1, setText1] = useState("");
	const [text2, setText2] = useState("");
	const [name1, setName1] = useState("文本1");
	const [name2, setName2] = useState("文本2");
	const [diffLines1, setDiffLines1] = useState<DiffLine[]>([]);
	const [diffLines2, setDiffLines2] = useState<DiffLine[]>([]);
	const [mergedLines, setMergedLines] = useState<DiffLine[]>([]);
	// 结果行分批渲染：整本对比可能产生数万行，一次全量挂载会卡死页面
	const [renderLimit, setRenderLimit] = useState(DIFF_RENDER_STEP);
	const [comparing, setComparing] = useState(false);
	const [showDiffOnly, setShowDiffOnly] = useState(false);
	const [fineMode, setFineMode] = useState(false);
	const [source1, setSource1] = useState<"file" | "novel" | "">("");
	const [source2, setSource2] = useState<"file" | "novel" | "">("");
	const [novel1Id, setNovel1Id] = useState<string>("");
	const [novel2Id, setNovel2Id] = useState<string>("");
	const [isPasting1, setIsPasting1] = useState(false);
	const [isPasting2, setIsPasting2] = useState(false);
	const [inputCollapsed, setInputCollapsed] = useState(false);

	const fileInput1Ref = useRef<HTMLInputElement>(null);
	const fileInput2Ref = useRef<HTMLInputElement>(null);
	const pasteArea1Ref = useRef<HTMLDivElement>(null);
	const pasteArea2Ref = useRef<HTMLDivElement>(null);
	const diffLeftRef = useRef<HTMLDivElement>(null);
	const diffRightRef = useRef<HTMLDivElement>(null);
	const mobileResultRef = useRef<HTMLDivElement>(null);
	const isSyncingScroll = useRef(false);
	const hasInitializedDefaultRef = useRef(false);

	// 默认小说仅在每次打开弹窗时初始化，避免清空选择后覆盖手动粘贴的内容
	useEffect(() => {
		if (!open) {
			hasInitializedDefaultRef.current = false;
			return;
		}
		if (hasInitializedDefaultRef.current || !currentNovelId || novels.length === 0) return;
		hasInitializedDefaultRef.current = true;
		if (novel1Id) return;

		/* eslint-disable react-hooks/set-state-in-effect */
		setNovel1Id(currentNovelId);
		setSource1("novel");
		const n = novels.find((nv) => nv.id === currentNovelId);
		if (n) {
			setText1(n.fullText || "");
			setName1(n.name);
		}
		/* eslint-enable react-hooks/set-state-in-effect */
	}, [open, currentNovelId, novels, novel1Id]);

	const stats = useMemo(
		() => getDiffStats([...diffLines1, ...diffLines2]),
		[diffLines1, diffLines2],
	);

	/** 按目标侧（1/2）批量更新输入状态，消除四个 handler 中的重复分支 */
	const setSide = useCallback((target: 1 | 2, patch: {
		text?: string;
		name?: string;
		source?: "file" | "novel" | "";
		novelId?: string;
		isPasting?: boolean;
	}) => {
		const setters = target === 1
			? [setText1, setName1, setSource1, setNovel1Id, setIsPasting1]
			: [setText2, setName2, setSource2, setNovel2Id, setIsPasting2];
		// 顺序：text / name / source / novelId / isPasting
		if (patch.text !== undefined) (setters[0] as (v: string) => void)(patch.text);
		if (patch.name !== undefined) (setters[1] as (v: string) => void)(patch.name);
		if (patch.source !== undefined) (setters[2] as (v: "file" | "novel" | "") => void)(patch.source);
		if (patch.novelId !== undefined) (setters[3] as (v: string) => void)(patch.novelId);
		if (patch.isPasting !== undefined) (setters[4] as (v: boolean) => void)(patch.isPasting);
	}, []);

	const handleFileLoad = useCallback(
		async (file: File, target: 1 | 2) => {
			try {
				const buffer = await file.arrayBuffer();
				const text = decodeTextBuffer(buffer);
				setSide(target, {
					text,
					name: file.name.replace(/\.txt$/i, ""),
					source: "file",
					isPasting: false,
				});
			} catch (err) {
				logger.errorGeneric("[DiffModal]", "文件加载失败:", err);
				useUIStore.getState().showToast("文件加载失败", "error");
			}
		},
		[setSide],
	);

	const handlePaste = useCallback((e: React.ClipboardEvent, target: 1 | 2) => {
		e.preventDefault();
		const text = e.clipboardData.getData("text/plain");
		setSide(target, {
			text,
			name: `文本 ${target}`,
			source: "",
			novelId: "",
			isPasting: false,
		});
	}, [setSide]);

	/** 点击「粘贴」进入编辑态时，若内容来自小说库则清空为空白待编辑，避免整本小说塞进 textarea 造成卡顿 */
	const handlePasteToggle = useCallback((target: 1 | 2) => {
		const isPasting = target === 1 ? isPasting1 : isPasting2;
		const source = target === 1 ? source1 : source2;
		if (!isPasting && source === "novel") {
			setSide(target, {
				text: "",
				name: `文本 ${target}`,
				source: "",
				novelId: "",
				isPasting: true,
			});
			return;
		}
		setSide(target, { isPasting: !isPasting });
	}, [isPasting1, isPasting2, source1, source2, setSide]);

	/** textarea 直接打字输入时实时写入 state，避免只有粘贴才能生效导致按钮一直 disabled */
	const handleTextChange = useCallback(
		(text: string, target: 1 | 2) => {
			setSide(target, {
				text,
				name: `文本 ${target}`,
				source: "",
				novelId: "",
			});
		},
		[setSide],
	);

	const handleClear = useCallback((target: 1 | 2) => {
		setSide(target, {
			text: "",
			name: `文本 ${target}`,
			source: "",
			novelId: "",
			isPasting: false,
		});
	}, [setSide]);

	const handleNovelSelect = useCallback(
		(novelId: string, target: 1 | 2) => {
			const novel = novels.find((n) => n.id === novelId);
			if (!novel) return;
			setSide(target, {
				novelId,
				text: novel.fullText || "",
				name: novel.name,
				source: "novel",
			});
		},
		[novels, setSide],
	);

	/** 将 diff 结果拆分为左右两列，保持行对齐 */
	const splitDiffColumns = useCallback((lines: DiffLine[]): { left: DiffLine[]; right: DiffLine[] } => {
		const left: DiffLine[] = [];
		const right: DiffLine[] = [];
		const placeholder = (): DiffLine => ({
			lineNumberOld: null,
			lineNumberNew: null,
			parts: [],
			type: "placeholder",
		});

		for (const line of lines) {
			if (line.type === "equal") {
				left.push(line);
				right.push(line);
			} else if (line.type === "removed") {
				left.push(line);
				right.push(placeholder());
			} else if (line.type === "added") {
				left.push(placeholder());
				right.push(line);
			} else if (line.type === "modified") {
				// 左侧：只保留 removed + equal 片段
				left.push({
					...line,
					parts: line.parts.filter((p) => p.type !== "added"),
					type: "modified",
				});
				// 右侧：只保留 added + equal 片段
				right.push({
					...line,
					parts: line.parts.filter((p) => p.type !== "removed"),
					type: "modified",
				});
			}
		}
		return { left, right };
	}, []);

	const runCompare = useCallback((mode: "normal" | "fine") => {
		if (!text1 || !text2) {
			useUIStore.getState().showToast("请先加载两段文本", "error");
			return;
		}
		setComparing(true);
		setFineMode(mode === "fine");
		// 新一轮对比从首批行开始渲染
		setRenderLimit(DIFF_RENDER_STEP);
		setTimeout(() => {
			const lines = mode === "fine" ? diffLinesFine(text1, text2) : diffLines(text1, text2);
			const { left, right } = splitDiffColumns(lines);
			setDiffLines1(left);
			setDiffLines2(right);
			setMergedLines(lines);
			setComparing(false);
			// 对比完成后退出手动编辑态，让输入区恢复为段落展示
			setIsPasting1(false);
			setIsPasting2(false);
			// 有结果时自动折叠输入区
			setInputCollapsed(true);
		}, 50);
	}, [text1, text2, splitDiffColumns]);

	const handleSwap = useCallback(() => {
		setText1(text2);
		setText2(text1);
		setName1(name2);
		setName2(name1);
		setSource1(source2);
		setSource2(source1);
		setNovel1Id(novel2Id);
		setNovel2Id(novel1Id);
		setDiffLines1([]);
		setDiffLines2([]);
		setMergedLines([]);
	}, [text1, text2, name1, name2, source1, source2, novel1Id, novel2Id]);

	const hasResult = diffLines1.length > 0 || diffLines2.length > 0;

	// 同步滚动处理（移动端上下排列时各自滚动，不做同步）
	const handleSyncScroll = useCallback((side: "left" | "right") => {
		if (isMobile) return;
		if (isSyncingScroll.current) return;
		isSyncingScroll.current = true;

		const source = side === "left" ? diffLeftRef.current : diffRightRef.current;
		const target = side === "left" ? diffRightRef.current : diffLeftRef.current;
		if (source && target) {
			target.scrollTop = source.scrollTop;
		}

		requestAnimationFrame(() => {
			isSyncingScroll.current = false;
		});
	}, [isMobile]);

	const { filteredLines1, filteredLines2 } = useMemo(() => {
		if (!showDiffOnly) return { filteredLines1: diffLines1, filteredLines2: diffLines2 };

		// 两侧按索引对齐，同步过滤：仅当两侧都为 equal 时跳过
		const left: DiffLine[] = [];
		const right: DiffLine[] = [];
		for (let i = 0; i < diffLines1.length; i++) {
			const l1 = diffLines1[i];
			const l2 = diffLines2[i];
			if (l1.type !== "equal" || l2.type !== "equal") {
				left.push(l1);
				right.push(l2);
			}
		}
		return { filteredLines1: left, filteredLines2: right };
	}, [diffLines1, diffLines2, showDiffOnly]);

	// 移动端：结果改为单栏统一视图，避免一侧全是占位行导致看起来空白
	const mobileLines = useMemo(
		() => (showDiffOnly ? mergedLines.filter((l) => l.type !== "equal") : mergedLines),
		[mergedLines, showDiffOnly],
	);

	// 结果行分批渲染：整本对比可能产生数万行，一次全量挂载会卡死页面
	const visibleLines1 = useMemo(() => filteredLines1.slice(0, renderLimit), [filteredLines1, renderLimit]);
	const visibleLines2 = useMemo(() => filteredLines2.slice(0, renderLimit), [filteredLines2, renderLimit]);
	const visibleMobileLines = useMemo(() => mobileLines.slice(0, renderLimit), [mobileLines, renderLimit]);
	const hasMoreLines =
		filteredLines1.length > renderLimit ||
		filteredLines2.length > renderLimit ||
		mobileLines.length > renderLimit;

	// 移动端结果渲染后定位到第一处差异，避免用户先看到大段相同内容
	useEffect(() => {
		if (!isMobile) return;
		const container = mobileResultRef.current;
		if (!container) return;
		const firstDiff = container.querySelector<HTMLElement>(
			".diff-line-added, .diff-line-removed, .diff-line-modified",
		);
		if (!firstDiff) return;
		const label = container.querySelector<HTMLElement>(".diff-result-col-label");
		const offset = label ? label.getBoundingClientRect().height : 0;
		container.scrollTop =
			firstDiff.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - offset;
	}, [isMobile, mobileLines]);

	if (!open) return null;

	return (
		<Modal open onClose={onClose} title="文本对比" icon={<Icons.compare size={16} />} size="full" className="diff-modal" bodyClassName="diff-body">
					{/* 输入区 - 有结果时折叠 */}
					{inputCollapsed ? (
						<div className="diff-input-collapsed">
							<div className="diff-collapsed-info">
								<span className="diff-collapsed-label">{name1}</span>
								{text1 && <span className="diff-collapsed-meta">{text1.length} 字</span>}
							</div>
							<div className="diff-swap-btn collapsed">
								<IconButton size="sm" label="交换文本" onClick={handleSwap}>
									<Icons.chevronRight size={14} />
								</IconButton>
							</div>
							<div className="diff-collapsed-info">
								<span className="diff-collapsed-label">{name2}</span>
								{text2 && <span className="diff-collapsed-meta">{text2.length} 字</span>}
							</div>
							<IconButton size="sm" label="展开输入区" onClick={() => setInputCollapsed(false)}>
								<Icons.chevronDown size={16} />
							</IconButton>
						</div>
					) : (
						<div className="diff-input-section">
						<TextInputPanel
							text={text1}
							name={name1}
							source={source1}
							novelId={novel1Id}
							novels={novels}
							isPasting={isPasting1}
							onPasteToggle={() => handlePasteToggle(1)}
							onFileLoad={(file) => handleFileLoad(file, 1)}
							onNovelSelect={(id) => handleNovelSelect(id, 1)}
							onPaste={(e) => handlePaste(e, 1)}
							onTextChange={(t) => handleTextChange(t, 1)}
						onClear={() => handleClear(1)}
						fileRef={fileInput1Ref}
							pasteRef={pasteArea1Ref}
						/>

						<div className="diff-swap-btn">
							<IconButton label="交换文本" onClick={handleSwap}>
								<Icons.chevronRight size={16} />
							</IconButton>
						</div>

						<TextInputPanel
							text={text2}
							name={name2}
							source={source2}
							novelId={novel2Id}
							novels={novels}
							isPasting={isPasting2}
							onPasteToggle={() => handlePasteToggle(2)}
							onFileLoad={(file) => handleFileLoad(file, 2)}
							onNovelSelect={(id) => handleNovelSelect(id, 2)}
							onPaste={(e) => handlePaste(e, 2)}
							onTextChange={(t) => handleTextChange(t, 2)}
						onClear={() => handleClear(2)}
						fileRef={fileInput2Ref}
							pasteRef={pasteArea2Ref}
						/>
						</div>
					)}

					{/* 操作按钮 */}
					<div className="diff-actions">
						<Button
							variant={fineMode ? "outline" : "primary"}
							size="sm"
							showText
							onClick={() => runCompare("normal")}
							disabled={comparing || !text1 || !text2}
						>
							{comparing ? (
								<><Icons.refreshCw size={15} className="spin" /> 对比中...</>
							) : (
								<><Icons.search size={15} /> 开始对比</>
							)}
						</Button>
						<Button
							variant={fineMode ? "primary" : "outline"}
							size="sm"
							showText
							onClick={() => runCompare("fine")}
							disabled={comparing || !text1 || !text2}
							title="对所有有变化的段落逐字比对，精确到单字、标点"
						>
							<Icons.zoomIn size={15} /> 精细对比
						</Button>
						{hasResult && (
							<label className="diff-filter-toggle">
								<Checkbox
									checked={showDiffOnly}
									onCheckedChange={(checked) => setShowDiffOnly(checked === true)}
								/>
								<span>仅显示差异行</span>
							</label>
						)}
						{hasResult && (
							<div className="diff-stats">
								<span className="diff-stat-added">+{stats.added} 字</span>
								<span className="diff-stat-removed">-{stats.removed} 字</span>
								<span className="diff-stat-modified">{stats.modifiedLines} 行差异</span>
							</div>
						)}
					</div>

					{/* 结果区 */}
					{hasResult && (
						<div className="diff-result">
							{isMobile ? (
								<div className="diff-result-content">
									<div
										ref={mobileResultRef}
										className="diff-result-col diff-result-mobile"
									>
										<div className="diff-result-col-label">{name1} → {name2}</div>
										{visibleMobileLines.map((line, idx) => (
											<DiffLineView
												key={idx}
												line={line}
												side={line.type === "removed" ? "left" : "right"}
											/>
										))}
									</div>
								</div>
							) : (
								<>
									<div className="diff-result-header">
										<span className="diff-result-name">{name1}</span>
										<span className="diff-result-name">{name2}</span>
									</div>
									<div className="diff-result-content">
										<div
											ref={diffLeftRef}
											className="diff-result-col diff-result-left"
											onScroll={() => handleSyncScroll("left")}
										>
											{visibleLines1.map((line, idx) => (
												<DiffLineView key={idx} line={line} side="left" />
											))}
										</div>
										<div
											ref={diffRightRef}
											className="diff-result-col diff-result-right"
											onScroll={() => handleSyncScroll("right")}
										>
											{visibleLines2.map((line, idx) => (
												<DiffLineView key={idx} line={line} side="right" />
											))}
										</div>
									</div>
								</>
							)}
							{hasMoreLines && (
								<div className="diff-load-more">
									<Button
										size="sm"
										variant="secondary"
										onClick={() => setRenderLimit((v) => v + DIFF_RENDER_STEP)}
										title="继续加载后续差异行"
									>
										显示更多（已显示 {renderLimit} 行）
									</Button>
								</div>
							)}
						</div>
					)}
				</Modal>
	);
}

/** 渲染单行 diff */
function DiffLineView({ line, side }: { line: DiffLine; side: "left" | "right" }) {
	// 占位行：渲染为空行，保持两侧行高一致
	if (line.type === "placeholder") {
		return <div className="diff-line diff-line-placeholder" />;
	}

	const lineClass = `diff-line diff-line-${line.type}`;

	return (
		<div className={lineClass}>
			<span className="diff-line-number">
				{side === "left" ? (line.lineNumberOld ?? "") : (line.lineNumberNew ?? "")}
			</span>
			<span className="diff-line-content">
				{line.parts.map((part, idx) => (
					<span key={idx} className={`diff-char diff-char-${part.type}`}>
						{part.text === "" ? " " : part.text}
					</span>
				))}
			</span>
		</div>
	);
}

/** 文本输入面板 - 使用 line-text 段落展示 */
interface TextInputPanelProps {
	text: string;
	name: string;
	source: string;
	novelId: string;
	novels: Array<{ id: string; name: string }>;
	isPasting: boolean;
	onPasteToggle: () => void;
	onFileLoad: (file: File) => void;
	onNovelSelect: (id: string) => void;
	onPaste: (e: React.ClipboardEvent) => void;
	onTextChange: (text: string) => void;
	onClear: () => void;
	fileRef: React.RefObject<HTMLInputElement | null>;
	pasteRef: React.RefObject<HTMLDivElement | null>;
}

function TextInputPanel({
	text,
	name,
	source,
	novelId,
	novels,
	isPasting,
	onPasteToggle,
	onFileLoad,
	onNovelSelect,
	onPaste,
	onTextChange,
	onClear,
	fileRef,
	pasteRef,
}: TextInputPanelProps) {
	const lines = text.split("\n");
	const isEmpty = !text.trim();

	return (
		<div className="diff-input-panel">
			<div className="diff-input-header">
				<span className="diff-input-label">{name}</span>
				<div className="diff-input-actions">
					<Button
						variant={source === "novel" ? "primary" : "outline"}
						size="sm"
						showText
						onClick={() => fileRef.current?.click()}
						title="从文件导入"
					>
						<Icons.import size={14} />
						文件
					</Button>
					<Select
						className="diff-novel-select"
						value={novelId}
						onChange={onNovelSelect}
						placeholder="从小说库选择..."
						options={novels.map((n) => ({ value: n.id, label: n.name }))}
					/>
					<Button
						variant={isPasting ? "primary" : "outline"}
						size="sm"
						showText
						onClick={onPasteToggle}
						title="粘贴文本"
					>
						<Icons.file size={14} />
						粘贴
					</Button>
					{!isEmpty && (
						<IconButton size="sm" label="清空" onClick={onClear}>
							<Icons.trash2 size={14} />
						</IconButton>
					)}
				</div>
			</div>

			{isPasting ? (
				<div
					ref={pasteRef}
					className="diff-text-display paste-mode"
					onPaste={onPaste}
					onKeyDown={(e) => {
						if (e.key === "Escape") onPasteToggle();
					}}
				>
					<textarea
						className="ui-textarea diff-paste-textarea"
						placeholder="在此输入或粘贴文本，完成后点击下方对比按钮；按 Esc 键取消"
						autoFocus
						value={text}
						onChange={(e) => onTextChange(e.target.value)}
					/>
				</div>
			) : (
				<div className={`diff-text-display ${isEmpty ? "empty" : ""}`}>
					{isEmpty ? (
						<div className="diff-text-placeholder">
							<Icons.file size={24} />
							<span>点击上方「粘贴」按钮导入文本，或使用「文件」按钮导入文件</span>
						</div>
					) : (
						<div className="diff-text-paragraphs">
							{lines.map((line, idx) => (
								<div key={idx} className="diff-text-paragraph">
									<span className="line-text">{line || "\u00A0"}</span>
								</div>
							))}
						</div>
					)}
				</div>
			)}

			<input
				ref={fileRef}
				type="file"
				accept=".txt"
				className="sr-only"
				onChange={(e) => {
					const file = (e.target as HTMLInputElement).files?.[0];
					if (file) onFileLoad(file);
				}}
			/>
		</div>
	);
}
