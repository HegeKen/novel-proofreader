// ============================================================
// 环境音编辑弹窗 — 采用 / 替换（sounddino 搜索与试听）/ 删除
// ============================================================
import { useEffect, useState } from "react";
import { Icons } from "./Icons";
import { Button, Dialog, Input } from "./ui";
import { formatClock, type AmbienceTrack } from "../utils/audiobook";
import {
	isSfxLibraryMissing,
	resolveSfxDownload,
	searchSfxList,
	SFX_LIBRARY_MISSING_MESSAGE,
	useSfxDownloadVersion,
	type SfxSound,
} from "../utils/sfxLibrary";
import { SfxLibraryBar } from "./SfxLibraryBar";
import { logger } from "../utils/logger";

interface Props {
	open: boolean;
	/** 编辑模式的音轨；插入模式与未加入音轨的替换模式无需音轨 */
	track: AmbienceTrack | null;
	/** 模式：编辑已有音轨 / 为某个段落新插入音效 / 替换环境音候选 */
	mode?: "edit" | "insert" | "replace";
	/** 插入位置文案，如「整章铺底」「段落 3 · 段中」 */
	positionLabel: string;
	/** 替换模式无已加入音轨时的 AI 建议名称（缺失表示未匹配到真实音效） */
	suggestionName?: string;
	/** 替换模式无已加入音轨时的补充说明 */
	suggestionNote?: string;
	/** 替换模式初始检索词 */
	initialQuery?: string;
	/** 当前编辑音效所属段落的原文 */
	paragraphText?: string;
	/** 当前正在试听的 token（track:xxx / sfx:xxx） */
	previewingToken: string | null;
	onClose: () => void;
	/** 采用当前 AI 匹配结果（编辑模式） */
	onAdopt?: () => void;
	onDelete?: () => void;
	/** 编辑模式为替换，插入模式为选中该音效插入 */
	onReplace: (sound: SfxSound) => void;
	onPreviewTrack?: () => void;
	onPreviewSound: (sound: SfxSound) => void;
}

