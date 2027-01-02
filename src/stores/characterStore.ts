import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { CharacterInfo, CharacterRelationship, NovelWorldbuilding, NovelEvent } from "../types";
import { generateId } from "../utils/id";
import { filterRecordByKeys } from "../utils/record";
import { logger } from "../utils/logger";
import {
	deleteCharacterBackup,
	loadCharacterBackup,
	saveCharacterBackup,
} from "../utils/characterBackupStorage";
import {
	charactersAdapter,
	mirrorNovelScopedStateToDisk,
	removeNovelScopedStateFromDisk,
} from "../utils/novelScopedPersistence";
import { flushDiskPersistenceWrites, isDiskPersistenceEnabled } from "../utils/diskPersistence";
import { persistEventImage, removeEventImage } from "../utils/characterImageStorage";


interface CharacterState {
	novelCharacters: Record<string, CharacterInfo[]>;
	characterRelationships: Record<string, CharacterRelationship[]>;
	nodePositions: Record<string, Record<string, { x: number; y: number }>>;
	ignoredCharacterNames: Record<string, string[]>;
	worldbuilding: Record<string, NovelWorldbuilding>;
	novelEvents: Record<string, NovelEvent[]>; // 每个小说的大事记列表

	addCharacter: (novelId: string, character: Omit<CharacterInfo, "id">) => string;
	updateCharacter: (novelId: string, characterId: string, character: Partial<Omit<CharacterInfo, "id">>) => void;
	removeCharacter: (novelId: string, characterId: string) => void;
	getCharacters: (novelId: string) => CharacterInfo[];
	setCharactersForNovel: (novelId: string, characters: CharacterInfo[]) => void;

	addRelationship: (novelId: string, relationship: Omit<CharacterRelationship, "id" | "novelId">) => void;
	updateRelationship: (novelId: string, relationshipId: string, relationship: Partial<Omit<CharacterRelationship, "id" | "novelId">>) => void;
	removeRelationship: (novelId: string, relationshipId: string) => void;
	getRelationshipsForNovel: (novelId: string) => CharacterRelationship[];
	setRelationshipsForNovel: (novelId: string, relationships: CharacterRelationship[]) => void;

	setNodePositions: (novelId: string, positions: Record<string, { x: number; y: number }>) => void;

	addIgnoredCharacterName: (novelId: string, name: string) => void;
	getIgnoredCharacterNames: (novelId: string) => string[];
	setIgnoredCharacterNames: (novelId: string, names: string[]) => void;

	getWorldbuilding: (novelId: string) => NovelWorldbuilding | null;
	setWorldbuilding: (novelId: string, wb: NovelWorldbuilding) => void;

	// 小说大事记（返回 Promise<boolean> 表示事件配图文件落盘/清理是否成功）
	getEvents: (novelId: string) => NovelEvent[];
	addEvent: (novelId: string, event: Omit<NovelEvent, "id">) => void;
	updateEvent: (novelId: string, eventId: string, updates: Partial<Omit<NovelEvent, "id">>) => Promise<boolean>;
	removeEvent: (novelId: string, eventId: string) => Promise<boolean>;
	setEvents: (novelId: string, events: NovelEvent[]) => Promise<boolean>;

	clearNovelData: (novelId: string) => Promise<boolean>;
	rebuildStatistics: (validNovelIds: string[]) => Promise<boolean>;
}

function syncNicknamesToCharacters(
	characters: CharacterInfo[],
	nicknames: string[],
	targetId: string | undefined,
): CharacterInfo[] {
	if (!nicknames.length || !targetId) return characters;
	return characters.map(char => {
		if (char.id !== targetId) return char;
		const existing = char.relationTerms ?? [];
		return { ...char, relationTerms: [...new Set([...existing, ...nicknames])] };
	});
}

/** 移除可重建的节点坐标，尽量缩小 localStorage 体积 */
function stripRebuildableData(raw: string): string | null {
	try {
		const parsed = JSON.parse(raw) as { state?: Record<string, unknown>; version?: number };
		if (!parsed?.state) return null;
		const positions = parsed.state.nodePositions;
		if (!positions || typeof positions !== "object" || Object.keys(positions).length === 0) return null;
		return JSON.stringify({ ...parsed, state: { ...parsed.state, nodePositions: {} } });
	} catch {
		return null;
	}
}

// IndexedDB 备份写/删按顺序串行，避免并发完成顺序错乱导致旧备份覆盖新备份
let backupChain: Promise<unknown> = Promise.resolve();
/** 是否存在待清理的 IndexedDB 备份 */
let hasOverflowBackup = false;

