// ============================================================
// 音效素材来源面板 —— Freesound 在线检索 / 外部站点外链搜索 / 本地音频导入
// sounddino 目录库的浏览仍由 AudiobookPanel 内部的分类视图负责
// ============================================================
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button, IconButton, Input } from "./ui";
import { Icons } from "./Icons";
import { useAudiobookStore } from "../stores/audiobookStore";
import { MIN_SFX_DURATION, type SfxSound } from "../utils/sfxLibrary";
import {
	getRemoteSfxDuration,
	resolveSfxDownload,
	useSfxDownloadVersion,
} from "../utils/sfxLibrary";
import { formatClock } from "../utils/audiobook";
import {
	FREESOUND_KEY_URL,
	LOCAL_SFX_SCHEME,
	SFX_SOURCES,
	buildSourceSearchUrl,
	formatFileSize,
	isTauriRuntime,
	listLocalSfx,
	localSfxToSound,
	openExternalUrl,
	pickLocalSfxFiles,
	removeLocalSfx,
	searchFreesound,
	type LocalSfxItem,
	type SfxSourceId,
} from "../utils/sfxSources";
import { logger } from "../utils/logger";

interface Props {
	/** 当前来源（仅 freesound / tosound / aigei / local） */
	source: SfxSourceId;
	/** 正在试听的 token（sfx:xxx） */
	previewingToken: string | null;
	/** 添加按钮文案 */
	addLabel: string;
	onPreview: (sound: SfxSound) => void;
	onAdd: (sound: SfxSound) => void;
	/** 该音效是否已在音轨中 */
	isAdded: (sound: SfxSound) => boolean;
	/** 切换到其他来源（如从外链搜索跳到本地导入） */
	onSwitchSource: (source: SfxSourceId) => void;
}

/** 单条音效行 */
function SoundRow({
	sound,
	added,
	previewing,
	addLabel,
	detail,
	onPreview,
	onAdd,
	onRemove,
}: {
	sound: SfxSound;
	added: boolean;
	previewing: boolean;
	addLabel: string;
	detail: ReactNode;
	onPreview: () => void;
	onAdd: () => void;
	onRemove?: () => void;
}) {
	useSfxDownloadVersion();
	const download = resolveSfxDownload(sound);
	return (
		<div className={`audiobook-sfx-item${added ? " is-added" : ""}`}>
			<div className="audiobook-sfx-item-main">
				<strong title={sound.name}>{sound.name}</strong>
				<span>
					{detail}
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
					{sound.license && (
						<em className="audiobook-sfx-badge audiobook-sfx-badge-license">
							{sound.license}
						</em>
					)}
					{sound.author && (
						<em className="audiobook-sfx-badge" title="原作者署名">
							@{sound.author}
						</em>
					)}
				</span>
			</div>
			<div className="audiobook-sfx-item-actions">
				<Button variant="ghost" size="sm" className="audiobook-link-btn" onClick={onPreview}>
					{previewing ? <Icons.pause size={14} /> : <Icons.play size={14} />}
					{previewing ? "停止" : "试听"}
				</Button>
				{sound.pageUrl && (
					<Button
						variant="ghost"
						size="sm"
						className="audiobook-link-btn"
						title="在浏览器中查看出处与授权"
						onClick={() => void openExternalUrl(sound.pageUrl ?? "")}
					>
						<Icons.externalLink size={14} />
						出处
					</Button>
				)}
				<Button variant="ghost" size="sm" className="audiobook-link-btn" onClick={onAdd}>
					<Icons.plus size={14} />
					{addLabel}
				</Button>
				{onRemove && (
					<IconButton size="sm" label="删除本地音效" onClick={onRemove}>
						<Icons.trash2 size={14} />
					</IconButton>
				)}
			</div>
		</div>
	);
}

