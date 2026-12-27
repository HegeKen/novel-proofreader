// ============================================================
// 角色内联编辑表单 — 基础信息 / 关系称谓 / 备注 / 音色与参考音频 / 事件入口
// ============================================================
import { useCallback } from "react";
import type { CharacterInfo, CharacterRole } from "../../types";
import { useCharacterStore } from "../../stores/characterStore";
import { Icons } from "../Icons";
import { AudioPlayer } from "../AudioPlayer";
import { CharacterAvatarEditor } from "./CharacterAvatarEditor";
import { GENDER_OPTIONS, ROLE_OPTIONS } from "../../utils/characterRoles";
import { persistCharacterImages, removeCharacterImageFiles } from "../../utils/characterImageStorage";
import { Button, Field, Input, Select, Textarea } from "../ui";

interface CharacterEditFormProps {
	novelId: string;
	editForm: Partial<CharacterInfo>;
	voiceOptions: Array<{ value: string; label: string }>;
	dialectOptions: Array<{ value: string; label: string }>;
	newAlias: string;
	newRelationTerm: string;
	isGeneratingVoiceDesign: boolean;
	isGeneratingVoiceReference: boolean;
	isGeneratingVoiceReferenceMimo: boolean;
	isSavingVoiceReference: boolean;
	voiceReferencePreviewUrl: string | null;
	isEnhancingCharacter: boolean;
	onFormChange: (form: Partial<CharacterInfo>) => void;
	onNewAliasChange: (value: string) => void;
	onNewRelationTermChange: (value: string) => void;
	onAddAlias: () => void;
	onRemoveAlias: (index: number) => void;
	onClearAllAliases: () => void;
	onAddRelationTerm: () => void;
	onRemoveRelationTerm: (index: number) => void;
	onClearAllRelationTerms: () => void;
	onSave: () => void;
	onCancel: () => void;
	onGenerateVoiceDesign: () => void;
	onGenerateVoiceReference: () => void;
	onGenerateVoiceReferenceMimo: () => void;
	onKeepVoiceReference: () => void;
	onDiscardVoiceReference: () => void;
	onEnhanceCharacter: () => void;
	onShowEventModal: () => void;
}

