// ============================================================
// 有声书草稿箱 — 草稿列表、载入、删除与自动保存设置
// ============================================================
import { useCallback, useEffect, useState } from "react";
import { Button, Dialog, Select, Switch } from "./ui";
import { Icons } from "./Icons";
import { useUIStore } from "../stores/uiStore";
import { useAudiobookStore } from "../stores/audiobookStore";
import { formatDateTime } from "../utils/formatters";
import { logger } from "../utils/logger";
import {
	deleteAudiobookDraft,
	listAudiobookDrafts,
	loadAudiobookDraft,
	type AudiobookDraft,
} from "../utils/audiobookDraftStore";

interface Props {
	open: boolean;
	novelId: string;
	/** 当前编辑内容最近一次保存草稿的时间 */
	lastSavedAt: number;
	onClose: () => void;
	onLoad: (draft: AudiobookDraft) => void;
}

/** 自动保存间隔选项（秒） */
const INTERVAL_OPTIONS = [
	{ value: "30", label: "每 30 秒" },
	{ value: "60", label: "每 1 分钟" },
	{ value: "120", label: "每 2 分钟" },
	{ value: "300", label: "每 5 分钟" },
];

const showToast = (
	message: string,
	type: "success" | "error" | "warning" | "info" = "info",
) => {
	useUIStore.getState().showToast(message, type);
};

export function AudiobookDraftModal({ open, novelId, lastSavedAt, onClose, onLoad }: Props) {
	const autoSaveEnabled = useAudiobookStore((s) => s.draftAutoSaveEnabled);
	const autoSaveIntervalSec = useAudiobookStore((s) => s.draftAutoSaveIntervalSec);
	const setAutoSaveEnabled = useAudiobookStore((s) => s.setDraftAutoSaveEnabled);
	const setAutoSaveIntervalSec = useAudiobookStore((s) => s.setDraftAutoSaveIntervalSec);

	const [drafts, setDrafts] = useState<AudiobookDraft[] | null>(null);
	const [deletingId, setDeletingId] = useState<string | null>(null);
	const [loadingId, setLoadingId] = useState<string | null>(null);

	const refresh = useCallback(async () => {
		const list = await listAudiobookDrafts(novelId);
		setDrafts(list);
	}, [novelId]);

	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		void listAudiobookDrafts(novelId).then((list) => {
			if (!cancelled) setDrafts(list);
		});
		return () => {
			cancelled = true;
		};
	}, [open, novelId]);

	const handleLoad = useCallback(
		async (draft: AudiobookDraft) => {
			setLoadingId(draft.id);
			// 读取时重新校验，避免版本差异或损坏数据被直接载入
			const result = await loadAudiobookDraft(draft.id);
			setLoadingId(null);
			if ("error" in result) {
				logger.warn("[AudiobookDraft]", "草稿校验失败", draft.id, result.error);
				showToast(`草稿载入失败：${result.error}`, "error");
				return;
			}
			onLoad(result.draft);
		},
		[onLoad],
	);

	const handleDelete = useCallback(
		async (draft: AudiobookDraft) => {
			if (!window.confirm(`确定删除草稿「${draft.chapterTitle}」吗？该操作不可撤销。`)) return;
			setDeletingId(draft.id);
			const ok = await deleteAudiobookDraft(draft.id);
			setDeletingId(null);
			if (ok) {
				showToast("草稿已删除", "success");
				await refresh();
			} else {
				logger.warn("[AudiobookDraft]", "删除草稿失败", draft.id);
				showToast("删除草稿失败，请稍后重试", "error");
			}
		},
		[refresh],
	);

	return (
		<Dialog
			open={open}
			onClose={onClose}
			title="有声书草稿箱"
			icon={<Icons.history size={16} />}
			size="lg"
			className="audiobook-draft-dialog"
			bodyClassName="audiobook-draft-body"
			footer={
				<Button variant="secondary" onClick={onClose}>
					关闭
				</Button>
			}
		>
			<section className="audiobook-draft-settings">
				<label className="audiobook-draft-switch">
					<Switch
						checked={autoSaveEnabled}
						onCheckedChange={(checked) => {
							setAutoSaveEnabled(checked);
							showToast(
								checked
									? `已开启定时自动保存（每 ${autoSaveIntervalSec} 秒）`
									: "已关闭定时自动保存",
								"info",
							);
						}}
					/>
					<span>定时自动保存</span>
				</label>
				<Select
					value={String(autoSaveIntervalSec)}
					onChange={(value) => setAutoSaveIntervalSec(Number(value))}
					options={INTERVAL_OPTIONS}
					disabled={!autoSaveEnabled}
					className="audiobook-draft-interval"
				/>
				<span className="audiobook-draft-hint">
					{lastSavedAt > 0
						? `当前内容上次保存：${formatDateTime(lastSavedAt)}`
						: "当前内容尚未保存过草稿"}
				</span>
			</section>

			{drafts === null ? (
				<div className="audiobook-draft-empty">
					<Icons.loader2 size={20} className="spin" />
					<span>正在读取草稿…</span>
				</div>
			) : drafts.length === 0 ? (
				<div className="audiobook-draft-empty">
					<Icons.save size={22} />
					<p>还没有保存过草稿</p>
					<span>在编排面板点击「保存草稿」即可留存当前进度</span>
				</div>
			) : (
				<div className="audiobook-draft-list">
					{drafts.map((draft) => (
						<article className="audiobook-draft-item" key={draft.id}>
							<div className="audiobook-draft-item-head">
								<div className="audiobook-draft-item-title">
									<strong>{draft.chapterTitle || `第 ${draft.chapterIndex + 1} 章`}</strong>
									<em className={`audiobook-draft-badge is-${draft.mode}`}>
										{draft.mode === "auto" ? "自动保存" : "手动保存"}
									</em>
								</div>
								<span className="audiobook-draft-time">
									<Icons.clock size={12} />
									{draft.updatedAt > 0 ? formatDateTime(draft.updatedAt) : "未知时间"}
								</span>
							</div>
							<p className="audiobook-draft-preview">{draft.preview || "（无文本预览）"}</p>
							<div className="audiobook-draft-item-foot">
								<span className="audiobook-draft-meta">
									{draft.segmentCount} 个片段 · 已生成 {draft.doneCount}
								</span>
								<div className="audiobook-draft-actions">
									<Button
										variant="primary"
										size="sm"
										onClick={() => void handleLoad(draft)}
										disabled={loadingId === draft.id}
									>
										{loadingId === draft.id
											? <Icons.loader2 size={14} className="spin" />
											: <Icons.upload size={14} />}
										载入
									</Button>
									<Button
										variant="secondary"
										size="sm"
										onClick={() => void handleDelete(draft)}
										disabled={deletingId === draft.id}
									>
										{deletingId === draft.id
											? <Icons.loader2 size={14} className="spin" />
											: <Icons.trash2 size={14} />}
										删除
									</Button>
								</div>
							</div>
						</article>
					))}
				</div>
			)}
		</Dialog>
	);
}
