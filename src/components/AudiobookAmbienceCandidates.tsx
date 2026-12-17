// ============================================================
// 环境音候选区域 — 内嵌在分段生成对应段落下方
// 显示 AI 判断的情感标签，在限定情绪范围内检索音效，试听后确认添加
// ============================================================
import { useCallback, useEffect, useState } from "react";
import { Icons } from "./Icons";
import { Button, IconButton, Input, Segmented } from "./ui";
import { formatClock, type AudiobookAmbienceCandidate } from "../utils/audiobook";
import {
	isSfxLibraryMissing,
	resolveSfxDownload,
	SFX_LIBRARY_MISSING_MESSAGE,
	useSfxDownloadVersion,
	type SfxSound,
} from "../utils/sfxLibrary";
import { searchSfxByEmotion, type SfxSearchScope } from "../utils/sfxEmotionTags";
import { logger } from "../utils/logger";

interface CardProps {
	candidate: AudiobookAmbienceCandidate;
	/** 当前试听的音效 token（sfx:xxx） */
	previewingToken: string | null;
	onPreview: (sound: SfxSound) => void;
	onAdd: (candidate: AudiobookAmbienceCandidate, sound: SfxSound) => void;
	onRemove: (candidate: AudiobookAmbienceCandidate) => void;
	onRemoveTrack: (candidate: AudiobookAmbienceCandidate) => void;
}