export function CharacterEditForm({
	novelId,
	editForm,
	voiceOptions,
	dialectOptions,
	newAlias,
	newRelationTerm,
	isGeneratingVoiceDesign,
	isGeneratingVoiceReference,
	isGeneratingVoiceReferenceMimo,
	isSavingVoiceReference,
	voiceReferencePreviewUrl,
	isEnhancingCharacter,
	onFormChange,
	onNewAliasChange,
	onNewRelationTermChange,
	onAddAlias,
	onRemoveAlias,
	onClearAllAliases,
	onAddRelationTerm,
	onRemoveRelationTerm,
	onClearAllRelationTerms,
	onSave,
	onCancel,
	onGenerateVoiceDesign,
	onGenerateVoiceReference,
	onGenerateVoiceReferenceMimo,
	onKeepVoiceReference,
	onDiscardVoiceReference,
	onEnhanceCharacter,
	onShowEventModal,
}: CharacterEditFormProps) {
	const updateCharacter = useCharacterStore((s) => s.updateCharacter);
	const aliases = editForm.aliases || [];
	const relationTerms = editForm.relationTerms || [];
	const canGenerateReference = !isGeneratingVoiceReference
		&& !isGeneratingVoiceReferenceMimo
		&& !isSavingVoiceReference
		&& !!editForm.voiceDesignPrompt?.trim();

	/** 导入/生成/移除头像后立即同步角色数据并强制覆盖或删除磁盘图片，避免旧照片残留 */
	const handleAvatarImported = useCallback((patch: Partial<Pick<CharacterInfo, "avatar" | "avatarShots">>) => {
		if (!editForm.id) return;
		updateCharacter(novelId, editForm.id, patch);
		const characterName = editForm.name?.trim() || "";
		if (patch.avatar === undefined && patch.avatarShots === undefined) {
			void removeCharacterImageFiles(novelId, characterName);
		} else {
			void persistCharacterImages(novelId, { ...editForm, name: characterName, ...patch });
		}
	}, [editForm, novelId, updateCharacter]);

	return (
		<div className="char-form">
			{/* ── 角色头像 ───────────────────────────────── */}
			<section className="char-form-section">
				<h4 className="char-form-section-title">角色头像</h4>
				<CharacterAvatarEditor
					character={editForm}
					onApply={(patch) => onFormChange({ ...editForm, ...patch })}
					onImported={handleAvatarImported}
				/>
			</section>

			{/* ── 基础信息 ───────────────────────────────── */}
			<section className="char-form-section">
				<h4 className="char-form-section-title">基础信息</h4>
				<div className="char-form-grid">
					<Field label="角色名">
						<Input
							value={editForm.name || ""}
							onChange={(e) => onFormChange({ ...editForm, name: e.target.value })}
						/>
					</Field>
					<Field label="性别">
						<Select
							value={editForm.gender || "other"}
							onChange={(v) => onFormChange({ ...editForm, gender: v as "male" | "female" | "other" })}
							options={GENDER_OPTIONS}
						/>
					</Field>
					<Field label="角色类型">
						<Select
							value={editForm.role || ""}
							onChange={(v) => onFormChange({ ...editForm, role: v ? (v as CharacterRole) : undefined })}
							options={ROLE_OPTIONS}
						/>
					</Field>
					<Field label="年龄">
						<Input
							value={editForm.age || ""}
							onChange={(e) => onFormChange({ ...editForm, age: e.target.value })}
							placeholder="如：20多岁、中年"
						/>
					</Field>
					<Field label="身份职业">
						<Input
							value={editForm.identity || ""}
							onChange={(e) => onFormChange({ ...editForm, identity: e.target.value })}
							placeholder="如：剑客、商人、书生"
						/>
					</Field>
					<Field label="社会地位">
						<Input
							value={editForm.socialStatus || ""}
							onChange={(e) => onFormChange({ ...editForm, socialStatus: e.target.value })}
							placeholder="如：贵族、平民、江湖高手"
						/>
					</Field>
					<Field label="核心性格" className="char-form-span">
						<Input
							value={editForm.personality || ""}
							onChange={(e) => onFormChange({ ...editForm, personality: e.target.value })}
							placeholder="如：沉稳内敛、开朗活泼、心机深沉"
						/>
					</Field>
				</div>
			</section>

			{/* ── 关系称谓 ───────────────────────────────── */}
			<section className="char-form-section">
				<h4 className="char-form-section-title">关系称谓</h4>

				<Field label="别名" hint="小说中提到该角色的其他名字，如：我、主角">
					<div className="char-tag-input-row">
						<Input
							value={newAlias}
							onChange={(e) => onNewAliasChange(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter") {
									e.preventDefault();
									onAddAlias();
								}
							}}
							placeholder="输入后按回车添加"
						/>
						<Button size="sm" onClick={onAddAlias} aria-label="添加别名">
							<Icons.plus size={14} />
						</Button>
					</div>
					{aliases.length > 0 && (
						<div className="char-tags">
							{aliases.map((alias, index) => (
								<span key={`${alias}-${index}`} className="char-tag">
									{alias}
									<button
										type="button"
										className="char-tag-remove"
										onClick={() => onRemoveAlias(index)}
										aria-label={`移除别名 ${alias}`}
									>
										<Icons.x size={12} />
									</button>
								</span>
							))}
							<button type="button" className="char-tag-clear" onClick={onClearAllAliases}>
								清空全部
							</button>
						</div>
					)}
				</Field>

				<Field label="关系称谓" hint="他人对该角色的称呼，如：老婆、师父">
					<div className="char-tag-input-row">
						<Input
							value={newRelationTerm}
							onChange={(e) => onNewRelationTermChange(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter") {
									e.preventDefault();
									onAddRelationTerm();
								}
							}}
							placeholder="输入后按回车添加"
						/>
						<Button size="sm" onClick={onAddRelationTerm} aria-label="添加关系称谓">
							<Icons.plus size={14} />
						</Button>
					</div>
					{relationTerms.length > 0 && (
						<div className="char-tags">
							{relationTerms.map((term, index) => (
								<span key={`${term}-${index}`} className="char-tag char-tag--relation">
									{term}
									<button
										type="button"
										className="char-tag-remove"
										onClick={() => onRemoveRelationTerm(index)}
										aria-label={`移除关系称谓 ${term}`}
									>
										<Icons.x size={12} />
									</button>
								</span>
							))}
							<button type="button" className="char-tag-clear" onClick={onClearAllRelationTerms}>
								清空全部
							</button>
						</div>
					)}
				</Field>
			</section>

			{/* ── 角色备注 ───────────────────────────────── */}
			<section className="char-form-section">
				<h4 className="char-form-section-title">角色备注</h4>
				<Field label="外貌特征">
					<Textarea
						value={editForm.appearance || ""}
						onChange={(e) => onFormChange({ ...editForm, appearance: e.target.value })}
						placeholder="身高、体型、面容、穿着风格等"
						rows={2}
					/>
				</Field>
				<Field label="出身背景">
					<Textarea
						value={editForm.background || ""}
						onChange={(e) => onFormChange({ ...editForm, background: e.target.value })}
						placeholder="家庭背景、成长环境等"
						rows={2}
					/>
				</Field>
				<Field label="角色弧光">
					<Textarea
						value={editForm.characterArc || ""}
						onChange={(e) => onFormChange({ ...editForm, characterArc: e.target.value })}
						placeholder="角色成长变化、内心转变、价值观演变等"
						rows={2}
					/>
				</Field>
				<Field label="备注小传">
					<Textarea
						value={editForm.notes || ""}
						onChange={(e) => onFormChange({ ...editForm, notes: e.target.value })}
						placeholder="角色小传、关键经历等"
						rows={3}
					/>
				</Field>
			</section>

			{/* ── 音色与参考音频 ─────────────────────────── */}
			<section className="char-form-section">
				<div className="char-form-section-head">
					<h4 className="char-form-section-title">音色与参考音频</h4>
					<Button
						variant="ghost"
						size="sm"
						onClick={onGenerateVoiceDesign}
						disabled={isGeneratingVoiceDesign || !editForm.name}
					>
						{isGeneratingVoiceDesign
							? <Icons.loader2 size={12} className="animate-spin" />
							: <Icons.sparkle size={12} />}
						<span>{isGeneratingVoiceDesign ? "生成中…" : "AI 生成"}</span>
					</Button>
				</div>

				<Field label="预设音色">
					<Select
						value={editForm.voice || ""}
						onChange={(v) => onFormChange({ ...editForm, voice: v })}
						options={[{ value: "", label: "选择预设音色" }, ...voiceOptions]}
					/>
				</Field>

				<Field label="音色设计描述" hint="优先使用该描述生成语音，如：温柔甜美，年轻女性，温婉知性">
					<Textarea
						value={editForm.voiceDesignPrompt || ""}
						onChange={(e) => onFormChange({ ...editForm, voiceDesignPrompt: e.target.value })}
						placeholder="输入音色设计描述"
						rows={3}
					/>
				</Field>

				<Field label="方言">
					<Select
						value={editForm.dialect || ""}
						onChange={(v) => onFormChange({ ...editForm, dialect: v })}
						options={dialectOptions}
					/>
				</Field>

				<div className="char-ref-audio">
					<div className="char-ref-head">
						<span className="char-ref-title">Base TTS 参考音频</span>
						{editForm.localVoiceRefPath && (
							<span className="char-ref-status">
								<Icons.check size={12} />
								已保存
							</span>
						)}
					</div>
					<div className="char-ref-actions">
						<Button variant="secondary" size="sm" onClick={onGenerateVoiceReference} disabled={!canGenerateReference}>
							{isGeneratingVoiceReference
								? <Icons.loader2 size={14} className="animate-spin" />
								: <Icons.volume size={14} />}
							<span>
								{isGeneratingVoiceReference
									? "CrispASR 生成中…"
									: voiceReferencePreviewUrl ? "重新生成参考音频" : "使用 CrispASR 生成参考音频"}
							</span>
						</Button>
						<Button variant="secondary" size="sm" onClick={onGenerateVoiceReferenceMimo} disabled={!canGenerateReference}>
							{isGeneratingVoiceReferenceMimo
								? <Icons.loader2 size={14} className="animate-spin" />
								: <Icons.volume size={14} />}
							<span>{isGeneratingVoiceReferenceMimo ? "MiMo 生成中…" : "使用 MiMo 生成参考音频"}</span>
						</Button>
					</div>
					{!editForm.voiceDesignPrompt?.trim() && (
						<p className="char-hint">请先填写音色设计描述，再生成参考音频。</p>
					)}
					{voiceReferencePreviewUrl && (
						<div className="char-ref-preview">
							<AudioPlayer src={voiceReferencePreviewUrl} ariaLabel="试听生成的角色参考音频" />
							<div className="char-ref-preview-actions">
								<Button variant="primary" size="sm" onClick={onKeepVoiceReference} disabled={isSavingVoiceReference}>
									{isSavingVoiceReference
										? <Icons.loader2 size={14} className="animate-spin" />
										: <Icons.check size={14} />}
									<span>{isSavingVoiceReference ? "保存中…" : "保留并使用"}</span>
								</Button>
								<Button variant="secondary" size="sm" onClick={onDiscardVoiceReference} disabled={isSavingVoiceReference}>
									<Icons.x size={14} />
									<span>放弃</span>
								</Button>
							</div>
							<p className="char-hint">试听满意后点击保留；保存后的音频会优先供此角色的本地 Base TTS 使用。</p>
						</div>
					)}
				</div>
			</section>

			{/* ── 事件入口 ───────────────────────────────── */}
			<section className="char-form-section">
				<h4 className="char-form-section-title">大事件</h4>
				<div className="char-event-entry">
					<Button variant="secondary" size="sm" onClick={onShowEventModal}>
						<Icons.list size={14} />
						<span>管理小说大事记</span>
					</Button>
					<span className="char-hint">在全局大事记中关联此角色，即可在角色卡片中查看</span>
				</div>
			</section>

			<div className="char-form-footer">
				<Button variant="secondary" onClick={onEnhanceCharacter} disabled={isEnhancingCharacter || !editForm.name}>
					<Icons.sparkle size={14} />
					<span>{isEnhancingCharacter ? "完善中…" : "AI 完善"}</span>
				</Button>
				<Button variant="primary" onClick={onSave} disabled={isSavingVoiceReference}>
					<Icons.saveIcon size={14} />
					<span>保存</span>
				</Button>
				<Button variant="ghost" onClick={onCancel}>
					<Icons.x size={14} />
					<span>取消</span>
				</Button>
			</div>
		</div>
	);
}
