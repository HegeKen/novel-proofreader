import { useState, useCallback, useMemo, useRef, useEffect } from "react";
import { useNovelStore } from "../stores/novelStore";
import { useAIConfigStore } from "../stores/aiConfigStore";
import { useCharacterStore } from "../stores/characterStore";
import { useProofreadMetaStore } from "../stores/proofreadMetaStore";
import { useAppMetaStore } from "../stores/appMetaStore";
import { useUIStore } from "../stores/uiStore";
import { useConfigStore } from "../stores/configStore";
import type { CharacterInfo, CharacterRelationship, CharacterRole, NovelCategory, NovelWorldbuilding, RelationType, NovelEvent } from "../types";
import { Icons } from "./Icons";
import {
	Button,
	Checkbox,
	Dialog,
	Field,
	Input,
	Segmented,
	Select,
	Switch,
	Textarea,
} from "./ui";
import { cn } from "../utils/cn";
import { logger, clipForLog } from "../utils/logger";
import { ConfirmModal } from "./config/ConfirmModal";
import { loadCharacterConfigFromStorage, getCharacterConfigFileName } from "../utils/characterConfigStorage";
import { detectCharactersFromText } from "../utils/characterDetection";
import type { DetectedCharacter } from "../utils/characterDetection";
import { analyzeCharactersInBatches, analyzeCharactersFromKnowledge, reanalyzeCharacterBiography, generateVoiceDesign, analyzeWorldbuilding, sendChatCompletion, extractJSON, buildRequestConfig } from "../utils/aiClient";
import type { CharacterAnalysisResult, ChatMessage } from "../utils/aiClient";
import { generateId } from "../utils/id";
import { normalizeEventChapter } from "../utils/chapterMatch";
import { splitChapters } from "../utils/chapterSplit";
import { findChaptersByTitles } from "../utils/novelUpdate";
import { loadNovelContent } from "../utils/fileExport";
import { loadNovelText, getNovelStorageKey } from "../utils/novelStorage";
import { isDiskPersistenceEnabled } from "../utils/diskPersistence";
import { NovelEventModal } from "./NovelEventModal";
import { formatDateTime } from "../utils/formatters";
import { sendTaskNotification } from "../utils/notifications";
import { RELATION_TYPE_OPTIONS, GENDER_OPTIONS, ROLE_OPTIONS, makeRelationPairKey } from "../utils/characterRoles";
import { DIALECT_LABELS } from "../utils/emotionLexicon";
import { RelationshipGraph } from "./RelationshipGraph";
import type { RelationshipGraphHandle, RelationshipGraphAIState } from "./RelationshipGraph";
import { useRelationshipAITask } from "../hooks/useRelationshipAITask";
import type { RelationshipAITaskKind } from "../hooks/useRelationshipAITask";
import { TaskFloatingWindow } from "./TaskFloatingWindow";
import { CharacterCard } from "./character-settings/CharacterCard";
import { CharacterEditForm } from "./character-settings/CharacterEditForm";
import { audioCache, synthesizeSpeechWithVoice } from "../utils/ttsService";
import { isTauriRuntime, saveCharacterVoiceReference, synthesizeLocalSpeech } from "../utils/localTts";
import { buildVoiceDesignInstruction, externalVoiceForGender, MIMO_VOICE_OPTIONS } from "../utils/ttsVoice";
import { encodeWav } from "../utils/audiobook";
import { useTaskElapsed, useElapsedBetween } from "../hooks/useElapsedTime";
import type { ReactNode } from "react";
import { formatElapsedTime } from "../utils/formatters";
import { AutoResizeTextarea } from "./AutoResizeTextarea";
import { CharacterSortingSection } from "./CharacterSortingSection";
import { NovelInfoSection } from "./character-settings/NovelInfoSection";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { writeTextFile as writeTextFileFs } from "@tauri-apps/plugin-fs";

interface CharacterSettingsProps {
	novelId: string;
	novelName: string;
	onClose: () => void;
	/** 是否可见：关闭设置弹窗后若有最小化长任务仍保持组件挂载 */
	visible?: boolean;
	/** 请求重新拉起设置弹窗（点击悬浮窗恢复时） */
	onReopen?: () => void;
	/** 最小化长任务存在状态变化（供父级决定关闭后是否保活） */
	onBackgroundTaskChange?: (hasMinimizedTask: boolean, novelId: string) => void;
}

interface VoiceReferenceDraft {
	characterId: string;
	audio: ArrayBuffer;
	url: string;
}

// 主设置弹窗中可最小化的长时间任务类型
type SettingsLongTask = "worldbuilding" | RelationshipAITaskKind;

// 关系图谱 AI 任务在最小化悬浮窗中的文案
const GRAPH_TASK_COPY: Record<RelationshipAITaskKind, { title: string; running: string; success: string }> = {
	generate: {
		title: "AI 生成角色关系",
		running: "正在分析角色信息并生成关系…",
		success: "角色关系生成完成",
	},
	merge: {
		title: "AI 梳理角色关系",
		running: "正在梳理并合并现有角色关系…",
		success: "角色关系梳理完成",
	},
	layout: {
		title: "AI 绘制关系布局",
		running: "正在为角色节点规划布局…",
		success: "角色关系布局绘制完成",
	},
};

/** 构建参考音频的试听文本与音色指令，强化性别与年龄约束 */
function buildVoiceReferenceScript(input: {
	name?: string;
	gender?: CharacterInfo["gender"];
	age?: string;
	designPrompt: string;
	dialect?: string;
}): { sampleText: string; instructions: string } {
	const identityParts: string[] = [];
	if (input.gender === "male") identityParts.push("男性");
	else if (input.gender === "female") identityParts.push("女性");
	const age = input.age?.trim();
	if (age) identityParts.push(`年龄${age}`);
	const identityText = identityParts.join("，");
	const instructions = identityText
		? [
			identityText,
			"声音必须严格符合该角色的性别与年龄特征",
			input.designPrompt,
			...(input.dialect ? [`说${input.dialect}`] : []),
		].join("，")
		: (buildVoiceDesignInstruction({
			gender: input.gender ?? "other",
			age: input.age,
			voiceDesignPrompt: input.designPrompt,
			dialect: input.dialect,
		}) ?? input.designPrompt);
	const sampleText = identityText
		? `你好，我是 ${input.name || "这个角色"}，${identityText}。这段声音用于试听我的音色。 我的声音是这样的：${input.designPrompt}`
		: `你好，我是 ${input.name || "这个角色"}, 这段声音用于试听我的音色。 我的声音是这样的：${input.designPrompt}`;
	return { sampleText, instructions };
}

/** 将任意格式音频（MiMo 返回 mp3）解码并转成 16-bit WAV，供 Base TTS 参考音频保存 */
async function decodeAudioToWav(audio: ArrayBuffer): Promise<ArrayBuffer> {
	const ctx = new AudioContext();
	try {
		const decoded = await ctx.decodeAudioData(audio.slice(0));
		const left = decoded.getChannelData(0);
		const right = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : left;
		return encodeWav(left, right, decoded.sampleRate);
	} finally {
		void ctx.close();
	}
}

// 手动整理关系项组件
interface OrganizeRelationItemProps {
	rel: {
		sourceName?: string;
		targetName?: string;
		relationType: string;
		customRelationType?: string;
		sourceNickname?: string[];
		targetNickname?: string[];
		description: string;
	};
	characters: CharacterInfo[];
	novelId: string;
	onAdded: () => void;
}

/** 合并角色时迁移/去重关系：将被删除角色 ID 替换为保留 ID，双向关系合并去重 */
function mergeRelationsForCharacter(
	rels: CharacterRelationship[],
	idMap: Map<string, string>,
): CharacterRelationship[] {
	const mergedRels: CharacterRelationship[] = [];
	const pairMap: Record<string, CharacterRelationship> = {};

	for (const rel of rels) {
		const newSourceId = idMap.get(rel.sourceId) ?? rel.sourceId;
		const newTargetId = idMap.get(rel.targetId) ?? rel.targetId;

		// 跳过自引用关系（合并后 source === target）
		if (newSourceId === newTargetId) continue;

		const key = makeRelationPairKey(newSourceId, newTargetId);
		if (pairMap[key]) {
			// 合并到已有关系：去重类型与称呼
			const existing = pairMap[key];
			const existingTypes = new Set(existing.relationType || []);
			existing.relationType = [...(existing.relationType || []), ...(rel.relationType || []).filter(t => !existingTypes.has(t))] as RelationType[];

			const existingSourceNicks = new Set(existing.sourceNickname);
			existing.sourceNickname = [...existing.sourceNickname, ...(rel.sourceNickname || []).filter(n => !existingSourceNicks.has(n))];

			const existingTargetNicks = new Set(existing.targetNickname);
			existing.targetNickname = [...existing.targetNickname, ...(rel.targetNickname || []).filter(n => !existingTargetNicks.has(n))];

			if (rel.customRelationType && !existing.customRelationType) {
				existing.customRelationType = rel.customRelationType;
			}
		} else {
			pairMap[key] = {
				...rel,
				sourceId: newSourceId,
				targetId: newTargetId,
				relationType: [...(rel.relationType || [])] as RelationType[],
				sourceNickname: [...(rel.sourceNickname || [])],
				targetNickname: [...(rel.targetNickname || [])],
			};
			mergedRels.push(pairMap[key]);
		}
	}
	return mergedRels;
}

