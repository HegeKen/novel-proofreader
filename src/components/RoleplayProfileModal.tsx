// ============================================================
// 角色扮演 - 角色个人主页弹窗（IM 个人名片式布局）
// ============================================================
import { CloseButton, Dialog } from "./ui";
import { CharacterAvatar } from "./CharacterAvatar";
import { getRoleName, getGenderName } from "../utils/characterRoles";
import type { CharacterInfo } from "../types";

interface RoleplayProfileModalProps {
	character: CharacterInfo;
	isMobile: boolean;
	onClose: () => void;
}

/** 单条属性项（基本信息网格） */
const ProfileItem: React.FC<{ label: string; value: string }> = ({ label, value }) => (
	<div className="roleplay-profile-grid-item">
		<span className="roleplay-profile-grid-label">{label}</span>
		<span className="roleplay-profile-grid-value" title={value}>
			{value}
		</span>
	</div>
);

export const RoleplayProfileModal: React.FC<RoleplayProfileModalProps> = ({
	character,
	isMobile,
	onClose,
}) => {
	const basicItems: Array<{ label: string; value?: string }> = [
		{ label: "年龄", value: character.age },
		{ label: "身份", value: character.identity },
		{ label: "地位", value: character.socialStatus },
		{ label: "性格", value: character.personality },
		{ label: "外貌", value: character.appearance },
		{ label: "出身", value: character.background },
		{ label: "弧光", value: character.characterArc },
	];
	const hasBasic = basicItems.some((it) => it.value);
	const hasTags = (character.aliases?.length ?? 0) > 0 || (character.relationTerms?.length ?? 0) > 0;
	const hasVoice = Boolean(character.voice || character.voiceDesignPrompt || character.dialect);

	return (
		<Dialog
			open
			onClose={onClose}
			title={character.name}
			hideHeader
			size="sm"
			className={`roleplay-profile-dialog${isMobile ? " is-mobile" : ""}`}
			overlayClassName={`roleplay-profile-overlay${isMobile ? " is-mobile" : ""}`}
			bodyClassName="roleplay-profile-wrap"
		>
			{/* 头部：大头像 + 名字 + 徽章 */}
			<div className="roleplay-profile-hero">
				<CloseButton className="roleplay-profile-close" onClick={onClose} />
				<CharacterAvatar
					character={character}
					className="roleplay-profile-avatar"
					textClassName="roleplay-profile-avatar-text"
					previewable={false}
				/>
				<div className="roleplay-profile-name">{character.name}</div>
				<div className="roleplay-profile-badges">
					<span className={`roleplay-profile-badge roleplay-profile-gender roleplay-gender-${character.gender}`}>
						{getGenderName(character.gender)}
					</span>
					<span className="roleplay-profile-badge roleplay-profile-role">
						{getRoleName(character.role)}
					</span>
				</div>
			</div>

			{/* 资料详情 */}
			<div className="roleplay-profile-body">
				{hasBasic && (
					<div className="roleplay-profile-section">
						<div className="roleplay-profile-section-title">基本信息</div>
						<div className="roleplay-profile-grid">
							{basicItems.map(
								(it) =>
									it.value && (
										<ProfileItem key={it.label} label={it.label} value={it.value} />
									),
							)}
						</div>
					</div>
				)}

				{hasTags && (
					<div className="roleplay-profile-section">
						{character.aliases && character.aliases.length > 0 && (
							<div className="roleplay-profile-tag-row">
								<span className="roleplay-profile-tag-label">别称</span>
								<div className="roleplay-profile-tags">
									{character.aliases.map((alias, i) => (
										<span key={i} className="roleplay-profile-tag">
											{alias}
										</span>
									))}
								</div>
							</div>
						)}
						{character.relationTerms && character.relationTerms.length > 0 && (
							<div className="roleplay-profile-tag-row">
								<span className="roleplay-profile-tag-label">代称</span>
								<div className="roleplay-profile-tags">
									{character.relationTerms.map((term, i) => (
										<span
											key={i}
											className="roleplay-profile-tag roleplay-profile-tag--relation"
										>
											{term}
										</span>
									))}
								</div>
							</div>
						)}
					</div>
				)}

				{hasVoice && (
					<div className="roleplay-profile-section">
						<div className="roleplay-profile-section-title">声音</div>
						<div className="roleplay-profile-grid">
							{character.voice && <ProfileItem label="音色" value={character.voice} />}
							{character.dialect && <ProfileItem label="方言" value={character.dialect} />}
						</div>
						{character.voiceDesignPrompt && (
							<div className="roleplay-profile-notes">{character.voiceDesignPrompt}</div>
						)}
					</div>
				)}

				{character.notes && (
					<div className="roleplay-profile-section">
						<div className="roleplay-profile-section-title">角色小传</div>
						<div className="roleplay-profile-notes">{character.notes}</div>
					</div>
				)}
			</div>
		</Dialog>
	);
};