function enqueueBackup(task: () => Promise<unknown>): void {
	backupChain = backupChain.then(task).catch(() => undefined);
}

function writeBackup(value: string): void {
	hasOverflowBackup = true;
	enqueueBackup(() => saveCharacterBackup(value));
}

function clearBackup(): void {
	if (!hasOverflowBackup) return;
	hasOverflowBackup = false;
	enqueueBackup(deleteCharacterBackup);
}

const characterStorage = createJSONStorage<Partial<CharacterState>>(() => ({
	getItem: (name) => (isDiskPersistenceEnabled() ? null : localStorage.getItem(name)),
	setItem: (name, value) => {
		// 原生端只按小说落盘到 Documents/characters/<novelId>/<小说名称>.json，不写 localStorage
		if (isDiskPersistenceEnabled()) {
			mirrorNovelScopedStateToDisk(charactersAdapter, value);
			clearBackup();
			return;
		}
		try {
			localStorage.setItem(name, value);
			clearBackup();
			return;
		} catch {
			// localStorage 配额不足：先剥离可重建的节点坐标后重试
			const stripped = stripRebuildableData(value);
			if (stripped) {
				try {
					localStorage.setItem(name, stripped);
					logger.warn("[CharacterStore]", "localStorage 配额不足，已跳过节点坐标持久化");
					clearBackup();
					return;
				} catch {
					// 仍然超出配额，继续降级到 IndexedDB 备份
				}
			}
			// 清理过期缓存，避免下次启动时旧缓存覆盖磁盘最新数据
			try {
				localStorage.removeItem(name);
			} catch {
				// 忽略
			}
			logger.warn("[CharacterStore]", "localStorage 配额不足，角色/大事记数据已转存磁盘/IndexedDB 备份");
			writeBackup(value);
		}
	},
	removeItem: (name) => {
		if (isDiskPersistenceEnabled()) {
			removeNovelScopedStateFromDisk(charactersAdapter);
			return;
		}
		localStorage.removeItem(name);
		clearBackup();
	},
}));

/** 启动时恢复因 localStorage 配额不足而转存 IndexedDB 的角色/大事记数据 */
export async function restoreCharacterStoreBackup(): Promise<void> {
	const raw = await loadCharacterBackup();
	if (!raw) return;
	try {
		const parsed = JSON.parse(raw) as { state?: Partial<CharacterState> };
		if (!parsed?.state) return;
		// 保留备份标记，待后续成功写入 localStorage 后再清理
		hasOverflowBackup = true;
		useCharacterStore.setState(parsed.state);
		logger.info("[CharacterStore]", "已从 IndexedDB 备份恢复角色/大事记数据");
	} catch (e) {
		logger.warn("[CharacterStore]", "解析 IndexedDB 备份失败:", e);
	}
}

