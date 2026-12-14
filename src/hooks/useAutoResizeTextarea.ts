import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

interface AutoResizeTextareaOptions {
	/**
	 * 最小高度（px）。不传时以「一行」为下限（等同单行输入框的高度）。
	 * 需要留出更大的空白输入区时显式传入。
	 */
	minHeight?: number;
	/** 最大高度（px）。超过后不再增高，改为内部滚动。默认 480 */
	maxHeight?: number;
	/** 是否把最大高度再限制为视口高度的 60%。默认 true；需要完整展示长文本时传 false */
	capToViewport?: boolean;
}

interface ResizeParams {
	minHeight?: number;
	maxHeight: number;
	capToViewport: boolean;
}

interface MeasureState {
	el: HTMLTextAreaElement;
	params: ResizeParams;
	lineHeight: number;
	baseTop: number;
	baseBottom: number;
	prevTransition: string;
	prevHeight: string;
	placeholder: string;
	hidePlaceholder: boolean;
	textHeight: number;
	border: number;
	rendered: number;
}

/** 每个元素第一次测到的原始内边距，用于「测量前还原」，避免 padding 反复震荡 */
const basePaddings = new WeakMap<HTMLElement, { top: number; bottom: number }>();

/** 待测量的元素队列：同一帧内多个 textarea 合并成一次批量测量，避免逐个强制重排 */
const pendingResizes = new Map<HTMLTextAreaElement, ResizeParams>();
let flushScheduled = false;

function scheduleFlush() {
	if (flushScheduled) return;
	flushScheduled = true;
	const run = () => {
		flushScheduled = false;
		flushResizeQueue();
	};
	if (typeof queueMicrotask === "function") {
		queueMicrotask(run);
	} else {
		void Promise.resolve().then(run);
	}
}

/**
 * 批量测量并设置高度：把「写样式 / 读尺寸」拆成多阶段，所有元素一起写、一起读，
 * 将 N 个 textarea 的 O(N) 次强制同步布局压缩为常数次。
 */
function flushResizeQueue() {
	if (pendingResizes.size === 0) return;
	const entries = Array.from(pendingResizes.entries());
	pendingResizes.clear();

	const states: MeasureState[] = [];

	// ── 阶段 1：写入测量前状态（padding 还原、高度归零、隐藏 placeholder） ──
	for (const [el, params] of entries) {
		const computed = getComputedStyle(el);
		const lineHeight = parseFloat(computed.lineHeight) || parseFloat(computed.fontSize) * 1.5 || 20;

		let base = basePaddings.get(el);
		if (!base) {
			base = { top: parseFloat(computed.paddingTop) || 0, bottom: parseFloat(computed.paddingBottom) || 0 };
			basePaddings.set(el, base);
		}

		// 关掉过渡：这些输入框带 `transition: all`，否则写高度后读到的仍是过渡起始值
		const prevTransition = el.style.transition;
		const prevHeight = el.style.height;
		const placeholder = el.placeholder;
		const hidePlaceholder = placeholder.length > 0 && el.value.length === 0;

		el.style.transition = "none";
		el.style.paddingTop = `${base.top}px`;
		el.style.paddingBottom = `${base.bottom}px`;
		el.style.minHeight = "0";
		el.style.height = "0px";
		if (hidePlaceholder) el.placeholder = "";

		states.push({
			el,
			params,
			lineHeight,
			baseTop: base.top,
			baseBottom: base.bottom,
			prevTransition,
			prevHeight,
			placeholder,
			hidePlaceholder,
			textHeight: 0,
			border: 0,
			rendered: 0,
		});
	}

	// ── 阶段 2：统一读取 scrollHeight / border，再统一还原 placeholder ──
	for (const state of states) {
		const scroll = state.el.scrollHeight; // = 文本行 + 上下内边距（不含边框）
		state.border = Math.max(state.el.offsetHeight - state.el.clientHeight, 0);
		state.textHeight = scroll - state.baseTop - state.baseBottom;
	}
	for (const state of states) {
		if (state.hidePlaceholder) state.el.placeholder = state.placeholder;
	}

	// ── 阶段 3：计算并写入目标高度 ──
	for (const state of states) {
		if (state.textHeight <= 0) continue;
		const { el, params, baseTop, baseBottom, border } = state;
		const natural = state.textHeight + baseTop + baseBottom + border;
		const oneLine = state.lineHeight + baseTop + baseBottom + border;
		const viewportCap = !params.capToViewport
			? Number.POSITIVE_INFINITY
			: typeof window === "undefined"
				? params.maxHeight
				: window.innerHeight * 0.6;
		const cap = Math.max(params.minHeight ?? oneLine, Math.min(params.maxHeight, viewportCap));
		const next = Math.min(Math.max(natural, params.minHeight ?? oneLine), cap);

		el.style.height = `${next}px`;
		el.style.overflowY = natural > cap ? "auto" : "hidden";
	}

	// ── 阶段 4：统一读取渲染高度，再写入垂直居中 padding ──
	for (const state of states) {
		state.rendered = state.textHeight > 0 ? state.el.offsetHeight : 0;
	}
	for (const state of states) {
		if (state.textHeight <= 0) continue;
		const space = state.rendered - state.border - state.textHeight;
		if (space > state.baseTop + state.baseBottom + 0.5) {
			const half = space / 2;
			state.el.style.paddingTop = `${half}px`;
			state.el.style.paddingBottom = `${half}px`;
		}
	}

	// ── 阶段 5：落地最终样式后恢复过渡与原始高度 ──
	for (const state of states) {
		const el = state.el;
		void el.offsetHeight;
		el.style.transition = state.prevTransition;
		if (el.style.height === "0px") el.style.height = state.prevHeight;
	}
}

