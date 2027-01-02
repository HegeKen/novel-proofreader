import React, { useState, useCallback, useMemo, useRef, useEffect } from "react";
import { useCharacterStore } from "../stores/characterStore";
import { useNovelStore } from "../stores/novelStore";
import type { NovelEvent, CharacterInfo, Chapter } from "../types";
import { Icons } from "./Icons";
import { Dialog, Select, Button, IconButton, Input, Field, Checkbox } from "./ui";
import { useUIStore } from "../stores/uiStore";
import { useAIConfigStore } from "../stores/aiConfigStore";
import { useConfigStore } from "../stores/configStore";
import { generateNovelEvents, sendChatCompletion, extractJSON } from "../utils/aiClient";
import { logger, clipForLog } from "../utils/logger";
import { generateId } from "../utils/id";
import { useTaskElapsed } from "../hooks/useElapsedTime";
import { GenerationProgress } from "./GenerationProgress";
import { TaskFloatingWindow } from "./TaskFloatingWindow";
import { sendTaskNotification } from "../utils/notifications";
import { normalizeChapterTitle, parseChapterInfo, findMatchedChapter, normalizeEventChapter } from "../utils/chapterMatch";
import { findChaptersByTitles } from "../utils/novelUpdate";
import { AutoResizeTextarea } from "./AutoResizeTextarea";
import { ConfirmModal } from "./config/ConfirmModal";
import { useAvatarConfigStore } from "../stores/avatarConfigStore";
import { isAvatarServiceConfigured } from "../utils/avatarGenerator";
import { generateEventIllustration, findEventReferenceCandidates } from "../utils/eventIllustration";
import type { EventReferenceCandidate } from "../utils/eventIllustration";
import { splitChapters } from "../utils/chapterSplit";
import { loadNovelContent } from "../utils/fileExport";
import { loadNovelText, getNovelStorageKey } from "../utils/novelStorage";
import { isDiskPersistenceEnabled } from "../utils/diskPersistence";

interface NovelEventModalProps {
	novelId: string | null;
	show: boolean;
	onClose: () => void;
	/** 最小化状态变化（供父级在关闭设置弹窗后保活悬浮窗） */
	onMinimizedChange?: (minimized: boolean) => void;
	/** 点击悬浮窗恢复时的额外回调（如重新拉起宿主弹窗） */
	onRestore?: () => void;
}

interface EventFormData {
	title: string;
	description: string;
	timeOrder: number;
	chapterOrder: number;
	timeInfo: string;
	chapter: string;
	/** 所属分卷标题（无分卷时为空） */
	volume: string;
	involvedCharacterIds: string[];
}

const emptyForm: EventFormData = {
	title: "",
	description: "",
	timeOrder: 1,
	chapterOrder: 1,
	timeInfo: "",
	chapter: "",
	volume: "",
	involvedCharacterIds: [],
};

const EMPTY_CHAPTERS: Chapter[] = [];

interface EventEditFormContentProps {
	formData: EventFormData;
	setFormData: React.Dispatch<React.SetStateAction<EventFormData>>;
	characters: CharacterInfo[];
	chapters: Chapter[];
	toggleCharacter: (id: string) => void;
	getVolumeForChapter: (chapter: string) => string | null;
	onCancel: () => void;
	onSave: () => void;
}

/** 大事记编辑表单内容（新增/编辑共用） */
function EventEditFormContent({
	formData, setFormData, characters, chapters, toggleCharacter, getVolumeForChapter, onCancel, onSave,
}: EventEditFormContentProps) {
	const chapterVolume = formData.chapter ? getVolumeForChapter(formData.chapter) : null;
	return (
		<div className="event-form">
			<Field label="事件标题">
				<Input
					type="text"
					value={formData.title}
					onChange={(e) => setFormData({ ...formData, title: e.target.value })}
					placeholder="如：青云门拜师"
				/>
			</Field>
			<Field label="时间顺序">
				<Input
					type="number"
					className="event-input-narrow"
					value={formData.timeOrder}
					onChange={(e) =>
						setFormData({ ...formData, timeOrder: Math.max(1, parseInt(e.target.value) || 1) })
					}
					min={1}
				/>
			</Field>
			<Field label="章节顺序">
				<Input
					type="number"
					className="event-input-narrow"
					value={formData.chapterOrder}
					onChange={(e) =>
						setFormData({ ...formData, chapterOrder: Math.max(1, parseInt(e.target.value) || 1) })
					}
					min={1}
				/>
			</Field>
			<Field label="所属分卷">
				<Select
					value={formData.volume}
					onChange={(value) => setFormData({ ...formData, volume: value })}
					options={[
						{ value: "", label: "无分卷" },
						...chapters
							.filter((ch) => ch.isVolume)
							.map((vol) => ({ value: vol.title, label: vol.title })),
					]}
				/>
			</Field>
			<Field label="发生章节" hint={chapterVolume ? `所属分卷：${chapterVolume}` : undefined}>
				<Input
					type="text"
					value={formData.chapter}
					onChange={(e) => setFormData({ ...formData, chapter: e.target.value })}
					placeholder={formData.volume ? `如：${formData.volume} 中的章节名` : "如：第1章、第一章"}
				/>
			</Field>
			<Field label="时间信息">
				<Input
					type="text"
					value={formData.timeInfo}
					onChange={(e) => setFormData({ ...formData, timeInfo: e.target.value })}
					placeholder="如：三年后、清晨、某日傍晚"
				/>
			</Field>
			<Field label="事件描述">
				<AutoResizeTextarea
					className="ui-textarea"
					value={formData.description}
					onChange={(e) => setFormData({ ...formData, description: e.target.value })}
					placeholder="描述事件的具体经过..."
					rows={3}
				/>
			</Field>
			<Field label={`涉及角色（${formData.involvedCharacterIds.length} 个）`} className="event-characters-field">
				<div className="event-characters-list">
					{characters.length === 0 && (
						<span className="event-no-characters">暂无可选角色</span>
					)}
					{characters.map((ch) => (
						<label key={ch.id} className="event-character-item">
							<Checkbox
								checked={formData.involvedCharacterIds.includes(ch.id)}
								onCheckedChange={() => toggleCharacter(ch.id)}
							/>
							<span className="event-character-name">
								{ch.name}
								{ch.role && <span className="event-character-role">（{ch.role === "protagonist" ? "男主" : ch.role === "heroine" ? "女主" : ch.role === "antagonist" ? "反派" : ch.role === "supportingMale" ? "男配角" : ch.role === "supportingFemale" ? "女配角" : ch.role === "narrator" ? "旁白" : ch.role}）</span>}
							</span>
						</label>
					))}
				</div>
			</Field>
			<div className="event-edit-actions">
				<Button variant="secondary" onClick={onCancel}>
					<Icons.x size={14} />
					<span>取消</span>
				</Button>
				<Button variant="primary" onClick={onSave}>
					<Icons.saveIcon size={14} />
					<span>保存</span>
				</Button>
			</div>
		</div>
	);
}

/** 将 AI 请求异常映射为用户友好提示（操作名前缀可定制） */
function buildAIErrorMessage(action: string, error: unknown): string {
	const errorMessage = error instanceof Error ? error.message : `${action}失败`;
	if (errorMessage.includes("网络") || errorMessage.includes("network") || errorMessage.includes("fetch")) {
		return `${action}失败，请检查网络连接`;
	}
	if (errorMessage.includes("配置")) {
		return `${action}失败，请检查 AI 配置`;
	}
	if (errorMessage.includes("401")) {
		return `${action}失败，API Key 无效`;
	}
	if (errorMessage.includes("402")) {
		return `${action}失败，账户余额不足`;
	}
	if (errorMessage.includes("429")) {
		return `${action}失败，请求频率超限，请稍后重试`;
	}
	return `${action}失败：${errorMessage.slice(0, 50)}`;
}

