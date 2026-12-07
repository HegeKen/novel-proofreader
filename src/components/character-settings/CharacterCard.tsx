import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { CharacterInfo, NovelEvent } from "../../types";
import { Icons } from "../Icons";
import { CharacterAvatar } from "../CharacterAvatar";
import { getRoleName, getGenderName } from "../../utils/characterRoles";
import { isTauriRuntime } from "../../utils/localTts";
import { logger } from "../../utils/logger";

interface CharacterCardProps {
	character: CharacterInfo;
	isExpanded: boolean;
	isEditing: boolean;
	isReanalyzing: boolean;
	playingNoteId: string | null;
	voiceOptions: Array<{ value: string; label: string }>;
	allEvents: NovelEvent[];
	onToggleExpand: () => void;
	onEdit: () => void;
	onDelete: () => void;
	onReanalyzeBiography: () => void;
	onPlayNote: () => void;
	/** 编辑态下渲染在卡片头部的编辑表单 */
	children?: ReactNode;
}

interface VoiceReferenceSource {
	path: string;
	url: string | null;
	failed: boolean;
}

function VoiceReferenceAudio({ path, characterName }: { path: string; characterName: string }) {
	const [source, setSource] = useState<VoiceReferenceSource | null>(null);

	useEffect(() => {
		let cancelled = false;
		let objectUrl: string | null = null;
		(async () => {
			try {
				if (!isTauriRuntime()) throw new Error("当前环境不支持读取本地参考音频");
				const { readFile } = await import("@tauri-apps/plugin-fs");
				const bytes = await readFile(path);
				if (cancelled) return;
				const buffer = new ArrayBuffer(bytes.byteLength);
				new Uint8Array(buffer).set(bytes);
				objectUrl = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
				setSource({ path, url: objectUrl, failed: false });
			} catch (error) {
				if (cancelled) return;
				logger.errorGeneric("[CharacterCard] 加载角色参考音频失败", { error });
				setSource({ path, url: null, failed: true });
			}
		})();
		return () => {
			cancelled = true;
			if (objectUrl) URL.revokeObjectURL(objectUrl);
		};
	}, [path]);

	const current = source?.path === path ? source : null;
	if (current?.url) {
		return (
			<audio
				controls
				preload="metadata"
				src={current.url}
				className="voice-reference-audio"
				aria-label={`${characterName}的 Base 参考音频`}
			/>
		);
	}
	if (current?.failed) {
		return <div className="voice-reference-status error">参考音频加载失败，请重新生成并保留</div>;
	}
	return (
		<div className="voice-reference-status">
			<Icons.loader2 size={14} className="animate-spin" />
			正在加载参考音频...
		</div>
	);
}

