// ============================================================
// 音效素材库管理弹窗 — 下载 / 更新 sounddino 目录、AI 匹配情感、删除本地音效与清库
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Dialog, IconButton, Progress } from "./ui";
import { Icons } from "./Icons";
import {
	SFX_LIBRARY_PROGRESS_EVENT,
	clearSfxAudioCache,
	clearSfxLibrary,
	getSfxLibraryStatus,
	syncSfxLibrary,
	type SfxLibraryProgress,
	type SfxLibraryStatus,
} from "../utils/sfxLibrary";
import {
	clearSfxEmotionTags,
	getSfxEmotionStats,
	getSfxEmotionTagState,
	getSfxEmotionTags,
	startSfxEmotionTagging,
	stopSfxEmotionTagging,
	subscribeSfxEmotionTagState,
	type SfxEmotionTagState,
} from "../utils/sfxEmotionTags";
import { AUDIOBOOK_EMOTIONS } from "../utils/emotionLexicon";
import {
	formatFileSize,
	isTauriRuntime,
	listLocalSfx,
	pickLocalSfxFiles,
	removeLocalSfx,
	type LocalSfxItem,
} from "../utils/sfxSources";
import { logger } from "../utils/logger";

interface Props {
	open: boolean;
	onClose: () => void;
	/** 音效库或本地音效变化后通知外部刷新目录 */
	onChange?: () => void;
}

/** 需要在弹窗内二次确认的危险操作 */
type ConfirmAction = "" | "library" | "tags" | "local";

