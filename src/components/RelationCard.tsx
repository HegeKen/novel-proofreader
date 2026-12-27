// ============================================================
// 角色关系卡片 — 桌面端/移动端、关系管理与关系图谱弹窗共用
// 布局：角色1头像 角色1姓名 -> 中文关系 <- 角色2姓名 角色2头像
// ============================================================
import type { CharacterInfo, CharacterRelationship } from "../types";
import { getRelationshipLabel } from "../utils/characterRoles";
import { CharacterAvatar } from "./CharacterAvatar";
import { Icons } from "./Icons";

interface RelationCardProps {
	rel: CharacterRelationship;
	/** 左侧角色（关系管理按筛选角色对齐，关系图谱为当前点击角色） */
	firstCharacter?: CharacterInfo;
	/** 右侧角色 */
	secondCharacter?: CharacterInfo;
	firstNicknames: string[];
	secondNicknames: string[];
	onEdit: () => void;
	onDelete: () => void;
}

export function RelationCard({
	rel,
	firstCharacter,
	secondCharacter,
	firstNicknames,
	secondNicknames,
	onEdit,
	onDelete,
}: RelationCardProps) {
	const relationLabel = getRelationshipLabel(rel.relationType, rel.customRelationType) || "其他";
	return (
		<div className="manage-relation-item">
			<div className="manage-relation-info">
				<div className="manage-relation-pair">
					<div className="relation-person relation-person--source">
						<CharacterAvatar character={firstCharacter} className="avatar-circle-sm" />
						<div className="relation-person-info">
							<span className="relation-name" title={firstCharacter?.name || "未知"}>
								{firstCharacter?.name || "未知"}
							</span>
							{firstNicknames.length > 0 && (
								<div className="relation-nicknames">
									{firstNicknames.map((nick, i) => (
										<span key={i} className="nickname-badge">{nick}</span>
									))}
								</div>
							)}
						</div>
					</div>
					<div className="relation-center">
						<span className="relation-direction relation-direction--to" aria-hidden="true">
							<Icons.arrowRight size={16} />
						</span>
						<span className="relation-type-badge" title={relationLabel}>
							{relationLabel}
						</span>
						<span className="relation-direction relation-direction--from" aria-hidden="true">
							<Icons.arrowLeft size={16} />
						</span>
					</div>
					<div className="relation-person relation-person--target">
						<div className="relation-person-info">
							<span className="relation-name" title={secondCharacter?.name || "未知"}>
								{secondCharacter?.name || "未知"}
							</span>
							{secondNicknames.length > 0 && (
								<div className="relation-nicknames">
									{secondNicknames.map((nick, i) => (
										<span key={i} className="nickname-badge">{nick}</span>
									))}
								</div>
							)}
						</div>
						<CharacterAvatar character={secondCharacter} className="avatar-circle-sm" />
					</div>
					<div className="manage-relation-actions">
						<button
							className="relation-action-btn"
							aria-label="编辑关系"
							onClick={onEdit}
							title="编辑"
						>
							<Icons.edit size={14} />
						</button>
						<button
							className="relation-action-btn danger"
							aria-label="删除关系"
							onClick={onDelete}
							title="删除"
						>
							<Icons.trash2 size={14} />
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