export function CharacterCard({
	character,
	isExpanded,
	isEditing,
	isReanalyzing,
	playingNoteId,
	voiceOptions,
	allEvents,
	onToggleExpand,
	onEdit,
	onDelete,
	onReanalyzeBiography,
	onPlayNote,
	children,
}: CharacterCardProps) {
	const [areEventsExpanded, setAreEventsExpanded] = useState(false);
	const toggleEvents = useCallback(() => setAreEventsExpanded(expanded => !expanded), []);

	// 卡片头部：编辑态下也保留，避免控制按钮消失
	const mainSection = (
		<div className="character-main-section" onClick={isEditing ? undefined : onToggleExpand}>
			<div className="character-avatar">
				<CharacterAvatar character={character} className="avatar-circle" textClassName="avatar-text" />
			</div>

			<div className="character-info">
				<div className="character-header">
					<h3 className="character-name">{character.name}</h3>
					<span className={`gender-badge ${character.gender}`}>
						{getGenderName(character.gender)}
					</span>
					{character.role && (
						<span className="role-badge">
							{getRoleName(character.role)}
						</span>
					)}
				</div>
			</div>

			<div className="character-actions">
				<button
					className="action-btn delete"
					onClick={(e) => { e.stopPropagation(); onDelete(); }}
					title="删除"
				>
					<Icons.trash2 size={16} />
				</button>
				{!isEditing && (
					<button
						className="action-btn edit"
						onClick={(e) => { e.stopPropagation(); onEdit(); }}
						title="编辑"
					>
						<Icons.userRoundPen size={18} />
					</button>
				)}
				<button
					className="action-btn expend"
					onClick={(e) => { e.stopPropagation(); onToggleExpand(); }}
					title={isEditing ? "关闭编辑" : "展开/折叠"}
				>
					<Icons.chevronDown size={16} className="character-card-chevron" />
				</button>
			</div>
		</div>
	);

	if (isEditing) {
		return (
			<div className="character-card editing expanded">
				<div className="character-card-content">
					{mainSection}
					{children}
				</div>
			</div>
		);
	}

	return (
		<div className={`character-card ${isExpanded ? 'expanded' : ''}`}>
			<div className="character-card-content">
				{mainSection}

				{isExpanded && (<>
					{(character.voiceDesignPrompt || character.voice || character.dialect || character.localVoiceRefPath) && (
						<div className="character-tags-section">
							{(character.voiceDesignPrompt || character.voice) && (
								<div className="detail-item voice-design-detail">
									<Icons.sparkle size={14} />
									<span className="detail-label">音色设计:</span>
									<span className="profile-value" title={character.voiceDesignPrompt || character.voice}>
										{character.voiceDesignPrompt || (character.voice ? voiceOptions.find(o => o.value === character.voice)?.label || character.voice : "")}
									</span>
								</div>
							)}
							{character.dialect && (
								<div className="detail-item dialect-detail">
									<Icons.globe size={14} />
									<span className="detail-label">方言:</span>
									<span className="profile-value">{character.dialect}</span>
								</div>
							)}
							{character.localVoiceRefPath && (
								<div className="detail-item voice-reference-detail">
									<div className="voice-reference-heading">
										<Icons.volume size={14} />
										<span className="detail-label">Base 参考音频:</span>
										<span className="profile-value">已保存，将优先用于本地 Base TTS</span>
									</div>
									<VoiceReferenceAudio path={character.localVoiceRefPath} characterName={character.name} />
								</div>
							)}
						</div>
					)}

					{((character.aliases && character.aliases.length > 0) || (character.relationTerms && character.relationTerms.length > 0)) && (
						<div className="character-tags-section">
							{(character.aliases && character.aliases.length > 0) && (
								<div className="detail-item aliases">
									<span className="detail-label">别称:</span>
									<div className="tags-list">
										{character.aliases.map((alias, index) => (
											<span key={index} className="alias-badge">{alias}</span>
										))}
									</div>
								</div>
							)}
							{(character.relationTerms && character.relationTerms.length > 0) && (
								<div className="detail-item relations">
									<span className="detail-label">代称:</span>
									<div className="tags-list">
										{character.relationTerms.map((term, index) => (
											<span key={index} className="relation-badge">{term}</span>
										))}
									</div>
								</div>
							)}
						</div>
					)}

					{(character.age || character.identity || character.socialStatus || character.personality || character.appearance || character.background || character.characterArc) && (
						<div className="character-profile-section">
							<div className="profile-grid">
								{character.age && (
									<div className="profile-item">
										<span className="profile-label">年龄</span>
										<span className="profile-value">{character.age}</span>
									</div>
								)}
								{character.identity && (
									<div className="profile-item">
										<span className="profile-label">身份</span>
										<span className="profile-value">{character.identity}</span>
									</div>
								)}
								{character.socialStatus && (
									<div className="profile-item">
										<span className="profile-label">地位</span>
										<span className="profile-value">{character.socialStatus}</span>
									</div>
								)}
								{character.personality && (
									<div className="profile-item">
										<span className="profile-label">性格</span>
										<span className="profile-value">{character.personality}</span>
									</div>
								)}
								{character.appearance && (
									<div className="profile-item">
										<span className="profile-label">外貌</span>
										<span className="profile-value">{character.appearance}</span>
									</div>
								)}
								{character.background && (
									<div className="profile-item">
										<span className="profile-label">出身</span>
										<span className="profile-value">{character.background}</span>
									</div>
								)}
								{character.characterArc && (
									<div className="profile-item">
										<span className="profile-label">弧光</span>
										<span className="profile-value">{character.characterArc}</span>
									</div>
								)}
							</div>
						</div>
					)}

					{(() => {
						const charEvents = allEvents
							.filter((evt) => evt.involvedCharacterIds.includes(character.id))
							.sort((a, b) => a.timeOrder - b.timeOrder);
						if (charEvents.length === 0) return null;
						const eventsId = `character-events-${character.id}`;
						return (
							<div className="character-major-events-section">
								<button
									type="button"
									className="events-label events-toggle"
									onClick={toggleEvents}
									aria-expanded={areEventsExpanded}
									aria-controls={eventsId}
								>
									<Icons.list size={14} />
									<span>角色大事件 ({charEvents.length})</span>
									<Icons.chevronDown size={14} className="events-toggle-chevron" />
								</button>
								<div id={eventsId} className="events-timeline" hidden={!areEventsExpanded}>
									{charEvents.map((evt) => (
										<div key={evt.id} className="events-timeline-item">
											<div className="events-timeline-dot" />
											<div className="events-timeline-body">
												<div className="events-timeline-title">{evt.title}</div>
												{(evt.chapter || evt.timeInfo) && (
													<div className="events-timeline-meta">
														{evt.chapter && (
															<span className="events-timeline-chapter">
																{evt.volume ? `${evt.volume}·${evt.chapter}` : evt.chapter}
															</span>
														)}
														{evt.timeInfo && (
															<span className="events-timeline-time">{evt.timeInfo}</span>
														)}
													</div>
												)}
												{evt.description && (
													<div className="events-timeline-desc">{evt.description}</div>
												)}
											</div>
										</div>
									))}
								</div>
							</div>
						);
					})()}

					{character.notes && (
						<div className="character-notes-section">
							<div className="notes-label">
								<div className="notes-label-left">
									<Icons.punctuation size={14} />
									备注
								</div>
								<div className="notes-label-right">
									<button
										className="notes-refresh-btn"
										onClick={(e) => { e.stopPropagation(); onReanalyzeBiography(); }}
										title="重新分析角色小传"
										disabled={isReanalyzing}
									>
										{isReanalyzing ? <Icons.loader2 size={14} className="animate-spin" /> : <Icons.refreshCw size={14} />}
									</button>
									<button
										className={`notes-play-btn ${playingNoteId === character.id ? 'playing' : ''}`}
										onClick={(e) => { e.stopPropagation(); onPlayNote(); }}
										title={playingNoteId === character.id ? '停止播放' : '播放备注'}
									>
										{playingNoteId === character.id ? (
											<Icons.pause size={14} />
										) : (
											<Icons.volume size={14} />
										)}
									</button>
								</div>
							</div>
							<div className="notes-content">{character.notes}</div>
						</div>
					)}
				</>)}
			</div>
		</div>
	);
}