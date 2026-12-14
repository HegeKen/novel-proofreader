// ============================================================
// 内置模型加载门控：任务触发时若模型未加载，先弹窗征求用户同意
// 支持校对模型（内置 LLM）与本地朗读/音色设计模型（TTS）
// ============================================================
import type { LocalModelConfig } from "../types";
import {
	useModelLoadPromptStore,
	type ModelLoadPromptKind,
} from "../stores/modelLoadPromptStore";
import { logger } from "./logger";
import { useLocalModelStore } from "../stores/localModelStore";

export interface ModelLoadRequest {
	kind: ModelLoadPromptKind;
	/** 同一次弹窗的去重键，默认使用 kind；不同引擎可传不同值 */
	dedupeKey?: string;
	/** 展示给用户的模型名称 */
	modelLabel: string;
	/** 加载耗时预估提示 */
	estimate: string;
	/** 用户确认后执行的加载流程，失败时抛出错误 */
	start: () => Promise<void>;
}

interface PendingRequest {
	key: string;
	request: ModelLoadRequest;
	resolve: (ok: boolean) => void;
}

let pending: PendingRequest | null = null;
let pendingPromise: Promise<boolean> | null = null;

/** 是否运行在 Tauri 环境（内置模型仅在桌面端可用） */
function isTauriRuntime(): boolean {
	return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 让等待加载确认的 Promise 支持取消信号 */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(new DOMException("请求已取消", "AbortError"));
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(new DOMException("请求已取消", "AbortError"));
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(err) => {
				signal.removeEventListener("abort", onAbort);
				reject(err);
			},
		);
	});
}

function settle(ok: boolean): void {
	const current = pending;
	pending = null;
	pendingPromise = null;
	useModelLoadPromptStore.getState().hidePrompt();
	current?.resolve(ok);
}

/**
 * 请求用户确认加载模型。
 * 同一去重键的并发请求共享同一个弹窗；不同键在前一个弹窗结束后依次展示。
 */
export function requestModelLoad(request: ModelLoadRequest): Promise<boolean> {
	const key = request.dedupeKey ?? request.kind;
	if (pendingPromise) {
		if (pending?.key === key) return pendingPromise;
		return pendingPromise.then((ok) => (ok ? requestModelLoad(request) : false));
	}

	pendingPromise = new Promise<boolean>((resolve) => {
		pending = { key, request, resolve };
		useModelLoadPromptStore.getState().showPrompt({
			kind: request.kind,
			modelLabel: request.modelLabel,
			estimate: request.estimate,
		});
	});
	return pendingPromise;
}

/** 弹窗内「立即加载模型并执行任务」 */
export async function confirmModelLoad(): Promise<void> {
	const current = pending;
	if (!current) return;
	const store = useModelLoadPromptStore.getState();
	if (store.busy) return;
	store.setBusy(true);
	store.setError(null);
	try {
		await current.request.start();
		if (pending === current) settle(true);
	} catch (err) {
		logger.errorGeneric("[ModelLoadGate] 模型加载失败", err);
		if (pending === current) {
			store.setBusy(false);
			store.setError(err instanceof Error ? err.message : String(err));
		}
	}
}

/** 弹窗内「取消任务」：终止等待，调用方应抛出 AbortError 结束任务 */
export function cancelModelLoad(): void {
	if (!pending) return;
	logger.info("[ModelLoadGate] 用户取消模型加载");
	settle(false);
}

/**
 * 校对本入口：内置模型已启用但尚未加载时弹窗确认并自动加载。
 * 用户取消时抛出 AbortError，交由上层静默终止任务。
 */
export async function ensureBuiltinModelReadyForTask(
	localConfig: LocalModelConfig,
	signal?: AbortSignal,
): Promise<void> {
	if (!localConfig.enabled || localConfig.modelSource !== "local-builtin") return;
	if (!isTauriRuntime()) return;

	const builtinStore = useLocalModelStore.getState();
	if (builtinStore.builtin.loadedModelId) return;
	// 页面刚启动时 store 可能尚未同步，先拉取一次真实状态
	await builtinStore.refreshBuiltinStatus();

	const builtin = useLocalModelStore.getState().builtin;
	if (builtin.loadedModelId) return;
	// 引擎不可用或没有可用模型时，交由原推理流程报错
	if (!builtin.engineReady) return;
	const model =
		builtin.downloadedModels.find((m) => m.recommended) ??
		builtin.downloadedModels[0] ??
		builtin.importedModels[0];
	if (!model) return;

	const ok = await raceAbort(
		requestModelLoad({
			kind: "llm",
			modelLabel: model.name || model.filename,
			estimate: "约 10–40 秒（取决于模型大小与设备性能）",
			start: async () => {
				const loaded = await useLocalModelStore
					.getState()
					.loadBuiltinModel(model.id, localConfig.builtinContextSize, localConfig.gpuLayers);
				if (!loaded) {
					throw new Error("内置模型加载失败，请检查模型文件是否完整或设备内存是否充足");
				}
			},
		}),
		signal,
	);
	if (!ok) throw new DOMException("用户取消加载内置模型", "AbortError");
}
