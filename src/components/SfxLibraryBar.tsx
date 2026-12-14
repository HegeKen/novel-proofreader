// ============================================================
// 音效库状态条 — 展示本地音效目录与 AI 情感标注状态，管理操作统一收进管理弹窗
// 音效目录体积较大且不宜随仓库分发，由用户在管理弹窗中联网获取并保存到本地
// ============================================================
import { useEffect, useState } from "react";
import { Button } from "./ui";
import { Icons } from "./Icons";
import { SfxLibraryManagerModal } from "./SfxLibraryManagerModal";
import { getSfxLibraryStatus, type SfxLibraryStatus } from "../utils/sfxLibrary";
import {
	getSfxEmotionStats,
	getSfxEmotionTagState,
	stopSfxEmotionTagging,
	subscribeSfxEmotionTagState,
} from "../utils/sfxEmotionTags";
import { logger } from "../utils/logger";

interface Props {
	/** 音效库内容或本地音效变化后通知外部重新加载目录 */
	onChange?: () => void;
}

function formatUpdatedAt(seconds: number | null | undefined): string {
	if (!seconds) return "";
	const date = new Date(seconds * 1000);
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function SfxLibraryBar({ onChange }: Props) {
	const [status, setStatus] = useState<SfxLibraryStatus | null>(null);
	/** 音效情感标注进度（在管理弹窗中触发，这里只读展示） */
	const [tagState, setTagState] = useState(getSfxEmotionTagState);
	const [managerOpen, setManagerOpen] = useState(false);
	/** 管理弹窗内发生变更后自增，触发状态刷新 */
	const [version, setVersion] = useState(0);

	useEffect(() => subscribeSfxEmotionTagState(setTagState), []);

	// 挂载与管理弹窗操作后读取本地音效库状态
	useEffect(() => {
		let cancelled = false;
		getSfxLibraryStatus()
			.then((next) => {
				if (!cancelled) setStatus(next);
			})
			.catch((err) => logger.errorGeneric("[Audiobook]", "读取音效库状态失败:", err));
		return () => {
			cancelled = true;
		};
	}, [version]);

	const installed = status?.installed ?? false;
	const updatedAt = formatUpdatedAt(status?.updatedAt);
	const taggedCount = getSfxEmotionStats().tagged;
	const summary = installed
		? `${status?.categories ?? 0} 个分类 · ${status?.total ?? 0} 条音效${updatedAt ? ` · 更新于 ${updatedAt}` : ""}`
		: "音效目录不随安装包分发，需联网获取后保存到本地";

	return (
		<div className="audiobook-sfx-library-bar">
			<div className="audiobook-sfx-library-info">
				{tagState.running
					? <Icons.loader2 size={14} className="spin" />
					: <Icons.library size={14} />}
				<div>
					<strong>{installed ? "音效库已就绪" : "尚未获取音效库"}</strong>
					<span>{summary}</span>
					{tagState.running && (
						<span className="audiobook-sfx-library-tag">
							{tagState.message || "AI 正在标注音效情感…"}
							<Button
								variant="ghost"
								size="sm"
								className="audiobook-link-btn"
								onClick={stopSfxEmotionTagging}
							>
								停止
							</Button>
						</span>
					)}
					{!tagState.running && taggedCount > 0 && (
						<span className="audiobook-sfx-library-tag">
							已标注 {taggedCount} 条音效情感
						</span>
					)}
					{tagState.error && <em>{tagState.error}</em>}
				</div>
			</div>
			<div className="audiobook-sfx-library-actions">
				<Button
					variant="secondary"
					size="sm"
					onClick={() => setManagerOpen(true)}
				>
					<Icons.sliders size={14} />
					管理素材库
				</Button>
			</div>
			{managerOpen && (
				<SfxLibraryManagerModal
					open
					onClose={() => setManagerOpen(false)}
					onChange={() => {
						setVersion((value) => value + 1);
						onChange?.();
					}}
				/>
			)}
		</div>
	);
}
