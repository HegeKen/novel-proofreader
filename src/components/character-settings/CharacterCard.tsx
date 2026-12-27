// ============================================================
// 角色卡片 — 头部信息 + 展开详情（资料 / 事件 / 备注）+ 内联编辑表单插槽
// ============================================================
import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import type { CharacterInfo, NovelEvent } from "../../types";
import { Icons } from "../Icons";
import { CharacterAvatar } from "../CharacterAvatar";
import { VoiceReferenceAudio } from "../VoiceReferenceAudio";
import { getRoleName, getGenderName } from "../../utils/characterRoles";
import { cn } from "../../utils/cn";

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

	const aliases = character.aliases ?? [];
	const relationTerms = character.relationTerms ?? [];
	// 音色展示：优先音色设计描述，其次预设音色名
	const voiceLabel = character.voiceDesignPrompt
		|| (character.voice ? voiceOptions.find(o => o.value === character.voice)?.label || character.voice : "");

	return (
		<div className={cn("char-card", isEditing && "char-card--editing", isExpanded && "char-card--expanded")}>
			<div className="char-card-head">
				<button
					type="button"
					className="char-card-main"
					onClick={isEditing ? undefined : onToggleExpand}
					aria-expanded={isEditing ? undefined : isExpanded}
				>
					<CharacterAvatar
						character={character}
						size="lg"
						textClassName="char-avatar-text"
						previewable={false}
					/>

					<span className="char-card-info">
						<span className="char-card-title">
							<span className="char-card-name">{character.name}</span>
							<span className={cn("char-badge", `char-badge--${character.gender}`)}>
								{getGenderName(character.gender)}
							</span>
							{character.role && (
								<span className="char-badge char-badge--role">{getRoleName(character.role)}</span>
							)}
						</span>

						<span className="char-card-meta">
							{voiceLabel && (
								<span className="char-chip">
									<Icons.sparkle size={12} />
									<span className="truncate">{voiceLabel}</span>
								</span>
							)}
							{character.dialect && (
								<span className="char-chip">
									<Icons.globe size={12} />
									<span>{character.dialect}</span>
								</span>
							)}
							<span className={cn("char-chip", character.localVoiceRefPath && "char-chip--ok")}>
								<Icons.volume size={12} />
								<span>{character.localVoiceRefPath ? "参考音频已保存" : "无参考音频"}</span>
							</span>
							{aliases.slice(0, 3).map((alias) => (
								<span key={alias} className="char-chip char-chip--soft">
									<span className="truncate">{alias}</span>
								</span>
							))}
							{aliases.length > 3 && (
								<span className="char-chip char-chip--soft">+{aliases.length - 3}</span>
							)}
						</span>
					</span>
				</button>

				<div className="char-card-actions">
					<button
						type="button"
						className="char-icon-btn char-icon-btn--danger"
						onClick={(e) => { e.stopPropagation(); onDelete(); }}
						title="删除"
						aria-label="删除角色"
					>
						<Icons.trash2 size={16} />
					</button>
					{!isEditing && (
						<button
							type="button"
							className="char-icon-btn"
							onClick={(e) => { e.stopPropagation(); onEdit(); }}
							title="编辑"
							aria-label="编辑角色"
						>
							<Icons.userRoundPen size={16} />
						</button>
					)}
					<button
						type="button"
						className="char-icon-btn"
						onClick={(e) => { e.stopPropagation(); onToggleExpand(); }}
						title={isEditing ? "关闭编辑" : "展开/折叠"}
						aria-label={isEditing ? "关闭编辑" : "展开或折叠角色详情"}
					>
						<Icons.chevronDown
							size={16}
							className={cn("char-card-chevron", (isExpanded || isEditing) && "char-card-chevron--open")}
						/>
					</button>
				</div>
			</div>

			{isEditing && children}

			{!isEditing && isExpanded && (
				<div className="char-card-body">
					{(character.voiceDesignPrompt || character.voice || character.dialect || character.localVoiceRefPath) && (
						<div className="char-detail-list">
							{voiceLabel && (
								<div className="char-detail-row">
									<Icons.sparkle size={14} className="char-detail-icon" />
									<span className="char-detail-label">音色</span>
									<span className="char-detail-value">{voiceLabel}</span>
								</div>
							)}
							{character.dialect && (
								<div className="char-detail-row">
									<Icons.globe size={14} className="char-detail-icon" />
									<span className="char-detail-label">方言</span>
									<span className="char-detail-value">{character.dialect}</span>
								</div>
							)}
							{character.localVoiceRefPath && (
								<div className="char-detail-block">
									<div className="char-detail-row">
										<Icons.volume size={14} className="char-detail-icon" />
										<span className="char-detail-label">参考音频</span>
										<span className="char-detail-value">已保存，本地 Base TTS 优先使用</span>
									</div>
									<VoiceReferenceAudio path={character.localVoiceRefPath} characterName={character.name} />
								</div>
							)}
						</div>
					)}

					{(aliases.length > 0 || relationTerms.length > 0) && (
						<div className="char-detail-list">
							{aliases.length > 0 && (
								<div className="char-detail-row">
									<span className="char-detail-label">别名</span>
									<div className="char-tags">
										{aliases.map((alias, index) => (
											<span key={`${alias}-${index}`} className="char-tag">{alias}</span>
										))}
									</div>
								</div>
							)}
							{relationTerms.length > 0 && (
								<div className="char-detail-row">
									<span className="char-detail-label">关系称谓</span>
									<div className="char-tags">
										{relationTerms.map((term, index) => (
											<span key={`${term}-${index}`} className="char-tag char-tag--relation">{term}</span>
										))}
									</div>
								</div>
							)}
						</div>
					)}

					{(character.age || character.identity || character.socialStatus || character.personality || character.appearance || character.background || character.characterArc) && (
						<div className="char-profile-grid">
							{character.age && (
								<div className="char-profile-item">
									<span className="char-detail-label">年龄</span>
									<span className="char-detail-value">{character.age}</span>
								</div>
							)}
							{character.identity && (
								<div className="char-profile-item">
									<span className="char-detail-label">身份</span>
									<span className="char-detail-value">{character.identity}</span>
								</div>
							)}
							{character.socialStatus && (
								<div className="char-profile-item">
									<span className="char-detail-label">地位</span>
									<span className="char-detail-value">{character.socialStatus}</span>
								</div>
							)}
							{character.personality && (
								<div className="char-profile-item">
									<span className="char-detail-label">性格</span>
									<span className="char-detail-value">{character.personality}</span>
								</div>
							)}
							{character.appearance && (
								<div className="char-profile-item">
									<span className="char-detail-label">外貌</span>
									<span className="char-detail-value">{character.appearance}</span>
								</div>
							)}
							{character.background && (
								<div className="char-profile-item">
									<span className="char-detail-label">出身</span>
									<span className="char-detail-value">{character.background}</span>
								</div>
							)}
							{character.characterArc && (
								<div className="char-profile-item">
									<span className="char-detail-label">弧光</span>
									<span className="char-detail-value">{character.characterArc}</span>
								</div>
							)}
						</div>
					)}

					{(() => {
						const charEvents = allEvents
							.filter((evt) => evt.involvedCharacterIds.includes(character.id))
							.sort((a, b) => a.timeOrder - b.timeOrder);
						if (charEvents.length === 0) return null;
						const eventsId = `character-events-${character.id}`;
						return (
							<div className="char-events">
								<button
									type="button"
									className="char-events-toggle"
									onClick={toggleEvents}
									aria-expanded={areEventsExpanded}
									aria-controls={eventsId}
								>
									<Icons.list size={14} />
									<span>角色大事件 ({charEvents.length})</span>
									<Icons.chevronDown
										size={14}
										className={cn("char-events-chevron", areEventsExpanded && "char-events-chevron--open")}
									/>
								</button>
								<div id={eventsId} className="char-events-timeline" hidden={!areEventsExpanded}>
									{charEvents.map((evt) => (
										<div key={evt.id} className="char-event-item">
											<span className="char-event-dot" />
											<div className="char-event-body">
												<div className="char-event-title">{evt.title}</div>
												{(evt.chapter || evt.timeInfo) && (
													<div className="char-event-meta">
														{evt.chapter && (
															<span>{evt.volume ? `${evt.volume}·${evt.chapter}` : evt.chapter}</span>
														)}
														{evt.timeInfo && <span>{evt.timeInfo}</span>}
													</div>
												)}
												{evt.description && <div className="char-event-desc">{evt.description}</div>}
											</div>
										</div>
									))}
								</div>
							</div>
						);
					})()}

					{character.notes && (
						<div className="char-notes">
							<div className="char-notes-head">
								<span className="char-notes-label">
									<Icons.punctuation size={14} />
									备注
								</span>
								<span className="char-notes-actions">
									<button
										type="button"
										className="char-icon-btn"
										onClick={(e) => { e.stopPropagation(); onReanalyzeBiography(); }}
										title="重新分析角色小传"
										aria-label="重新分析角色小传"
										disabled={isReanalyzing}
									>
										{isReanalyzing
											? <Icons.loader2 size={14} className="animate-spin" />
											: <Icons.refreshCw size={14} />}
									</button>
									<button
										type="button"
										className={cn("char-icon-btn", playingNoteId === character.id && "char-icon-btn--active")}
										onClick={(e) => { e.stopPropagation(); onPlayNote(); }}
										title={playingNoteId === character.id ? "停止播放" : "播放备注"}
										aria-label={playingNoteId === character.id ? "停止播放备注" : "播放备注"}
									>
										{playingNoteId === character.id
											? <Icons.pause size={14} />
											: <Icons.volume size={14} />}
									</button>
								</span>
							</div>
							<div className="char-notes-content">{character.notes}</div>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