export const NovelEventModal: React.FC<NovelEventModalProps> = ({
	novelId,
	show,
	onClose,
	onMinimizedChange,
	onRestore,
}) => {
	const novelEventsMap = useCharacterStore((s) => s.novelEvents);
	const storeEvents = useMemo(() => (novelId ? novelEventsMap[novelId] ?? [] : []), [novelEventsMap, novelId]);
	const addEvent = useCharacterStore((s) => s.addEvent);
	const updateEvent = useCharacterStore((s) => s.updateEvent);
	const removeEvent = useCharacterStore((s) => s.removeEvent);
	const novelCharactersMap = useCharacterStore((s) => s.novelCharacters);
	const characters = useMemo(() => (novelId ? novelCharactersMap[novelId] ?? [] : []), [novelCharactersMap, novelId]);

	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const storeChapters = useNovelStore((s) => s.chapters);
	// 非当前选中的小说（如从小说列表齿轮进入另一本小说的设置）：
	// store.chapters 属于当前选中的小说，需按 novelId 读取目标小说全文并切分章节
	// 异步结果携带小说 ID，避免在 effect 内同步清空状态或复用上一本小说的章节
	const [targetChaptersResult, setTargetChaptersResult] = useState<{
		novelId: string;
		chapters: Chapter[];
	} | null>(null);
	useEffect(() => {
		if (!novelId || novelId === currentNovelId) return;
		let cancelled = false;
		void (async () => {
			const targetNovel = useNovelStore.getState().novels.find((n) => n.id === novelId);
			if (!targetNovel) {
				if (!cancelled) setTargetChaptersResult({ novelId, chapters: [] });
				return;
			}
			let fullText = targetNovel.fullText;
			if (!fullText) {
				fullText =
					(await loadNovelContent(targetNovel.id, `${targetNovel.name}.txt`)) ||
					(isDiskPersistenceEnabled() ? "" : (await loadNovelText(getNovelStorageKey(targetNovel.name))) || "");
			}
			if (cancelled) return;
			setTargetChaptersResult({ novelId, chapters: fullText ? splitChapters(fullText) : [] });
		})().catch((err) => {
			logger.errorGeneric("[NovelEventModal]", "加载目标小说章节失败:", err);
			if (!cancelled) setTargetChaptersResult({ novelId, chapters: [] });
		});
		return () => {
			cancelled = true;
		};
	}, [novelId, currentNovelId]);
	const chapters = novelId && novelId !== currentNovelId
		? targetChaptersResult?.novelId === novelId ? targetChaptersResult.chapters : EMPTY_CHAPTERS
		: storeChapters;
	// 小说更新标记：记录本次更新后尚未分析大事记的章节
	const updateMark = useNovelStore((s) => (novelId ? s.novelUpdateMarks[novelId] : undefined));
	const removePendingEventChapters = useNovelStore((s) => s.removePendingEventChapters);
	const clearPendingEventChapters = useNovelStore((s) => s.clearPendingEventChapters);
	const dismissEventUpdateBanner = useNovelStore((s) => s.dismissEventUpdateBanner);
	const aiConfig = useAIConfigStore((s) => s.aiConfig);
	const promptConfig = useConfigStore((s) => s.promptConfig);
	// 事件配图生成：复用头像图片服务配置（ComfyUI / LocalDream / Nightmare）
	const avatarConfig = useAvatarConfigStore((s) => s.avatarConfig);
	const avatarConfigured = isAvatarServiceConfigured(avatarConfig);
	const [generatingImageEventId, setGeneratingImageEventId] = useState<string | null>(null);
	// 多角色事件配图：发送请求前等待用户确认参考角色
	const [pendingEventImage, setPendingEventImage] = useState<{
		event: NovelEvent;
		involved: CharacterInfo[];
		candidates: EventReferenceCandidate[];
	} | null>(null);
	const [selectedReferenceCharacterId, setSelectedReferenceCharacterId] = useState("");
	// 生成完成但尚未保存的事件配图预览（用户决定保存、替换、重新生成或放弃）
	const [pendingGeneratedImage, setPendingGeneratedImage] = useState<{
		eventId: string;
		event: NovelEvent;
		involved: CharacterInfo[];
		referenceCharacterId?: string;
		dataUrl: string;
		referenceUsed: boolean;
	} | null>(null);
	const [showClearImageConfirm, setShowClearImageConfirm] = useState<string | null>(null);

	const [editingId, setEditingId] = useState<string | null>(null);
	const editFormRef = useRef<HTMLDivElement>(null);
	const [formData, setFormData] = useState<EventFormData>(emptyForm);
	const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(null);
	const [showRegenerateConfirm, setShowRegenerateConfirm] = useState(false);
	const [isGenerating, setIsGenerating] = useState(false);
	const [generationProgress, setGenerationProgress] = useState({ current: 0, total: 1 });
	const [generationPhase, setGenerationPhase] = useState<string>("");
	const [generationStatus, setGenerationStatus] = useState<"success" | "error" | "info" | null>(null);
	const [generationMessage, setGenerationMessage] = useState("");
	// 最小化到悬浮窗状态
	const [minimized, setMinimized] = useState(false);
	// 大事记生成已耗时（生成中动态更新，结束后保留最终值）
	const { elapsed: generationElapsed, lastElapsed: generationLastElapsed } = useTaskElapsed(isGenerating);
	// 关闭弹窗时同步重置最小化状态
	const handleDialogClose = useCallback(() => {
		setMinimized(false);
		setPendingEventImage(null);
		setPendingGeneratedImage(null);
		setShowClearImageConfirm(null);
		onMinimizedChange?.(false);
		onClose();
	}, [onClose, onMinimizedChange]);

	// 最小化到悬浮窗
	const handleMinimize = useCallback(() => {
		setMinimized(true);
		onMinimizedChange?.(true);
	}, [onMinimizedChange]);

	// 点击悬浮窗恢复原窗口
	const handleRestore = useCallback(() => {
		setMinimized(false);
		onMinimizedChange?.(false);
		onRestore?.();
	}, [onMinimizedChange, onRestore]);
	// 记录上一生成阶段，用于阶段完成时推送系统通知
	const prevGenPhaseRef = useRef<"analyze" | "merge" | null>(null);

	const [isCompletingMode, setIsCompletingMode] = useState(false);
	const [selectedChapterIds, setSelectedChapterIds] = useState<Set<number>>(new Set());

	type SortMode = 'chapter' | 'time';
	const [sortMode, setSortMode] = useState<SortMode>('chapter');

	const getChapterOrder = useCallback((event: NovelEvent): number => {
		const matched = findMatchedChapter(chapters, event.chapter, event.volume);
		if (matched) return matched.startIndex;
		// 兜底：未匹配到结构章节时，按解析出的章节号排序（"第0章/〇章"等排在第一章之前）
		const info = parseChapterInfo(event.chapter || "");
		if (info.hasChapter) {
			return -10000 + (info.hasVolume ? info.volumeNum * 1000 : 0) + info.chapterNum;
		}
		return Infinity;
	}, [chapters]);

	const sortedEvents = useMemo(() => {
		const events = [...storeEvents];
		
		if (sortMode === 'chapter') {
			return events.sort((a, b) => {
				// 优先按匹配到的结构章节顺序；未匹配的按章节号兜底，保证"第0章/〇章"在第一章之前
				const orderA = getChapterOrder(a);
				const orderB = getChapterOrder(b);
				if (orderA !== orderB) return orderA - orderB;
				return a.chapterOrder - b.chapterOrder;
			});
		}
		
		return events.sort((a, b) => a.timeOrder - b.timeOrder);
	}, [storeEvents, sortMode, getChapterOrder]);

	const getVolumeForChapter = useCallback((chapterTitle: string): string | null => {
		if (!chapterTitle) return null;
		
		let searchTitle = chapterTitle;
		const dotIndex = chapterTitle.indexOf("·");
		if (dotIndex > 0) {
			searchTitle = chapterTitle.slice(dotIndex + 1).trim();
		}
		
		const normalizedSearch = normalizeChapterTitle(searchTitle);
		
		let chapter = chapters.find(ch => 
			!ch.isVolume && 
			(ch.title === searchTitle || normalizeChapterTitle(ch.title) === normalizedSearch)
		);
		
		if (!chapter && searchTitle.length >= 4) {
			chapter = chapters.find(ch => 
				!ch.isVolume && 
				(ch.title.includes(searchTitle) || normalizeChapterTitle(ch.title).includes(normalizedSearch))
			);
		}
		
		if (!chapter && searchTitle.length >= 4) {
			chapter = chapters.find(ch => 
				!ch.isVolume && 
				(searchTitle.includes(ch.title) || normalizedSearch.includes(normalizeChapterTitle(ch.title)))
			);
		}
		
		if (!chapter?.parentId) return null;
		const volume = chapters.find(ch => ch.id === chapter.parentId && ch.isVolume);
		return volume?.title || null;
	}, [chapters]);

	const getUncoveredChapters = useMemo(() => {
		const nonBodyKeywords = [
			"前言", "序章", "序", "自序", "引言", "楔子","外传", "附录", "目录",
			"版权声明", "作者简介", "题记", "献辞", "致谢","再版序", "重版序",
			"译序", "前言一", "前言二","序一", "序二", "序三", "写在前面", "编者按",
			"导读", "说明", "序言", "代序", "跋", "引子"
		];

		const isNonBodyContent = (title: string): boolean => {
			return nonBodyKeywords.some(keyword => title.includes(keyword));
		};

		const nonVolumeChapters = chapters.filter(ch => !ch.isVolume && !isNonBodyContent(ch.title));
		if (nonVolumeChapters.length === 0) return [];

		const coveredChapterIds = new Set<number>();

		for (const event of storeEvents) {
			const matched = findMatchedChapter(chapters, event.chapter, event.volume);
			if (matched) {
				coveredChapterIds.add(matched.id);
			}
		}

		return nonVolumeChapters.filter(ch => !coveredChapterIds.has(ch.id));
	}, [chapters, storeEvents]);

	/** 本次小说更新中尚未分析大事记的章节 */
	const pendingUpdateChapters = useMemo(() => {
		const titles = updateMark?.pendingEventChapters ?? [];
		if (titles.length === 0) return [];
		return findChaptersByTitles(chapters, titles);
	}, [updateMark, chapters]);

	/** 补全模式候选章节：未被覆盖的章节 + 本次更新待分析章节 */
	const completeCandidateChapters = useMemo(() => {
		const map = new Map<number, Chapter>();
		for (const ch of getUncoveredChapters) map.set(ch.id, ch);
		for (const ch of pendingUpdateChapters) map.set(ch.id, ch);
		return Array.from(map.values()).sort((a, b) => a.id - b.id);
	}, [getUncoveredChapters, pendingUpdateChapters]);

	const handleCompletePendingUpdate = useCallback(() => {
		setIsCompletingMode(true);
		setSelectedChapterIds(new Set(pendingUpdateChapters.map((ch) => ch.id)));
	}, [pendingUpdateChapters]);

	const handleAdd = useCallback(() => {
		setEditingId("__new__");
		const nextTimeOrder = sortedEvents.length > 0 ? Math.max(...sortedEvents.map((e) => e.timeOrder)) + 1 : 1;
		const nextChapterOrder = sortedEvents.length > 0 ? Math.max(...sortedEvents.map((e) => e.chapterOrder)) + 1 : 1;
		setFormData({ title: "", description: "", timeOrder: nextTimeOrder, chapterOrder: nextChapterOrder, timeInfo: "", chapter: "", volume: "", involvedCharacterIds: [] });
	}, [sortedEvents]);

	const handleEdit = useCallback((evt: NovelEvent) => {
		setEditingId(evt.id);
		setFormData({
			title: evt.title,
			description: evt.description,
			timeOrder: evt.timeOrder,
			chapterOrder: evt.chapterOrder,
			timeInfo: evt.timeInfo,
			chapter: evt.chapter,
			volume: evt.volume ?? "",
			involvedCharacterIds: [...evt.involvedCharacterIds],
		});
	}, []);

	const handleCancelEdit = useCallback(() => {
		setEditingId(null);
		setFormData(emptyForm);
	}, []);

	// 编辑表单出现后自动滚动到可视区域
	useEffect(() => {
		if (editingId && editFormRef.current) {
			requestAnimationFrame(() => {
				editFormRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
			});
		}
	}, [editingId]);

	const handleSave = useCallback(() => {
		if (!novelId) return;
		if (!formData.title.trim()) {
			useUIStore.getState().showToast("请输入事件标题", "warning");
			return;
		}
		if (editingId === "__new__") {
			addEvent(novelId, formData);
		} else if (editingId) {
			updateEvent(novelId, editingId, formData);
		}
		// 手动为某章节记录事件后，清除该章节的“待分析大事记”标记
		const chapterText = formData.chapter.trim();
		if (chapterText) {
			const matched = findMatchedChapter(chapters, chapterText) ?? findChaptersByTitles(chapters, [chapterText])[0];
			removePendingEventChapters(novelId, [matched ? matched.title : chapterText]);
		}
		setEditingId(null);
		setFormData(emptyForm);
		useUIStore.getState().showToast(
			editingId === "__new__" ? "大事记已添加" : "大事记已更新",
			"success",
		);
	}, [novelId, editingId, formData, addEvent, updateEvent, chapters, removePendingEventChapters]);

	const handleDelete = useCallback(
		(eventId: string) => {
			if (!novelId) return;
			void removeEvent(novelId, eventId).then((ok) => {
				useUIStore
					.getState()
					.showToast(
						ok ? "大事记已删除" : "大事记已删除，但配图文件清理失败",
						ok ? "success" : "warning",
					);
			});
			setShowDeleteConfirm(null);
		},
		[novelId, removeEvent],
	);

	/** 实际发送事件配图请求（已确定参考角色），生成完成后先进入预览待用户确认保存 */
	const executeGenerateEventImage = useCallback(
		async (evt: NovelEvent, involved: CharacterInfo[], referenceCharacterId?: string) => {
			if (!novelId || generatingImageEventId !== null || !avatarConfigured) return;
			setGeneratingImageEventId(evt.id);
			try {
				const { dataUrl, referenceUsed } = await generateEventIllustration(
					avatarConfig,
					{
						event: evt,
						characters: involved,
						referenceCharacterId,
						negativePrompt: avatarConfig.negativePrompt,
					},
				);
				setPendingGeneratedImage({
					eventId: evt.id,
					event: evt,
					involved,
					referenceCharacterId,
					dataUrl,
					referenceUsed,
				});
				useUIStore.getState().showToast("配图已生成，请确认保存", "success");
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				logger.errorGeneric("[NovelEventModal]", "生成事件配图失败:", error);
				useUIStore.getState().showToast(`配图生成失败：${message}`, "error");
			} finally {
				setGeneratingImageEventId(null);
			}
		},
		[novelId, generatingImageEventId, avatarConfigured, avatarConfig],
	);

	/**
	 * 生成事件配图：依据事件标题与内容生成提示词；
	 * 涉及多个角色且有可用参考图时，先让用户确认推送哪个角色作为参考图，其余角色以提示词补充
	 */
	const handleGenerateEventImage = useCallback(
		(evt: NovelEvent) => {
			if (!novelId || generatingImageEventId !== null || !avatarConfigured) return;
			const involved = evt.involvedCharacterIds
				.map((id) => characters.find((c) => c.id === id))
				.filter((c): c is CharacterInfo => Boolean(c));
			const candidates = findEventReferenceCandidates(involved);
			if (involved.length > 1 && candidates.length > 0) {
				setSelectedReferenceCharacterId(candidates[0].character.id);
				setPendingEventImage({ event: evt, involved, candidates });
				return;
			}
			void executeGenerateEventImage(evt, involved, candidates[0]?.character.id);
		},
		[
			novelId,
			generatingImageEventId,
			avatarConfigured,
			characters,
			executeGenerateEventImage,
		],
	);

	const handleCancelReferencePick = useCallback(() => {
		setPendingEventImage(null);
	}, []);

	const handleConfirmReferencePick = useCallback(() => {
		const pending = pendingEventImage;
		if (!pending) return;
		const referenceCharacterId = selectedReferenceCharacterId || pending.candidates[0]?.character.id;
		setPendingEventImage(null);
		void executeGenerateEventImage(pending.event, pending.involved, referenceCharacterId);
	}, [executeGenerateEventImage, pendingEventImage, selectedReferenceCharacterId]);

	/** 保存预览中的配图（已有配图时即替换），并等待独立图片文件双写结果 */
	const handleSaveGeneratedImage = useCallback(() => {
		const pending = pendingGeneratedImage;
		if (!pending || !novelId) return;
		const replacing = Boolean(storeEvents.find((e) => e.id === pending.eventId)?.image);
		setPendingGeneratedImage(null);
		void updateEvent(novelId, pending.eventId, { image: pending.dataUrl }).then((ok) => {
			useUIStore
				.getState()
				.showToast(
					ok
						? replacing
							? "配图已保存并替换"
							: "配图已保存"
						: "配图已保存到数据，但图片文件落盘失败",
					ok ? "success" : "warning",
				);
		});
	}, [novelId, pendingGeneratedImage, storeEvents, updateEvent]);

	/** 放弃本次生成的配图，保留原有配图（若有） */
	const handleDiscardGeneratedImage = useCallback(() => {
		if (pendingGeneratedImage && generatingImageEventId === pendingGeneratedImage.eventId) return;
		setPendingGeneratedImage(null);
	}, [generatingImageEventId, pendingGeneratedImage]);

	/** 按相同事件与参考角色重新生成预览图 */
	const handleRegeneratePreviewImage = useCallback(() => {
		const pending = pendingGeneratedImage;
		if (!pending || generatingImageEventId !== null) return;
		void executeGenerateEventImage(pending.event, pending.involved, pending.referenceCharacterId);
	}, [executeGenerateEventImage, generatingImageEventId, pendingGeneratedImage]);

	/** 清除已保存的事件配图，并清理对应的独立图片文件 */
	const handleClearEventImage = useCallback(
		(eventId: string) => {
			if (!novelId) return;
			setShowClearImageConfirm(null);
			void updateEvent(novelId, eventId, { image: undefined }).then((ok) => {
				useUIStore
					.getState()
					.showToast(
						ok ? "已清除事件配图" : "已清除事件配图，但图片文件清理失败",
						ok ? "success" : "warning",
					);
			});
		},
		[novelId, updateEvent],
	);

	const toggleCharacter = useCallback((charId: string) => {
		setFormData((prev) => ({
			...prev,
			involvedCharacterIds: prev.involvedCharacterIds.includes(charId)
				? prev.involvedCharacterIds.filter((id) => id !== charId)
				: [...prev.involvedCharacterIds, charId],
		}));
	}, []);

	const handleCompleteChapters = useCallback(async () => {
		if (!novelId || selectedChapterIds.size === 0 || isGenerating) return;

		setIsGenerating(true);
		setGenerationProgress({ current: 0, total: selectedChapterIds.size });
		setGenerationPhase("补全分析中");
		setGenerationStatus("info");
		setGenerationMessage(`正在分析选中的 ${selectedChapterIds.size} 个章节...`);
		logger.proofread(`[NovelEventModal] 开始补全 ${selectedChapterIds.size} 个章节的大事记`);

		try {
			const selectedChapters = chapters.filter(ch => selectedChapterIds.has(ch.id) && !ch.isVolume);
			
			const novelContent = selectedChapters.map((ch) => {
				const volume = chapters.find(v => v.id === ch.parentId && v.isVolume);
				return volume 
					? `【${volume.title}】${ch.title}\n${ch.content}`
					: `${ch.title}\n${ch.content}`;
			}).join("\n\n");

			const characterNames = characters.map((ch) => ch.name).join("、");

			const existingEventsForAI = storeEvents.map(evt => ({
				title: evt.title,
				description: evt.description,
				timeOrder: evt.timeOrder,
				chapterOrder: evt.chapterOrder,
				chapter: evt.chapter,
				timeInfo: evt.timeInfo,
				volume: evt.volume,
			}));

			const result = await generateNovelEvents(
				novelContent,
				characterNames,
				aiConfig,
				(current, total, phase) => {
					const phaseText = phase === "analyze" ? "补全分析中" : "合并中";
					setGenerationProgress({ current, total });
					setGenerationPhase(phaseText);
					setGenerationMessage(`${phaseText} ${current}/${total}`);
					// 分析阶段完成 → 进入合并阶段时推送系统通知
					if (prevGenPhaseRef.current === "analyze" && phase === "merge") {
						sendTaskNotification("大事记补全", "章节分析完成，正在合并事件…");
					}
					prevGenPhaseRef.current = phase;
				},
				true,
				existingEventsForAI,
				promptConfig.novelEventsMerge
			);

			if (!result || !Array.isArray(result.events) || result.events.length === 0) {
				logger.warn("[NovelEventModal] 补全 AI 未返回有效事件", "AI回复:", clipForLog(result));
				setGenerationStatus("error");
				setGenerationMessage("未生成任何事件，请重试");
				return;
			}

			const existingEvents = [...storeEvents];
			const newEvents: NovelEvent[] = [];

			for (let i = 0; i < result.events.length; i++) {
				const evt = result.events[i];
				if (!evt.title) continue;

				const involvedCharacterIds: string[] = [];
				if (evt.involvedCharacterNames && Array.isArray(evt.involvedCharacterNames)) {
					for (const charName of evt.involvedCharacterNames) {
						const matchedChar = characters.find((ch) =>
							ch.name.includes(charName) || charName.includes(ch.name)
						);
						if (matchedChar) {
							involvedCharacterIds.push(matchedChar.id);
						}
					}
				}

				newEvents.push({
					title: evt.title,
					description: evt.description || "",
					timeOrder: evt.timeOrder || i + 1,
					chapterOrder: evt.chapterOrder || i + 1,
					timeInfo: evt.timeInfo || "",
					chapter: evt.chapter || "",
					volume: evt.volume ?? getVolumeForChapter(evt.chapter || "") ?? "",
					involvedCharacterIds,
					id: generateId("evt"),
				});
			}

			if (newEvents.length === 0) {
				setGenerationStatus("error");
				setGenerationMessage("未生成任何有效事件");
				return;
			}

			const allEvents = [...existingEvents, ...newEvents];

			const sortedAllEvents = [...allEvents].sort((a, b) => {
				const orderA = getChapterOrder(a);
				const orderB = getChapterOrder(b);
				if (orderA !== orderB) return orderA - orderB;
				return a.timeOrder - b.timeOrder;
			});

			sortedAllEvents.forEach((evt, idx) => {
				evt.chapterOrder = idx + 1;
			});

			const setEvents = useCharacterStore.getState().setEvents;
			setEvents(novelId, sortedAllEvents);
			// 清除已分析章节的“待分析大事记”标记
			removePendingEventChapters(novelId, selectedChapters.map((ch) => ch.title));

			setGenerationStatus("success");
			setGenerationMessage(`成功补全 ${newEvents.length} 个大事记`);
			logger.proofread(`[NovelEventModal] 补全成功，添加了 ${newEvents.length} 个事件`);
			sendTaskNotification("大事记补全完成", `新增 ${newEvents.length} 个大事记`);

			setIsCompletingMode(false);
			setSelectedChapterIds(new Set());
		} catch (err) {
			logger.errorGeneric("[NovelEventModal] 补全失败:", err);
			const errorMessage = err instanceof Error ? err.message : "补全失败";
			setGenerationStatus("error");
			setGenerationMessage(buildAIErrorMessage("补全", errorMessage));
		} finally {
			setIsGenerating(false);
		}
	}, [novelId, selectedChapterIds, chapters, characters, aiConfig, storeEvents, isGenerating, getChapterOrder, getVolumeForChapter, promptConfig, removePendingEventChapters]);

	/** 实际执行 AI 生成（确认重新生成后也走这里） */
	const runGenerateWithAI = useCallback(async () => {
		if (!novelId) return;

		if (storeEvents.length > 0) {
			const setEvents = useCharacterStore.getState().setEvents;
			setEvents(novelId, []);
		}

		setIsGenerating(true);
		setGenerationProgress({ current: 0, total: 1 });
		setGenerationPhase("分析中");
		setGenerationStatus("info");
		setGenerationMessage("正在分析小说内容生成大事记...");
		logger.proofread("[NovelEventModal] 开始 AI 生成大事记");

		try {
			const novelContent = chapters.map((ch) => {
				if (ch.isVolume) {
					return `【分卷】${ch.title}\n${ch.content}`;
				}
				const volume = chapters.find(v => v.id === ch.parentId && v.isVolume);
				return volume 
					? `【${volume.title}】${ch.title}\n${ch.content}`
					: `${ch.title}\n${ch.content}`;
			}).join("\n\n");
			const characterNames = characters.map((ch) => ch.name).join("、");

			const result = await generateNovelEvents(
				novelContent,
				characterNames,
				aiConfig,
				(current, total, phase) => {
					const phaseText = phase === "analyze" ? "分析中" : "合并中";
					setGenerationProgress({ current, total });
					setGenerationPhase(phaseText);
					setGenerationMessage(`${phaseText} ${current}/${total}`);
					// 分析阶段完成 → 进入合并阶段时推送系统通知
					if (prevGenPhaseRef.current === "analyze" && phase === "merge") {
						sendTaskNotification("大事记生成", "全文分析完成，正在合并事件…");
					}
					prevGenPhaseRef.current = phase;
				},
				undefined,
				undefined,
				promptConfig.novelEventsMerge
			);

			if (!result || !Array.isArray(result.events) || result.events.length === 0) {
				logger.warn("[NovelEventModal] AI 未返回有效事件", "AI回复:", clipForLog(result));
				setGenerationStatus("error");
				setGenerationMessage("未生成任何事件，请重试");
				return;
			}

			const nonVolumeChapters = chapters.filter(ch => !ch.isVolume);

			const validatedEvents = result.events.filter(evt => evt.title).map(evt => {
				const involvedCharacterIds: string[] = [];
				if (evt.involvedCharacterNames && Array.isArray(evt.involvedCharacterNames)) {
					for (const charName of evt.involvedCharacterNames) {
						const matchedChar = characters.find((ch) =>
							ch.name.includes(charName) || charName.includes(ch.name)
						);
						if (matchedChar) {
							involvedCharacterIds.push(matchedChar.id);
						}
					}
				}

				const chapterInfo = parseChapterInfo(evt.chapter || "");
				
				// 拆分卷与章节：chapter 存纯章节名，volume 用 AI 返回的卷标题（优先）或匹配到的卷标题
				let cleanChapter = evt.chapter || "";
				let cleanVolume = evt.volume ?? "";
				if (chapterInfo.hasVolume && chapterInfo.hasChapter) {
					cleanChapter = `第${chapterInfo.chapterNum}章`;
				} else if (chapterInfo.chapterName) {
					cleanChapter = chapterInfo.chapterName;
				}

				const matchedChapter = nonVolumeChapters.find(ch => {
					const chInfo = parseChapterInfo(ch.title);
					
					if (ch.title === evt.chapter) return true;
					
					if (chapterInfo.hasVolume && chapterInfo.hasChapter) {
						if (chInfo.hasVolume && chInfo.hasChapter) {
							if (chapterInfo.volumeNum === chInfo.volumeNum && chapterInfo.chapterNum === chInfo.chapterNum) {
								return true;
							}
						} else if (chInfo.hasChapter && chapterInfo.chapterNum === chInfo.chapterNum) {
							return true;
						}
					}

					const normalizedChapter = normalizeChapterTitle(ch.title);
					const normalizedSearch = normalizeChapterTitle(evt.chapter || "");
					if (normalizedChapter === normalizedSearch) return true;

					if (evt.chapter && evt.chapter.length >= 3 && ch.title.includes(evt.chapter)) return true;
					if (evt.chapter && evt.chapter.length >= 3 && normalizedChapter.includes(normalizedSearch)) return true;

					return false;
				});

				// 由匹配到的章节推导所属卷（AI 返回的卷标题优先；无匹配时保留 AI 返回的卷信息）
				if (matchedChapter?.parentId && !cleanVolume) {
					const vol = chapters.find(v => v.id === matchedChapter.parentId && v.isVolume);
					if (vol) cleanVolume = vol.title;
				} else if (chapterInfo.volumeName && !cleanVolume) {
					cleanVolume = chapterInfo.volumeName;
				}

				return {
					title: evt.title,
					description: evt.description || "",
					timeOrder: evt.timeOrder || 1,
					chapterOrder: evt.chapterOrder || 1,
					timeInfo: evt.timeInfo || "",
					chapter: cleanChapter,
					volume: cleanVolume,
					involvedCharacterIds,
					matchedStartIndex: matchedChapter?.startIndex ?? Infinity,
					volumeNum: chapterInfo.volumeNum,
					chapterNum: chapterInfo.chapterNum,
					hasVolume: chapterInfo.hasVolume,
					hasChapter: chapterInfo.hasChapter,
				};
			});

			validatedEvents.sort((a, b) => {
				if (a.matchedStartIndex !== b.matchedStartIndex && a.matchedStartIndex !== Infinity && b.matchedStartIndex !== Infinity) {
					return a.matchedStartIndex - b.matchedStartIndex;
				}

				if (a.volumeNum !== b.volumeNum) {
					if (!a.hasVolume) return 1;
					if (!b.hasVolume) return -1;
					return a.volumeNum - b.volumeNum;
				}

				if (a.chapterNum !== b.chapterNum) {
					if (!a.hasChapter) return 1;
					if (!b.hasChapter) return -1;
					return a.chapterNum - b.chapterNum;
				}

				return a.timeOrder - b.timeOrder;
			});

			let addedCount = 0;
			for (let i = 0; i < validatedEvents.length; i++) {
				const evt = validatedEvents[i];
				addEvent(novelId, {
					title: evt.title,
					description: evt.description,
					timeOrder: evt.timeOrder,
					chapterOrder: i + 1,
					timeInfo: evt.timeInfo,
					chapter: evt.chapter,
					volume: evt.volume ?? "",
					involvedCharacterIds: evt.involvedCharacterIds,
				});
				addedCount++;
			}

			// 全书重新生成后，更新标记中的待分析章节已全部覆盖
			clearPendingEventChapters(novelId);
			setGenerationStatus("success");
			setGenerationMessage(`成功生成 ${addedCount} 个大事记`);
			logger.proofread(`[NovelEventModal] AI 生成成功，添加了 ${addedCount} 个事件`);
			sendTaskNotification("大事记生成完成", `新增 ${addedCount} 个大事记`);
		} catch (err) {
			logger.errorGeneric("[NovelEventModal] AI 生成失败:", err);
			const errorMessage = err instanceof Error ? err.message : "生成失败";
			setGenerationStatus("error");
			setGenerationMessage(buildAIErrorMessage("生成", errorMessage));
		} finally {
			setIsGenerating(false);
		}
	}, [novelId, chapters, characters, aiConfig, addEvent, storeEvents.length, promptConfig, clearPendingEventChapters]);

	const handleGenerateWithAI = useCallback(async () => {
		if (!novelId || !chapters.length || isGenerating) return;

		// 已有大事记时先弹确认框，确认后清空现有记录并继续生成
		if (storeEvents.length > 0) {
			setShowRegenerateConfirm(true);
			return;
		}

		await runGenerateWithAI();
	}, [novelId, chapters.length, isGenerating, storeEvents.length, runGenerateWithAI]);

	const handleReorderWithAI = useCallback(async () => {
		if (!novelId || storeEvents.length === 0 || isGenerating) return;

		setIsGenerating(true);
		setGenerationProgress({ current: 0, total: 1 });
		setGenerationPhase("排序中");
		setGenerationStatus("info");
		setGenerationMessage("正在让 AI 重新排序大事记...");
		logger.proofread("[NovelEventModal] 开始 AI 重新排序大事记");

		let aiResponse = "";
		try {
			const eventsJson = JSON.stringify(storeEvents.map((evt, idx) => ({
				originalIndex: idx + 1,
				title: evt.title,
				description: evt.description,
				timeOrder: evt.timeOrder,
				chapterOrder: evt.chapterOrder,
				timeInfo: evt.timeInfo,
				chapter: evt.chapter,
				volume: evt.volume ?? "",
			})));

			const systemPrompt = `你是小说编辑专家，请根据以下小说大事记的内容，重新分析它们在故事时间线上的先后顺序以及在行文阅读顺序中的位置，然后按正确的顺序排列。

要求：
1. 分析每个事件的时间信息（timeInfo）和发生章节（chapter、volume）
2. 根据故事逻辑重新确定每个事件的 timeOrder（故事时间线顺序）和 chapterOrder（阅读/行文顺序）
3. 确保时间顺序和行文顺序的数值连续，从1开始递增
4. 保持原有的标题、描述、时间信息、章节和所属卷不变，只调整 timeOrder 和 chapterOrder
5. 直接返回JSON数组，不要包含任何其他文字说明

输出格式：
[{"title": "事件标题", "description": "事件描述", "timeOrder": 1, "chapterOrder": 1, "timeInfo": "时间信息", "chapter": "章节名", "volume": "所属卷标题"}]`;

			const userPrompt = `请重新排序以下小说大事记：

${eventsJson}`;

			const messages = [
				{ role: "system" as const, content: systemPrompt },
				{ role: "user" as const, content: userPrompt },
			];

			aiResponse = await sendChatCompletion(messages, aiConfig);

			const reorderedEvents = extractJSON(aiResponse) as Array<{ title: string; description: string; timeOrder: number; chapterOrder: number; timeInfo: string; chapter: string; volume?: string }>;
			if (!Array.isArray(reorderedEvents) || reorderedEvents.length === 0) {
				setGenerationStatus("error");
				setGenerationMessage("未返回任何事件");
				return;
			}

			const updatedEvents: NovelEvent[] = [];
			for (const reordered of reorderedEvents) {
				const originalEvent = storeEvents.find(e => e.title === reordered.title && e.description === reordered.description);
				if (originalEvent) {
					updatedEvents.push({
						...originalEvent,
						timeOrder: reordered.timeOrder || 1,
						chapterOrder: reordered.chapterOrder || 1,
						timeInfo: reordered.timeInfo || originalEvent.timeInfo,
						chapter: reordered.chapter || originalEvent.chapter,
						volume: reordered.volume || originalEvent.volume,
					});
				}
			}

			const setEvents = useCharacterStore.getState().setEvents;
			setEvents(novelId, updatedEvents);

			setGenerationStatus("success");
			setGenerationMessage(`成功重新排序 ${updatedEvents.length} 个大事记`);
			logger.proofread(`[NovelEventModal] AI 重新排序成功，更新了 ${updatedEvents.length} 个事件`);
			sendTaskNotification("大事记重新排序完成", `已按故事逻辑重排 ${updatedEvents.length} 个大事记`);
		} catch (err) {
			logger.errorGeneric("[NovelEventModal] AI 重新排序失败:", err, "AI回复:", clipForLog(aiResponse));
			const errorMessage = err instanceof Error ? err.message : "排序失败";
			setGenerationStatus("error");
			setGenerationMessage(buildAIErrorMessage("排序", errorMessage));
		} finally {
			setIsGenerating(false);
		}
	}, [novelId, storeEvents, aiConfig, isGenerating]);

	// 同步功能：本地遍历现有事件，重新匹配章节并标准化 chapter 字段
	// 解决事件 chapter 与小说章节标题不一致导致误报缺失的问题
	const handleSyncChapters = useCallback(() => {
		if (!novelId) return;
		if (storeEvents.length === 0) {
			useUIStore.getState().showToast("暂无大事记可同步", "info");
			return;
		}

		let updatedCount = 0;

		const updatedEvents = storeEvents.map(evt => {
			if (!evt.chapter) return evt;

			// 归一化为新格式：chapter 存纯章节名，volume 存所属卷标题
			// 兼容老数据"第2卷·第1章"（含卷前缀、无 volume）的拆分
			const normalized = normalizeEventChapter(chapters, evt.chapter, evt.volume);

			if (normalized.chapter !== evt.chapter || normalized.volume !== (evt.volume ?? "")) {
				updatedCount++;
				return { ...evt, chapter: normalized.chapter, volume: normalized.volume };
			}

			return evt;
		});

		if (updatedCount > 0) {
			const setEvents = useCharacterStore.getState().setEvents;
			setEvents(novelId, updatedEvents);
			useUIStore.getState().showToast(`同步完成，更新了 ${updatedCount} 个事件的章节信息`, "success");
			logger.info(`[NovelEventModal] 同步完成，更新了 ${updatedCount} 个事件的章节/卷字段`);
		} else {
			useUIStore.getState().showToast("所有事件的章节信息已是最新", "info");
		}
	}, [novelId, storeEvents, chapters]);

	if (!show || !novelId) return null;

	const previewReplacing = pendingGeneratedImage
		? Boolean(storeEvents.find((e) => e.id === pendingGeneratedImage.eventId)?.image)
		: false;
	const previewRegenerating =
		pendingGeneratedImage !== null && generatingImageEventId === pendingGeneratedImage.eventId;

	return (<>
		<Dialog
			open={show && !!novelId && !minimized}
			onClose={handleDialogClose}
			onMinimize={isGenerating || generationStatus ? handleMinimize : undefined}
			minimizeLabel="最小化到悬浮窗"
			title="小说大事记"
			icon={<Icons.list size={16} />}
			size="lg"
			className="event-dialog"
			bodyClassName="event-dialog-body"
			footer={
				<>
					<Button
						variant="secondary"
						onClick={handleAdd}
						disabled={editingId !== null}
						title="新增大事记"
						aria-label="新增大事记"
					>
						<Icons.plus size={16} />
						<span className="ui-btn-label">新增</span>
					</Button>
					<Button
						variant={sortMode === "time" ? "primary" : "secondary"}
						onClick={() => setSortMode(sortMode === 'chapter' ? 'time' : 'chapter')}
						disabled={editingId !== null || sortedEvents.length === 0}
						title={sortMode === 'chapter' ? "切换为按事件发生时间排序" : "切换为按章节顺序排序"}
						aria-label={sortMode === 'chapter' ? "按章节" : "按时间"}
					>
						<Icons.listOrdered size={16} />
						<span className="ui-btn-label">{sortMode === 'chapter' ? "按章节" : "按时间"}</span>
					</Button>
					<Button
						variant="secondary"
						onClick={handleSyncChapters}
						disabled={editingId !== null || isGenerating || storeEvents.length === 0}
						title="重新匹配事件与章节，标准化章节字段"
						aria-label="同步"
					>
						<Icons.refreshCw size={16} />
						<span className="ui-btn-label">同步</span>
					</Button>
					<Button
						variant="secondary"
						onClick={handleReorderWithAI}
						disabled={editingId !== null || isGenerating || storeEvents.length === 0}
						title="AI 根据故事逻辑重新排序现有大事记"
						aria-label={isGenerating ? "排序中..." : "AI 排序"}
					>
						<Icons.arrowDownUp size={16} />
						<span className="ui-btn-label">{isGenerating ? "排序中..." : "AI 排序"}</span>
					</Button>
					<Button
						variant="secondary"
						onClick={handleGenerateWithAI}
						disabled={editingId !== null || isGenerating || !chapters.length}
						title="AI 分析小说内容生成大事记"
						aria-label={isGenerating ? "生成中..." : "AI 生成"}
					>
						<Icons.brain size={16} />
						<span className="ui-btn-label">{isGenerating ? "生成中..." : "AI 生成"}</span>
					</Button>
				</>
			}
		>
					{(isGenerating || generationStatus) && (
						<GenerationProgress
							phase={generationPhase}
							message={generationMessage}
							progress={generationProgress}
							elapsed={isGenerating ? generationElapsed : undefined}
							status={generationStatus}
							isRunning={isGenerating}
							onClose={generationStatus ? () => {
								setGenerationStatus(null);
								setGenerationMessage("");
								setGenerationProgress({ current: 0, total: 1 });
							} : undefined}
						/>
					)}

					{/* 新增大事记表单 - 在列表顶部显示 */}
					{editingId === "__new__" && (
						<div ref={editFormRef} className="event-edit-form">
							<h4 className="event-edit-title">添加大事记</h4>
							<EventEditFormContent
								formData={formData}
								setFormData={setFormData}
								characters={characters}
								chapters={chapters}
								toggleCharacter={toggleCharacter}
								getVolumeForChapter={getVolumeForChapter}
								onCancel={handleCancelEdit}
								onSave={handleSave}
							/>
						</div>
					)}

					{/* 小说更新提示：本次更新后尚未分析大事记的章节 */}
					{pendingUpdateChapters.length > 0 && !updateMark?.eventBannerDismissed && (
						<div className="event-update-banner">
							<div className="event-update-banner-text">
								<Icons.sparkle size={14} />
								<span>本次更新有 {pendingUpdateChapters.length} 章尚未分析大事记</span>
							</div>
							<button
								type="button"
								className="event-update-banner-close"
								onClick={() => {
									if (novelId) dismissEventUpdateBanner(novelId);
								}}
								aria-label="关闭更新提示"
								title="关闭"
							>
								<Icons.x size={14} />
							</button>
							<Button variant="secondary" size="sm" onClick={handleCompletePendingUpdate}>
								<Icons.brain size={14} />
								<span>分析更新章节</span>
							</Button>
						</div>
					)}

					{/* 补全模式：选择未覆盖章节重新生成 */}
					{isCompletingMode && (
						<div className="event-complete-panel">
							<div className="event-complete-header">
								<span className="event-complete-title">补全大事记</span>
								<IconButton
									size="sm"
									label="关闭补全模式"
									onClick={() => {
										setIsCompletingMode(false);
										setSelectedChapterIds(new Set());
									}}
								>
									<Icons.x size={14} />
								</IconButton>
							</div>
							<div className="event-complete-info">
								<p>以下章节尚未在大事记中涉及，或属于本次更新内容，请选择需要重新分析的章节：</p>
								<span className="event-complete-count">
									共 {completeCandidateChapters.length} 个待分析章节
									{pendingUpdateChapters.length > 0 && `（其中 ${pendingUpdateChapters.length} 章为本次更新）`}
								</span>
							</div>
							<div className="event-complete-list">
								{completeCandidateChapters.length === 0 ? (
									<div className="event-complete-empty">
										<Icons.checkCircle size={24} />
										<p>所有章节均已被大事记覆盖</p>
									</div>
								) : (
									completeCandidateChapters.map((ch) => {
										const volume = chapters.find(v => v.id === ch.parentId && v.isVolume);
										const isPendingUpdate = pendingUpdateChapters.some((p) => p.id === ch.id);
										return (
											<label key={ch.id} className="event-complete-item">
												<Checkbox
													checked={selectedChapterIds.has(ch.id)}
													onCheckedChange={() => {
														setSelectedChapterIds(prev => {
															const newSet = new Set(prev);
															if (newSet.has(ch.id)) {
																newSet.delete(ch.id);
															} else {
																newSet.add(ch.id);
															}
															return newSet;
														});
													}}
												/>
												<span className="event-complete-chapter">
													{volume && <span className="event-complete-volume">{volume.title} · </span>}
													{ch.title}
													{isPendingUpdate && <span className="event-complete-update-tag">本次更新</span>}
												</span>
											</label>
										);
									})
								)}
							</div>
							<div className="event-complete-actions">
								<Button
									variant="secondary"
									size="sm"
									onClick={() => {
										if (selectedChapterIds.size === completeCandidateChapters.length) {
											setSelectedChapterIds(new Set());
										} else {
											setSelectedChapterIds(new Set(completeCandidateChapters.map(ch => ch.id)));
										}
									}}
									disabled={completeCandidateChapters.length === 0}
								>
									{selectedChapterIds.size === completeCandidateChapters.length ? (
										<>
											<Icons.check size={14} />
											<span>取消全选</span>
										</>
									) : (
										<>
											<Icons.checkAll size={14} />
											<span>全选</span>
										</>
									)}
								</Button>
								<Button
									variant="primary"
									size="sm"
									onClick={handleCompleteChapters}
									disabled={selectedChapterIds.size === 0 || isGenerating}
								>
									<Icons.brain size={14} />
									<span>{isGenerating ? "分析中..." : `分析选中 ${selectedChapterIds.size} 章`}</span>
								</Button>
							</div>
						</div>
					)}

					{/* 大事记列表 */}
					<div className="event-list">
						<div className="event-list-header">
							<span className="event-list-count">共 {sortedEvents.length} 个事件</span>
							{sortedEvents.length > 0 && (
								<span className="event-list-hint">
									{avatarConfigured
										? "点击每条大事记的「生成配图」可生成事件插图（多角色时可选择参考头像，生成后可确认保存或清除）"
										: "请先在 设置 → 角色头像 中配置图片服务，即可为每条大事记生成配图"}
								</span>
							)}
							{completeCandidateChapters.length > 0 && (
								<Button
									variant={isCompletingMode ? "primary" : "secondary"}
									size="sm"
									className="event-list-complete-btn"
									onClick={() => setIsCompletingMode(!isCompletingMode)}
								>
									<Icons.refreshCw size={14} />
									<span>补全（{completeCandidateChapters.length}章待分析）</span>
								</Button>
							)}
						</div>
						{sortedEvents.length === 0 && (
							<div className="event-list-empty">
								<Icons.list size={24} />
								<p>暂无大事记，点击下方"新增"添加</p>
							</div>
						)}
						{sortedEvents.map((evt, idx) => (
							<div key={evt.id} className="event-row">
									<div className="event-item">
										<div className="event-item-header">
											<div className="event-item-order">{idx + 1}</div>
											<div className="event-item-title">{evt.title}</div>
										</div>
										<div className="event-item-body">
											{evt.image && (
												<div className="event-item-image-wrap">
													<img
														className="event-item-image"
														src={evt.image}
														alt={`${evt.title} 配图`}
														loading="lazy"
													/>
												</div>
											)}
											<div className="event-item-content">
												<div className="event-item-meta">
													{evt.chapter && (
														<span className="event-item-chapter">
															{(() => {
																// 优先使用拆分的 volume 字段（卷·章），否则回退旧格式
																if (evt.volume) {
																	return `${evt.volume}·${evt.chapter}`;
																}
																if (evt.chapter.includes("·")) {
																	return evt.chapter;
																}
																const volume = getVolumeForChapter(evt.chapter);
																return volume
																	? `${volume}·${evt.chapter}`
																	: evt.chapter;
															})()}
														</span>
													)}
													{evt.timeInfo && (
														<span className="event-item-time-info">{evt.timeInfo}</span>
													)}
												</div>
												{evt.description && (
													<div className="event-item-desc">{evt.description}</div>
												)}
												{evt.involvedCharacterIds.length > 0 && (
													<div className="event-item-characters">
														{evt.involvedCharacterIds.map((cid) => {
															const ch = characters.find((c) => c.id === cid);
															return ch ? (
																<span key={cid} className="event-item-character-tag">
																	{ch.name}
																</span>
															) : null;
														})}
													</div>
												)}
											</div>
										</div>

										{/* 卡片底部操作栏：事件配图、编辑、删除 */}
										<div className="event-item-footer">
											<div className="event-item-footer-main">
												{/* 事件配图按钮使用可见文字标签，避免纯图标难以发现 */}
												<Button
													size="sm"
													variant="secondary"
													className="event-image-gen-btn"
													title={
														avatarConfigured
															? "根据事件描述与涉及角色生成大事记配图"
															: "请先在 设置 → 角色头像 中配置图片服务"
													}
													aria-label={
														generatingImageEventId === evt.id
															? "生成配图中…"
															: evt.image
																? "重新生成配图"
																: "生成配图"
													}
													onClick={() => void handleGenerateEventImage(evt)}
													disabled={
														editingId !== null ||
														(generatingImageEventId !== null && generatingImageEventId !== evt.id) ||
														!avatarConfigured
													}
												>
													{generatingImageEventId === evt.id ? (
														<Icons.loader2 size={14} className="animate-spin" />
													) : (
														<Icons.sparkle size={14} />
													)}
													<span>
														{generatingImageEventId === evt.id
															? "生成中…"
															: evt.image
																? "重新生成配图"
																: "生成配图"}
													</span>
												</Button>
												{evt.image && (
													<Button
														size="sm"
														variant="secondary"
														onClick={() => setShowClearImageConfirm(evt.id)}
														disabled={editingId !== null || generatingImageEventId !== null}
													>
														<Icons.x size={14} />
														<span>清除配图</span>
													</Button>
												)}
											</div>
											<div className="event-item-footer-actions">
												<IconButton
													size="sm"
													label="编辑"
													onClick={() => handleEdit(evt)}
													disabled={editingId !== null}
												>
													<Icons.edit size={15} />
												</IconButton>
												<IconButton
													size="sm"
													label="删除"
													className="event-action-danger"
													onClick={() => setShowDeleteConfirm(evt.id)}
													disabled={editingId !== null}
												>
													<Icons.trash2 size={15} />
												</IconButton>
											</div>
										</div>

										{showClearImageConfirm === evt.id && (
											<div className="event-delete-confirm">
												<span className="event-delete-confirm-text">
													确定清除「{evt.title}」的配图？清除后无法恢复。
												</span>
												<div className="event-delete-confirm-actions">
													<Button
														size="sm"
														variant="secondary"
														onClick={() => setShowClearImageConfirm(null)}
													>
														取消
													</Button>
													<Button
														size="sm"
														variant="danger"
														onClick={() => handleClearEventImage(evt.id)}
													>
														清除
													</Button>
												</div>
											</div>
										)}
										{/* 删除确认 */}
										{showDeleteConfirm === evt.id && (
											<div className="event-delete-confirm">
												<span className="event-delete-confirm-text">确定删除「{evt.title}」？</span>
												<div className="event-delete-confirm-actions">
													<Button size="sm" variant="secondary" onClick={() => setShowDeleteConfirm(null)}>
														取消
													</Button>
													<Button size="sm" variant="danger" onClick={() => handleDelete(evt.id)}>
														删除
													</Button>
												</div>
											</div>
										)}
									</div>
								{/* 编辑表单 - 在对应事件下方内联显示 */}
								{editingId === evt.id && (
									<div ref={editFormRef} className="event-edit-form">
										<h4 className="event-edit-title">编辑大事记</h4>
										<EventEditFormContent
											formData={formData}
											setFormData={setFormData}
											characters={characters}
											chapters={chapters}
											toggleCharacter={toggleCharacter}
											getVolumeForChapter={getVolumeForChapter}
											onCancel={handleCancelEdit}
											onSave={handleSave}
										/>
									</div>
								)}
							</div>
						))}
					</div>

			<Dialog
				open={pendingEventImage !== null}
				onClose={handleCancelReferencePick}
				title="选择配图参考角色"
				icon={<Icons.sparkle size={16} />}
				size="md"
				footer={
					<>
						<Button variant="secondary" onClick={handleCancelReferencePick}>
							取消
						</Button>
						<Button
							variant="primary"
							onClick={handleConfirmReferencePick}
							disabled={!selectedReferenceCharacterId}
						>
							<Icons.sparkle size={14} />
							<span>确认并生成</span>
						</Button>
					</>
				}
			>
				{pendingEventImage && (
					<div className="event-ref-picker">
						<p className="event-ref-picker-desc">
							该大事记涉及多个角色，请选择一位作为图生图参考图（提交前会压缩至 512px）；其余角色将以文字描述补充进提示词协助生成。
						</p>
						<div className="event-ref-picker-list" role="radiogroup" aria-label="选择参考角色">
							{pendingEventImage.candidates.map(({ character, image }) => {
								const selected = character.id === selectedReferenceCharacterId;
								const meta = [character.identity, character.age].filter(Boolean).join(" · ");
								return (
									<button
										key={character.id}
										type="button"
										role="radio"
										aria-checked={selected}
										className="event-ref-picker-item"
										onClick={() => setSelectedReferenceCharacterId(character.id)}
									>
										<img
											className="event-ref-picker-avatar"
											src={image}
											alt={character.name}
										/>
										<span className="event-ref-picker-info">
											<span className="event-ref-picker-name">{character.name}</span>
											{meta && <span className="event-ref-picker-meta">{meta}</span>}
										</span>
										{selected && (
											<Icons.check size={16} className="event-ref-picker-check" />
										)}
									</button>
								);
							})}
						</div>
						<div className="event-ref-picker-extra">
							<span>将以提示词补充的其余角色：</span>
							{pendingEventImage.involved
								.filter((c) => c.id !== selectedReferenceCharacterId)
								.map((c) => (
									<span key={c.id} className="event-ref-picker-tag">
										{c.name}
									</span>
								))}
						</div>
					</div>
				)}
			</Dialog>
			<Dialog
				open={pendingGeneratedImage !== null}
				onClose={handleDiscardGeneratedImage}
				title="确认保存事件配图"
				icon={<Icons.sparkle size={16} />}
				size="lg"
				footer={
					<>
						<Button
							variant="secondary"
							onClick={handleDiscardGeneratedImage}
							disabled={previewRegenerating}
						>
							放弃
						</Button>
						<Button
							variant="secondary"
							onClick={handleRegeneratePreviewImage}
							disabled={previewRegenerating}
						>
							{previewRegenerating ? (
								<Icons.loader2 size={14} className="animate-spin" />
							) : (
								<Icons.refresh size={14} />
							)}
							<span>{previewRegenerating ? "生成中…" : "重新生成"}</span>
						</Button>
						<Button
							variant="primary"
							onClick={handleSaveGeneratedImage}
							disabled={previewRegenerating}
						>
							<Icons.check size={14} />
							<span>{previewReplacing ? "保存并替换" : "保存并使用"}</span>
						</Button>
					</>
				}
			>
				{pendingGeneratedImage && (
					<div className="event-image-preview">
						<img
							className="event-image-preview-img"
							src={pendingGeneratedImage.dataUrl}
							alt="生成的配图预览"
						/>
						<p className="event-image-preview-desc">
							{previewReplacing
								? "保存后将替换该大事记当前的配图；放弃则保留原配图。"
								: "保存后将在该大事记中展示；放弃则不会写入。"}
							{pendingGeneratedImage.referenceUsed
								? " 本次已参考所选角色图片。"
								: " 本次未使用角色参考图。"}
						</p>
					</div>
				)}
			</Dialog>
			<ConfirmModal
				show={showRegenerateConfirm}
				title="重新生成大事记"
				message={`当前已有 ${storeEvents.length} 个大事记，重新生成将清除所有现有记录，确定继续吗？`}
				danger
				confirmText="确定"
				cancelText="取消"
				onConfirm={() => {
					setShowRegenerateConfirm(false);
					void runGenerateWithAI();
				}}
				onCancel={() => setShowRegenerateConfirm(false)}
			/>
		</Dialog>
		{minimized && (isGenerating || generationStatus) && (
			<TaskFloatingWindow
				title="小说大事记"
				icon={<Icons.list size={16} />}
				status={isGenerating ? "running" : generationStatus === "error" ? "error" : "success"}
				message={
					generationMessage ||
					(isGenerating ? generationPhase || "AI 正在分析小说生成大事记…" : "任务已结束")
				}
				progress={generationProgress.total > 1 ? generationProgress : undefined}
				elapsed={generationLastElapsed}
				onRestore={handleRestore}
			/>
		)}
	</>);
};