/** 单个候选区域：情绪标签 + 情绪范围内检索 + 试听确认 */
function CandidateCard({
	candidate,
	previewingToken,
	onPreview,
	onAdd,
	onRemove,
	onRemoveTrack,
}: CardProps) {
	const [query, setQuery] = useState(candidate.query);
	const [sounds, setSounds] = useState<SfxSound[]>([]);
	const [searching, setSearching] = useState(false);
	const [searched, setSearched] = useState(false);
	const [hint, setHint] = useState("");
	/** 检索范围：默认限定在当前情感，可切换为整个音效库 */
	const [scope, setScope] = useState<SfxSearchScope>("emotion");
	useSfxDownloadVersion();

	const runSearch = useCallback(
		async (keyword: string, searchScope: SfxSearchScope) => {
			setSearching(true);
			try {
				const result = await searchSfxByEmotion(candidate.emotion, keyword, 20, searchScope);
				setSounds(result.sounds);
				setHint(
					searchScope === "all"
						? ""
						: result.fellBackToLibrary && result.emotionTagged
							? `情绪「${candidate.emotion}」下没有匹配「${keyword.trim()}」，已扩大到整个音效库检索`
							: !result.emotionTagged
								? `「${candidate.emotion}」尚未完成 AI 标注，已按关键词全库检索`
								: !result.matchedByQuery
									? `情绪「${candidate.emotion}」下没有匹配「${keyword.trim()}」，已展示该情绪下的热门音效`
									: "",
				);
			} catch (error) {
				logger.errorGeneric("[Audiobook]", "情绪范围音效检索失败:", error);
				setSounds([]);
				setHint(isSfxLibraryMissing(error) ? SFX_LIBRARY_MISSING_MESSAGE : "音效检索失败，请稍后重试");
			} finally {
				setSearching(false);
				setSearched(true);
			}
		},
		[candidate.emotion],
	);

	/** 切换检索范围后立即按当前检索词重新搜索 */
	const switchScope = useCallback(
		(next: SfxSearchScope) => {
			if (next === scope) return;
			setScope(next);
			void runSearch(query, next);
		},
		[scope, query, runSearch],
	);

	// 首次展示候选区域时按 AI 检索词自动检索一次；已添加后不再重复检索
	useEffect(() => {
		if (candidate.remote) return;
		const timer = window.setTimeout(() => void runSearch(candidate.query, "emotion"), 0);
		return () => window.clearTimeout(timer);
	}, [candidate.remote, candidate.query, runSearch]);

	return (
		<div className="audiobook-ambience-candidate">
			<div className="audiobook-ambience-candidate-head">
				<span className="audiobook-ambience-candidate-emotion">
					<Icons.sparkles size={12} />
					{candidate.emotion}
				</span>
				<span className="audiobook-ambience-candidate-reason" title={candidate.reason}>
					{candidate.reason || `检索词：${candidate.query}`}
				</span>
				<IconButton
					size="sm"
					label="移除候选区域"
					onClick={() => onRemove(candidate)}
				>
					<Icons.x size={14} />
				</IconButton>
			</div>

			{candidate.remote ? (
				<div className="audiobook-ambience-candidate-added">
					<span>
						<Icons.check size={12} />
						已添加「{candidate.remote.name}」
					</span>
					<Button
						variant="ghost"
						size="sm"
						className="audiobook-link-btn"
						onClick={() => onRemoveTrack(candidate)}
					>
						撤销
					</Button>
				</div>
			) : (
				<>
					<div className="audiobook-ambience-candidate-search">
						<Icons.search size={13} className="audiobook-search-icon" />
						<Input
							inputSize="sm"
							className="audiobook-search-input"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") void runSearch(query, scope);
							}}
							placeholder={
								scope === "all"
									? "在全部音效中搜索，留空浏览热门音效"
									: `在「${candidate.emotion}」情绪范围内搜索音效`
							}
							aria-label="搜索音效"
						/>
						<Button
							variant="ghost"
							size="sm"
							className="audiobook-link-btn"
							disabled={searching}
							onClick={() => void runSearch(query, scope)}
						>
							{searching ? "搜索中…" : "搜索"}
						</Button>
					</div>

					<div className="audiobook-ambience-candidate-scope">
						<span>检索范围</span>
						<Segmented
							value={scope}
							onChange={(value) => switchScope(value as SfxSearchScope)}
							options={[
								{ value: "emotion", label: "情绪内" },
								{ value: "all", label: "全库" },
							]}
						/>
					</div>

					{hint && <p className="audiobook-ambience-candidate-hint">{hint}</p>}

					{sounds.length > 0 && (
						<div className="audiobook-sfx-list audiobook-ambience-candidate-results">
							{sounds.map((sound) => {
								const token = `sfx:${sound.id}`;
								const previewing = previewingToken === token;
								const download = resolveSfxDownload(sound);
								return (
									<div className="audiobook-sfx-item" key={sound.id}>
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
												onClick={() => onPreview(sound)}
											>
												{previewing ? <Icons.pause size={14} /> : <Icons.play size={14} />}
												{previewing ? "停止" : "试听"}
											</Button>
											<Button
												variant="ghost"
												size="sm"
												className="audiobook-link-btn"
												onClick={() => onAdd(candidate, sound)}
											>
												<Icons.plus size={14} />
												添加
											</Button>
										</div>
									</div>
								);
							})}
						</div>
					)}

					{searched && !searching && sounds.length === 0 && !hint && (
						<p className="audiobook-ambience-candidate-hint">没有匹配的音效，换个检索词试试</p>
					)}
				</>
			)}
		</div>
	);
}

interface Props {
	candidates: AudiobookAmbienceCandidate[];
	previewingToken: string | null;
	onPreview: (sound: SfxSound) => void;
	onAdd: (candidate: AudiobookAmbienceCandidate, sound: SfxSound) => void;
	onRemove: (candidate: AudiobookAmbienceCandidate) => void;
	onRemoveTrack: (candidate: AudiobookAmbienceCandidate) => void;
}

/** 某段落下的全部环境音候选区域 */
export function AudiobookAmbienceCandidates({
	candidates,
	previewingToken,
	onPreview,
	onAdd,
	onRemove,
	onRemoveTrack,
}: Props) {
	if (candidates.length === 0) return null;
	return (
		<div className="audiobook-ambience-candidates">
			{candidates.map((candidate) => (
				<CandidateCard
					key={candidate.id}
					candidate={candidate}
					previewingToken={previewingToken}
					onPreview={onPreview}
					onAdd={onAdd}
					onRemove={onRemove}
					onRemoveTrack={onRemoveTrack}
				/>
			))}
		</div>
	);
}