export const useCharacterStore = create<CharacterState>()(
	persist(
		(set, get) => ({
			novelCharacters: {},
			characterRelationships: {},
			nodePositions: {},
			ignoredCharacterNames: {},
			worldbuilding: {},
			novelEvents: {},

			addCharacter: (novelId, character) => {
				const newCharacter = { ...character, id: generateId("char") };
				set((state) => {
					const updatedCharacters = [...(state.novelCharacters[novelId] ?? []), newCharacter];
					return { novelCharacters: { ...state.novelCharacters, [novelId]: updatedCharacters } };
				});
				return newCharacter.id;
			},

			updateCharacter: (novelId, characterId, character) =>
				set((state) => ({
					novelCharacters: {
						...state.novelCharacters,
						[novelId]: (state.novelCharacters[novelId] ?? []).map((ch) =>
							ch.id === characterId ? { ...ch, ...character } : ch
						),
					},
				})),

			removeCharacter: (novelId, characterId) =>
				set((state) => ({
					novelCharacters: {
						...state.novelCharacters,
						[novelId]: (state.novelCharacters[novelId] ?? []).filter((ch) => ch.id !== characterId),
					},
					// 同步清理该角色相关的所有关系，避免产生悬空关系
					characterRelationships: {
						...state.characterRelationships,
						[novelId]: (state.characterRelationships[novelId] ?? []).filter(
							(r) => r.sourceId !== characterId && r.targetId !== characterId
						),
					},
				})),

			getCharacters: (novelId) => get().novelCharacters[novelId] ?? [],

			setCharactersForNovel: (novelId, characters) =>
				set((state) => ({
					novelCharacters: { ...state.novelCharacters, [novelId]: characters },
				})),

			addRelationship: (novelId, relationship) => {
				const newRelationship: CharacterRelationship = {
					...relationship,
					id: generateId("rel"),
					novelId,
				};
				set((state) => {
					let updatedCharacters = state.novelCharacters[novelId] ?? [];
					updatedCharacters = syncNicknamesToCharacters(updatedCharacters, relationship.sourceNickname ?? [], relationship.targetId);
					updatedCharacters = syncNicknamesToCharacters(updatedCharacters, relationship.targetNickname ?? [], relationship.sourceId);
					return {
						characterRelationships: {
							...state.characterRelationships,
							[novelId]: [...(state.characterRelationships[novelId] ?? []), newRelationship],
						},
						novelCharacters: { ...state.novelCharacters, [novelId]: updatedCharacters },
					};
				});
			},

			updateRelationship: (novelId, relationshipId, relationship) =>
				set((state) => {
					let updatedCharacters = state.novelCharacters[novelId] ?? [];
					updatedCharacters = syncNicknamesToCharacters(updatedCharacters, relationship.sourceNickname ?? [], relationship.targetId);
					updatedCharacters = syncNicknamesToCharacters(updatedCharacters, relationship.targetNickname ?? [], relationship.sourceId);
					return {
						characterRelationships: {
							...state.characterRelationships,
							[novelId]: (state.characterRelationships[novelId] ?? []).map((r) =>
								r.id === relationshipId ? { ...r, ...relationship } : r
							),
						},
						novelCharacters: { ...state.novelCharacters, [novelId]: updatedCharacters },
					};
				}),

			removeRelationship: (novelId, relationshipId) =>
				set((state) => ({
					characterRelationships: {
						...state.characterRelationships,
						[novelId]: (state.characterRelationships[novelId] ?? []).filter((r) => r.id !== relationshipId),
					},
				})),

			getRelationshipsForNovel: (novelId) => get().characterRelationships[novelId] ?? [],

			setRelationshipsForNovel: (novelId, relationships) =>
				set((state) => ({
					characterRelationships: { ...state.characterRelationships, [novelId]: relationships },
				})),

			setNodePositions: (novelId, positions) =>
				set((state) => ({
					nodePositions: { ...state.nodePositions, [novelId]: positions },
				})),

			addIgnoredCharacterName: (novelId, name) =>
				set((state) => {
					const currentNames = state.ignoredCharacterNames[novelId] ?? [];
					if (currentNames.includes(name)) return state;
					return {
						ignoredCharacterNames: {
							...state.ignoredCharacterNames,
							[novelId]: [...currentNames, name],
						},
					};
				}),

			getIgnoredCharacterNames: (novelId) => get().ignoredCharacterNames[novelId] ?? [],

			setIgnoredCharacterNames: (novelId, names) =>
				set((state) => ({
					ignoredCharacterNames: { ...state.ignoredCharacterNames, [novelId]: names },
				})),

			getWorldbuilding: (novelId) => get().worldbuilding[novelId] ?? null,

			setWorldbuilding: (novelId, wb) =>
				set((state) => ({
					worldbuilding: { ...state.worldbuilding, [novelId]: wb },
				})),

			// --- 小说大事记 ---
			getEvents: (novelId) => get().novelEvents[novelId] ?? [],

			addEvent: (novelId, event) => {
				const newEvent: NovelEvent = {
					...event,
					id: generateId("evt"),
				};
				set((state) => {
					const current = state.novelEvents[novelId] ?? [];
					return {
						novelEvents: {
							...state.novelEvents,
							[novelId]: [...current, newEvent].sort((a, b) => a.timeOrder - b.timeOrder),
						},
					};
				});
			},

			updateEvent: (novelId, eventId, updates) => {
				const current = get().novelEvents[novelId] ?? [];
				const target = current.find((evt) => evt.id === eventId);
				const previousImage = target?.image;
				set((state) => ({
					novelEvents: {
						...state.novelEvents,
						[novelId]: (state.novelEvents[novelId] ?? [])
							.map((evt) => (evt.id === eventId ? { ...evt, ...updates } : evt))
							.sort((a, b) => a.timeOrder - b.timeOrder),
					},
				}));
				if (!target || !Object.prototype.hasOwnProperty.call(updates, "image")) {
					return Promise.resolve(true);
				}
				if (updates.image) {
					if (updates.image === previousImage) return Promise.resolve(true);
					return persistEventImage(novelId, eventId, updates.image);
				}
				if (!previousImage) return Promise.resolve(true);
				return removeEventImage(novelId, eventId);
			},

			removeEvent: (novelId, eventId) => {
				const target = (get().novelEvents[novelId] ?? []).find((evt) => evt.id === eventId);
				set((state) => {
					const current = state.novelEvents[novelId] ?? [];
					return {
						novelEvents: {
							...state.novelEvents,
							[novelId]: current.filter((evt) => evt.id !== eventId),
						},
					};
				});
				return target?.image
					? removeEventImage(novelId, eventId)
					: Promise.resolve(true);
			},

			setEvents: (novelId, events) => {
				const previous = get().novelEvents[novelId] ?? [];
				const sorted = [...events].sort((a, b) => a.timeOrder - b.timeOrder);
				set((state) => ({
					novelEvents: {
						...state.novelEvents,
						[novelId]: sorted,
					},
				}));
				// 双写同步：新增/更换图片写文件，删除/清除图片清理文件
				const previousImages = new Map(previous.map((evt) => [evt.id, evt.image]));
				const nextEvents = new Map(sorted.map((evt) => [evt.id, evt]));
				const tasks: Promise<boolean>[] = [];
				for (const prev of previous) {
					if (!prev.image) continue;
					const next = nextEvents.get(prev.id);
					if (!next?.image) tasks.push(removeEventImage(novelId, prev.id));
				}
				for (const evt of sorted) {
					if (!evt.image || evt.image === previousImages.get(evt.id)) continue;
					tasks.push(persistEventImage(novelId, evt.id, evt.image));
				}
				return tasks.length
					? Promise.all(tasks).then((results) => results.every(Boolean))
					: Promise.resolve(true);
			},

			clearNovelData: (novelId) => {
				const state = get();
				const previousEvents = state.novelEvents[novelId] ?? [];
				const updatedWorldbuilding = { ...state.worldbuilding };
				delete updatedWorldbuilding[novelId];
				set({
					novelCharacters: {
						...state.novelCharacters,
						[novelId]: [],
					},
					characterRelationships: {
						...state.characterRelationships,
						[novelId]: [],
					},
					nodePositions: {
						...state.nodePositions,
						[novelId]: {},
					},
					ignoredCharacterNames: {
						...state.ignoredCharacterNames,
						[novelId]: [],
					},
					worldbuilding: updatedWorldbuilding,
					novelEvents: {
						...state.novelEvents,
						[novelId]: [],
					},
				});
				const tasks = previousEvents
					.filter((evt) => evt.image)
					.map((evt) => removeEventImage(novelId, evt.id));
				return tasks.length
					? Promise.all(tasks).then((results) => results.every(Boolean))
					: Promise.resolve(true);
			},

			rebuildStatistics: (validNovelIds) => {
				const state = get();
				const validSet = new Set(validNovelIds);
				const removedEvents = Object.entries(state.novelEvents)
					.filter(([novelId]) => !validSet.has(novelId))
					.flatMap(([novelId, events]) =>
						events.filter((evt) => evt.image).map((evt) => ({ novelId, eventId: evt.id })),
					);
				set((state) => ({
					novelCharacters: filterRecordByKeys(state.novelCharacters, validNovelIds),
					characterRelationships: filterRecordByKeys(state.characterRelationships, validNovelIds),
					nodePositions: filterRecordByKeys(state.nodePositions, validNovelIds),
					ignoredCharacterNames: filterRecordByKeys(state.ignoredCharacterNames, validNovelIds),
					worldbuilding: filterRecordByKeys(state.worldbuilding, validNovelIds),
					novelEvents: filterRecordByKeys(state.novelEvents, validNovelIds),
				}));
				const tasks = removedEvents.map(({ novelId, eventId }) =>
					removeEventImage(novelId, eventId),
				);
				return tasks.length
					? Promise.all(tasks).then((results) => results.every(Boolean))
					: Promise.resolve(true);
			},
	}),
		{
			name: "novel-proofreader-characters",
			storage: characterStorage,
			partialize: (state) => ({
				novelCharacters: state.novelCharacters,
				characterRelationships: state.characterRelationships,
				nodePositions: state.nodePositions,
				ignoredCharacterNames: state.ignoredCharacterNames,
				worldbuilding: state.worldbuilding,
				novelEvents: state.novelEvents,
			}),
		},
	),
);

// 页面隐藏/卸载前刷新待写队列，降低事件数据 JSON 未落盘的风险
if (typeof window !== "undefined") {
	window.addEventListener("pagehide", () => {
		void flushDiskPersistenceWrites();
	});
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") void flushDiskPersistenceWrites();
	});
}
