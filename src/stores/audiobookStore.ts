// ============================================================
// 有声书编排状态 — 按小说 + 章节持久化角色分配与音频状态
// ============================================================
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createNovelScopedDiskStorage, audiobookAdapter } from "../utils/novelScopedPersistence";
import type { AudiobookProject, AudiobookSegment } from "../utils/audiobook";

interface AudiobookState {
	projects: Record<string, AudiobookProject>;
	/** 是否开启草稿定时自动保存 */
	draftAutoSaveEnabled: boolean;
	/** 自动保存间隔（秒） */
	draftAutoSaveIntervalSec: number;
	/** Freesound 开放 API Key（音效素材库检索用，用户自备） */
	freesoundApiKey: string;
	setFreesoundApiKey: (key: string) => void;
	setProject: (key: string, project: AudiobookProject) => void;
	updateProject: (key: string, patch: Partial<AudiobookProject>) => void;
	updateSegment: (key: string, segmentId: string, patch: Partial<AudiobookSegment>) => void;
	setSegments: (key: string, segments: AudiobookSegment[]) => void;
	setAmbience: (key: string, ambience: AudiobookProject["ambience"]) => void;
	removeProject: (key: string) => void;
	setDraftAutoSaveEnabled: (enabled: boolean) => void;
	setDraftAutoSaveIntervalSec: (seconds: number) => void;
}

export const useAudiobookStore = create<AudiobookState>()(
	persist(
		(set) => ({
			projects: {},
			draftAutoSaveEnabled: true,
			draftAutoSaveIntervalSec: 120,
			freesoundApiKey: "",
			setFreesoundApiKey: (key) => set({ freesoundApiKey: key.trim() }),
			setProject: (key, project) =>
				set((state) => ({ projects: { ...state.projects, [key]: project } })),
			updateProject: (key, patch) =>
				set((state) => {
					const project = state.projects[key];
					if (!project) return state;
					return {
						projects: {
							...state.projects,
							[key]: { ...project, ...patch, updatedAt: Date.now() },
						},
					};
				}),
			updateSegment: (key, segmentId, patch) =>
				set((state) => {
					const project = state.projects[key];
					if (!project) return state;
					return {
						projects: {
							...state.projects,
							[key]: {
								...project,
								segments: project.segments.map((segment) =>
									segment.id === segmentId ? { ...segment, ...patch } : segment,
								),
								updatedAt: Date.now(),
							},
						},
					};
				}),
			setSegments: (key, segments) =>
				set((state) => {
					const project = state.projects[key];
					if (!project) return state;
					return {
						projects: {
							...state.projects,
							[key]: { ...project, segments, updatedAt: Date.now() },
						},
					};
				}),
			setAmbience: (key, ambience) =>
				set((state) => {
					const project = state.projects[key];
					if (!project) return state;
					return {
						projects: {
							...state.projects,
							[key]: { ...project, ambience, updatedAt: Date.now() },
						},
					};
				}),
			removeProject: (key) =>
				set((state) => {
					const projects = { ...state.projects };
					delete projects[key];
					return { projects };
				}),
			setDraftAutoSaveEnabled: (enabled) => set({ draftAutoSaveEnabled: enabled }),
			setDraftAutoSaveIntervalSec: (seconds) =>
				set({ draftAutoSaveIntervalSec: Math.max(30, Math.round(seconds)) }),
		}),
		{
			name: "novel-proofreader-audiobook",
			storage: createNovelScopedDiskStorage(audiobookAdapter),
			version: 1,
			partialize: (state) => {
				// 重新加载时把中断的生成状态恢复为待生成
				const projects: Record<string, AudiobookProject> = {};
				for (const [key, project] of Object.entries(state.projects)) {
					projects[key] = {
						...project,
						segments: project.segments.map((segment) =>
							segment.status === "generating"
								? { ...segment, status: "pending" as const }
								: segment,
						),
					};
				}
				return {
					projects,
					draftAutoSaveEnabled: state.draftAutoSaveEnabled,
					draftAutoSaveIntervalSec: state.draftAutoSaveIntervalSec,
					freesoundApiKey: state.freesoundApiKey,
				};
			},
		},
	),
);