function formatDate(seconds: number | null | undefined): string {
	if (!seconds) return "";
	const date = new Date(seconds * 1000);
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 抓取进度文案 */
function progressText(progress: SfxLibraryProgress | null): string {
	if (!progress) return "正在准备…";
	switch (progress.phase) {
		case "start":
			return "正在连接 sounddino…";
		case "category-start":
			return `正在获取「${progress.name}」（${progress.index}/${progress.total}）…`;
		case "page":
			return `正在获取「${progress.name}」第 ${progress.page} 页…`;
		case "skip":
		case "category":
			return `已完成 ${progress.index}/${progress.total} 个分类，共 ${progress.totalItems ?? 0} 条`;
		case "error":
			return `「${progress.name}」获取失败，继续获取其余分类…`;
		case "done":
			return `获取完成，共 ${progress.totalItems ?? 0} 条音效`;
		default:
			return "正在获取…";
	}
}

/** 抓取进度百分比（按分类估算） */
function progressPercent(progress: SfxLibraryProgress | null): number {
	if (!progress || !progress.total) return 0;
	const current = progress.phase === "category-start" || progress.phase === "page"
		? progress.index - 1
		: progress.index;
	return Math.min(100, Math.round((current / progress.total) * 100));
}

/** 危险操作的行内二次确认 */
function ConfirmRow({
	active,
	label,
	onConfirm,
	onCancel,
}: {
	active: boolean;
	label: string;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	if (!active) return null;
	return (
		<div className="sfx-manager-confirm">
			<span>{label}</span>
			<Button variant="danger" size="sm" onClick={onConfirm}>
				确认
			</Button>
			<Button variant="ghost" size="sm" className="audiobook-link-btn" onClick={onCancel}>
				取消
			</Button>
		</div>
	);
}

export function SfxLibraryManagerModal({ open, onClose, onChange }: Props) {
	const mountedRef = useRef(true);
	const [status, setStatus] = useState<SfxLibraryStatus | null>(null);
	const [syncing, setSyncing] = useState(false);
	const [progress, setProgress] = useState<SfxLibraryProgress | null>(null);
	const [error, setError] = useState("");
	const [tagState, setTagState] = useState<SfxEmotionTagState>(getSfxEmotionTagState);
	const [localItems, setLocalItems] = useState<LocalSfxItem[]>([]);
	const [localLoading, setLocalLoading] = useState(false);
	const [localError, setLocalError] = useState("");
	const [confirm, setConfirm] = useState<ConfirmAction>("");
	/** 本地音效版本号，导入 / 删除后触发列表刷新 */
	const [localVersion, setLocalVersion] = useState(0);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	useEffect(() => subscribeSfxEmotionTagState(setTagState), []);

	// 打开时读取音效库状态
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		getSfxLibraryStatus()
			.then((next) => {
				if (!cancelled) setStatus(next);
			})
			.catch((err) => logger.errorGeneric("[SfxManager]", "读取音效库状态失败:", err));
		return () => {
			cancelled = true;
		};
	}, [open]);

	// 打开时读取本地音效列表
	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		listLocalSfx()
			.then((items) => {
				if (!cancelled) setLocalItems(items);
			})
			.catch((err) => logger.errorGeneric("[SfxManager]", "读取本地音效失败:", err));
		return () => {
			cancelled = true;
		};
	}, [open, localVersion]);

	// 订阅抓取进度（桌面走 Tauri 事件、Web 走 SSE）
	useEffect(() => {
		if (!open) return;
		let disposed = false;
		let unlisten: (() => void) | null = null;
		void import("@tauri-apps/api/event")
			.then(({ listen }) =>
				listen<SfxLibraryProgress>(SFX_LIBRARY_PROGRESS_EVENT, (event) => {
					if (mountedRef.current) setProgress(event.payload);
				}),
			)
			.then((fn) => {
				if (disposed) fn();
				else unlisten = fn;
			})
			.catch((err) => logger.errorGeneric("[SfxManager]", "订阅音效库进度失败:", err));
		return () => {
			disposed = true;
			unlisten?.();
		};
	}, [open]);

	/** 情感标签统计与分布（随标注进度刷新） */
	const tagInfo = useMemo(() => {
		// tagState 只作为「标签文件已变化」的触发信号，标注过程中标签是原地写入的
		void tagState;
		const tags = getSfxEmotionTags();
		const counts = new Map<string, number>();
		for (const emotion of Object.values(tags)) {
			if (!emotion) continue;
			counts.set(emotion, (counts.get(emotion) ?? 0) + 1);
		}
		const top = AUDIOBOOK_EMOTIONS
			.map((emotion) => [emotion, counts.get(emotion) ?? 0] as const)
			.filter(([, count]) => count > 0)
			.sort((a, b) => b[1] - a[1])
			.slice(0, 10);
		return {
			tagged: Object.keys(tags).length,
			libraryUpdatedAt: getSfxEmotionStats().libraryUpdatedAt,
			top,
		};
	}, [tagState]);

	const installed = status?.installed ?? false;
	const total = status?.total ?? 0;
	const coverage = total > 0 ? Math.round((tagInfo.tagged / total) * 100) : 0;
	const localSize = localItems.reduce((sum, item) => sum + item.size, 0);

	// ── 下载 / 更新 ──
	const runSync = useCallback(
		async (force: boolean) => {
			setSyncing(true);
			setError("");
			setProgress(null);
			try {
				const next = await syncSfxLibrary(force);
				// 弹窗可能在抓取过程中被关闭，库变更仍需通知外部刷新
				onChange?.();
				// 抓取完成后交给大模型逐条标注情感，供环境音候选按情绪检索
				void startSfxEmotionTagging({ libraryUpdatedAt: next.updatedAt });
				if (!mountedRef.current) return;
				setStatus(next);
			} catch (err) {
				if (!mountedRef.current) return;
				setError(err instanceof Error ? err.message : String(err));
				logger.errorGeneric("[SfxManager]", "获取音效库失败:", err);
			} finally {
				if (mountedRef.current) {
					setSyncing(false);
					setProgress(null);
				}
			}
		},
		[onChange],
	);

	// ── AI 匹配情感 ──
	const runTagging = useCallback(
		(restart: boolean) => {
			if (!installed) {
				setError("请先获取音效库");
				return;
			}
			setError("");
			void startSfxEmotionTagging({ libraryUpdatedAt: status?.updatedAt, restart });
		},
		[installed, status?.updatedAt],
	);

	const runClearTags = useCallback(() => {
		clearSfxEmotionTags();
		setConfirm("");
	}, []);

	// ── 删除音效库 ──
	const runClearLibrary = useCallback(async () => {
		setConfirm("");
		setError("");
		try {
			await clearSfxLibrary();
			clearSfxAudioCache();
			clearSfxEmotionTags();
			onChange?.();
			const next = await getSfxLibraryStatus();
			if (mountedRef.current) setStatus(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			logger.errorGeneric("[SfxManager]", "清空音效库失败:", err);
		}
	}, [onChange]);

	// ── 本地音效 ──
	const importFiles = useCallback(async () => {
		setLocalError("");
		if (!isTauriRuntime()) {
			setLocalError("Web 版暂不支持导入本地文件，请在桌面端使用");
			return;
		}
		setLocalLoading(true);
		try {
			const imported = await pickLocalSfxFiles();
			if (imported.length === 0) return;
			setLocalVersion((version) => version + 1);
			onChange?.();
		} catch (err) {
			setLocalError(err instanceof Error ? err.message : String(err));
			logger.errorGeneric("[SfxManager]", "导入本地音效失败:", err);
		} finally {
			if (mountedRef.current) setLocalLoading(false);
		}
	}, [onChange]);

	const removeLocalItem = useCallback(
		async (file: string) => {
			setLocalError("");
			try {
				await removeLocalSfx(file);
				setLocalVersion((version) => version + 1);
				onChange?.();
			} catch (err) {
				setLocalError(err instanceof Error ? err.message : String(err));
				logger.errorGeneric("[SfxManager]", "删除本地音效失败:", err);
			}
		},
		[onChange],
	);

	const removeAllLocal = useCallback(async () => {
		setConfirm("");
		setLocalError("");
		setLocalLoading(true);
		try {
			const items = await listLocalSfx();
			for (const item of items) await removeLocalSfx(item.file);
			setLocalVersion((version) => version + 1);
			onChange?.();
		} catch (err) {
			setLocalError(err instanceof Error ? err.message : String(err));
			logger.errorGeneric("[SfxManager]", "清空本地音效失败:", err);
		} finally {
			if (mountedRef.current) setLocalLoading(false);
		}
	}, [onChange]);

	return (
		<Dialog
			open={open}
			onClose={onClose}
			title="音效素材库管理"
			icon={<Icons.library size={16} />}
			size="xl"
			className="sfx-manager"
			bodyClassName="sfx-manager-body"
		>
			{/* 概览 */}
			<div className="sfx-manager-stats">
				<div className="sfx-manager-stat">
					<span>sounddino 目录</span>
					<strong>{installed ? `${status?.categories ?? 0} 个分类` : "未获取"}</strong>
					<em>
						{installed
							? `${total} 条音效${status?.updatedAt ? ` · ${formatDate(status.updatedAt)}` : ""}`
							: "需联网下载后可用"}
					</em>
				</div>
				<div className="sfx-manager-stat">
					<span>情感标注</span>
					<strong>{tagInfo.tagged} 条</strong>
					<em>{total > 0 ? `覆盖 ${coverage}%` : "获取音效库后可标注"}</em>
				</div>
				<div className="sfx-manager-stat">
					<span>本地导入</span>
					<strong>{localItems.length} 条</strong>
					<em>{localSize > 0 ? formatFileSize(localSize) : "可从任意站点下载后导入"}</em>
				</div>
			</div>

			{error && <p className="sfx-manager-error">{error}</p>}

			{/* 下载与更新 */}
			<section className="sfx-manager-section">
				<header>
					<Icons.download size={15} />
					<h4>下载与更新</h4>
					{status?.updatedAt ? <span>更新于 {formatDate(status.updatedAt)}</span> : null}
				</header>
				<p className="sfx-manager-desc">
					音效目录体积较大，不随安装包分发。「获取 / 更新」只补抓缺失的分类，「重新获取」会强制刷新全部分类。
				</p>
				{(syncing || progress) && (
					<div className="sfx-manager-progress-row">
						<Progress className="sfx-manager-progress" value={progressPercent(progress)} />
						<em>{progressText(progress)}</em>
					</div>
				)}
				<div className="sfx-manager-actions">
					<Button
						variant="primary"
						size="sm"
						onClick={() => void runSync(false)}
						disabled={syncing}
					>
						{syncing
							? <Icons.loader2 size={14} className="spin" />
							: installed
								? <Icons.refresh size={14} />
								: <Icons.download size={14} />}
						{syncing ? "获取中…" : installed ? "更新音效库" : "获取音效库"}
					</Button>
					{installed && !syncing && (
						<Button
							variant="secondary"
							size="sm"
							onClick={() => void runSync(true)}
						>
							<Icons.refreshCw size={14} />
							重新获取
						</Button>
					)}
				</div>
			</section>

			{/* AI 匹配情感 */}
			<section className="sfx-manager-section">
				<header>
					<Icons.sparkles size={15} />
					<h4>AI 匹配情感</h4>
					<span>
						{tagInfo.libraryUpdatedAt && status?.updatedAt && tagInfo.libraryUpdatedAt !== status.updatedAt
							? "音效库已更新，建议重新标注"
							: ""}
					</span>
				</header>
				<p className="sfx-manager-desc">
					用当前 AI 模型为每条音效标注情感，环境音候选区域按情绪检索时会优先命中；已标注的自动跳过，可断点续跑。
				</p>
				{tagState.running && (
					<div className="sfx-manager-progress-row">
						<Progress
							className="sfx-manager-progress"
							value={tagState.total > 0 ? Math.round((tagState.done / tagState.total) * 100) : 0}
						/>
						<em>{tagState.message || "AI 正在标注音效情感…"}</em>
					</div>
				)}
				{tagInfo.top.length > 0 && (
					<div className="sfx-manager-chips">
						{tagInfo.top.map(([emotion, count]) => (
							<span className="sfx-manager-chip" key={emotion}>
								{emotion}
								<em>{count}</em>
							</span>
						))}
					</div>
				)}
				{tagState.message && !tagState.running && (
					<p className="sfx-manager-hint">{tagState.message}</p>
				)}
				{tagState.error && <p className="sfx-manager-error">{tagState.error}</p>}
				<div className="sfx-manager-actions">
					{tagState.running ? (
						<Button
							variant="secondary"
							size="sm"
							onClick={stopSfxEmotionTagging}
						>
							<Icons.pause size={14} />
							停止标注
						</Button>
					) : (
						<>
							<Button
								variant="primary"
								size="sm"
								onClick={() => runTagging(false)}
								disabled={!installed || syncing}
							>
								<Icons.sparkles size={14} />
								{tagInfo.tagged > 0 ? "继续标注" : "开始标注"}
							</Button>
							{tagInfo.tagged > 0 && (
								<Button
									variant="secondary"
									size="sm"
									onClick={() => runTagging(true)}
									disabled={!installed || syncing}
								>
									<Icons.refreshCw size={14} />
									全部重标
								</Button>
							)}
							{tagInfo.tagged > 0 && (
								<Button
									variant="ghost"
									size="sm"
									className="audiobook-link-btn"
									onClick={() => setConfirm("tags")}
								>
									清除标签
								</Button>
							)}
						</>
					)}
				</div>
				<ConfirmRow
					active={confirm === "tags"}
					label="清除全部情感标签？"
					onConfirm={runClearTags}
					onCancel={() => setConfirm("")}
				/>
			</section>

			{/* 本地音效 */}
			<section className="sfx-manager-section">
				<header>
					<Icons.upload size={15} />
					<h4>本地音效</h4>
					<span>{localItems.length > 0 ? `${localItems.length} 条` : ""}</span>
				</header>
				<p className="sfx-manager-desc">
					支持 mp3 / wav / ogg / m4a / aac / flac，单个文件不超过 20 MB；导入后可试听、加入音轨并随工程导出。
				</p>
				<div className="sfx-manager-actions">
					<Button
						variant="primary"
						size="sm"
						onClick={() => void importFiles()}
						disabled={localLoading}
					>
						{localLoading
							? <Icons.loader2 size={14} className="spin" />
							: <Icons.upload size={14} />}
						{localLoading ? "导入中…" : "导入音频文件"}
					</Button>
					{localItems.length > 0 && !localLoading && (
						<Button
							variant="ghost"
							size="sm"
							className="audiobook-link-btn"
							onClick={() => setConfirm("local")}
						>
							全部删除
						</Button>
					)}
				</div>
				<ConfirmRow
					active={confirm === "local"}
					label={`删除全部 ${localItems.length} 条本地音效？`}
					onConfirm={() => void removeAllLocal()}
					onCancel={() => setConfirm("")}
				/>
				{localError && <p className="sfx-manager-error">{localError}</p>}
				{localItems.length === 0 ? (
					<p className="sfx-manager-empty">还没有导入本地音效</p>
				) : (
					<div className="sfx-manager-list">
						{localItems.map((item) => (
							<div className="sfx-manager-item" key={item.id}>
								<Icons.music size={14} />
								<strong title={item.name}>{item.name}</strong>
								<span>{formatFileSize(item.size)}</span>
								<IconButton
									size="sm"
									label={`删除 ${item.name}`}
									onClick={() => void removeLocalItem(item.file)}
								>
									<Icons.trash2 size={14} />
								</IconButton>
							</div>
						))}
					</div>
				)}
			</section>

			{/* 清空音效库 */}
			{installed && (
				<section className="sfx-manager-section sfx-manager-danger">
					<header>
						<Icons.alertTriangle size={15} />
						<h4>清空 sounddino 音效库</h4>
					</header>
					<p className="sfx-manager-desc">
						删除本地保存的音效目录与情感标签，已加入音轨的音效引用会失效；需要时可重新下载。
					</p>
					<div className="sfx-manager-actions">
						<Button
							variant="danger"
							size="sm"
							onClick={() => setConfirm("library")}
						>
							<Icons.trash2 size={14} />
							清空音效库
						</Button>
					</div>
					<ConfirmRow
						active={confirm === "library"}
						label="清空后将需要重新下载，确认清空？"
						onConfirm={() => void runClearLibrary()}
						onCancel={() => setConfirm("")}
					/>
				</section>
			)}
		</Dialog>
	);
}