export function AudiobookAmbienceModal({
	open,
	track,
	mode = "edit",
	positionLabel,
	suggestionName,
	suggestionNote,
	initialQuery,
	paragraphText,
	previewingToken,
	onClose,
	onAdopt,
	onDelete,
	onReplace,
	onPreviewTrack,
	onPreviewSound,
}: Props) {
	const isInsert = mode === "insert";
	const isReplace = mode === "replace";
	useSfxDownloadVersion();
	const [query, setQuery] = useState(initialQuery ?? "");
	const [results, setResults] = useState<SfxSound[]>([]);
	/** 已完成搜索的关键词，用于区分「搜索中」和「无结果」 */
	const [searchedKeyword, setSearchedKeyword] = useState("");
	/** 音效库缺失等检索错误提示 */
	const [searchError, setSearchError] = useState("");
	/** 音效库版本号：获取 / 更新完成后自增，触发重新检索 */
	const [libraryVersion, setLibraryVersion] = useState(0);

	// 关键词防抖搜索全库音效
	useEffect(() => {
		const keyword = query.trim();
		if (!open || keyword === "") return;
		let cancelled = false;
		const timer = window.setTimeout(() => {
			searchSfxList(keyword, 40)
				.then((list) => {
					if (cancelled) return;
					setResults(list);
					setSearchedKeyword(keyword);
					setSearchError("");
				})
				.catch((error) => {
					if (cancelled) return;
					logger.errorGeneric("[Audiobook]", "音效搜索失败:", error);
					setResults([]);
					setSearchedKeyword(keyword);
					setSearchError(isSfxLibraryMissing(error) ? SFX_LIBRARY_MISSING_MESSAGE : "");
				});
		}, 300);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [query, open, libraryVersion]);

	if (!isInsert && !isReplace && !track) return null;

	const keyword = query.trim();
	const pending = keyword !== "" && searchedKeyword !== keyword;
	const searchHint =
		searchError !== ""
			? searchError
			: keyword === ""
				? isInsert
					? "输入关键词检索全库音效，试听后点击「插入」"
					: "输入关键词检索全库音效，可先试听再替换"
				: pending
					? "正在搜索…"
					: results.length === 0
						? "没有匹配的音效，换个关键词试试"
						: null;

	const trackName = track?.remote?.name ?? suggestionName ?? "未匹配音效";
	const currentPreviewing = track ? previewingToken === `track:${track.id}` : false;

	return (
		<Dialog
			open={open}
			onClose={onClose}
			title={isInsert ? "插入环境音" : isReplace ? "替换环境音" : "编辑环境音"}
			icon={<Icons.music size={16} />}
			size="full"
			className="audiobook-ambience-dialog"
			bodyClassName="audiobook-ambience-body"
		>
			{paragraphText && (
				<div className="audiobook-ambience-paragraph">
					<span>段落原文</span>
					<p>{paragraphText}</p>
				</div>
			)}
			{isInsert ? (
				<div className="audiobook-ambience-current">
					<div className="audiobook-ambience-current-main">
						<strong>为{positionLabel}插入环境音</strong>
						<span>在下方音效库中搜索并试听，点击「插入」加入该段落</span>
					</div>
				</div>
			) : track ? (
				<div className="audiobook-ambience-current">
					<div className="audiobook-ambience-current-main">
						<strong>{trackName}</strong>
						<span>
							{positionLabel}
							{track.source === "ai" ? " · AI 匹配" : " · 手动添加"}
						</span>
						{track.note && <p>{track.note}</p>}
					</div>
					<Button
						variant="ghost"
						size="sm"
						className="audiobook-link-btn"
						onClick={onPreviewTrack}
						disabled={!track.remote?.url}
					>
						{currentPreviewing ? <Icons.pause size={14} /> : <Icons.play size={14} />}
						{currentPreviewing ? "停止" : "试听"}
					</Button>
				</div>
			) : (
				<div className="audiobook-ambience-current">
					<div className="audiobook-ambience-current-main">
						<strong>{trackName}</strong>
						<span>
							{positionLabel}
							{suggestionName ? " · AI 建议" : " · 未匹配音效"}
						</span>
						{suggestionNote && <p>{suggestionNote}</p>}
					</div>
				</div>
			)}

			{!isInsert && (onAdopt || onDelete) && (
				<div className="audiobook-ambience-actions">
					{onAdopt && (
						<Button variant="primary" size="sm" onClick={onAdopt}>
							<Icons.check size={14} />
							采用当前音效
						</Button>
					)}
					{onDelete && (
						<Button variant="danger" size="sm" onClick={onDelete}>
							<Icons.trash2 size={14} />
							删除音轨
						</Button>
					)}
				</div>
			)}

			<section className="audiobook-ambience-replace">
				<h4>{isInsert ? "选择要插入的音效" : "替换为其他音效"}</h4>
				<SfxLibraryBar onChange={() => setLibraryVersion((version) => version + 1)} />
				<div className="audiobook-search">
					<Icons.search size={14} className="audiobook-search-icon" />
					<Input
						inputSize="sm"
						className="audiobook-search-input"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="搜索音效库中的音效，如 雨声、咖啡厅、脚步…"
						aria-label="搜索音效"
					/>
				</div>
				{searchHint !== null ? (
					<p className="audiobook-ambience-hint">{searchHint}</p>
				) : (
					<div className="audiobook-sfx-list audiobook-ambience-results">
						{results.map((sound) => {
							const token = `sfx:${sound.id}`;
							const previewing = previewingToken === token;
							const isCurrent = !isInsert && track?.remote?.id === sound.id;
							const download = resolveSfxDownload(sound);
							return (
								<div className={`audiobook-sfx-item${isCurrent ? " is-added" : ""}`} key={sound.id}>
									<div className="audiobook-sfx-item-main">
										<strong title={sound.name}>{sound.name}</strong>
										<span>
											{formatClock(sound.duration)}
											<span className="audiobook-sfx-downloads">下载 {sound.downloads}</span>
											{download.downloaded && (
												<em
													className="audiobook-sfx-badge audiobook-sfx-downloaded"
													title={
														download.storagePath
															? `已下载到本地：${download.storagePath}`
															: "已下载到本地"
													}
												>
													<Icons.check size={11} />
													已下载
												</em>
											)}
										</span>
									</div>
									<div className="audiobook-sfx-item-actions">
										<Button
											variant="ghost"
											size="sm"
											className="audiobook-link-btn"
											onClick={() => onPreviewSound(sound)}
										>
											{previewing ? <Icons.pause size={14} /> : <Icons.play size={14} />}
											{previewing ? "停止" : "试听"}
										</Button>
										<Button
											variant="ghost"
											size="sm"
											className="audiobook-link-btn"
											disabled={isCurrent}
											onClick={() => onReplace(sound)}
										>
											{isInsert ? <Icons.plus size={14} /> : <Icons.refresh size={14} />}
											{isInsert ? "插入" : isCurrent ? "当前使用" : "替换"}
										</Button>
									</div>
								</div>
							);
						})}
					</div>
				)}
			</section>
		</Dialog>
	);
}