export function SfxSourcePanel({
	source,
	previewingToken,
	addLabel,
	onPreview,
	onAdd,
	isAdded,
	onSwitchSource,
}: Props) {
	const meta = SFX_SOURCES.find((item) => item.id === source);
	const apiKey = useAudiobookStore((state) => state.freesoundApiKey);
	const setApiKey = useAudiobookStore((state) => state.setFreesoundApiKey);
	const [keyDraft, setKeyDraft] = useState(apiKey);
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<SfxSound[]>([]);
	const [page, setPage] = useState(1);
	const [searched, setSearched] = useState("");
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState("");
	const [localItems, setLocalItems] = useState<LocalSfxItem[]>([]);
	/** 本地文件时长（文件名 → 秒），索引里不存，读列表后解码获取 */
	const [durations, setDurations] = useState<Record<string, number>>({});
	const [localLoading, setLocalLoading] = useState(false);
	const [localError, setLocalError] = useState("");

	const reloadLocal = useCallback(async () => {
		if (!isTauriRuntime()) return;
		setLocalLoading(true);
		try {
			setLocalItems(await listLocalSfx());
			setLocalError("");
		} catch (err) {
			logger.errorGeneric("[SfxSource]", "读取本地音效失败:", err);
			setLocalError(err instanceof Error ? err.message : String(err));
		} finally {
			setLocalLoading(false);
		}
	}, []);

	// 切到本地来源时读取已导入的音效
	useEffect(() => {
		if (source !== "local" || !isTauriRuntime()) return;
		let cancelled = false;
		listLocalSfx()
			.then((items) => {
				if (!cancelled) setLocalItems(items);
			})
			.catch((err) => {
				if (cancelled) return;
				logger.errorGeneric("[SfxSource]", "读取本地音效失败:", err);
				setLocalError(err instanceof Error ? err.message : String(err));
			});
		return () => {
			cancelled = true;
		};
	}, [source]);

	// 本地文件没有时长信息，解码一次读出真实时长（导出工程时也依赖该值）
	useEffect(() => {
		if (localItems.length === 0) return;
		let cancelled = false;
		void (async () => {
			const entries: Record<string, number> = {};
			for (const item of localItems) {
				try {
					entries[item.file] = await getRemoteSfxDuration(`${LOCAL_SFX_SCHEME}${item.file}`);
				} catch {
					// 解码失败时保留 0，只影响时长展示
				}
			}
			if (!cancelled) setDurations(entries);
		})();
		return () => {
			cancelled = true;
		};
	}, [localItems]);

	// ── Freesound 检索 ──
	const runSearch = useCallback(
		async (nextPage: number) => {
			const keyword = query.trim();
			if (!keyword) return;
			if (!apiKey.trim()) {
				setError("请先填写并保存 Freesound API Key");
				return;
			}
			setLoading(true);
			setError("");
			try {
				const items = await searchFreesound(apiKey, keyword, nextPage);
				setResults((previous) => (nextPage <= 1 ? items : [...previous, ...items]));
				setPage(nextPage);
				setSearched(keyword);
			} catch (err) {
				logger.errorGeneric("[SfxSource]", "Freesound 检索失败:", err);
				setError(err instanceof Error ? err.message : String(err));
				if (nextPage <= 1) setResults([]);
			} finally {
				setLoading(false);
			}
		},
		[apiKey, query],
	);

	// ── 本地音频导入 ──
	const importFiles = useCallback(async () => {
		if (!isTauriRuntime()) {
			setLocalError("Web 版暂不支持导入本地文件，请在桌面端使用");
			return;
		}
		setLocalError("");
		try {
			setLocalLoading(true);
			const imported = await pickLocalSfxFiles();
			if (imported.length === 0) return;
			await reloadLocal();
		} catch (err) {
			logger.errorGeneric("[SfxSource]", "导入本地音效失败:", err);
			setLocalError(err instanceof Error ? err.message : String(err));
		} finally {
			setLocalLoading(false);
		}
	}, [reloadLocal]);

	const removeItem = useCallback(
		async (file: string) => {
			try {
				await removeLocalSfx(file);
				await reloadLocal();
			} catch (err) {
				logger.errorGeneric("[SfxSource]", "删除本地音效失败:", err);
				setLocalError(err instanceof Error ? err.message : String(err));
			}
		},
		[reloadLocal],
	);

	const openSourceSearch = useCallback(() => {
		if (!meta) return;
		const url = buildSourceSearchUrl(source, query) || meta.home;
		void openExternalUrl(url);
	}, [meta, query, source]);

	if (!meta) return null;

	// 时长解码完成后过滤掉不足 1 秒的本地音频，避免试听与循环轨高频重复
	const usableLocalItems = localItems.filter((item) => {
		const duration = durations[item.file];
		return duration === undefined || duration >= MIN_SFX_DURATION;
	});
	const shortLocalCount = localItems.length - usableLocalItems.length;

	// ── 外部站点：只能外链搜索 + 本地导入兜底 ──
	if (meta.kind === "external") {
		const keyword = query.trim();
		return (
			<div className="audiobook-sfx-source-body">
				<div className="audiobook-sfx-source-note">
					<Icons.globe size={15} />
					<div>
						<strong>{meta.label} 需要在浏览器中检索</strong>
						<p>{meta.description}</p>
						<p className="audiobook-sfx-source-hint">授权说明：{meta.license}</p>
					</div>
				</div>
				<div className="audiobook-sfx-search-row">
					<Input
						inputSize="sm"
						className="audiobook-sfx-search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") openSourceSearch();
						}}
						placeholder="输入关键词，如 雨声、咖啡厅、脚步…"
						aria-label={`${meta.label} 搜索关键词`}
					/>
					<Button variant="primary" size="sm" onClick={openSourceSearch}>
						<Icons.externalLink size={14} />
						{keyword ? `搜索「${keyword}」` : `打开${meta.label}`}
					</Button>
				</div>
				<div className="audiobook-sfx-source-links">
					<Button
						variant="ghost"
						size="sm"
						className="audiobook-link-btn"
						onClick={() => void openExternalUrl(meta.home)}
					>
						<Icons.globe size={14} />
						打开 {meta.label} 首页
					</Button>
					<Button
						variant="ghost"
						size="sm"
						className="audiobook-link-btn"
						onClick={() => onSwitchSource("local")}
					>
						<Icons.upload size={14} />
						下载后在这里导入
					</Button>
				</div>
				<p className="audiobook-sfx-source-hint">
					该站点对音频播放与下载做了鉴权，无法在应用内直接抓取；在浏览器中下载 mp3 / wav
					后切到「本地导入」即可加入音轨。
				</p>
			</div>
		);
	}

	// ── 本地导入 ──
	if (meta.kind === "local") {
		return (
			<div className="audiobook-sfx-source-body">
				<div className="audiobook-sfx-source-note">
					<Icons.upload size={15} />
					<div>
						<strong>导入本地音频作为音效</strong>
						<p>{meta.description}</p>
						<p className="audiobook-sfx-source-hint">授权说明：{meta.license}</p>
					</div>
				</div>
				<div className="audiobook-sfx-source-links">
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
					<span className="audiobook-sfx-source-hint">
						支持 mp3 / wav / ogg / m4a / aac / flac，单个文件不超过 20 MB
					</span>
				</div>
				{localError && <p className="audiobook-sfx-source-error">{localError}</p>}
				{localItems.length === 0 ? (
					<div className="audiobook-sfx-empty">
						{localLoading ? <Icons.loader2 size={16} className="spin" /> : <Icons.upload size={16} />}
						{localLoading ? "正在读取本地音效…" : "还没有导入本地音效"}
					</div>
				) : (
					<>
						<div className="audiobook-sfx-count">
							已导入 {usableLocalItems.length} 条本地音效
							{shortLocalCount > 0 ? `（已过滤 ${shortLocalCount} 条不足 ${MIN_SFX_DURATION} 秒的音频）` : ""}
						</div>
						<div className="audiobook-sfx-list">
							{usableLocalItems.map((item) => {
								const duration = durations[item.file] ?? 0;
								const sound = { ...localSfxToSound(item), duration };
								return (
									<SoundRow
										key={item.id}
										sound={sound}
										added={isAdded(sound)}
										previewing={previewingToken === `sfx:${sound.id}`}
										addLabel={addLabel}
										detail={[duration > 0 ? formatClock(duration) : "", formatFileSize(item.size)]
											.filter(Boolean)
											.join(" · ")}
										onPreview={() => onPreview(sound)}
										onAdd={() => onAdd(sound)}
										onRemove={() => void removeItem(item.file)}
									/>
								);
							})}
						</div>
					</>
				)}
			</div>
		);
	}

	// ── Freesound 官方 API ──
	const keyword = query.trim();
	const pending = keyword !== "" && searched !== keyword;
	return (
		<div className="audiobook-sfx-source-body">
			<div className="audiobook-sfx-source-note">
				<Icons.info size={15} />
				<div>
					<strong>填写 Freesound API Key 后可直接检索与试听</strong>
					<p>{meta.description}</p>
					<p className="audiobook-sfx-source-hint">授权说明：{meta.license}</p>
				</div>
			</div>
			<div className="audiobook-sfx-search-row">
				<Input
					inputSize="sm"
					className="audiobook-sfx-search"
					type="password"
					value={keyDraft}
					onChange={(event) => setKeyDraft(event.target.value)}
					onBlur={() => setApiKey(keyDraft)}
					placeholder="Freesound API Key"
					aria-label="Freesound API Key"
				/>
				<Button
					variant="primary"
					size="sm"
					onClick={() => {
						setApiKey(keyDraft);
						void runSearch(1);
					}}
					disabled={!keyDraft.trim() || !keyword || loading}
				>
					<Icons.download size={14} />
					保存并搜索
				</Button>
				<Button
					variant="ghost"
					size="sm"
					className="audiobook-link-btn"
					onClick={() => void openExternalUrl(FREESOUND_KEY_URL)}
				>
					<Icons.externalLink size={14} />
					免费申请 Key
				</Button>
			</div>
			<div className="audiobook-sfx-search-row">
				<Input
					inputSize="sm"
					className="audiobook-sfx-search"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter") void runSearch(1);
					}}
					placeholder="搜索音效，如 rain、forest、footsteps…"
					aria-label="Freesound 搜索关键词"
				/>
				<Button
					variant="primary"
					size="sm"
					onClick={() => void runSearch(1)}
					disabled={loading || !keyword}
				>
					{loading ? <Icons.loader2 size={14} className="spin" /> : <Icons.search size={14} />}
					{loading ? "搜索中…" : "搜索"}
				</Button>
			</div>
			{error && <p className="audiobook-sfx-source-error">{error}</p>}
			{pending && !loading ? (
				<p className="audiobook-sfx-source-hint">回车或点击「搜索」开始检索</p>
			) : results.length === 0 ? (
				<div className="audiobook-sfx-empty">
					<Icons.headphones size={16} />
					{searched ? "没有匹配的音效，换个关键词试试" : "输入关键词后可从 Freesound 检索音效"}
				</div>
			) : (
				<>
					<div className="audiobook-sfx-count">
						已加载 {results.length} 条（按匹配度排序）
					</div>
					<div className="audiobook-sfx-list">
						{results.map((sound) => (
							<SoundRow
								key={sound.id}
								sound={sound}
								added={isAdded(sound)}
								previewing={previewingToken === `sfx:${sound.id}`}
								addLabel={addLabel}
								detail={formatClock(sound.duration)}
								onPreview={() => onPreview(sound)}
								onAdd={() => onAdd(sound)}
							/>
						))}
					</div>
					<Button
						variant="secondary"
						size="sm"
						className="audiobook-sfx-more"
						disabled={loading}
						onClick={() => void runSearch(page + 1)}
					>
						{loading ? "加载中…" : "加载更多"}
					</Button>
				</>
			)}
		</div>
	);
}