function OrganizeRelationItem({ rel, characters, novelId, onAdded }: OrganizeRelationItemProps) {
	const addRelationship = useCharacterStore((s) => s.addRelationship);
	const [sourceId, setSourceId] = useState("");
	const [targetId, setTargetId] = useState("");
	const [relationType, setRelationType] = useState<RelationType>("friend");
	const [sourceNickname, setSourceNickname] = useState("");
	const [targetNickname, setTargetNickname] = useState("");
	const [isAdded, setIsAdded] = useState(false);

	const handleAdd = () => {
		if (!sourceId || !targetId) {
			useUIStore.getState().showToast("请选择源角色和目标角色", "warning");
			return;
		}
		if (sourceId === targetId) {
			useUIStore.getState().showToast("源角色和目标角色不能相同", "warning");
			return;
		}

		addRelationship(novelId, {
			sourceId,
			targetId,
			relationType: [relationType],
			sourceNickname: sourceNickname ? [sourceNickname] : [],
			targetNickname: targetNickname ? [targetNickname] : [],
		});

		setIsAdded(true);
		onAdded();
	};

	return (
		<div className="char-rel-item">
			<div className="char-rel-desc">
				<Icons.userRound size={14} />
				<span>{rel.description || `${rel.sourceName || '未知'} -- ${rel.targetName || '未知'}`}</span>
			</div>
			<div className="char-rel-form">
				<div className="char-form-grid">
					<Field label="源角色">
						<Select
							value={sourceId}
							onChange={setSourceId}
							placeholder="选择角色…"
							options={characters.map((char) => ({ value: char.id, label: char.name }))}
						/>
					</Field>
					<Field label="目标角色">
						<Select
							value={targetId}
							onChange={setTargetId}
							placeholder="选择角色…"
							options={characters.map((char) => ({ value: char.id, label: char.name }))}
						/>
					</Field>
					<Field label="关系类型">
						<Select
							value={relationType}
							onChange={(v) => setRelationType(v as RelationType)}
							options={RELATION_TYPE_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
						/>
					</Field>
					<Field label="源对目标的称呼">
						<Input
							value={sourceNickname}
							onChange={(e) => setSourceNickname(e.target.value)}
							placeholder="如：老公、妻子"
						/>
					</Field>
					<Field label="目标对源的称呼">
						<Input
							value={targetNickname}
							onChange={(e) => setTargetNickname(e.target.value)}
							placeholder="如：老婆、丈夫"
						/>
					</Field>
				</div>
				<Button size="sm" onClick={handleAdd} disabled={isAdded}>
					{isAdded ? <Icons.check size={14} /> : <Icons.plus size={14} />}
					<span>{isAdded ? "已添加" : "添加关系"}</span>
				</Button>
			</div>
		</div>
	);
}

// 角色合并配置面板组件
interface MergeConfigPanelProps {
	sourceChars: CharacterInfo[];
	onExecute: (mergedChar: CharacterInfo, deleteIds: string[]) => void;
	onBack: () => void;
}

function MergeConfigPanel({ sourceChars, onExecute, onBack }: MergeConfigPanelProps) {
	const [mergedName, setMergedName] = useState(sourceChars[0]?.name || "");
	const [mergedGender, setMergedGender] = useState<"male" | "female" | "other">(sourceChars[0]?.gender || "other");
	const [mergedRole, setMergedRole] = useState<CharacterRole | undefined>(sourceChars[0]?.role);
	const [mergedVoice, setMergedVoice] = useState(sourceChars[0]?.voice || "");

	// 收集所有别名和关系代称
	const allAliases = useMemo(() => {
		const aliases = new Set<string>();
		sourceChars.forEach(char => {
			char.aliases?.forEach(alias => aliases.add(alias));
		});
		return Array.from(aliases);
	}, [sourceChars]);

	const allRelationTerms = useMemo(() => {
		const terms = new Set<string>();
		sourceChars.forEach(char => {
			char.relationTerms?.forEach(term => terms.add(term));
		});
		return Array.from(terms);
	}, [sourceChars]);

	// 收集所有来源角色的备注
	const allNotes = useMemo(() => {
		return sourceChars
			.map(char => ({ id: char.id, name: char.name, notes: char.notes || "" }))
			.filter(item => item.notes.trim());
	}, [sourceChars]);

	const [selectedAliases, setSelectedAliases] = useState<Set<string>>(new Set(allAliases));
	const [selectedRelationTerms, setSelectedRelationTerms] = useState<Set<string>>(new Set(allRelationTerms));
	const [selectedNotes, setSelectedNotes] = useState<Set<string>>(new Set(allNotes.map(n => n.id)));

	const [customNotes, setCustomNotes] = useState("");

	const toggleAlias = (alias: string) => {
		setSelectedAliases(prev => {
			const newSet = new Set(prev);
			if (newSet.has(alias)) {
				newSet.delete(alias);
			} else {
				newSet.add(alias);
			}
			return newSet;
		});
	};

	const toggleRelationTerm = (term: string) => {
		setSelectedRelationTerms(prev => {
			const newSet = new Set(prev);
			if (newSet.has(term)) {
				newSet.delete(term);
			} else {
				newSet.add(term);
			}
			return newSet;
		});
	};

	const toggleNote = (charId: string) => {
		setSelectedNotes(prev => {
			const newSet = new Set(prev);
			if (newSet.has(charId)) {
				newSet.delete(charId);
			} else {
				newSet.add(charId);
			}
			return newSet;
		});
	};

	const handleExecute = () => {
		if (!mergedName.trim()) {
			useUIStore.getState().showToast("请输入合并后的角色名称", "warning");
			return;
		}

		const selectedNotesContent = allNotes
			.filter(n => selectedNotes.has(n.id))
			.map(n => n.notes.trim())
			.filter(n => n)
			.join("\n\n");

		const finalNotes = [selectedNotesContent, customNotes]
			.filter(n => n.trim())
			.join("\n\n");

		const mergedChar: CharacterInfo = {
			id: generateId("char", 6),
			name: mergedName.trim(),
			gender: mergedGender,
			role: mergedRole,
			voice: mergedVoice,
			notes: finalNotes,
			aliases: Array.from(selectedAliases),
			relationTerms: Array.from(selectedRelationTerms),
		};

		const deleteIds = sourceChars.map(c => c.id);
		onExecute(mergedChar, deleteIds);
	};

	return (
		<div className="char-form">
			<div className="char-merge-source">
				<span className="char-merge-source-label">合并来源</span>
				<span>{sourceChars.map(c => c.name).join("、")}</span>
			</div>

			<div className="char-form-grid">
				<Field label="角色名称" className="char-form-span">
					<Input
						value={mergedName}
						onChange={(e) => setMergedName(e.target.value)}
						placeholder="输入合并后的角色名称"
					/>
				</Field>
				<Field label="性别">
					<Select
						value={mergedGender}
						onChange={(v) => setMergedGender(v as "male" | "female" | "other")}
						options={GENDER_OPTIONS}
					/>
				</Field>
				<Field label="角色类型">
					<Select
						value={mergedRole || ""}
						onChange={(v) => setMergedRole(v ? (v as CharacterRole) : undefined)}
						options={ROLE_OPTIONS}
					/>
				</Field>
				<Field label="音色">
					<Select
						value={mergedVoice || ""}
						onChange={(v) => setMergedVoice(v as string)}
						options={[
							{ value: "", label: "默认" },
							...MIMO_VOICE_OPTIONS,
						]}
					/>
				</Field>
			</div>

			{allNotes.length > 0 && (
				<Field label={`保留的备注 (${selectedNotes.size}/${allNotes.length})`}>
					<div className="char-pick-list">
						{allNotes.map(note => (
							<label key={note.id} className={cn("char-pick-item", selectedNotes.has(note.id) && "char-pick-item--on")}>
								<Checkbox
									checked={selectedNotes.has(note.id)}
									onCheckedChange={() => toggleNote(note.id)}
								/>
								<span className="char-pick-body">
									<span className="char-pick-title">{note.name}</span>
									<span className="char-pick-text">{note.notes}</span>
								</span>
							</label>
						))}
					</div>
				</Field>
			)}

			<Field label="自定义备注" hint="追加到选中的备注之后">
				<Textarea
					value={customNotes}
					onChange={(e) => setCustomNotes(e.target.value)}
					placeholder="输入额外的备注信息"
					rows={3}
				/>
			</Field>

			{allAliases.length > 0 && (
				<Field label={`保留的别名 (${selectedAliases.size}/${allAliases.length})`}>
					<div className="char-pick-tags">
						{allAliases.map(alias => (
							<label key={alias} className={cn("char-pick-tag", selectedAliases.has(alias) && "char-pick-tag--on")}>
								<Checkbox
									checked={selectedAliases.has(alias)}
									onCheckedChange={() => toggleAlias(alias)}
								/>
								<span>{alias}</span>
							</label>
						))}
					</div>
				</Field>
			)}

			{allRelationTerms.length > 0 && (
				<Field label={`保留的关系代称 (${selectedRelationTerms.size}/${allRelationTerms.length})`}>
					<div className="char-pick-tags">
						{allRelationTerms.map(term => (
							<label key={term} className={cn("char-pick-tag", selectedRelationTerms.has(term) && "char-pick-tag--on")}>
								<Checkbox
									checked={selectedRelationTerms.has(term)}
									onCheckedChange={() => toggleRelationTerm(term)}
								/>
								<span>{term}</span>
							</label>
						))}
					</div>
				</Field>
			)}

			<div className="char-form-footer">
				<Button variant="secondary" onClick={onBack}>上一步</Button>
				<Button variant="primary" onClick={handleExecute}>确认合并 ({sourceChars.length} 个角色)</Button>
			</div>
		</div>
	);
}

// ============================================================
// 世界观编辑组件
// ============================================================
interface WorldbuildingSectionProps {
	novelId: string;
	// 外部状态
	editMode: boolean;
	analyzeError: string | null;
	form: NovelWorldbuilding;
	// 外部处理函数
	onFormChange: (form: NovelWorldbuilding) => void;
}

function WorldbuildingSection({
	novelId,
	editMode,
	analyzeError,
	form,
	onFormChange,
}: WorldbuildingSectionProps) {
	const getWorldbuilding = useCharacterStore((s) => s.getWorldbuilding);
	const wb = useMemo(() => getWorldbuilding(novelId), [getWorldbuilding, novelId]);

	const hasContent = wb && wb.worldType;

	const fields = [
		{ key: "worldType" as const, label: "世界背景类型", hint: "如：玄幻世界、科幻未来、古代王朝" },
		{ key: "eraDescription" as const, label: "时代背景", hint: "如：架空古代、近未来、星际时代" },
		{ key: "geography" as const, label: "地理环境", hint: "大陆格局、气候特征、重要地点" },
		{ key: "socialStructure" as const, label: "社会结构", hint: "政治体制、阶级划分、权力体系" },
		{ key: "powerSystem" as const, label: "力量体系", hint: "修炼体系、魔法体系、科技水平" },
		{ key: "civilization" as const, label: "文明文化", hint: "种族、文化习俗、宗教信仰" },
		{ key: "history" as const, label: "历史背景", hint: "重大历史事件、传说、纪元更替" },
		{ key: "coreSettings" as const, label: "核心设定", hint: "世界运行规则、特殊法则" },
	];

	if (!hasContent && !editMode) {
		return (
			<div className="char-empty">
				<Icons.globe size={24} />
				<p className="char-empty-title">暂无世界观设定</p>
				<p className="char-empty-hint">使用下方「AI 分析」自动生成世界观，或点击「编辑」手动填写</p>
				{analyzeError && <p className="char-error">{analyzeError}</p>}
			</div>
		);
	}

	return (
		<div className="char-wb">
			{analyzeError && <p className="char-error">{analyzeError}</p>}

			{editMode ? (
				<div className="char-form">
					<div className="char-form-grid">
						{fields.map(({ key, label, hint }) => (
							<Field key={key} label={label} className="char-form-span">
								<Textarea
									value={form[key]}
									onChange={(e) => onFormChange({ ...form, [key]: e.target.value })}
									placeholder={hint}
									rows={2}
								/>
							</Field>
						))}
					</div>
					<Field label="完整世界观概述">
						<Textarea
							value={form.description}
							onChange={(e) => onFormChange({ ...form, description: e.target.value })}
							placeholder="综合以上所有维度的完整世界观描述"
							rows={5}
						/>
					</Field>
				</div>
			) : (
				<div className="char-wb-view">
					{fields.map(({ key, label }) => {
						const value = form[key];
						if (!value) return null;
						return (
							<div key={key} className="char-wb-field">
								<span className="char-detail-label">{label}</span>
								<span className="char-wb-value">{value}</span>
							</div>
						);
					})}
					{form.description && (
						<div className="char-wb-field char-wb-field--wide">
							<span className="char-detail-label">世界观概述</span>
							<span className="char-wb-value">{form.description}</span>
						</div>
					)}
				</div>
			)}
		</div>
	);
}

export function CharacterSettings({
	novelId,
	novelName,
	onClose,
	visible = true,
	onReopen,
	onBackgroundTaskChange,
}: CharacterSettingsProps) {
	const novelCharacters = useCharacterStore((s) => s.novelCharacters);
	const characters = useMemo(() => novelCharacters[novelId] ?? [], [novelCharacters, novelId]);
	const novelEventsMap = useCharacterStore((s) => s.novelEvents);
	const allEvents = useMemo(() => (novelId ? novelEventsMap[novelId] ?? [] : []), [novelEventsMap, novelId]);

	// 角色排序状态 - 按 order 字段排序，未设置的放在最后
	const sortedCharacters = useMemo(() => {
		const sorted = [...characters];
		sorted.sort((a, b) => {
			const aOrder = a.order ?? 9999;
			const bOrder = b.order ?? 9999;
			if (aOrder !== bOrder) {
				return aOrder - bOrder;
			}
			return a.name.localeCompare(b.name, 'zh-CN');
		});
		return sorted;
	}, [characters]);

	// 拖拽排序模式
	const [isDragMode, setIsDragMode] = useState(false);

	// 工具条：搜索与筛选
	const [searchQuery, setSearchQuery] = useState("");
	const [genderFilter, setGenderFilter] = useState("");
	const [roleFilter, setRoleFilter] = useState("");

	// 关系图谱状态 - 在父组件中管理
	const [graphFocusedId, setGraphFocusedId] = useState<string | null>(null);
	const [graphScale, setGraphScale] = useState(1);
	// 关系图谱 AI 操作句柄（按钮在底部渲染，通过 ref 调用图谱内部逻辑）
	const graphRef = useRef<RelationshipGraphHandle>(null);
	// AI 操作实时状态（由 RelationshipGraph 上报）
	const [graphAIState, setGraphAIState] = useState<RelationshipGraphAIState>({
		isGeneratingRelationships: false,
		isMergingRelationships: false,
		isDrawingNodePositions: false,
		generateElapsed: 0,
		mergeElapsed: 0,
		drawElapsed: 0,
		generateError: null,
		mergeError: null,
		drawError: null,
	});
	const allRelationships = useCharacterStore((s) => s.characterRelationships);
	const relationships = useMemo(() => allRelationships[novelId] ?? [], [allRelationships, novelId]);
	const storeNodePositions = useCharacterStore((s) => s.nodePositions);
	const nodePositions = useMemo(() => storeNodePositions[novelId] ?? {}, [storeNodePositions, novelId]);
	const addCharacter = useCharacterStore((s) => s.addCharacter);
	const updateCharacter = useCharacterStore((s) => s.updateCharacter);
	const removeCharacter = useCharacterStore((s) => s.removeCharacter);
	const setCharactersForNovel = useCharacterStore((s) => s.setCharactersForNovel);
	const setRelationshipsForNovel = useCharacterStore((s) => s.setRelationshipsForNovel);
	const getRelationshipsForNovel = useCharacterStore((s) => s.getRelationshipsForNovel);
	const removeRelationship = useCharacterStore((s) => s.removeRelationship);
	const updateRelationship = useCharacterStore((s) => s.updateRelationship);
	const setNodePositions = useCharacterStore((s) => s.setNodePositions);
	const getWorldbuilding = useCharacterStore((s) => s.getWorldbuilding);
	const setWorldbuilding = useCharacterStore((s) => s.setWorldbuilding);
	const setEvents = useCharacterStore((s) => s.setEvents);

	// 世界观状态
	const wb = useMemo(() => getWorldbuilding(novelId), [getWorldbuilding, novelId]);
	const [wbEditMode, setWbEditMode] = useState(false);
	const [wbIsAnalyzing, setWbIsAnalyzing] = useState(false);
	const [wbAnalyzeError, setWbAnalyzeError] = useState<string | null>(null);
	// 世界观分析已耗时（进行中动态更新，结束后保留最终值）
	const { elapsed: wbAnalyzeElapsed, lastElapsed: wbAnalyzeLastElapsed } = useTaskElapsed(wbIsAnalyzing);
	const [wbForm, setWbForm] = useState<NovelWorldbuilding>(() => ({
		worldType: wb?.worldType || "",
		eraDescription: wb?.eraDescription || "",
		geography: wb?.geography || "",
		socialStructure: wb?.socialStructure || "",
		powerSystem: wb?.powerSystem || "",
		civilization: wb?.civilization || "",
		history: wb?.history || "",
		coreSettings: wb?.coreSettings || "",
		description: wb?.description || "",
	}));

	const initWbForm = useCallback(() => {
		setWbForm({
			worldType: wb?.worldType || "",
			eraDescription: wb?.eraDescription || "",
			geography: wb?.geography || "",
			socialStructure: wb?.socialStructure || "",
			powerSystem: wb?.powerSystem || "",
			civilization: wb?.civilization || "",
			history: wb?.history || "",
			coreSettings: wb?.coreSettings || "",
			description: wb?.description || "",
		});
	}, [wb]);

	const handleWbSave = useCallback(() => {
		setWorldbuilding(novelId, wbForm);
		setWbEditMode(false);
	}, [novelId, wbForm, setWorldbuilding]);

	const handleWbAnalyze = useCallback(async () => {
		const novels = useNovelStore.getState().novels;
		const currentNovel = novels.find(n => n.id === novelId);
		const aiConfig = useAIConfigStore.getState().aiConfig;

		if (!currentNovel?.fullText) {
			useUIStore.getState().showToast("无法获取小说内容", "error");
			return;
		}
		if (!aiConfig?.apiKey || !aiConfig?.baseURL) {
			useUIStore.getState().showToast("请先在设置中配置AI模型", "warning");
			return;
		}

		setWbIsAnalyzing(true);
		setWbAnalyzeError(null);

		try {
			const config = buildRequestConfig(aiConfig);

			const result = await analyzeWorldbuilding(
				currentNovel.fullText,
				config,
			);

			if (result) {
				setWorldbuilding(novelId, result);
				setWbForm({
					worldType: result.worldType || "",
					eraDescription: result.eraDescription || "",
					geography: result.geography || "",
					socialStructure: result.socialStructure || "",
					powerSystem: result.powerSystem || "",
					civilization: result.civilization || "",
					history: result.history || "",
					coreSettings: result.coreSettings || "",
					description: result.description || "",
				});
				useUIStore.getState().showToast("世界观分析完成", "success");
				sendTaskNotification("世界观分析完成", "已提取世界观信息");
			} else {
				setWbAnalyzeError("未能从小说内容中提取世界观信息");
			}
		} catch (err) {
			logger.errorGeneric("[CharacterSettings]", "世界观分析失败:", err);
			setWbAnalyzeError(err instanceof Error ? err.message : String(err));
		} finally {
			setWbIsAnalyzing(false);
		}
	}, [novelId, setWorldbuilding]);

	const setIgnoredWords = useProofreadMetaStore((s) => s.setIgnoredWords);
	const setNovelCategory = useAppMetaStore((s) => s.setNovelCategory);
	const getIgnoredWords = useProofreadMetaStore((s) => s.getIgnoredWords);
	const addIgnoredCharacterName = useCharacterStore((s) => s.addIgnoredCharacterName);
	const getIgnoredCharacterNames = useCharacterStore((s) => s.getIgnoredCharacterNames);
	const setIgnoredCharacterNames = useCharacterStore((s) => s.setIgnoredCharacterNames);
	const ignoredCharacterNames = useMemo(() => getIgnoredCharacterNames(novelId), [getIgnoredCharacterNames, novelId]);
	const ignoredWords = useMemo(() => getIgnoredWords(novelId), [getIgnoredWords, novelId]);
	const novelCategories = useAppMetaStore((s) => s.novelCategories);
	const novelCategory = useMemo(() => novelCategories[novelId], [novelCategories, novelId]);
	const novels = useNovelStore((s) => s.novels);
	const currentNovel = useMemo(() => novels.find(n => n.id === novelId), [novels, novelId]);
	const chapters = useNovelStore((s) => s.chapters);
	// 小说更新标记：记录本次更新后尚未分析角色的章节
	const updateMark = useNovelStore((s) => s.novelUpdateMarks[novelId]);
	const clearPendingCharacterChapters = useNovelStore((s) => s.clearPendingCharacterChapters);
	const dismissCharacterUpdateBanner = useNovelStore((s) => s.dismissCharacterUpdateBanner);
	const pendingCharacterTitles = useMemo(
		() => updateMark?.pendingCharacterChapters ?? [],
		[updateMark],
	);

	// 检测新角色弹窗状态
	const [showDetectModal, setShowDetectModal] = useState(false);
	const [detectedCharacters, setDetectedCharacters] = useState<DetectedCharacter[]>([]);
	const [detectSearchQuery, setDetectSearchQuery] = useState("");
	const [isDetecting, setIsDetecting] = useState(false);

	// 角色分析弹窗状态
	const [showAnalyzeModal, setShowAnalyzeModal] = useState(false);
	const [isAnalyzing, setIsAnalyzing] = useState(false);
	const [analyzeProgress, setAnalyzeProgress] = useState({ current: 0, total: 0, phase: "knowledge" as "knowledge" | "analyze" | "summarize" });
	const [analyzeError, setAnalyzeError] = useState<string | null>(null);
	// 是否仅分析小说更新后新增/变更的章节
	const [analyzeUpdateOnly, setAnalyzeUpdateOnly] = useState(false);
	// 全角色分析已耗时（进行中动态更新，结束后保留最终值）
	const { elapsed: analyzeElapsed, lastElapsed: analyzeLastElapsed } = useTaskElapsed(isAnalyzing);
	// 记录上一分析阶段，用于阶段完成时推送系统通知
	const prevAnalyzePhaseRef = useRef<"knowledge" | "analyze" | "summarize" | null>(null);

	// 导入操作状态
	const [isImporting, setIsImporting] = useState(false);
	
	// 检测结果操作状态：'new' | 'alias' | 'relation'
	type DetectedAction = 'new' | 'alias' | 'relation';
	interface DetectedSelection {
		selected: boolean;
		action: DetectedAction;
		mergeTargetId?: string;
	}
	const [detectedSelections, setDetectedSelections] = useState<Record<string, DetectedSelection>>({});

	// 角色合并弹窗状态
	const [showMergeModal, setShowMergeModal] = useState(false);
	const [selectedForMerge, setSelectedForMerge] = useState<string[]>([]);
	const [mergeMode, setMergeMode] = useState<"select" | "config">("select");
	const [mergeSourceChars, setMergeSourceChars] = useState<CharacterInfo[]>([]);

	// 手动整理关系弹窗状态
	const [showOrganizeRelationsModal, setShowOrganizeRelationsModal] = useState(false);
	const [skippedRelationships, setSkippedRelationships] = useState<Array<{
		id: string;
		sourceName?: string;
		targetName?: string;
		relationType: string;
		customRelationType?: string;
		sourceNickname?: string[];
		targetNickname?: string[];
		description: string;
	}>>([]);

	// 关系管理弹窗状态
	const [showManageRelationsModal, setShowManageRelationsModal] = useState(false);
	const [editingRelation, setEditingRelation] = useState<CharacterRelationship | null>(null);
	// 角色合并状态：将其他角色的关系合并到当前编辑关系的源角色
	const [showMergeCharSelect, setShowMergeCharSelect] = useState(false);
	const [mergeSourceId, setMergeSourceId] = useState<string | null>(null);

	// 小说大事记弹窗
	const [showEventModal, setShowEventModal] = useState(false);
	const [showOnlyUnknown, setShowOnlyUnknown] = useState(true);
	const [selectedCharacterForRelations, setSelectedCharacterForRelations] = useState<string | null>(null);
	const [relationForm, setRelationForm] = useState<{
		sourceId: string;
		targetId: string;
		relationType: RelationType[];
		customRelationType: string;
		sourceNickname: string[];
		targetNickname: string[];
		newSourceNickname: string;
		newTargetNickname: string;
	}>({
		sourceId: "",
		targetId: "",
		relationType: [],
		customRelationType: "",
		sourceNickname: [],
		targetNickname: [],
		newSourceNickname: "",
		newTargetNickname: "",
	});

	const getCharacterById = useCallback(
		(id: string) => characters.find((c) => c.id === id),
		[characters]
	);

	const getSourceSuggestions = useCallback(
		(input: string) => {
			if (!input) return [];
			const targetChar = getCharacterById(relationForm.targetId);
			if (!targetChar) return [];
			const suggestions = new Set<string>();
			["老婆", "老公", "妻子", "丈夫", "爱人", "亲爱的", targetChar.name, targetChar.name.charAt(0)].forEach((s) => {
				if (s.toLowerCase().includes(input.toLowerCase())) {
					suggestions.add(s);
				}
			});
			return Array.from(suggestions).slice(0, 5);
		},
		[getCharacterById, relationForm.targetId]
	);

	const getTargetSuggestions = useCallback(
		(input: string) => {
			if (!input) return [];
			const sourceChar = getCharacterById(relationForm.sourceId);
			if (!sourceChar) return [];
			const suggestions = new Set<string>();
			["老婆", "老公", "妻子", "丈夫", "爱人", "亲爱的", sourceChar.name, sourceChar.name.charAt(0)].forEach((s) => {
				if (s.toLowerCase().includes(input.toLowerCase())) {
					suggestions.add(s);
				}
			});
			return Array.from(suggestions).slice(0, 5);
		},
		[getCharacterById, relationForm.sourceId]
	);

	const handleAddSourceNickname = useCallback((setForm: typeof setRelationForm) => {
		setForm((prev) => {
			if (prev.newSourceNickname.trim()) {
				return {
					...prev,
					sourceNickname: [...prev.sourceNickname, prev.newSourceNickname.trim()],
					newSourceNickname: "",
				};
			}
			return prev;
		});
	}, []);

	const handleRemoveSourceNickname = useCallback((index: number, setForm: typeof setRelationForm) => {
		setForm((prev) => ({
			...prev,
			sourceNickname: prev.sourceNickname.filter((_, i) => i !== index),
		}));
	}, []);

	const handleAddTargetNickname = useCallback((setForm: typeof setRelationForm) => {
		setForm((prev) => {
			if (prev.newTargetNickname.trim()) {
				return {
					...prev,
					targetNickname: [...prev.targetNickname, prev.newTargetNickname.trim()],
					newTargetNickname: "",
				};
			}
			return prev;
		});
	}, []);

	const handleRemoveTargetNickname = useCallback((index: number, setForm: typeof setRelationForm) => {
		setForm((prev) => ({
			...prev,
			targetNickname: prev.targetNickname.filter((_, i) => i !== index),
		}));
	}, []);

	// 合并角色关系：将 fromId 角色的所有关系转移到 toId 角色，然后删除 fromId 角色
	const handleMergeCharacter = useCallback((fromId: string, toId: string) => {
		if (fromId === toId) {
			useUIStore.getState().showToast("不能合并同一个角色", "warning");
			return;
		}

		const allRels = getRelationshipsForNovel(novelId) ?? [];
		const fromChar = characters.find(c => c.id === fromId);
		const toChar = characters.find(c => c.id === toId);
		if (!fromChar || !toChar) {
			useUIStore.getState().showToast("角色不存在", "error");
			return;
		}

		// 构建合并后的关系列表（fromId → toId）
		const mergedRels = mergeRelationsForCharacter(allRels, new Map([[fromId, toId]]));

		// 更新关系列表
		setRelationshipsForNovel(novelId, mergedRels);

		// 合并角色信息：将 fromId 的别名和关系称谓添加到 toId
		const mergedAliases = [...new Set([...(toChar.aliases || []), ...(fromChar.aliases || [])])];
		const mergedRelationTerms = [...new Set([...(toChar.relationTerms || []), ...(fromChar.relationTerms || [])])];
		updateCharacter(novelId, toId, {
			aliases: mergedAliases,
			relationTerms: mergedRelationTerms,
			notes: [toChar.notes || "", fromChar.notes || ""].filter(Boolean).join("\n\n[合并自 " + fromChar.name + "]\n"),
		});

		// 删除被合并的角色
		removeCharacter(novelId, fromId);

		useUIStore.getState().showToast(`已将「${fromChar.name}」合并到「${toChar.name}」，转移 ${mergedRels.length} 条关系`, "success");
	}, [novelId, characters, getRelationshipsForNovel, setRelationshipsForNovel, updateCharacter, removeCharacter]);

	// 小说设置标签页状态：'info' | 'list' | 'graph' | 'worldbuilding'
	const [activeTab, setActiveTab] = useState<"info" | "list" | "graph" | "worldbuilding">("info");

	// 角色小传重新分析状态
	const [showReanalyzeModal, setShowReanalyzeModal] = useState(false);
	const [reanalyzingCharacterId, setReanalyzingCharacterId] = useState<string | null>(null);
	const [oldBiography, setOldBiography] = useState<string>("");
	const [newBiography, setNewBiography] = useState<string>("");
	const [isReanalyzing, setIsReanalyzing] = useState(false);
	// 角色小传重分析已耗时（进行中动态更新，结束后保留最终值）
	const { elapsed: reanalyzeElapsed, lastElapsed: reanalyzeLastElapsed } = useTaskElapsed(isReanalyzing);
	const [reanalyzeError, setReanalyzeError] = useState<string | null>(null);

	// 最小化到悬浮窗状态（长时间分析弹窗）
	const [settingsMinimized, setSettingsMinimized] = useState(false);
	const [minimizedSettingsTask, setMinimizedSettingsTask] = useState<SettingsLongTask | null>(null);
	const [analyzeMinimized, setAnalyzeMinimized] = useState(false);
	const [reanalyzeMinimized, setReanalyzeMinimized] = useState(false);
	const [eventMinimized, setEventMinimized] = useState(false);
	const analyzeMinimizedRef = useRef(false);
	useEffect(() => {
		analyzeMinimizedRef.current = analyzeMinimized;
	}, [analyzeMinimized]);
	// 是否有最小化中的长任务：关闭小说设置时保留组件挂载，避免悬浮窗与任务状态丢失
	const hasMinimizedTask = settingsMinimized || analyzeMinimized || reanalyzeMinimized || eventMinimized;
	useEffect(() => {
		onBackgroundTaskChange?.(hasMinimizedTask, novelId);
	}, [hasMinimizedTask, novelId, onBackgroundTaskChange]);
	// 关系图谱 AI 任务（模块级追踪，主弹窗最小化卸载图谱后仍可实时展示）
	const graphTask = useRelationshipAITask();
	const graphTaskActive = !!graphTask && graphTask.endedAt === null;
	const graphTaskElapsed = useElapsedBetween(graphTask?.startedAt ?? null, graphTask?.endedAt ?? null);
	// 当前可最小化的长时间任务（世界观分析 / 关系图谱 AI 任务）
	const activeSettingsTask: SettingsLongTask | null = wbIsAnalyzing
		? "worldbuilding"
		: graphTaskActive && graphTask
			? graphTask.kind
			: null;

	const handleMinimizeSettings = useCallback(() => {
		if (!activeSettingsTask) return;
		setMinimizedSettingsTask(activeSettingsTask);
		setSettingsMinimized(true);
	}, [activeSettingsTask]);

	const handleRestoreSettings = useCallback(() => {
		setSettingsMinimized(false);
		setMinimizedSettingsTask(null);
		onReopen?.();
	}, [onReopen]);

	// 检测是否为移动端
	const [isMobile, setIsMobile] = useState(false);
	useEffect(() => {
		const checkMobile = () => {
			setIsMobile(window.innerWidth <= 960);
		};
		checkMobile();
		window.addEventListener("resize", checkMobile);
		return () => window.removeEventListener("resize", checkMobile);
	}, []);

	// 从文件系统加载角色数据
	const loadedRef = useRef(false);
	useEffect(() => {
		if (loadedRef.current) return;
		loadedRef.current = true;
		
		const loadCharactersFromStorage = async () => {
			if (!novelId) return;
			const fileName = getCharacterConfigFileName(novelName);
			const content = await loadCharacterConfigFromStorage(fileName);
			if (content) {
				try {
					const loadedCharacters = JSON.parse(content) as CharacterInfo[];
					// 如果内存中没有角色数据但文件中有，则加载到内存
					if (!novelCharacters[novelId] || novelCharacters[novelId].length === 0) {
						setCharactersForNovel(novelId, loadedCharacters);
					}
					logger.file('Loaded characters from storage:', { novelId, novelName, count: loadedCharacters.length });
				} catch (err) {
					logger.errorGeneric('[CharacterSettings]', 'Failed to parse character config:', err);
				}
			} else {
				logger.file('No character config file found for:', { novelId, novelName });
			}
		};
		loadCharactersFromStorage();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [novelId, novelName]);

	// 编辑状态
	const [editingId, setEditingId] = useState<string | null>(null);
	const editFormRef = useRef<HTMLDivElement>(null);
	const [editForm, setEditForm] = useState<Partial<CharacterInfo>>({
		name: "",
		gender: "other",
		role: undefined,
		notes: "",
		voice: "",
		voiceDesignPrompt: "",
		dialect: "",
		aliases: [],
		relationTerms: [],
	});
	const [showAddForm, setShowAddForm] = useState(false);
	const [newAlias, setNewAlias] = useState("");
	const [newRelationTerm, setNewRelationTerm] = useState("");
	const [isGeneratingVoiceDesign, setIsGeneratingVoiceDesign] = useState(false);
	const [isEnhancingCharacter, setIsEnhancingCharacter] = useState(false);
	const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
	
	const toggleCardExpand = useCallback((charId: string) => {
		setExpandedCards(prev => {
			const next = new Set(prev);
			if (next.has(charId)) {
				next.delete(charId);
			} else {
				next.add(charId);
			}
			return next;
		});
	}, []);

	// 列表展示用：搜索 / 筛选后保持编辑中的角色置顶
	const visibleCharacters = useMemo(() => {
		const keyword = searchQuery.trim().toLowerCase();
		const list = sortedCharacters.filter((char) => {
			if (genderFilter && char.gender !== genderFilter) return false;
			if (roleFilter && (char.role ?? "") !== roleFilter) return false;
			if (!keyword) return true;
			return char.name.toLowerCase().includes(keyword)
				|| (char.aliases || []).some((alias) => alias.toLowerCase().includes(keyword))
				|| (char.identity || "").toLowerCase().includes(keyword);
		});
		if (editingId) {
			const index = list.findIndex((char) => char.id === editingId);
			if (index > 0) {
				const [editing] = list.splice(index, 1);
				list.unshift(editing);
			}
		}
		return list;
	}, [sortedCharacters, searchQuery, genderFilter, roleFilter, editingId]);
	
	// TTS 功能状态
	const [playingNoteCharacterId, setPlayingNoteCharacterId] = useState<string | null>(null);
	const audioRef = useRef<HTMLAudioElement | null>(null);
	const cancelPlayRef = useRef<(() => void) | null>(null);
	const ttsConfig = useConfigStore((s) => s.ttsConfig);
	const promptConfig = useConfigStore((s) => s.promptConfig);
	const aiConfig = useAIConfigStore((s) => s.aiConfig);
	const [voiceReferenceDraft, setVoiceReferenceDraft] = useState<VoiceReferenceDraft | null>(null);
	const [isGeneratingVoiceReference, setIsGeneratingVoiceReference] = useState(false);
	const [isGeneratingVoiceReferenceMimo, setIsGeneratingVoiceReferenceMimo] = useState(false);
	const [isSavingVoiceReference, setIsSavingVoiceReference] = useState(false);
	const voiceReferenceAbortRef = useRef<AbortController | null>(null);
	const voiceReferencePreviewUrl = voiceReferenceDraft?.url ?? null;
	const clearVoiceReferenceDraft = useCallback(() => setVoiceReferenceDraft(null), []);

	useEffect(() => {
		return () => {
			if (voiceReferencePreviewUrl) URL.revokeObjectURL(voiceReferencePreviewUrl);
		};
	}, [voiceReferencePreviewUrl]);

	useEffect(() => {
		return () => {
			voiceReferenceAbortRef.current?.abort();
		};
	}, []);

	const voiceOptions = MIMO_VOICE_OPTIONS;

	const dialectOptions = [
		{ value: "", label: "普通话（无方言）" },
		...DIALECT_LABELS.map((dialect) => ({ value: dialect, label: dialect })),
	];

	const [confirmModal, setConfirmModal] = useState<{
		show: boolean;
		title?: string;
		message: string;
		danger?: boolean;
		confirmText?: string;
		cancelText?: string;
		onConfirm: () => void;
		onCancel?: () => void;
	}>({ show: false, message: "", onConfirm: () => {} });

	const startEdit = useCallback((char: CharacterInfo) => {
		voiceReferenceAbortRef.current?.abort();
		voiceReferenceAbortRef.current = null;
		setIsGeneratingVoiceReference(false);
		setIsGeneratingVoiceReferenceMimo(false);
		clearVoiceReferenceDraft();
		setEditingId(char.id);
		setEditForm({ ...char });
	}, [clearVoiceReferenceDraft]);

	// 编辑表单出现后自动滚动到可视区域
	useEffect(() => {
		if (editingId && editFormRef.current) {
			// 等待 DOM 更新后再滚动
			requestAnimationFrame(() => {
				editFormRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
			});
		}
	}, [editingId]);

	const saveEdit = useCallback(() => {
		if (editingId) {
			voiceReferenceAbortRef.current?.abort();
			voiceReferenceAbortRef.current = null;
			setIsGeneratingVoiceReference(false);
			setIsGeneratingVoiceReferenceMimo(false);
			clearVoiceReferenceDraft();
			updateCharacter(novelId, editingId, editForm);
			setEditingId(null);
		}
	}, [editingId, novelId, editForm, updateCharacter, clearVoiceReferenceDraft]);

	const cancelEdit = useCallback(() => {
		voiceReferenceAbortRef.current?.abort();
		voiceReferenceAbortRef.current = null;
		setIsGeneratingVoiceReference(false);
		setIsGeneratingVoiceReferenceMimo(false);
		clearVoiceReferenceDraft();
		setEditingId(null);
		setNewAlias("");
		setNewRelationTerm("");
	}, [clearVoiceReferenceDraft]);

	const addAlias = useCallback(() => {
		if (!newAlias.trim()) return;
		setEditForm(prev => ({
			...prev,
			aliases: [...(prev.aliases || []), newAlias.trim()]
		}));
		setNewAlias("");
	}, [newAlias]);

	const removeAlias = useCallback((index: number) => {
		setEditForm(prev => ({
			...prev,
			aliases: (prev.aliases || []).filter((_, i) => i !== index)
		}));
	}, []);

	const addRelationTerm = useCallback(() => {
		if (!newRelationTerm.trim()) return;
		setEditForm(prev => ({
			...prev,
			relationTerms: [...(prev.relationTerms || []), newRelationTerm.trim()]
		}));
		setNewRelationTerm("");
	}, [newRelationTerm]);

	const removeRelationTerm = useCallback((index: number) => {
		setEditForm(prev => ({
			...prev,
			relationTerms: (prev.relationTerms || []).filter((_, i) => i !== index)
		}));
	}, []);

	const clearAllAliases = useCallback(() => {
		if ((editForm.aliases || []).length > 0) {
			setConfirmModal({
				show: true,
				title: "清空别称",
				message: "确定要清空所有别称吗？",
				danger: true,
				onConfirm: () => {
					setEditForm(prev => ({ ...prev, aliases: [] }));
					setConfirmModal(p => ({ ...p, show: false }));
				},
			});
		}
	}, [editForm.aliases]);

	const clearAllRelationTerms = useCallback(() => {
		if ((editForm.relationTerms || []).length > 0) {
			setConfirmModal({
				show: true,
				title: "清空关系代称",
				message: "确定要清空所有关系代称吗？",
				danger: true,
				onConfirm: () => {
					setEditForm(prev => ({ ...prev, relationTerms: [] }));
					setConfirmModal(p => ({ ...p, show: false }));
				},
			});
		}
	}, [editForm.relationTerms]);

	const handleAdd = useCallback(() => {
		if (!editForm.name?.trim()) return;
		addCharacter(novelId, {
			name: editForm.name.trim(),
			gender: editForm.gender || "other",
			age: editForm.age,
			appearance: editForm.appearance,
			identity: editForm.identity,
			socialStatus: editForm.socialStatus,
			personality: editForm.personality,
			background: editForm.background,
			characterArc: editForm.characterArc,
			notes: editForm.notes,
			voice: editForm.voice,
			voiceDesignPrompt: editForm.voiceDesignPrompt,
			aliases: editForm.aliases || [],
			relationTerms: editForm.relationTerms || [],
		});
		setShowAddForm(false);
		setEditForm({ name: "", gender: "other", notes: "", voice: "", voiceDesignPrompt: "", aliases: [], relationTerms: [] });
		setNewAlias("");
		setNewRelationTerm("");
	}, [editForm, novelId, addCharacter, setShowAddForm]);

	const handleDelete = useCallback((id: string) => {
		setConfirmModal({
			show: true,
			title: "删除角色",
			message: "确定要删除这个角色吗？",
			danger: true,
			onConfirm: () => {
				removeCharacter(novelId, id);
				setConfirmModal(p => ({ ...p, show: false }));
			},
		});
	}, [novelId, removeCharacter]);

	// 显示导出结果弹窗
	const [exportModal, setExportModal] = useState<{
		show: boolean;
		fileName: string;
		dataStr: string;
		characterCount: number;
		relationshipCount?: number;
	}>({
		show: false,
		fileName: "",
		dataStr: "",
		characterCount: 0,
	});

	// 复制JSON数据到剪贴板（移动端超过25KB时分段复制）
	const copyToClipboard = useCallback(async (data: string) => {
		const CHUNK_SIZE = 25 * 1024; // 25KB 分段大小
		
		try {
			if (isMobile && data.length > CHUNK_SIZE) {
				// 移动端：分段复制
				const totalChunks = Math.ceil(data.length / CHUNK_SIZE);
				useUIStore.getState().showToast(`数据较大，将分 ${totalChunks} 次复制到剪贴板，请依次粘贴`, "info");
				
				for (let i = 0; i < totalChunks; i++) {
					const start = i * CHUNK_SIZE;
					const end = Math.min(start + CHUNK_SIZE, data.length);
					const chunk = data.substring(start, end);
					
					await navigator.clipboard.writeText(chunk);
					
					if (i < totalChunks - 1) {
						// 等待用户确认后继续下一段
						await new Promise<void>((resolve) => {
							setConfirmModal({
								show: true,
								title: "继续复制",
								message: `已复制第 ${i + 1}/${totalChunks} 部分，点击确定继续复制下一部分`,
								confirmText: "继续复制",
								cancelText: "取消复制",
								onConfirm: () => {
									setConfirmModal(p => ({ ...p, show: false }));
									resolve();
								},
								onCancel: () => {
									useUIStore.getState().showToast(`已取消复制，共复制了 ${i + 1}/${totalChunks} 部分`, "warning");
									setConfirmModal(p => ({ ...p, show: false }));
									resolve();
								},
							});
						});
					}
				}
				
				useUIStore.getState().showToast(`成功复制全部 ${totalChunks} 部分数据到剪贴板！`, "success");
			} else {
				// 桌面端或数据较小：直接复制
				await navigator.clipboard.writeText(data);
				useUIStore.getState().showToast("已复制到剪贴板！", "success");
			}
		} catch (err) {
			logger.errorGeneric('CharacterSettings - 复制失败:', err);
			useUIStore.getState().showToast("复制失败，请手动选择复制", "error");
		}
	}, [isMobile]);

	// 导出小说设置（包含角色、关系、忽略词等）
	const handleExportCharacters = useCallback(async () => {
		const exportData = {
			version: "2.0",
			novelId,
			novelName,
			exportTime: formatDateTime(new Date()),
			characters: sortedCharacters.map(char => ({
				id: char.id,
				name: char.name,
				gender: char.gender,
				role: char.role,
				order: char.order,
				relationTerms: char.relationTerms || [],
				aliases: char.aliases || [],
				age: char.age || "",
				appearance: char.appearance || "",
				identity: char.identity || "",
				socialStatus: char.socialStatus || "",
				personality: char.personality || "",
				background: char.background || "",
				characterArc: char.characterArc || "",
				notes: char.notes || "",
				voice: char.voice || "",
				voiceDesignPrompt: char.voiceDesignPrompt || "",
			})),
			relationships: relationships.map(rel => ({
				id: rel.id,
				sourceId: rel.sourceId,
				targetId: rel.targetId,
				relationType: rel.relationType,
				customRelationType: rel.customRelationType,
				sourceNickname: rel.sourceNickname || [],
				targetNickname: rel.targetNickname || [],
			})),
			nodePositions,
			ignoredWords,
			ignoredCharacterNames,
			novelCategory,
			worldbuilding: getWorldbuilding(novelId) || null,
			events: allEvents,
		};
		
		const dataStr = JSON.stringify(exportData, null, 2);
		const safeName = (novelName || "小说设置").replace(/[\\/:*?"<>|]/g, "_");
		const fileName = `${safeName}-小说设置-${new Date().toISOString().split("T")[0]}.json`;

		// 检测是否为 Tauri 桌面环境（__TAURI_INTERNALS__ 是 Tauri 2.x，__TAURI__ 是旧版本）
		const isTauriEnv = typeof window !== "undefined" &&
			("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

		// 网页端：直接使用剪贴板复制
		if (!isTauriEnv) {
			try {
				await copyToClipboard(dataStr);
				setExportModal({
					show: true,
					fileName,
					dataStr,
					characterCount: sortedCharacters.length,
					relationshipCount: relationships.length,
				});
			} catch (clipErr) {
				logger.errorGeneric("CharacterSettings - 网页端剪贴板复制失败:", clipErr);
				useUIStore.getState().showToast("复制失败，请手动复制", "error");
			}
			return;
		}

		// Tauri 环境：使用原生保存对话框
		try {
			const filePath = await saveDialog({
				defaultPath: fileName,
				filters: [{ name: "JSON Files", extensions: ["json"] }],
			});
			if (filePath) {
				await writeTextFileFs(filePath, dataStr);
				logger.file("小说设置导出成功:", filePath);
				setExportModal({
					show: true,
					fileName,
					dataStr,
					characterCount: sortedCharacters.length,
					relationshipCount: relationships.length,
				});
			}
		} catch (e) {
			logger.errorGeneric("CharacterSettings - Tauri保存文件失败:", e);
			useUIStore.getState().showToast("导出失败，请重试", "error");
		}
	}, [sortedCharacters, relationships, novelName, novelId, nodePositions, ignoredWords, ignoredCharacterNames, novelCategory, setExportModal, getWorldbuilding, allEvents, copyToClipboard]);

	// 导入角色
	const handleImportCharacters = useCallback(async () => {
		const input = document.createElement("input");
		input.type = "file";
		input.accept = ".json";
		input.onchange = async (e) => {
			const file = (e.target as HTMLInputElement).files?.[0];
			if (!file) return;
			
			setIsImporting(true);
			
			const reader = new FileReader();
			reader.onload = async (event) => {
				try {
					const imported = JSON.parse(event.target?.result as string);
					
					let importedChars: CharacterInfo[] = [];
					let importedRelationships: CharacterRelationship[] = [];
					let importedNodePositions: Record<string, { x: number; y: number }> = {};
					let importedIgnoredWords: string[] = [];
					let importedNovelCategory: NovelCategory | null = null;
					let importedIgnoredCharacterNames: string[] = [];
					let importedWorldbuilding: NovelWorldbuilding | null = null;
					let importedEvents: NovelEvent[] = [];

					// 兼容新旧格式
					if (imported.version && Array.isArray(imported.characters)) {
						// 新格式：{ version, characters, relationships, nodePositions, ignoredWords, novelCategory, ignoredCharacterNames, worldbuilding, events }
						importedChars = imported.characters;
						importedRelationships = imported.relationships || [];
						importedNodePositions = imported.nodePositions || {};
						importedIgnoredWords = imported.ignoredWords || [];
						importedNovelCategory = imported.novelCategory || null;
						importedIgnoredCharacterNames = imported.ignoredCharacterNames || [];
						importedWorldbuilding = imported.worldbuilding || null;
						importedEvents = imported.events || [];
					} else if (Array.isArray(imported)) {
						// 旧格式：CharacterInfo[]
						importedChars = imported;
					} else {
						useUIStore.getState().showToast("文件格式错误：无法识别的数据格式", "error");
						return;
					}

					// 验证每个角色的格式
					const valid = importedChars.every(char => 
						typeof char.name === "string" &&
						["male", "female", "other"].includes(char.gender)
					);

					if (!valid) {
						useUIStore.getState().showToast("文件格式错误：角色数据格式不正确", "error");
						return;
					}

					// --- 导入角色（保留原始ID以确保关系和节点位置能正确关联） ---
					const currentChars = novelCharacters[novelId] ?? [];
					const existingByName = new Map(currentChars.map(c => [c.name, c]));
					const idMapping = new Map<string, string>(); // oldId → resolvedId
					const mergedChars: CharacterInfo[] = [...currentChars];
					const mergedIds = new Set(currentChars.map(c => c.id));
					let addedCount = 0;
					let updatedCount = 0;

					for (const importedChar of importedChars) {
						const existing = existingByName.get(importedChar.name);
						if (existing) {
							// 同名角色已存在，更新属性，保留现有 ID
							// 直接在 mergedChars 中更新，而不是调用 updateCharacter
							const existingIndex = mergedChars.findIndex(c => c.id === existing.id);
							if (existingIndex >= 0) {
								mergedChars[existingIndex] = {
									...mergedChars[existingIndex],
									name: importedChar.name,
									gender: importedChar.gender,
									role: importedChar.role,
									order: importedChar.order,
									age: importedChar.age || "",
									appearance: importedChar.appearance || "",
									identity: importedChar.identity || "",
									socialStatus: importedChar.socialStatus || "",
									personality: importedChar.personality || "",
									background: importedChar.background || "",

									characterArc: importedChar.characterArc || "",
									notes: importedChar.notes || "",
									voice: importedChar.voice || "",
									voiceDesignPrompt: importedChar.voiceDesignPrompt || "",
									aliases: importedChar.aliases || [],
									relationTerms: importedChar.relationTerms || [],
								};
							}
							idMapping.set(importedChar.id, existing.id);
							updatedCount++;
						} else {
							// 新角色：使用导出时的原始 ID
							const charWithId: CharacterInfo = {
								...importedChar,
								name: importedChar.name,
								gender: importedChar.gender,
								role: importedChar.role,
								order: importedChar.order,
								age: importedChar.age || "",
								appearance: importedChar.appearance || "",
								identity: importedChar.identity || "",
								socialStatus: importedChar.socialStatus || "",
								personality: importedChar.personality || "",
								background: importedChar.background || "",

								characterArc: importedChar.characterArc || "",
								notes: importedChar.notes || "",
								voice: importedChar.voice || "",
								voiceDesignPrompt: importedChar.voiceDesignPrompt || "",
								aliases: importedChar.aliases || [],
								relationTerms: importedChar.relationTerms || [],
							};
							if (!mergedIds.has(importedChar.id)) {
								mergedChars.push(charWithId);
								mergedIds.add(importedChar.id);
							}
							idMapping.set(importedChar.id, importedChar.id);
							addedCount++;
						}
					}
					setCharactersForNovel(novelId, mergedChars);

					// --- 导入关系（使用ID映射修正 sourceId/targetId） ---
					let importedRelCount = 0;
					if (importedRelationships.length > 0) {
						const resolvedRelationships: CharacterRelationship[] = [];
						for (const rel of importedRelationships) {
							const resolvedSourceId = idMapping.get(rel.sourceId) || rel.sourceId;
							const resolvedTargetId = idMapping.get(rel.targetId) || rel.targetId;
							resolvedRelationships.push({
								...rel,
								id: rel.id || generateId("rel"),
								novelId,
								sourceId: resolvedSourceId,
								targetId: resolvedTargetId,
							});
							importedRelCount++;
						}
						setRelationshipsForNovel(novelId, resolvedRelationships);
					} else {
						setRelationshipsForNovel(novelId, []);
					}

					// --- 导入节点位置（使用ID映射修正 key） ---
					if (Object.keys(importedNodePositions).length > 0) {
						const resolvedPositions: Record<string, { x: number; y: number }> = {};
						for (const [oldId, pos] of Object.entries(importedNodePositions)) {
							const resolvedId = idMapping.get(oldId) || oldId;
							resolvedPositions[resolvedId] = pos;
						}
						setNodePositions(novelId, resolvedPositions);
					}

					// --- 导入忽略词 ---
					if (importedIgnoredWords.length > 0) {
						setIgnoredWords(novelId, importedIgnoredWords);
					}

					// --- 导入小说分类 ---
					if (importedNovelCategory) {
						setNovelCategory(novelId, importedNovelCategory);
					}

					// --- 导入忽略角色名 ---
					if (importedIgnoredCharacterNames.length > 0) {
						setIgnoredCharacterNames(novelId, importedIgnoredCharacterNames);
					}

					// --- 导入世界观设定 ---
					const hasWorldbuilding = importedWorldbuilding && importedWorldbuilding.worldType;
					if (hasWorldbuilding) {
						setWorldbuilding(novelId, importedWorldbuilding!);
					}

					// --- 导入大事记（使用ID映射修正涉及角色ID，并按新格式拆分卷与章节） ---
					if (importedEvents.length > 0) {
						const resolvedEvents: NovelEvent[] = [];
						let normalizedEventCount = 0;
						for (const evt of importedEvents) {
							const resolvedCharacterIds: string[] = [];
							for (const charId of evt.involvedCharacterIds || []) {
								resolvedCharacterIds.push(idMapping.get(charId) || charId);
							}
							// 老数据 chapter 可能为"第2卷·第1章"且无 volume 字段，
							// 导入时自动拆分为 chapter 纯章节名 + volume 卷标题（适配新格式）
							const normalized = normalizeEventChapter(chapters, evt.chapter || "", evt.volume);
							if (normalized.chapter !== (evt.chapter || "") || normalized.volume !== (evt.volume || "")) {
								normalizedEventCount++;
							}
							resolvedEvents.push({
								...evt,
								id: evt.id || generateId("evt"),
								chapter: normalized.chapter,
								volume: normalized.volume,
								involvedCharacterIds: resolvedCharacterIds,
							});
						}
						setEvents(novelId, resolvedEvents);
						if (normalizedEventCount > 0) {
							logger.info(`[CharacterSettings] 导入大事记时自动拆分 ${normalizedEventCount} 条章节/卷字段`);
						}
					}

					const msg = `导入完成！新增 ${addedCount} 个角色，更新 ${updatedCount} 个角色` +
						(importedRelCount > 0 ? `，导入 ${importedRelCount} 条关系` : "") +
						(Object.keys(importedNodePositions).length > 0 ? "，导入节点位置" : "") +
						(importedIgnoredWords.length > 0 ? `，导入 ${importedIgnoredWords.length} 个忽略词` : "") +
						(importedNovelCategory ? "，导入小说分类" : "") +
						(importedIgnoredCharacterNames.length > 0 ? `，导入 ${importedIgnoredCharacterNames.length} 个忽略角色` : "") +
						(hasWorldbuilding ? "，导入世界观设定" : "") +
						(importedEvents.length > 0 ? `，导入 ${importedEvents.length} 个大事记` : "");
					useUIStore.getState().showToast(msg, "success");
				} catch (err) {
					logger.errorGeneric("[CharacterSettings]", "导入文件解析失败:", err);
					useUIStore.getState().showToast("文件解析失败：" + (err instanceof Error ? err.message : String(err)), "error");
				} finally {
					setIsImporting(false);
				}
			};
			reader.readAsText(file);
		};
		input.click();
	}, [novelId, novelCharacters, setCharactersForNovel, setRelationshipsForNovel, setNodePositions, setIgnoredWords, setNovelCategory, setIgnoredCharacterNames, setWorldbuilding, setEvents, chapters]);

	// 使用AI分析整本小说提取角色和关系
	const handleAnalyzeCharacters = useCallback(async () => {
		// 解析小说全文：非当前小说可能尚未把 fullText 载入内存，需从存储恢复
		const targetNovel = useNovelStore.getState().novels.find((n) => n.id === novelId) ?? currentNovel;
		let fullText = targetNovel?.fullText ?? "";
		if (!fullText && targetNovel) {
			fullText =
				(await loadNovelContent(targetNovel.id, `${targetNovel.name}.txt`)) ||
				(isDiskPersistenceEnabled() ? "" : (await loadNovelText(getNovelStorageKey(targetNovel.name)))) ||
				"";
		}
		if (!targetNovel || !fullText) {
			useUIStore.getState().showToast("无法获取小说内容", "error");
			return;
		}

		if (!aiConfig.apiKey || !aiConfig.baseURL) {
			useUIStore.getState().showToast("请先在设置中配置AI模型", "warning");
			return;
		}

		// 仅分析更新章节时：从全文中定位新增/变更章节，只把这些章节交给 AI
		let analysisText = fullText;
		let updateChapterCount = 0;
		if (analyzeUpdateOnly) {
			const pendingTitles = useNovelStore.getState().novelUpdateMarks[novelId]?.pendingCharacterChapters ?? [];
			if (pendingTitles.length === 0) {
				useUIStore.getState().showToast("没有待分析的新增章节", "info");
				setShowAnalyzeModal(false);
				return;
			}
			const allChapters = splitChapters(fullText);
			const targetChapters = findChaptersByTitles(allChapters, pendingTitles);
			analysisText = targetChapters.map((ch) => ch.content.trim()).join("\n\n");
			updateChapterCount = targetChapters.length;
			if (!analysisText) {
				useUIStore.getState().showToast("无法定位新增章节内容，请重新更新小说后再试", "error");
				return;
			}
		}

		setIsAnalyzing(true);
		setAnalyzeError(null);
		setAnalyzeProgress({ current: 0, total: 0, phase: analyzeUpdateOnly ? "analyze" : "knowledge" });
		prevAnalyzePhaseRef.current = null;

		const abortController = new AbortController();

		try {
			// 构建AI配置（转换为AIConfig格式）
			const config = buildRequestConfig(aiConfig);

			// 先尝试仅凭书名让模型回忆角色信息：命中则跳过全文分析，大幅节省 token
			// 仅分析更新章节时跳过该步骤，避免返回全书角色而忽略新内容
			let knowledgeResult: CharacterAnalysisResult | null = null;
			if (!analyzeUpdateOnly) {
				try {
					const known = await analyzeCharactersFromKnowledge(targetNovel.name, config, {
						author: targetNovel.author,
						language: targetNovel.language ?? "zh",
						signal: abortController.signal,
					});
					if (known.known && known.characters.length > 0) {
						knowledgeResult = known;
						logger.proofread("[CharacterSettings] 命中模型已知知识，跳过全文分析:", {
							charactersCount: known.characters.length,
							relationshipsCount: known.relationships.length,
							confidence: known.confidence,
						});
					}
				} catch (err) {
					// 用户主动取消时直接抛出，其余错误静默回退全文分析
					if (err instanceof Error && err.message === "分析已取消") throw err;
					logger.warn("[CharacterSettings] 书名识别失败，回退全文分析:", err);
				}
			}

			const usedKnowledge = knowledgeResult !== null;

			let result: CharacterAnalysisResult;
			if (knowledgeResult) {
				result = knowledgeResult;
			} else {
				setAnalyzeProgress({ current: 0, total: analyzeUpdateOnly ? updateChapterCount : 0, phase: "analyze" });
				result = await analyzeCharactersInBatches(
					analysisText,
					config,
					80000, // 80K字符每批次
					abortController.signal,
					(current, total, phase) => {
						setAnalyzeProgress({ current, total, phase });
						// 分析阶段完成 → 进入整合阶段时推送系统通知
						if (prevAnalyzePhaseRef.current === "analyze" && phase === "summarize") {
							sendTaskNotification("角色分析", "角色信息提取完成，正在整合角色档案…");
						}
						prevAnalyzePhaseRef.current = phase;
					},
					promptConfig.characterFragmentSummarize,
				);
			}

			logger.proofread("[CharacterSettings] AI分析完成:", {
				charactersCount: result.characters.length,
				relationshipsCount: result.relationships.length,
				usedKnowledge,
			});
			sendTaskNotification("角色分析完成", usedKnowledge
				? `根据模型已知知识提取 ${result.characters.length} 个角色、${result.relationships.length} 组关系`
				: `提取 ${result.characters.length} 个角色、${result.relationships.length} 组关系`);

			// 将分析结果转换为CharacterInfo格式并添加到角色列表
			const existingNames = new Set(characters.map(c => c.name.toLowerCase()));
			const newCharactersWithIds: Array<{ id: string } & Omit<CharacterInfo, "id">> = [];
			const nameToIdMap = new Map<string, string>();

			// 先为新角色生成ID并建立映射
			for (const char of result.characters) {
				if (!existingNames.has(char.name.toLowerCase())) {
					const charId = generateId("char");
					nameToIdMap.set(char.name.toLowerCase(), charId);
					newCharactersWithIds.push({
						id: charId,
						name: char.name,
						gender: char.gender,
						role: char.role as CharacterRole,
						age: char.age || "",
						appearance: char.appearance || "",
						identity: char.identity || "",
						socialStatus: char.socialStatus || "",
						personality: char.personality || "",
						background: char.background || "",

						characterArc: char.characterArc || "",
						notes: char.description,
						voice: "",
						voiceDesignPrompt: char.voiceDesignPrompt,
						aliases: char.aliases,
						relationTerms: [] as string[],
						order: newCharactersWithIds.length,
					});
					existingNames.add(char.name.toLowerCase());
				}
			}

			// 添加新角色
			for (const char of newCharactersWithIds) {
				// eslint-disable-next-line @typescript-eslint/no-unused-vars
				const { id, ...charWithoutId } = char;
				addCharacter(novelId, charWithoutId);
			}

			// 获取当前关系并添加新关系
			const currentRelationships = getRelationshipsForNovel(novelId);
			const newRelationships: CharacterRelationship[] = [];
			const currentSkippedRelationships: typeof result.relationships = [];

			// 建立角色名称到新ID的映射（仅包含新添加的角色）
			// 重要：这里使用新生成的ID，而不是AI返回的ID
			const nameToIdMapFull = new Map<string, string>();
			for (const char of newCharactersWithIds) {
				nameToIdMapFull.set(char.name.toLowerCase(), char.id);
			}

			// 建立AI返回的原始ID到新ID的映射（用于处理AI在relationships中使用了与characters不一致的ID的情况）
			const aiIdToNewIdMap = new Map<string, string>();
			for (let i = 0; i < result.characters.length; i++) {
				const originalId = result.characters[i].id;
				if (originalId && newCharactersWithIds[i]) {
					aiIdToNewIdMap.set(originalId, newCharactersWithIds[i].id);
				}
			}

			for (const rel of result.relationships) {
				// 优先使用 sourceName/targetName（按提示词要求）
				// 如果AI不按要求返回了 sourceId/targetId，则需要做额外处理
				let sourceName = rel.sourceName;
				let targetName = rel.targetName;

				// 如果 sourceName/targetName 不存在，尝试使用 sourceId/targetId
				// 这种情况下AI可能自作主张使用了ID，我们需要通过ID映射找到正确的角色
				if (!sourceName && rel.sourceId) {
					// 首先尝试用原始ID映射表查找
					const mappedId = aiIdToNewIdMap.get(rel.sourceId);
					if (mappedId) {
						// 通过新ID反查角色名
						const char = newCharactersWithIds.find(c => c.id === mappedId);
						if (char) {
							sourceName = char.name;
						}
					}
				}
				if (!targetName && rel.targetId) {
					const mappedId = aiIdToNewIdMap.get(rel.targetId);
					if (mappedId) {
						const char = newCharactersWithIds.find(c => c.id === mappedId);
						if (char) {
							targetName = char.name;
						}
					}
				}

				// 如果仍然无法确定角色名，保存到跳过的关系列表
				if (!sourceName || !targetName) {
					logger.warn("[CharacterSettings] 无法确定关系中的角色名，跳过:", rel);
					currentSkippedRelationships.push(rel);
					continue;
				}

				const sourceNameLower = sourceName.toLowerCase();
				const targetNameLower = targetName.toLowerCase();

				// 查找角色的ID（在新添加的角色中查找）
				const sourceId = nameToIdMapFull.get(sourceNameLower);
				const targetId = nameToIdMapFull.get(targetNameLower);

				// 如果在新添加的角色中找不到，尝试在已存在的角色中查找
				const finalSourceId = sourceId || characters.find(c => c.name.toLowerCase() === sourceNameLower)?.id;
				const finalTargetId = targetId || characters.find(c => c.name.toLowerCase() === targetNameLower)?.id;

				// 跳过无法匹配的关系，保存到跳过的关系列表
				if (!finalSourceId || !finalTargetId) {
					logger.warn(`[CharacterSettings] 无法找到角色ID: ${sourceName}(${sourceId}) -> ${targetName}(${targetId})`);
					currentSkippedRelationships.push(rel);
					continue;
				}

				// 跳过自环关系
				if (finalSourceId === finalTargetId) continue;

				newRelationships.push({
					id: generateId("rel", 6),
					novelId,
					sourceId: finalSourceId,
					targetId: finalTargetId,
					relationType: [rel.relationType as import("../types").RelationType],
					customRelationType: rel.customRelationType,
					sourceNickname: rel.sourceNickname || [],
					targetNickname: rel.targetNickname || [],
				});
			}

			// 添加新关系
			setRelationshipsForNovel(novelId, [...currentRelationships, ...newRelationships]);

			// 保存世界观信息
			const setWorldbuilding = useCharacterStore.getState().setWorldbuilding;
			if (result.worldbuilding) {
				const novelWorldbuilding = {
					worldType: result.worldbuilding.worldType || "",
					eraDescription: result.worldbuilding.eraDescription || "",
					geography: result.worldbuilding.geography || "",
					socialStructure: result.worldbuilding.socialStructure || "",
					powerSystem: result.worldbuilding.powerSystem || "",
					civilization: result.worldbuilding.civilization || "",
					history: result.worldbuilding.history || "",
					coreSettings: result.worldbuilding.coreSettings || "",
					description: result.worldbuilding.description || "",
				};
				setWorldbuilding(novelId, novelWorldbuilding);
				logger.proofread("[CharacterSettings] 世界观已保存");
			}

			// 保存跳过的关系供手动整理（附带稳定 id，供列表渲染与删除定位）
			setSkippedRelationships(currentSkippedRelationships.map((rel) => ({ ...rel, id: generateId("rel") })));

			// 本次分析已完成，清除“待分析角色”标记
			clearPendingCharacterChapters(novelId);
			setAnalyzeUpdateOnly(false);

			// 根据结果显示不同消息
			if (currentSkippedRelationships.length > 0) {
				await new Promise<void>((resolve) => {
					setConfirmModal({
						show: true,
						title: "分析完成",
						message: `分析完成！${usedKnowledge ? "\n（角色信息来自模型已知知识，未经全文校验，建议抽查）" : ""}\n\n新增 ${newCharactersWithIds.length} 个角色\n导入 ${newRelationships.length} 条关系\n\n有 ${currentSkippedRelationships.length} 条关系因无法匹配角色而被跳过。\n\n是否现在手动整理这些关系？`,
						confirmText: "手动整理",
						cancelText: "稍后处理",
						onConfirm: () => {
							setShowAnalyzeModal(false);
							setShowOrganizeRelationsModal(true);
							setConfirmModal(p => ({ ...p, show: false }));
							resolve();
						},
						onCancel: () => {
							setShowAnalyzeModal(false);
							setConfirmModal(p => ({ ...p, show: false }));
							resolve();
						},
					});
				});
			} else {
				useUIStore.getState().showToast(
					`分析完成！新增 ${newCharactersWithIds.length} 个角色和 ${newRelationships.length} 条关系` +
					(usedKnowledge ? "（来自模型已知知识，建议抽查）" : ""),
					"success",
				);
				// 最小化状态下保留悬浮窗展示完成状态，避免弹窗与悬浮窗同时消失
				if (!analyzeMinimizedRef.current) {
					setShowAnalyzeModal(false);
				}
			}
		} catch (err) {
			if (err instanceof Error && err.message === "分析已取消") {
				logger.proofread("[CharacterSettings] 用户取消分析");
			} else {
				logger.warn("[CharacterSettings] AI分析失败:", err);
				setAnalyzeError(err instanceof Error ? err.message : String(err));
			}
		} finally {
			setIsAnalyzing(false);
		}
	}, [currentNovel, aiConfig, novelId, characters, addCharacter, getRelationshipsForNovel, setRelationshipsForNovel, setSkippedRelationships, setShowAnalyzeModal, setShowOrganizeRelationsModal, setIsAnalyzing, setAnalyzeError, setAnalyzeProgress, promptConfig, analyzeUpdateOnly, clearPendingCharacterChapters]);

	// 打开角色合并弹窗
	const handleOpenMergeModal = () => {
		setSelectedForMerge([]);
		setMergeMode("select");
		setMergeSourceChars([]);
		setShowMergeModal(true);
	};

	// 选择/取消选择角色进行合并
	const handleToggleMergeSelection = (charId: string) => {
		setSelectedForMerge(prev => {
			if (prev.includes(charId)) {
				return prev.filter(id => id !== charId);
			}
			return [...prev, charId];
		});
	};

	// 进入配置模式，准备合并
	const handleProceedToMergeConfig = () => {
		if (selectedForMerge.length < 2) {
			useUIStore.getState().showToast("请至少选择2个角色进行合并", "warning");
			return;
		}
		const chars = characters.filter(c => selectedForMerge.includes(c.id));
		setMergeSourceChars(chars);
		setMergeMode("config");
	};

	// 执行角色合并
	const handleExecuteMerge = (mergedChar: CharacterInfo, deleteIds: string[]) => {
		// 先添加合并后的角色，拿到新 id
		const newId = addCharacter(novelId, mergedChar);

		// 迁移被合并角色的关系：将 sourceId/targetId 指向新角色，避免悬空关系
		const deleteSet = new Set(deleteIds);
		if (deleteSet.size > 0) {
			const allRels = getRelationshipsForNovel(novelId) ?? [];
			const mergedRels = mergeRelationsForCharacter(
				allRels,
				new Map(deleteIds.map(id => [id, newId])),
			);
			setRelationshipsForNovel(novelId, mergedRels);
		}

		// 删除被合并的角色（removeCharacter 会清理残留关系，已迁移部分不受影响）
		for (const id of deleteIds) {
			removeCharacter(novelId, id);
		}
		// 关闭弹窗
		setShowMergeModal(false);
		useUIStore.getState().showToast(`成功合并 ${deleteIds.length + 1} 个角色为 "${mergedChar.name}"`, "success");
	};

	// 全选/取消全选
	const handleToggleAll = useCallback((checked: boolean) => {
		const newSelections: Record<string, DetectedSelection> = {};
		for (const char of detectedCharacters) {
			newSelections[char.name] = {
				...detectedSelections[char.name],
				selected: checked,
			};
		}
		setDetectedSelections(newSelections);
	}, [detectedCharacters, detectedSelections, setDetectedSelections]);

	// 检测新角色：扫描小说全文，找出可能遗漏的角色
	const handleDetectCharacters = useCallback(() => {
		const text = currentNovel?.fullText;
		if (!text) {
			useUIStore.getState().showToast("无法获取小说内容", "error");
			return;
		}
		setIsDetecting(true);
		// 延迟执行，让"检测中"状态先渲染（全文检测较耗时）
		setTimeout(() => {
			try {
				const detected = detectCharactersFromText(text);
				// 过滤已收录的角色名与别名
				const knownNames = new Set(characters.flatMap((c) => [c.name, ...(c.aliases || [])]));
				const fresh = detected.filter((c) => !knownNames.has(c.name));
				if (fresh.length === 0) {
					useUIStore.getState().showToast("未检测到新角色", "info");
					return;
				}
				setDetectedCharacters(fresh);
				const initialSelections: Record<string, DetectedSelection> = {};
				for (const char of fresh) {
					initialSelections[char.name] = { selected: false, action: "new" };
				}
				setDetectedSelections(initialSelections);
				setDetectSearchQuery("");
				setShowDetectModal(true);
			} finally {
				setIsDetecting(false);
			}
		}, 50);
	}, [currentNovel, characters]);

	// 添加选中的检测角色
	const handleAddSelectedCharacters = useCallback(() => {
		let addedCount = 0;
		let mergedCount = 0;
		
		for (const char of detectedCharacters) {
			const selection = detectedSelections[char.name];
			if (!selection?.selected) continue;
			
			if (selection.action === 'new') {
			// 添加为新角色
			addCharacter(novelId, {
				name: char.name,
				gender: "other",
				notes: `自动检测到 ${char.frequency} 次，置信度 ${(char.confidence * 100).toFixed(1)}%\n` +
				       `依据：${char.evidence?.join('; ') || '无'}`,
				voice: "",
				aliases: [],
				relationTerms: [],
			});
			addedCount++;
		} else if (selection.action === 'alias' && selection.mergeTargetId) {
				// 添加为别名
				const target = characters.find(c => c.id === selection.mergeTargetId);
				if (target) {
					const newAliases = [...(target.aliases || []), char.name, ...(char.aliases || [])];
					updateCharacter(novelId, target.id, { aliases: newAliases });
					mergedCount++;
				}
			} else if (selection.action === 'relation' && selection.mergeTargetId) {
				// 添加为关系代称
				const target = characters.find(c => c.id === selection.mergeTargetId);
				if (target) {
					const newRelations = [...(target.relationTerms || []), char.name, ...(char.aliases || [])];
					updateCharacter(novelId, target.id, { relationTerms: newRelations });
					mergedCount++;
				}
			}
		}
		
		setShowDetectModal(false);
		
		const messages = [];
		if (addedCount > 0) messages.push(`新增 ${addedCount} 个角色`);
		if (mergedCount > 0) messages.push(`合并 ${mergedCount} 个到已有角色`);
		useUIStore.getState().showToast(messages.join('，'), "success");
	}, [detectedCharacters, detectedSelections, novelId, characters, addCharacter, updateCharacter, setShowDetectModal]);

	
	// 重新分析角色小传
	const handleReanalyzeBiography = useCallback(async (character: CharacterInfo) => {
		if (!currentNovel?.fullText) {
			useUIStore.getState().showToast("无法获取小说内容", "error");
			return;
		}

		if (!aiConfig.apiKey || !aiConfig.baseURL) {
			useUIStore.getState().showToast("请先在设置中配置AI模型", "warning");
			return;
		}

		setReanalyzingCharacterId(character.id);
		setOldBiography(character.notes || "");
		setNewBiography("");
		setReanalyzeMinimized(false);
		setIsReanalyzing(true);
		setReanalyzeError(null);
		setShowReanalyzeModal(true);

		try {
			const config = buildRequestConfig(aiConfig);

			const result = await reanalyzeCharacterBiography(
				currentNovel.fullText,
				character.name,
				character.aliases || [],
				character.relationTerms || [],
				config,
				character.notes || ""
			);

			setNewBiography(result);
			sendTaskNotification("角色小传重新分析完成", `角色「${character.name}」小传已重新生成`);
		} catch (error) {
			setReanalyzeError(error instanceof Error ? error.message : "分析失败");
			logger.errorGeneric("重新分析角色小传失败", { error });
		} finally {
			setIsReanalyzing(false);
		}
	}, [currentNovel, aiConfig]);

	// 替换角色小传
	const handleReplaceBiography = useCallback(() => {
		if (!reanalyzingCharacterId || !newBiography) return;

		updateCharacter(novelId, reanalyzingCharacterId, { notes: newBiography });
		setShowReanalyzeModal(false);
		setReanalyzeMinimized(false);
		setReanalyzingCharacterId(null);
		setOldBiography("");
		setNewBiography("");
	}, [reanalyzingCharacterId, newBiography, novelId, updateCharacter]);

	// 关闭重新分析弹窗
	const handleCloseReanalyzeModal = useCallback(() => {
		setShowReanalyzeModal(false);
		setReanalyzeMinimized(false);
		setReanalyzingCharacterId(null);
		setOldBiography("");
		setNewBiography("");
		setReanalyzeError(null);
	}, []);

	// AI生成音色设计
	const handleGenerateVoiceDesign = useCallback(async () => {
		if (!editForm.name) return;
		
		setIsGeneratingVoiceDesign(true);
		try {
			const result = await generateVoiceDesign({
				name: editForm.name,
				gender: editForm.gender || "other",
				age: editForm.age,
				role: editForm.role,
				notes: editForm.notes,
			}, aiConfig);
			
			setEditForm(prev => ({
				...prev,
				voiceDesignPrompt: result,
			}));
			
			useUIStore.getState().showToast("音色设计生成成功", "success");
		} catch (error) {
			logger.errorGeneric("生成音色设计失败", { error });
			useUIStore.getState().showToast("生成音色设计失败", "error");
		} finally {
			setIsGeneratingVoiceDesign(false);
		}
	}, [editForm.name, editForm.gender, editForm.age, editForm.role, editForm.notes, aiConfig]);

	const handleGenerateVoiceReference = useCallback(async () => {
		const characterId = editingId;
		const designPrompt = editForm.voiceDesignPrompt?.trim();
		if (!characterId) return;
		if (!designPrompt) {
			useUIStore.getState().showToast("请先填写音色设计描述", "warning");
			return;
		}

		voiceReferenceAbortRef.current?.abort();
		const controller = new AbortController();
		voiceReferenceAbortRef.current = controller;
		clearVoiceReferenceDraft();
		setIsGeneratingVoiceReference(true);
		// 强化性别与年龄约束：参考音频的文本与指令都要明确体现角色设定
		const { sampleText, instructions } = buildVoiceReferenceScript({
			name: editForm.name,
			gender: editForm.gender,
			age: editForm.age,
			designPrompt,
			dialect: editForm.dialect,
		});
		try {
			const audio = await synthesizeLocalSpeech(
				sampleText,
				{ ...ttsConfig, provider: "local", localEngine: "qwen3-voicedesign", localLanguage: "zh" },
				controller.signal,
				instructions,
			);
			if (controller.signal.aborted || voiceReferenceAbortRef.current !== controller) return;
			const url = URL.createObjectURL(new Blob([audio], { type: "audio/wav" }));
			setVoiceReferenceDraft({ characterId, audio, url });
		} catch (error) {
			if (controller.signal.aborted) return;
			logger.errorGeneric("[CharacterSettings] 生成角色参考音频失败", { error });
			const message = error instanceof Error ? error.message : String(error);
			useUIStore.getState().showToast(`生成参考音频失败：${message}`, "error");
		} finally {
			if (voiceReferenceAbortRef.current === controller) {
				voiceReferenceAbortRef.current = null;
				setIsGeneratingVoiceReference(false);
			}
		}
	}, [editingId, editForm.name, editForm.gender, editForm.age, editForm.voiceDesignPrompt, editForm.dialect, ttsConfig, clearVoiceReferenceDraft]);

	/** 用 MiMo 云端音色设计生成同款试听音频，转成 WAV 后复用同一套保留流程 */
	const handleGenerateVoiceReferenceMimo = useCallback(async () => {
		const characterId = editingId;
		const designPrompt = editForm.voiceDesignPrompt?.trim();
		if (!characterId) return;
		if (!designPrompt) {
			useUIStore.getState().showToast("请先填写音色设计描述", "warning");
			return;
		}

		voiceReferenceAbortRef.current?.abort();
		const controller = new AbortController();
		voiceReferenceAbortRef.current = controller;
		clearVoiceReferenceDraft();
		setIsGeneratingVoiceReferenceMimo(true);
		const { sampleText, instructions } = buildVoiceReferenceScript({
			name: editForm.name,
			gender: editForm.gender,
			age: editForm.age,
			designPrompt,
			dialect: editForm.dialect,
		});
		try {
			const audio = await synthesizeSpeechWithVoice(
				sampleText,
				{ ...ttsConfig, provider: "cloud", cloudVoiceMode: "voicedesign" },
				editForm.voice || ttsConfig.voice,
				instructions,
				undefined,
				controller.signal,
			);
			if (controller.signal.aborted || voiceReferenceAbortRef.current !== controller) return;
			// MiMo 返回 mp3，Base TTS 参考音频要求 WAV，先解码转码
			const wav = await decodeAudioToWav(audio);
			if (controller.signal.aborted || voiceReferenceAbortRef.current !== controller) return;
			const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
			setVoiceReferenceDraft({ characterId, audio: wav, url });
		} catch (error) {
			if (controller.signal.aborted) return;
			logger.errorGeneric("[CharacterSettings] MiMo 生成角色参考音频失败", { error });
			const message = error instanceof Error ? error.message : String(error);
			useUIStore.getState().showToast(`MiMo 生成参考音频失败：${message}`, "error");
		} finally {
			if (voiceReferenceAbortRef.current === controller) {
				voiceReferenceAbortRef.current = null;
				setIsGeneratingVoiceReferenceMimo(false);
			}
		}
	}, [editingId, editForm.name, editForm.gender, editForm.age, editForm.voiceDesignPrompt, editForm.dialect, editForm.voice, ttsConfig, clearVoiceReferenceDraft]);

	const handleKeepVoiceReference = useCallback(async () => {
		const draft = voiceReferenceDraft;
		if (!draft || draft.characterId !== editingId) return;
		setIsSavingVoiceReference(true);
		try {
			const path = await saveCharacterVoiceReference(novelId, draft.characterId, draft.audio);
			audioCache.clear();
			updateCharacter(novelId, draft.characterId, { localVoiceRefPath: path });
			setEditForm(prev => prev.id === draft.characterId ? { ...prev, localVoiceRefPath: path } : prev);
			setVoiceReferenceDraft(current => current?.url === draft.url ? null : current);
			useUIStore.getState().showToast("参考音频已保存，Base TTS 将优先使用", "success");
		} catch (error) {
			logger.errorGeneric("[CharacterSettings] 保存角色参考音频失败", { error });
			const message = error instanceof Error ? error.message : String(error);
			useUIStore.getState().showToast(`保存参考音频失败：${message}`, "error");
		} finally {
			setIsSavingVoiceReference(false);
		}
	}, [voiceReferenceDraft, editingId, novelId, updateCharacter]);

	const handleDiscardVoiceReference = useCallback(() => {
		clearVoiceReferenceDraft();
	}, [clearVoiceReferenceDraft]);

	// AI完善角色卡片所有信息
	const handleEnhanceCharacter = useCallback(async () => {
		if (!editForm.name) return;
		if (!aiConfig.apiKey || !aiConfig.baseURL) {
			useUIStore.getState().showToast("请先在设置中配置AI模型", "warning");
			return;
		}

		setIsEnhancingCharacter(true);
		let response = "";
		try {
			const existingInfo = {
				name: editForm.name,
				gender: editForm.gender || "other",
				role: editForm.role || "",
				age: editForm.age || "",
				identity: editForm.identity || "",
				socialStatus: editForm.socialStatus || "",
				personality: editForm.personality || "",
				appearance: editForm.appearance || "",
				background: editForm.background || "",
				characterArc: editForm.characterArc || "",
				notes: editForm.notes || "",
				voiceDesignPrompt: editForm.voiceDesignPrompt || "",
				dialect: editForm.dialect || "",
				aliases: editForm.aliases || [],
				relationTerms: editForm.relationTerms || [],
			};

			const systemPrompt = `你是一位资深小说角色设定专家。你的任务是根据角色已有的信息，对角色卡片中的各个字段进行完善和丰富，使角色更加立体鲜活。

## 要求
- 以现有信息为基础进行合理的扩展和丰富，不要编造与已有信息矛盾的内容
- 保持风格统一，语言简洁有力
- 角色类型(role)和性别(gender)字段保持原样不变
- 音色设计(voiceDesignPrompt)要结合角色性别、性格、身份等特征给出专业的声音描述
- 别称(aliases)和关系代称(relationTerms)保持为数组格式
- 如果某个字段已有内容，在其基础上进行丰富完善；如果为空，则根据其他信息合理补充
- 严格按照JSON格式输出，确保可以被JSON.parse解析

## 输出格式
输出一个JSON对象，包含以下字段（只输出JSON，不要markdown代码块标记）：
{
  "age": "年龄描述",
  "identity": "身份职业",
  "socialStatus": "社会地位",
  "personality": "核心性格",
  "appearance": "外貌特征",
  "background": "出身背景",
  "characterArc": "角色弧光",
  "notes": "备注/角色小传",
  "voiceDesignPrompt": "音色设计描述",
  "dialect": "方言",
  "aliases": ["别称1", "别称2"],
  "relationTerms": ["关系代称1", "关系代称2"]
}`;

			const userPrompt = `请根据以下角色现有信息，完善和丰富角色卡片中的各个字段：

\`\`\`json
${JSON.stringify(existingInfo, null, 2)}
\`\`\`

请输出完善后的完整JSON对象。`;

			const messages: ChatMessage[] = [
				{ role: "system", content: systemPrompt },
				{ role: "user", content: userPrompt },
			];

			const config = buildRequestConfig(aiConfig);

			response = await sendChatCompletion(messages, config);

			// 尝试从回复中提取JSON
			const parsed = extractJSON(response) as Record<string, unknown>;
			if (Object.keys(parsed).length === 0) {
				throw new Error("无法解析AI返回结果");
			}

			// 更新editForm，只更新AI返回的字段，保留name/gender/role不变
			setEditForm(prev => ({
				...prev,
				age: typeof parsed.age === "string" ? parsed.age : prev.age,
				identity: typeof parsed.identity === "string" ? parsed.identity : prev.identity,
				socialStatus: typeof parsed.socialStatus === "string" ? parsed.socialStatus : prev.socialStatus,
				personality: typeof parsed.personality === "string" ? parsed.personality : prev.personality,
				appearance: typeof parsed.appearance === "string" ? parsed.appearance : prev.appearance,
				background: typeof parsed.background === "string" ? parsed.background : prev.background,
				characterArc: typeof parsed.characterArc === "string" ? parsed.characterArc : prev.characterArc,
				notes: typeof parsed.notes === "string" ? parsed.notes : prev.notes,
				voiceDesignPrompt: typeof parsed.voiceDesignPrompt === "string" ? parsed.voiceDesignPrompt : prev.voiceDesignPrompt,
				dialect: typeof parsed.dialect === "string" ? parsed.dialect : prev.dialect,
				aliases: Array.isArray(parsed.aliases) ? parsed.aliases as string[] : prev.aliases,
				relationTerms: Array.isArray(parsed.relationTerms) ? parsed.relationTerms as string[] : prev.relationTerms,
			}));

			useUIStore.getState().showToast("角色卡片完善成功", "success");
		} catch (err) {
			logger.errorGeneric("角色卡片完善失败", { error: err }, "AI回复:", clipForLog(response));
			useUIStore.getState().showToast("角色卡片完善失败: " + (err instanceof Error ? err.message : String(err)), "error");
		} finally {
			setIsEnhancingCharacter(false);
		}
	}, [editForm, aiConfig]);

	// 播放备注
	const handlePlayNote = useCallback(async (character: CharacterInfo) => {
		if (!character.notes) return;
		
		// 如果正在播放当前角色的备注，停止播放
		if (playingNoteCharacterId === character.id) {
			// 停止播放
			if (audioRef.current) {
				audioRef.current.pause();
				audioRef.current = null;
			}
			if (cancelPlayRef.current) {
				cancelPlayRef.current();
				cancelPlayRef.current = null;
			}
			setPlayingNoteCharacterId(null);
			return;
		}
		
		// 停止之前的播放
		if (audioRef.current) {
			audioRef.current.pause();
			audioRef.current = null;
		}
		if (cancelPlayRef.current) {
			cancelPlayRef.current();
			cancelPlayRef.current = null;
		}
		
		setPlayingNoteCharacterId(character.id);
		
		let cancelled = false;
		cancelPlayRef.current = () => {
			cancelled = true;
		};
		
		try {
			// 本地可用时按角色资料选择引擎：有参考音频用 Base，否则用 VoiceDesign。
			const characterTtsConfig = isTauriRuntime()
				? {
					...ttsConfig,
					provider: "local" as const,
					localEngine: character.localVoiceRefPath ? "qwen3-base" as const : "qwen3-voicedesign" as const,
					localSpeakerRefPath: character.localVoiceRefPath || ttsConfig.localSpeakerRefPath,
				}
				: character.localVoiceRefPath
					? { ...ttsConfig, localSpeakerRefPath: character.localVoiceRefPath }
					: ttsConfig;
			// 确定使用的音色
			const voice = characterTtsConfig.provider === "external"
				? externalVoiceForGender(characterTtsConfig, character.gender)
				: character.voice || characterTtsConfig.voice || "冰糖";
			// 构建播放文本：角色名 + 备注
			const playText = `${character.name}。${character.notes}`;

			logger.tts("播放角色备注", { character: character.name, voice, engine: characterTtsConfig.provider === "local" ? characterTtsConfig.localEngine : characterTtsConfig.provider, text: playText.slice(0, 50) + "...", voiceDesign: !!character.voiceDesignPrompt });

			// 合成音频（支持音色设计与角色专属 Base 参考音频）
			const audioBuffer = await synthesizeSpeechWithVoice(playText, characterTtsConfig, voice, buildVoiceDesignInstruction(character));
			
			if (cancelled) {
				logger.tts("播放已取消", { character: character.name });
				return;
			}
			
			// 播放音频
			const blob = new Blob([audioBuffer]);
			const url = URL.createObjectURL(blob);
			const audio = new Audio();
			audioRef.current = audio;
			
			audio.onended = () => {
				URL.revokeObjectURL(url);
				setPlayingNoteCharacterId(null);
				audioRef.current = null;
			};
			
			audio.onerror = (e) => {
				URL.revokeObjectURL(url);
				logger.errorGeneric("播放备注失败", { error: e });
				setPlayingNoteCharacterId(null);
				audioRef.current = null;
			};
			
			audio.src = url;
			audio.load();
			audio.play().catch((error) => {
				logger.errorGeneric("开始播放失败", { error });
				setPlayingNoteCharacterId(null);
				audioRef.current = null;
			});
		} catch (error) {
			logger.errorGeneric("播放备注失败", { error });
			setPlayingNoteCharacterId(null);
		}
	}, [playingNoteCharacterId, ttsConfig]);

	// 主弹窗最小化后的悬浮窗信息
	let settingsFloatingInfo: {
		title: string;
		icon: ReactNode;
		status: "running" | "success" | "error";
		message: string;
		elapsed: number;
	} | null = null;
	if (settingsMinimized && minimizedSettingsTask) {
		if (minimizedSettingsTask === "worldbuilding") {
			const active = wbIsAnalyzing;
			settingsFloatingInfo = {
				title: "世界观分析",
				icon: <Icons.globe size={16} />,
				status: active ? "running" : wbAnalyzeError ? "error" : "success",
				message: active ? "正在分析整本小说提取世界观…" : wbAnalyzeError ?? "世界观分析完成",
				elapsed: wbAnalyzeLastElapsed,
			};
		} else {
			const copy = GRAPH_TASK_COPY[minimizedSettingsTask];
			const active = graphTaskActive && graphTask?.kind === minimizedSettingsTask;
			const error = graphTask?.kind === minimizedSettingsTask ? graphTask.error : null;
			settingsFloatingInfo = {
				title: copy.title,
				icon: minimizedSettingsTask === "generate"
					? <Icons.sparkle size={16} />
					: minimizedSettingsTask === "merge"
						? <Icons.combine size={16} />
						: <Icons.network size={16} />,
				status: active ? "running" : error ? "error" : "success",
				message: active ? copy.running : error ?? copy.success,
				elapsed: graphTaskElapsed,
			};
		}
	}

	return (<>
		<Dialog
			open={visible && !settingsMinimized}
			onClose={onClose}
			onMinimize={activeSettingsTask ? handleMinimizeSettings : undefined}
			minimizeLabel="最小化到悬浮窗"
			size="xl"
			className="char-dialog"
			bodyClassName="char-dialog-body"
			icon={<Icons.user size={16} />}
			title={
				<>
					<span>小说设置</span>
					{novelName && <span className="char-dialog-novel">《{novelName}》</span>}
				</>
			}
			footer={activeTab === "info" ? undefined : (
				<div className="char-actionbar">
					{activeTab === "list" && !showAddForm && (
						<div className="char-actionbar-right">
							<Button size="sm" variant="ghost" onClick={() => setShowAddForm(true)}>
								<Icons.userRoundPlus size={14} />
								<span>添加角色</span>
							</Button>
							<Button
								size="sm"
								variant="ghost"
								className={cn(isDragMode && "char-btn-on")}
								onClick={() => setIsDragMode(!isDragMode)}
								aria-pressed={isDragMode}
							>
								<Icons.listOrdered size={14} />
								<span>排序</span>
							</Button>
							<Button size="sm" variant="ghost" onClick={handleOpenMergeModal}>
								<Icons.combine size={14} />
								<span>合并</span>
							</Button>
							<Button size="sm" variant="ghost" onClick={() => setShowManageRelationsModal(true)}>
								<Icons.userRoundPen size={14} />
								<span>关系</span>
							</Button>
							<Button size="sm" variant="ghost" onClick={() => setShowEventModal(true)}>
								<Icons.list size={14} />
								<span>大事记</span>
							</Button>
							<Button size="sm" variant="ghost" onClick={handleExportCharacters} title="导出小说设置">
								<Icons.save size={14} />
								<span>导出</span>
							</Button>
							<Button
								size="sm"
								variant="ghost"
								onClick={handleImportCharacters}
								disabled={isImporting}
								title="导入小说设置"
							>
								{isImporting
									? <Icons.loader2 size={14} className="animate-spin" />
									: <Icons.import size={14} />}
								<span>{isImporting ? "导入中" : "导入"}</span>
							</Button>
							<Button
								size="sm"
								variant="ghost"
								onClick={() => {
									setAnalyzeUpdateOnly(false);
									setAnalyzeMinimized(false);
									setShowAnalyzeModal(true);
								}}
								disabled={isAnalyzing}
								title="AI 分析角色"
							>
								<Icons.sparkle size={14} />
								<span>AI 分析</span>
							</Button>
							<Button
								size="sm"
								variant="ghost"
								onClick={handleDetectCharacters}
								disabled={isDetecting}
								title="自动检测小说中未收录的角色"
							>
								{isDetecting
									? <Icons.loader2 size={14} className="animate-spin" />
									: <Icons.search size={14} />}
								<span>{isDetecting ? "检测中" : "检测"}</span>
							</Button>
						</div>
					)}

					{activeTab === "graph" && !showAddForm && (
						<div className="char-actionbar-right">
							<Button
								size="sm"
								variant="secondary"
								onClick={() => graphRef.current?.generateRelationships()}
								disabled={graphAIState.isGeneratingRelationships || characters.length < 2}
							>
								<Icons.sparkle size={12} />
								<span>
									{graphAIState.isGeneratingRelationships
										? `生成中… ${formatElapsedTime(graphAIState.generateElapsed)}`
										: "AI 生成关系"}
								</span>
							</Button>
							<Button
								size="sm"
								variant="secondary"
								onClick={() => graphRef.current?.mergeRelationships()}
								disabled={graphAIState.isMergingRelationships || relationships.length === 0}
								title="将现有关系发给 AI 梳理合并，替换现有关系"
							>
								<Icons.combine size={12} />
								<span>
									{graphAIState.isMergingRelationships
										? `梳理中… ${formatElapsedTime(graphAIState.mergeElapsed)}`
										: "AI 梳理关系"}
								</span>
							</Button>
							<Button
								size="sm"
								variant="secondary"
								onClick={() => graphRef.current?.aiDrawNodePositions()}
								disabled={graphAIState.isDrawingNodePositions || characters.length === 0}
								title="以主角与反派为两大中心，让 AI 自动绘制节点布局"
							>
								{graphAIState.isDrawingNodePositions
									? <Icons.loader2 size={12} className="animate-spin" />
									: <Icons.network size={12} />}
								<span>
									{graphAIState.isDrawingNodePositions
										? `绘制中… ${formatElapsedTime(graphAIState.drawElapsed)}`
										: "AI 绘制关系布局"}
								</span>
							</Button>
						</div>
					)}

					{activeTab === "worldbuilding" && !showAddForm && (
						<div className="char-actionbar-right">
							{wbEditMode ? (
								<>
									<Button size="sm" variant="ghost" onClick={() => { initWbForm(); setWbEditMode(false); }}>
										<Icons.x size={14} />
										<span>取消</span>
									</Button>
									<Button size="sm" variant="primary" onClick={handleWbSave}>
										<Icons.saveIcon size={14} />
										<span>保存</span>
									</Button>
								</>
							) : (
								<>
									<Button size="sm" variant="secondary" onClick={handleWbAnalyze} disabled={wbIsAnalyzing}>
										{wbIsAnalyzing
											? <Icons.loader2 size={14} className="animate-spin" />
											: <Icons.sparkle size={14} />}
										<span>
											{wbIsAnalyzing
												? `分析中… ${formatElapsedTime(wbAnalyzeElapsed)}`
												: "AI 分析"}
										</span>
									</Button>
									<Button size="sm" variant="ghost" onClick={() => { initWbForm(); setWbEditMode(true); }}>
										<Icons.edit size={14} />
										<span>编辑</span>
									</Button>
								</>
							)}
						</div>
					)}
				</div>
			)}
		>
			<div className="char-tabbar">
				<Segmented
					value={activeTab}
					onChange={(v) => setActiveTab(v as "info" | "list" | "graph" | "worldbuilding")}
					options={[
						{ value: "info", label: "小说信息", icon: <Icons.book size={14} /> },
						{ value: "list", label: "角色列表", icon: <Icons.list size={14} /> },
						{ value: "graph", label: "关系图谱", icon: <Icons.sparkle size={14} /> },
						{ value: "worldbuilding", label: "世界观", icon: <Icons.globe size={14} /> },
					]}
				/>
			</div>

			{activeTab === "info" && <NovelInfoSection key={novelId} novelId={novelId} />}

			{/* 小说更新提示：本次更新后尚未分析新加入角色的章节 */}
			{activeTab === "list" && !showAddForm && pendingCharacterTitles.length > 0 && !updateMark?.characterBannerDismissed && (
				<div className="char-update-banner">
					<div className="char-update-banner-text">
						<Icons.sparkle size={14} />
						<span>小说已更新，有 {pendingCharacterTitles.length} 章尚未分析新加入的角色</span>
					</div>
					<button
						type="button"
						className="char-update-banner-close"
						onClick={() => dismissCharacterUpdateBanner(novelId)}
						aria-label="关闭更新提示"
						title="关闭"
					>
						<Icons.x size={14} />
					</button>
					<Button
						size="sm"
						variant="secondary"
						onClick={() => {
							setAnalyzeUpdateOnly(true);
							setAnalyzeMinimized(false);
							setShowAnalyzeModal(true);
						}}
						disabled={isAnalyzing}
					>
						<Icons.brain size={14} />
						<span>分析更新内容</span>
					</Button>
				</div>
			)}

			{activeTab === "graph" && !showAddForm && (
				<div className="char-graph-wrap">
					<RelationshipGraph
						ref={graphRef}
						novelId={novelId}
						characters={characters}
						externalFocusedId={graphFocusedId}
						onFocusedChange={setGraphFocusedId}
						externalScale={graphScale}
						onScaleChange={setGraphScale}
						onAIStateChange={setGraphAIState}
					/>
				</div>
			)}
			{activeTab === "list" && showAddForm && (
				<div className="char-panel">
					<div className="char-panel-head">
						<span className="char-panel-title">
							<Icons.userRoundPlus size={14} />
							新建角色
						</span>
					</div>

					<div className="char-form">
						<div className="char-form-grid">
							<Field label="角色名">
								<Input
									value={editForm.name || ""}
									onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
									placeholder="请输入角色名"
								/>
							</Field>
							<Field label="性别">
								<Select
									value={editForm.gender || "other"}
									onChange={(v) => setEditForm({ ...editForm, gender: v as "male" | "female" | "other" })}
									options={GENDER_OPTIONS}
								/>
							</Field>
							<Field label="角色类型">
								<Select
									value={editForm.role || ""}
									onChange={(v) => setEditForm({ ...editForm, role: v ? (v as CharacterRole) : undefined })}
									options={ROLE_OPTIONS}
								/>
							</Field>
							<Field label="方言">
								<Select
									value={editForm.dialect || ""}
									onChange={(v) => setEditForm({ ...editForm, dialect: v })}
									options={dialectOptions}
								/>
							</Field>
						</div>

						<Field label="别名" hint="小说中提到该角色的其他名字，如：我、主角">
							<div className="char-tag-input-row">
								<Input
									value={newAlias}
									onChange={(e) => setNewAlias(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											addAlias();
										}
									}}
									placeholder="输入别称后按回车添加"
								/>
								<Button size="sm" onClick={addAlias} aria-label="添加别名">
									<Icons.plus size={14} />
								</Button>
							</div>
							{(editForm.aliases || []).length > 0 && (
								<div className="char-tags">
									{(editForm.aliases || []).map((alias, index) => (
										<span key={`${alias}-${index}`} className="char-tag">
											{alias}
											<button
												type="button"
												className="char-tag-remove"
												onClick={() => removeAlias(index)}
												aria-label={`移除别名 ${alias}`}
											>
												<Icons.x size={12} />
											</button>
										</span>
									))}
								</div>
							)}
						</Field>

						<Field label="关系称谓" hint="他人对该角色的称呼，如：老婆、师父">
							<div className="char-tag-input-row">
								<Input
									value={newRelationTerm}
									onChange={(e) => setNewRelationTerm(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											addRelationTerm();
										}
									}}
									placeholder="输入关系代称后按回车添加"
								/>
								<Button size="sm" onClick={addRelationTerm} aria-label="添加关系称谓">
									<Icons.plus size={14} />
								</Button>
							</div>
							{(editForm.relationTerms || []).length > 0 && (
								<div className="char-tags">
									{(editForm.relationTerms || []).map((term, index) => (
										<span key={`${term}-${index}`} className="char-tag char-tag--relation">
											{term}
											<button
												type="button"
												className="char-tag-remove"
												onClick={() => removeRelationTerm(index)}
												aria-label={`移除关系称谓 ${term}`}
											>
												<Icons.x size={12} />
											</button>
										</span>
									))}
								</div>
							)}
						</Field>

						<Field label="指定音色">
							<Select
								value={editForm.voice || ""}
								onChange={(v) => setEditForm({ ...editForm, voice: v })}
								options={[{ value: "", label: "自动选择" }, ...voiceOptions]}
							/>
						</Field>

						<Field label="备注">
							<Textarea
								value={editForm.notes || ""}
								onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
								placeholder="可选的备注信息"
								rows={3}
							/>
						</Field>

						<div className="char-form-footer">
							<Button variant="primary" onClick={handleAdd}>
								<Icons.plus size={14} />
								<span>添加</span>
							</Button>
							<Button
								variant="ghost"
								onClick={() => {
									setShowAddForm(false);
									setEditForm({ name: "", gender: "other", role: undefined, notes: "", voice: "", aliases: [], relationTerms: [] });
									setNewAlias("");
									setNewRelationTerm("");
								}}
							>
								取消
							</Button>
						</div>
					</div>
				</div>
			)}

					{/* 角色列表 */}
					{activeTab === "list" && characters.length > 0 && (
						<div className="config-section">
							<div className="section-label">
								<Icons.user size={14} />
								角色列表 ({visibleCharacters.length})
							</div>

							<div className="char-toolbar">
								<Input
									value={searchQuery}
									onChange={(e) => setSearchQuery(e.target.value)}
									placeholder="搜索角色名 / 别名 / 身份"
									aria-label="搜索角色"
								/>
								<Select
									value={genderFilter}
									onChange={setGenderFilter}
									options={[{ value: "", label: "全部性别" }, ...GENDER_OPTIONS]}
								/>
								<Select
									value={roleFilter}
									onChange={setRoleFilter}
									options={[{ value: "", label: "全部类型" }, ...ROLE_OPTIONS]}
								/>
							</div>

							{isDragMode ? (
								<CharacterSortingSection
									novelId={novelId}
									characters={characters}
									updateCharacter={updateCharacter}
								/>
							) : (
								<div>
									{visibleCharacters.map((char) => {
										const isExpanded = expandedCards.has(char.id);
										const isEditing = editingId === char.id;
										return (
											<div key={char.id} className={`character-card-list-item${isEditing ? " editing" : ""}`}>
												<CharacterCard
													character={char}
													isExpanded={isExpanded}
													isEditing={isEditing}
													isReanalyzing={isReanalyzing && reanalyzingCharacterId === char.id}
													playingNoteId={playingNoteCharacterId}
													voiceOptions={voiceOptions}
													allEvents={allEvents}
													onToggleExpand={() => {
														if (isEditing) {
															cancelEdit();
														} else {
															toggleCardExpand(char.id);
														}
													}}
													onEdit={() => startEdit(char)}
													onDelete={() => handleDelete(char.id)}
													onReanalyzeBiography={() => handleReanalyzeBiography(char)}
													onPlayNote={() => handlePlayNote(char)}
												>
													{isEditing && (
														<div ref={editFormRef}>
															<CharacterEditForm
															editForm={editForm}
															voiceOptions={voiceOptions}
															dialectOptions={dialectOptions}
															newAlias={newAlias}
															newRelationTerm={newRelationTerm}
															isGeneratingVoiceDesign={isGeneratingVoiceDesign}
															isGeneratingVoiceReference={isGeneratingVoiceReference}
															isGeneratingVoiceReferenceMimo={isGeneratingVoiceReferenceMimo}
															isSavingVoiceReference={isSavingVoiceReference}
															voiceReferencePreviewUrl={voiceReferencePreviewUrl}
															isEnhancingCharacter={isEnhancingCharacter}
															onFormChange={setEditForm}
															onNewAliasChange={setNewAlias}
															onNewRelationTermChange={setNewRelationTerm}
															onAddAlias={addAlias}
															onRemoveAlias={removeAlias}
															onClearAllAliases={clearAllAliases}
															onAddRelationTerm={addRelationTerm}
															onRemoveRelationTerm={removeRelationTerm}
															onClearAllRelationTerms={clearAllRelationTerms}
															onSave={saveEdit}
															onCancel={cancelEdit}
															onGenerateVoiceDesign={handleGenerateVoiceDesign}
															onGenerateVoiceReference={handleGenerateVoiceReference}
															onGenerateVoiceReferenceMimo={handleGenerateVoiceReferenceMimo}
															onKeepVoiceReference={handleKeepVoiceReference}
															onDiscardVoiceReference={handleDiscardVoiceReference}
															onEnhanceCharacter={handleEnhanceCharacter}
															onShowEventModal={() => setShowEventModal(true)}
														/>
														</div>
													)}
												</CharacterCard>
											</div>
										);
									})}
								</div>
							)}
						</div>
				)}

				{/* 世界观 */}
				{activeTab === "worldbuilding" && (
					<WorldbuildingSection
						novelId={novelId}
						editMode={wbEditMode}
						analyzeError={wbAnalyzeError}
						form={wbForm}
						onFormChange={setWbForm}
					/>
				)}

				{/* 空状态 */}
				{activeTab === "list" && characters.length === 0 && !showAddForm && (
					<div className="char-empty">
						<Icons.user size={24} />
						<p>还没有添加角色</p>
						<p>点击下方「添加」创建第一个角色</p>
					</div>
				)}
			</Dialog>

		{settingsMinimized && settingsFloatingInfo && (
			<TaskFloatingWindow
				title={settingsFloatingInfo.title}
				icon={settingsFloatingInfo.icon}
				status={settingsFloatingInfo.status}
				message={settingsFloatingInfo.message}
				elapsed={settingsFloatingInfo.elapsed}
				onRestore={handleRestoreSettings}
			/>
		)}

		{/* 检测到的新角色弹窗 */}
		{showDetectModal && (
		<Dialog
			open
			onClose={() => setShowDetectModal(false)}
			size="lg"
			icon={<Icons.user size={16} />}
			title="检测到的角色"
			headerExtra={
				<div className="detect-search-wrapper">
					<input
						type="text"
						className="detect-search-input"
						placeholder="搜索角色名称..."
						value={detectSearchQuery}
						onChange={(e) => setDetectSearchQuery(e.target.value)}
					/>
					{detectSearchQuery && (
						<button
							className="detect-search-clear"
							onClick={() => setDetectSearchQuery("")}
						>
							×
						</button>
					)}
				</div>
			}
			footer={
				<>
					<Button variant="secondary" onClick={() => setShowDetectModal(false)}>
						取消
					</Button>
					<Button
						variant="primary"
						onClick={handleAddSelectedCharacters}
						disabled={Object.values(detectedSelections).filter(s => s.selected && (s.action === 'new' || !!s.mergeTargetId)).length === 0}
					>
						确认添加
					</Button>
				</>
			}
		>
					<div className="detection-header-row">
							<button
								className="select-all-btn"
								onClick={() => handleToggleAll(true)}
							>
								全选
							</button>
							<button
								className="select-none-btn"
								onClick={() => handleToggleAll(false)}
							>
								取消全选
							</button>
							<span className="char-muted">
								{(() => {
									const filtered = detectedCharacters.filter(c => c.name.includes(detectSearchQuery));
									return detectSearchQuery
										? `找到 ${filtered.length} 个匹配 "${detectSearchQuery}" 的角色`
										: `从小说中检测到 ${detectedCharacters.length} 个可能的新角色，请选择操作`;
								})()}
							</span>
						</div>
						<div className="detected-characters-list">
							{detectedCharacters
								.filter(char => char.name.includes(detectSearchQuery))
								.map(char => {
								const selection = detectedSelections[char.name];
								if (!selection) return null;
								return (
									<div key={char.name} className="detected-character-item">
										<div className="detected-character-main">
											<label className="detected-character-label">
												<input
													type="checkbox"
													checked={selection.selected}
													onChange={(e) => {
														setDetectedSelections(prev => ({
															...prev,
															[char.name]: {
																...prev[char.name],
																selected: e.target.checked,
															},
														}));
													}}
												/>
												<span className="character-name">{char.name}</span>
												<span className="character-freq">出现 {char.frequency} 次</span>
												<span className="character-confidence" title={`置信度: ${(char.confidence * 100).toFixed(1)}%`}>
													{(char.confidence * 100).toFixed(0)}%
												</span>
											</label>
										</div>
										{selection.selected && (
											<div className="detected-character-actions">
												<div className="action-radios">
													<label className="action-radio">
														<input
															type="radio"
															name={`action-${char.name}`}
															checked={selection.action === 'new'}
															onChange={() => {
																setDetectedSelections(prev => ({
																	...prev,
																	[char.name]: {
																		...prev[char.name],
																		action: 'new',
																	},
																}));
															}}
														/>
														<span>新增角色</span>
													</label>
													<label className="action-radio">
														<input
															type="radio"
															name={`action-${char.name}`}
															checked={selection.action === 'alias'}
															onChange={() => {
																setDetectedSelections(prev => ({
																	...prev,
																	[char.name]: {
																		...prev[char.name],
																		action: 'alias',
																	},
																}));
															}}
														/>
														<span>添加为别名</span>
													</label>
													<label className="action-radio">
														<input
															type="radio"
															name={`action-${char.name}`}
															checked={selection.action === 'relation'}
															onChange={() => {
																setDetectedSelections(prev => ({
																	...prev,
																	[char.name]: {
																		...prev[char.name],
																		action: 'relation',
																	},
																}));
															}}
														/>
														<span>添加为代称</span>
													</label>
												</div>
												{(selection.action === 'alias' || selection.action === 'relation') && (
													<div className="merge-target-select">
														<Select
															value={selection.mergeTargetId || ''}
															onChange={(value) => {
																setDetectedSelections(prev => ({
																	...prev,
																	[char.name]: {
																		...prev[char.name],
																		mergeTargetId: value || undefined,
																	},
																}));
															}}
															options={[
																{ value: "", label: "选择目标角色" },
																...characters.map(c => ({ value: c.id, label: c.name }))
															]}
														/>
													</div>
												)}
											</div>
										)}
										{char.evidence.length > 0 && (
											<div className="character-contexts">
												{char.evidence.map((ctx, i) => (
													<div key={i} className="context-item">{ctx}</div>
												))}
											</div>
										)}
										<div className="detected-character-quick-actions">
											<button
												className="quick-btn quick-skip"
												onClick={() => {
													setDetectedCharacters(prev => prev.filter(c => c.name !== char.name));
													setDetectedSelections(prev => {
														const newSelections = { ...prev };
														delete newSelections[char.name];
														return newSelections;
													});
												}}
											>
												跳过
											</button>
											<button
												className="quick-btn quick-ignore"
												onClick={() => {
													addIgnoredCharacterName(novelId, char.name);
													setDetectedCharacters(prev => prev.filter(c => c.name !== char.name));
													setDetectedSelections(prev => {
														const newSelections = { ...prev };
														delete newSelections[char.name];
														return newSelections;
													});
												}}
											>
												忽略
											</button>
											<button
												className="quick-btn quick-add"
												onClick={() => {
													addCharacter(novelId, {
														name: char.name,
														gender: "other",
														notes: `自动检测到 ${char.frequency} 次，置信度 ${(char.confidence * 100).toFixed(1)}%\n` +
														       `依据：${char.evidence?.join('; ') || '无'}`,
														voice: "",
														aliases: [],
														relationTerms: [],
													});
													setDetectedCharacters(prev => prev.filter(c => c.name !== char.name));
													setDetectedSelections(prev => {
														const newSelections = { ...prev };
														delete newSelections[char.name];
														return newSelections;
													});
												}}
											>
												确认添加
											</button>
										</div>
									</div>
								);
							})}
						</div>
		</Dialog>
		)}

		{/* AI分析角色弹窗 */}
		{showAnalyzeModal && (<>
		<Dialog
			open={visible && !analyzeMinimized}
			onClose={() => {
				if (!isAnalyzing) {
					setAnalyzeMinimized(false);
					setShowAnalyzeModal(false);
				}
			}}
			onMinimize={isAnalyzing ? () => setAnalyzeMinimized(true) : undefined}
			minimizeLabel="最小化到悬浮窗"
			size="lg"
			icon={<Icons.sparkles size={16} />}
			title="AI 角色分析"
			closeOnOverlayClick={!isAnalyzing}
			footer={
				isAnalyzing ? (
					<Button
						variant="secondary"
						onClick={() => {
							setIsAnalyzing(false);
							setAnalyzeMinimized(false);
							setShowAnalyzeModal(false);
						}}
					>
						取消分析
					</Button>
				) : (
					<>
						<Button
							variant="secondary"
							onClick={() => {
								setAnalyzeMinimized(false);
								setShowAnalyzeModal(false);
							}}
						>
							<Icons.close size={16} />
							关闭
						</Button>
						<Button variant="primary" onClick={handleAnalyzeCharacters}>
							<Icons.sparkle size={16} />
							开始分析
						</Button>
					</>
				)
			}
		>
						{analyzeError && (
							<div className="char-alert-error">
								<strong>分析失败</strong>
								<p>{analyzeError}</p>
							</div>
						)}
						{isAnalyzing ? (
							<div className="analyze-progress-container">
								<div className="analyze-icon-wrapper">
									<Icons.sparkle size={40} className="analyze-icon animate-pulse" />
									<div className="analyze-icon-ring"></div>
								</div>
								<p className="analyze-title">{analyzeProgress.phase === "knowledge" ? "正在识别小说" : "正在分析小说内容"}</p>
								<p className="analyze-subtitle">
									{analyzeProgress.phase === "knowledge"
										? "先根据书名询问模型是否已知角色，不认识再回退全文分析..."
										: analyzeProgress.phase === "analyze"
											? "逐段分析角色信息与关系..."
											: "综合整合角色档案..."}
								</p>
								{analyzeProgress.phase !== "knowledge" && (
									<>
										<div className="analyze-progress-bar">
											<div
												className="analyze-progress-fill"
												style={{
													width: analyzeProgress.total > 0
														? `${(analyzeProgress.current / analyzeProgress.total) * 100}%`
														: '0%'
												}}
											/>
										</div>
										<div className="analyze-progress-info">
											<span className="analyze-batch">
												<Icons.list size={14} />
												{analyzeProgress.phase === "analyze" ? "分析" : "综合"} {analyzeProgress.current} / {analyzeProgress.total}
											</span>
											<span className="analyze-percent">
												{analyzeProgress.total > 0
													? Math.round((analyzeProgress.current / analyzeProgress.total) * 100)
													: 0}%
											</span>
										</div>
									</>
								)}
								<p className="analyze-hint">
									<Icons.clock size={12} />
									{analyzeProgress.phase === "knowledge" ? "识别结果未知时会自动回退全文分析" : "预计需要几分钟，请勿关闭应用"}
								</p>
								<p className="analyze-percent">
									已耗时 {formatElapsedTime(analyzeElapsed)}
								</p>
							</div>
						) : (
							<div className="analyze-intro">
								{analyzeUpdateOnly ? (
									<p className="analyze-lead">
										将仅分析本次小说更新后新增或变更的 {pendingCharacterTitles.length} 章内容，从中识别新加入的角色及关系；已存在的角色不会被重复添加。
									</p>
								) : (
									<p className="analyze-lead">
										开始后会先根据小说名称让 AI 判断是否已知该作品；已知则直接生成角色档案，未知再自动分批分析整本小说。
									</p>
								)}
								<div className="analyze-features">
									<p className="analyze-features-title">
										<Icons.list size={14} />
										功能特点
									</p>
									<ul className="analyze-features-list">
										{[
											"自动识别小说中的主要角色及配角",
											"提取角色性别、类别、外貌、性格、背景描述",
											"识别角色别称、代称",
											"分析角色之间的关系及称呼方式",
											"提取角色音色设计描述",
											"提取角色大事件经历",
											"跳过已有角色，仅新增未识别的角色",
											"分批处理，支持 1M+ 字符的超大文本",
										].map((feature) => (
											<li key={feature} className="analyze-feature-item">
												<Icons.check size={14} className="analyze-feature-icon" />
												<span>{feature}</span>
											</li>
										))}
									</ul>
								</div>
								<div className="analyze-note">
									<Icons.info size={16} className="analyze-note-icon" />
									<span>分析完成后如有未匹配的关系，可手动整理归属；已识别过的角色不会被重复添加。</span>
								</div>
							</div>
						)}
		</Dialog>
		{analyzeMinimized && (
			<TaskFloatingWindow
				title="AI 角色分析"
				icon={<Icons.sparkles size={16} />}
				status={isAnalyzing ? "running" : analyzeError ? "error" : "success"}
				message={isAnalyzing
					? analyzeProgress.phase === "knowledge"
						? "正在识别小说，识别不到将回退全文分析…"
						: analyzeProgress.phase === "analyze"
							? "正在逐段分析角色信息与关系…"
							: "正在综合整合角色档案…"
					: analyzeError ?? "角色分析完成"}
				progress={isAnalyzing && analyzeProgress.phase !== "knowledge" ? analyzeProgress : undefined}
				elapsed={analyzeLastElapsed}
				onRestore={() => {
					setAnalyzeMinimized(false);
					onReopen?.();
				}}
			/>
		)}
		</>)}

		{/* 角色合并弹窗 */}
		{showMergeModal && (
		<Dialog
			open
			onClose={() => setShowMergeModal(false)}
			size="lg"
			icon={<Icons.combine size={16} />}
			title={mergeMode === "select" ? "选择要合并的角色" : "配置合并结果"}
			footer={
				mergeMode === "select" ? (
					<>
						<Button variant="secondary" onClick={() => setShowMergeModal(false)}>
							取消
						</Button>
						<Button
							variant="primary"
							onClick={handleProceedToMergeConfig}
							disabled={selectedForMerge.length < 2}
						>
							下一步 ({selectedForMerge.length}个)
						</Button>
					</>
				) : undefined
			}
		>
					{mergeMode === "select" ? (
						<div className="merge-select-mode">
							<p className="merge-hint">请选择至少2个角色进行合并：</p>
							<div className="merge-character-list">
								{sortedCharacters.map((char) => (
									<label
										key={char.id}
										className={`merge-character-item ${selectedForMerge.includes(char.id) ? 'selected' : ''}`}
									>
										<input
											type="checkbox"
											checked={selectedForMerge.includes(char.id)}
											onChange={() => handleToggleMergeSelection(char.id)}
										/>
										<span className="merge-char-name">{char.name}</span>
										<span className="merge-char-role">
											{char.role ? (
												char.role === "protagonist" ? "男主" :
												char.role === "heroine" ? "女主" :
												char.role === "antagonist" ? "反派" :
												char.role === "supportingMale" ? "男配" :
												char.role === "supportingFemale" ? "女配" :
												char.role === "mentor" ? "导师" :
												char.role === "rival" ? "对手" :
												char.role === "loveInterest" ? "爱慕对象" :
												char.role === "family" ? "家人" :
												char.role === "friend" ? "朋友" : "NPC"
											) : "未设置"}
										</span>
									</label>
								))}
							</div>
						</div>
					) : (
						<MergeConfigPanel
							sourceChars={mergeSourceChars}
							onExecute={handleExecuteMerge}
							onBack={() => setMergeMode("select")}
						/>
					)}
		</Dialog>
		)}

		{/* 手动整理关系弹窗 */}
		{showOrganizeRelationsModal && (
		<Dialog
			open
			onClose={() => setShowOrganizeRelationsModal(false)}
			size="lg"
			icon={<Icons.list size={16} />}
			title="手动整理关系"
			footer={
				<>
					<Button variant="secondary" onClick={() => setShowOrganizeRelationsModal(false)}>
						关闭
					</Button>
					<Button
						variant="primary"
						onClick={() => {
							useUIStore.getState().showToast(`成功添加 ${skippedRelationships.length} 条关系`, "success");
							setShowOrganizeRelationsModal(false);
						}}
						disabled={skippedRelationships.length === 0}
					>
						完成 ({skippedRelationships.length})
					</Button>
				</>
			}
		>
					{skippedRelationships.length === 0 ? (
						<p className="char-muted char-empty">没有需要整理的关系</p>
					) : (
						<div className="organize-relations-list">
							{skippedRelationships.map((rel) => (
								<OrganizeRelationItem
									key={rel.id}
									rel={rel}
									characters={characters}
									novelId={novelId}
									onAdded={() => {
										setSkippedRelationships(prev => prev.filter((item) => item.id !== rel.id));
									}}
								/>
							))}
						</div>
					)}
		</Dialog>
		)}

		{/* 关系管理弹窗 */}
		{showManageRelationsModal && (
		<Dialog
			open
			onClose={() => setShowManageRelationsModal(false)}
			size="lg"
			icon={<Icons.combine size={16} />}
			title="管理关系"
			footer={
				<Button variant="secondary" onClick={() => setShowManageRelationsModal(false)}>
					关闭
				</Button>
			}
		>
						<div className="char-relation-toolbar">
							<div className="char-relation-toolbar-row">
								<label htmlFor="relation-filter-character">查看角色的关系</label>
								<Select
									value={selectedCharacterForRelations || ""}
									onChange={(v) => setSelectedCharacterForRelations(v || null)}
									className="relation-filter-select"
									options={[
										{ value: "", label: "查看所有角色关系" },
										...characters.map((char) => ({ value: char.id, label: char.name })),
									]}
								/>
							</div>
							<div className="char-relation-toolbar-row">
								<label htmlFor="only-unknown-rel">只显示未知角色关系</label>
								<Switch
									id="only-unknown-rel"
									checked={showOnlyUnknown}
									onCheckedChange={setShowOnlyUnknown}
								/>
							</div>
						</div>
						{(() => {
							let filteredRels = showOnlyUnknown
								? relationships.filter(rel => {
									const sourceChar = characters.find(c => c.id === rel.sourceId);
									const targetChar = characters.find(c => c.id === rel.targetId);
									return !sourceChar || !targetChar;
								})
								: relationships;

							if (selectedCharacterForRelations) {
								filteredRels = filteredRels.filter(rel => 
									rel.sourceId === selectedCharacterForRelations || rel.targetId === selectedCharacterForRelations
								);
							}
							
							return filteredRels.length === 0
								? <p className="char-muted char-empty">暂无关系，请通过AI分析或关系图谱添加</p>
								: (
									<div className="manage-relations-list">
										{filteredRels.map((rel) => {
											const sourceChar = characters.find(c => c.id === rel.sourceId);
											const targetChar = characters.find(c => c.id === rel.targetId);
											
											let displayNicknames: string[] = [];
											
											if (selectedCharacterForRelations) {
												const isSource = rel.sourceId === selectedCharacterForRelations;
												if (isSource) {
													displayNicknames = rel.sourceNickname;
												} else {
													displayNicknames = rel.targetNickname;
												}
											}
											
											logger.debug("[关系列表] relId:", rel.id, "sourceId:", rel.sourceId, "targetId:", rel.targetId, "源角色:", sourceChar?.name || "未知", "目标角色:", targetChar?.name || "未知");
											return (
										<div key={rel.id} className="manage-relation-item">
											<div className="manage-relation-info">
												<div className="manage-relation-avatar">
													<div className={`avatar-circle-sm ${(selectedCharacterForRelations ? characters.find(c => c.id === selectedCharacterForRelations) : sourceChar)?.gender || "other"}`}>
														{(selectedCharacterForRelations ? characters.find(c => c.id === selectedCharacterForRelations) : sourceChar)?.name.charAt(0) || "?"}
													</div>
												</div>
												<div className="manage-relation-details">
													<div className="manage-relation-names">
														{selectedCharacterForRelations ? (
															<>
																<span className="relation-name">{characters.find(c => c.id === selectedCharacterForRelations)?.name || "未知"}</span>
																<span className="relation-arrow">
																	<Icons.chevronRight size={14} />
																	<span className="relation-type-badge">
																		{rel.relationType?.[0] || "其他"}
																	</span>
																	<Icons.chevronRight size={14} />
																</span>
																<span className="relation-name">{
																	(rel.sourceId === selectedCharacterForRelations ? targetChar : sourceChar)?.name || "未知"
																}</span>
															</>
														) : (
															<>
																<span className="relation-name">{sourceChar?.name || "未知"}</span>
																<span className="relation-arrow">
																	<Icons.chevronRight size={14} />
																	<span className="relation-type-badge">
																		{rel.relationType?.[0] || "其他"}
																	</span>
																	<Icons.chevronRight size={14} />
																</span>
																<span className="relation-name">{targetChar?.name || "未知"}</span>
															</>
														)}
													</div>
													<div className="manage-relation-nicknames">
														{selectedCharacterForRelations ? (
															displayNicknames?.map((nick, i) => (
																<span key={i} className="nickname-badge">{nick}</span>
															))
														) : (
															<>
																{rel.sourceNickname?.map((nick, i) => (
																	<span key={i} className="nickname-badge">{nick}</span>
																))}
																{rel.targetNickname?.map((nick, i) => (
																	<span key={i} className="nickname-badge">{nick}</span>
																))}
															</>
														)}
													</div>
												</div>
											</div>
											<div className="manage-relation-actions">
												<button
													className="relation-action-btn"
													onClick={() => {
														let validSourceId = rel.sourceId;
														let validTargetId = rel.targetId;
														
														if (!characters.find(c => c.id === rel.sourceId)) {
															validSourceId = characters[0]?.id || "";
														}
														if (!characters.find(c => c.id === rel.targetId)) {
															validTargetId = characters[0]?.id || "";
														}
														if (validSourceId === validTargetId && characters.length > 1) {
															validTargetId = characters[1]?.id || "";
														}
														
														setRelationForm({
															sourceId: validSourceId,
															targetId: validTargetId,
															relationType: [...(rel.relationType || [])],
															customRelationType: "",
															sourceNickname: [...(rel.sourceNickname || [])],
															targetNickname: [...(rel.targetNickname || [])],
															newSourceNickname: "",
															newTargetNickname: "",
														});
														setEditingRelation({ ...rel, sourceId: validSourceId, targetId: validTargetId });
													}}
													title="编辑"
												>
													<Icons.edit size={14} />
												</button>
												<button
													className="relation-action-btn danger"
													onClick={() => {
														setConfirmModal({
															show: true,
															title: "删除关系",
															message: "确定要删除这条关系吗？",
															danger: true,
															onConfirm: () => {
																removeRelationship(novelId, rel.id);
																setConfirmModal(p => ({ ...p, show: false }));
															},
														});
													}}
													title="删除"
												>
													<Icons.trash2 size={14} />
												</button>
											</div>
										</div>
									);
										})}
									</div>
								);
						})()}
		</Dialog>
		)}

		{/* 编辑关系弹窗 */}
		{editingRelation && (
		<Dialog
			open
			onClose={() => setEditingRelation(null)}
			size="lg"
			icon={<Icons.edit size={16} />}
			title="编辑关系"
			footerAlign="between"
			footer={
				<>
					<div className="char-footer-group">
						{editingRelation && (
							<Button
								variant="danger"
								onClick={() => {
									setConfirmModal({
										show: true,
										title: "删除关系",
										message: "确定要删除这条关系吗？",
										danger: true,
										onConfirm: () => {
											removeRelationship(novelId, editingRelation.id);
											setEditingRelation(null);
											setConfirmModal(p => ({ ...p, show: false }));
										},
									});
								}}
							>
								删除
							</Button>
						)}
						{/* 合并角色：将其他角色的关系合并到当前源角色 */}
						<Button
							variant="secondary"
							onClick={() => {
								setMergeSourceId(relationForm.sourceId);
								setShowMergeCharSelect(true);
							}}
							disabled={!relationForm.sourceId}
							title="将另一个角色的所有关系合并到当前源角色，并删除该角色"
						>
							<Icons.combine size={14} />
							合并角色
						</Button>
					</div>
					<div className="char-footer-group">
						<Button variant="secondary" onClick={() => setEditingRelation(null)}>
							取消
						</Button>
						<Button
							variant="primary"
							onClick={() => {
								if (!relationForm.sourceId || !relationForm.targetId) {
									useUIStore.getState().showToast("请选择源角色和目标角色", "warning");
									return;
								}
								if (relationForm.sourceId === relationForm.targetId) {
									useUIStore.getState().showToast("源角色和目标角色不能相同", "warning");
									return;
								}
								if (relationForm.relationType.length === 0) {
									useUIStore.getState().showToast("请至少选择一种关系类型", "warning");
									return;
								}

								const finalRelationType = relationForm.relationType.includes("other") && relationForm.customRelationType
									? [...relationForm.relationType.filter(t => t !== "other"), relationForm.customRelationType as RelationType]
									: relationForm.relationType;

								const existingRels = getRelationshipsForNovel(novelId)?.filter(
									r => r.sourceId === relationForm.sourceId &&
									     r.targetId === relationForm.targetId &&
									     r.id !== editingRelation?.id
								) || [];

								if (existingRels.length > 0) {
									const mergedRelation = {
										sourceId: relationForm.sourceId,
										targetId: relationForm.targetId,
										relationType: [...new Set(finalRelationType.concat(...existingRels.map(r => r.relationType || [])))],
										sourceNickname: [...new Set(relationForm.sourceNickname.concat(...existingRels.flatMap(r => r.sourceNickname || [])))],
										targetNickname: [...new Set(relationForm.targetNickname.concat(...existingRels.flatMap(r => r.targetNickname || [])))],
									};

									existingRels.forEach(r => removeRelationship(novelId, r.id));
									updateRelationship(novelId, editingRelation!.id, mergedRelation);
									useUIStore.getState().showToast(`已合并 ${existingRels.length + 1} 条关系`, "success");
								} else {
									updateRelationship(novelId, editingRelation!.id, {
										sourceId: relationForm.sourceId,
										targetId: relationForm.targetId,
										relationType: finalRelationType,
										sourceNickname: relationForm.sourceNickname,
										targetNickname: relationForm.targetNickname,
									});
									useUIStore.getState().showToast("关系已更新", "success");
								}
								setEditingRelation(null);
							}}
						>
							保存
						</Button>
					</div>
				</>
			}
		>
						<div className="relation-form-section">
							<div className="form-field">
								<label>源角色</label>
								<Select
									value={relationForm.sourceId}
									onChange={(value) =>
										setRelationForm((prev) => ({ ...prev, sourceId: value }))
									}
									options={sortedCharacters.map((c) => ({ value: c.id, label: c.name }))}
								/>
							</div>

							<div className="form-field">
								<label>
									{getCharacterById(relationForm.sourceId)?.name || "源角色"}对{" "}
									{getCharacterById(relationForm.targetId)?.name || "目标角色"}的称呼
								</label>
								<div className="nickname-input-row">
									<Input
										type="text"
										value={relationForm.newSourceNickname}
										onChange={(e) =>
											setRelationForm((prev) => ({
												...prev,
												newSourceNickname: e.target.value,
											}))
										}
										onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddSourceNickname(setRelationForm))}
										placeholder="输入称呼后按回车"
									/>
									<button
										className="nickname-add-btn"
										onClick={() => handleAddSourceNickname(setRelationForm)}
										aria-label="添加来源方称呼"
										title="添加来源方称呼"
									>
										<Icons.plus size={14} />
									</button>
								</div>
								<div className="nickname-suggestions">
									{getSourceSuggestions(relationForm.newSourceNickname).map((s, i) => (
										<button
											key={i}
											className="nickname-suggestion"
											onClick={() => {
												setRelationForm((prev) => ({
													...prev,
													sourceNickname: [...prev.sourceNickname, s],
													newSourceNickname: "",
												}));
											}}
										>
											{s}
										</button>
									))}
								</div>
								{relationForm.sourceNickname.length > 0 && (
									<div className="nickname-tags">
										{relationForm.sourceNickname.map((nick, i) => (
											<span key={i} className="nickname-tag">
												{nick}
												<button
													type="button"
													className="remove-btn"
													onClick={() => handleRemoveSourceNickname(i, setRelationForm)}
												>
													×
												</button>
											</span>
										))}
									</div>
								)}
							</div>
						</div>

						<div className="relation-form-section">
							<div className="form-field">
								<label>目标角色</label>
								<Select
									value={relationForm.targetId}
									onChange={(value) =>
										setRelationForm((prev) => ({ ...prev, targetId: value }))
									}
									options={sortedCharacters.map((c) => ({ value: c.id, label: c.name }))}
								/>
							</div>

								<div className="form-field">
									<label>双人关系类型（可多选）</label>
								<div className="relation-type-checkboxes">
									{RELATION_TYPE_OPTIONS.map((opt) => (
										<label key={opt.value} className="relation-type-checkbox">
											<input
												type="checkbox"
												checked={relationForm.relationType.includes(opt.value)}
												onChange={() => {
													setRelationForm((prev) => {
														const current = prev.relationType;
														if (current.includes(opt.value)) {
															return { ...prev, relationType: current.filter((t) => t !== opt.value) };
														} else {
															return { ...prev, relationType: [...current, opt.value] };
														}
													});
												}}
											/>
											<span>{opt.label}</span>
										</label>
									))}
								</div>
								{relationForm.relationType.includes("other") && (
									<AutoResizeTextarea
										className="ui-textarea"
										placeholder="请输入自定义关系类型..."
										value={relationForm.customRelationType}
										onChange={(e) =>
											setRelationForm((prev) => ({ ...prev, customRelationType: e.target.value }))
										}
										rows={2}
										maxHeight={200}
									/>
								)}
							</div>

							<div className="form-field">
								<label>
									{getCharacterById(relationForm.targetId)?.name || "目标角色"}对{" "}
									{getCharacterById(relationForm.sourceId)?.name || "源角色"}的称呼
								</label>
								<div className="nickname-input-row">
									<Input
										type="text"
										value={relationForm.newTargetNickname}
										onChange={(e) =>
											setRelationForm((prev) => ({
												...prev,
												newTargetNickname: e.target.value,
											}))
										}
										onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddTargetNickname(setRelationForm))}
										placeholder="输入称呼后按回车"
									/>
									<button
										className="nickname-add-btn"
										onClick={() => handleAddTargetNickname(setRelationForm)}
										aria-label="添加目标方称呼"
										title="添加目标方称呼"
									>
										<Icons.plus size={14} />
									</button>
								</div>
								<div className="nickname-suggestions">
									{getTargetSuggestions(relationForm.newTargetNickname).map((s, i) => (
										<button
											key={i}
											className="nickname-suggestion"
											onClick={() => {
												setRelationForm((prev) => ({
													...prev,
													targetNickname: [...prev.targetNickname, s],
													newTargetNickname: "",
												}));
											}}
										>
											{s}
										</button>
									))}
								</div>
								{relationForm.targetNickname.length > 0 && (
									<div className="nickname-tags">
										{relationForm.targetNickname.map((nick, i) => (
											<span key={i} className="nickname-tag">
												{nick}
												<button
													type="button"
													className="remove-btn"
													onClick={() => handleRemoveTargetNickname(i, setRelationForm)}
												>
													×
												</button>
											</span>
										))}
									</div>
								)}
							</div>
						</div>
		</Dialog>
		)}

		{/* 合并角色选择弹窗 */}
		{showMergeCharSelect && mergeSourceId && (
		<Dialog
			open
			onClose={() => { setShowMergeCharSelect(false); setMergeSourceId(null); }}
			size="lg"
			icon={<Icons.combine size={16} />}
			title="合并角色关系"
		>
						<p className="character-merge-desc">
							选择要合并到「<strong className="character-merge-target">{characters.find(c => c.id === mergeSourceId)?.name}</strong>」的角色。
							该角色的所有关系将转移到目标角色，然后被删除。
						</p>
						<div className="character-merge-list">
							{sortedCharacters.filter(c => c.id !== mergeSourceId).map(c => {
								const relCount = (getRelationshipsForNovel(novelId) ?? []).filter(
									r => r.sourceId === c.id || r.targetId === c.id
								).length;
								return (
									<Button
										key={c.id}
										variant="secondary"
										className="character-merge-option"
										onClick={() => {
											setConfirmModal({
												show: true,
												title: "合并角色",
												message: `确定将「${c.name}」合并到「${characters.find(x => x.id === mergeSourceId)?.name}」吗？\n「${c.name}」的所有关系将转移，该角色将被删除。`,
												danger: true,
												onConfirm: () => {
													handleMergeCharacter(c.id, mergeSourceId);
													setShowMergeCharSelect(false);
													setMergeSourceId(null);
													setEditingRelation(null);
													setConfirmModal(p => ({ ...p, show: false }));
												},
											});
										}}
									>
										<span className="character-merge-name">
											<Icons.user size={14} />
											{c.name}
											{c.aliases && c.aliases.length > 0 && (
												<span className="character-merge-meta">
													（{c.aliases.slice(0, 3).join("、")}{c.aliases.length > 3 ? "…" : ""}）
												</span>
											)}
										</span>
										<span className="character-merge-meta">
											{relCount} 条关系
										</span>
									</Button>
								);
							})}
						</div>
		</Dialog>
		)}

		{/* 导出结果弹窗 */}
		{exportModal.show && (
		<Dialog
			open
			onClose={() => setExportModal({ ...exportModal, show: false })}
			size="lg"
			icon={<Icons.checkCircle size={16} />}
			title="保存成功"
			footer={
				<>
					<Button
						variant="secondary"
						onClick={() => setExportModal({ ...exportModal, show: false })}
					>
						关闭
					</Button>
					<Button
						variant="primary"
						onClick={() => copyToClipboard(exportModal.dataStr)}
					>
						<Icons.copy size={16} />
						复制JSON数据
					</Button>
				</>
			}
		>
						<div className="char-export-info">
							<p><strong>文件名:</strong> <span className="copyable" onClick={() => copyToClipboard(exportModal.fileName)} title="点击复制文件名">{exportModal.fileName}</span></p>
							<p><strong>保存位置:</strong> <span className="char-break">Android/data/cn.helilab.proofreader/documents/characters/</span></p>
							<p><strong>角色数量:</strong> {exportModal.characterCount}个</p>
							<p><strong>关系数量:</strong> {exportModal.relationshipCount || 0}条</p>
						</div>
		</Dialog>
		)}

		{/* 重新分析角色小传弹窗 */}
		{showReanalyzeModal && (<>
		<Dialog
			open={visible && !reanalyzeMinimized}
			onClose={handleCloseReanalyzeModal}
			onMinimize={isReanalyzing ? () => setReanalyzeMinimized(true) : undefined}
			minimizeLabel="最小化到悬浮窗"
			size="lg"
			icon={<Icons.refreshCw size={16} />}
			title="重新分析角色小传"
			footer={
				!isReanalyzing && !reanalyzeError ? (
					<>
						<Button variant="secondary" onClick={handleCloseReanalyzeModal}>
							取消
						</Button>
						<Button
							variant="primary"
							onClick={handleReplaceBiography}
							disabled={!newBiography}
						>
							替换小传
						</Button>
					</>
				) : undefined
			}
		>
						{isReanalyzing ? (
							<div className="char-status-center">
								<span className="spinner large"></span>
								<p className="char-muted-strong">正在重新分析角色小传...</p>
								<p className="char-muted">
									已耗时 {formatElapsedTime(reanalyzeElapsed)}
								</p>
							</div>
						) : reanalyzeError ? (
							<div className="char-status-center">
								<Icons.alertCircle size={32} className="char-text-danger" />
								<p className="char-text-danger">{reanalyzeError}</p>
							</div>
						) : (
							<div className="char-reanalyze-sections">
								{/* 原小传 */}
								<div className="biography-section">
									<div className="biography-label">
										<Icons.history size={14} />
										<span>原角色小传</span>
									</div>
									<div className="biography-content">
										{oldBiography || <span className="char-muted italic">暂无小传</span>}
									</div>
								</div>

								{/* 分隔线 */}
								<div className="char-reanalyze-arrow">
									<div className="char-divider"></div>
									<Icons.chevronRight size={16} className="char-muted" />
									<div className="char-divider"></div>
								</div>

								{/* 新小传 */}
								<div className="biography-section">
									<div className="biography-label">
										<Icons.sparkles size={14} />
										<span>新角色小传</span>
									</div>
									<div className="biography-content new">
										{newBiography}
									</div>
								</div>
							</div>
						)}
		</Dialog>
		{reanalyzeMinimized && (
			<TaskFloatingWindow
				title="重新分析角色小传"
				icon={<Icons.refreshCw size={16} />}
				status={isReanalyzing ? "running" : reanalyzeError ? "error" : "success"}
				message={isReanalyzing ? "正在结合全文重写角色小传…" : reanalyzeError ?? "角色小传已重新生成"}
				elapsed={reanalyzeLastElapsed}
				onRestore={() => {
					setReanalyzeMinimized(false);
					onReopen?.();
				}}
			/>
		)}
		</>)}

		<ConfirmModal
			show={confirmModal.show}
			title={confirmModal.title}
			message={confirmModal.message}
			danger={confirmModal.danger}
			confirmText={confirmModal.confirmText}
			cancelText={confirmModal.cancelText}
			onConfirm={() => {
				confirmModal.onConfirm();
				setConfirmModal(prev => ({ ...prev, show: false }));
			}}
			onCancel={() => {
				if (confirmModal.onCancel) confirmModal.onCancel();
				else setConfirmModal(prev => ({ ...prev, show: false }));
			}}
		/>
		<NovelEventModal
			novelId={novelId}
			show={showEventModal}
			onClose={() => setShowEventModal(false)}
			onMinimizedChange={setEventMinimized}
			onRestore={onReopen}
		/>
	</>);
}
