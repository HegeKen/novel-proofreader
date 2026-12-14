// ============================================================
// 内置模型加载提示弹窗状态：由模型加载门控统一驱动
// ============================================================
import { create } from "zustand";

export type ModelLoadPromptKind = "llm" | "tts";

export interface ModelLoadPromptInfo {
	kind: ModelLoadPromptKind;
	/** 展示给用户的模型名称 */
	modelLabel: string;
	/** 加载耗时预估提示 */
	estimate: string;
}

interface ModelLoadPromptState extends ModelLoadPromptInfo {
	open: boolean;
	/** 是否正在加载模型 */
	busy: boolean;
	/** 加载失败时的错误信息 */
	error: string | null;
	showPrompt: (info: ModelLoadPromptInfo) => void;
	hidePrompt: () => void;
	setBusy: (busy: boolean) => void;
	setError: (error: string | null) => void;
}

export const useModelLoadPromptStore = create<ModelLoadPromptState>((set) => ({
	open: false,
	kind: "llm",
	modelLabel: "",
	estimate: "",
	busy: false,
	error: null,
	showPrompt: (info) => set({ open: true, ...info, busy: false, error: null }),
	hidePrompt: () => set({ open: false, busy: false, error: null }),
	setBusy: (busy) => set({ busy }),
	setError: (error) => set({ error }),
}));