/**
 * 让 textarea 随内容自动增高，完整展示已输入的文字，并在内容比容器矮时让文字垂直居中。
 *
 * 踩过的坑（都体现在下面的实现里）：
 * 1. **测量时必须把 `height` 和 `min-height` 归零**：否则 `rows` 属性、CSS `min-height`
 *    和当前高度都会把 `scrollHeight` 顶大，单行文字被撑成两三行的高度且顶对齐；
 * 2. **测量/设置期间必须临时关掉 transition**：这些输入框带 `transition: all`，
 *    写入高度后立刻读 `offsetHeight` 拿到的是**过渡动画的当前值**（起始值），
 *    于是「容器比内容高多少」会被算错，垂直居中永远不生效；
 * 3. **测量前还原原始 padding**：否则上一轮为居中加上的 padding 会被算进内容高度；
 * 4. 空内容时 `placeholder` 也参与 `scrollHeight`，测量期间临时移除。
 *
 * 另外：`value` 变化（含程序化写入）会重测；只监听宽度变化，避免「改高度 → 触发 observer
 * → 再改高度」的死循环；上限取 `maxHeight` 与视口高度 60% 的较小值。
 * 测量通过微任务队列合并批处理，多个实例同时挂载/更新时只触发常数次重排。
 */
export function useAutoResizeTextarea<T extends HTMLTextAreaElement = HTMLTextAreaElement>(
	value: string,
	{ minHeight, maxHeight = 480, capToViewport = true }: AutoResizeTextareaOptions = {},
) {
	const elRef = useRef<T | null>(null);

	const resize = useCallback(() => {
		const el = elRef.current;
		if (!el) return;
		pendingResizes.set(el, { minHeight, maxHeight, capToViewport });
		scheduleFlush();
	}, [minHeight, maxHeight, capToViewport]);

	// 推迟到微任务批量测量：layout effect 阶段只入队，仍会在绘制前完成，避免首帧闪烁
	useLayoutEffect(() => {
		resize();
	}, [resize, value]);

	useEffect(() => {
		const el = elRef.current;
		if (!el) return;

		// 只在宽度变化时重新测量（高度变化不触发，避免死循环）
		let lastWidth = el.clientWidth;
		let observer: ResizeObserver | undefined;
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver(() => {
				const width = el.clientWidth;
				if (Math.abs(width - lastWidth) < 1) return;
				lastWidth = width;
				resize();
			});
			observer.observe(el);
		}

		window.addEventListener("resize", resize);

		// 字体加载完成后行高会变，需要再测一次
		if (typeof document !== "undefined" && document.fonts) {
			void document.fonts.ready.then(resize).catch(() => undefined);
		}

		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", resize);
		};
	}, [resize]);

	const setRef = useCallback((el: T | null) => {
		elRef.current = el;
	}, []);

	return { setRef, resize };
}
