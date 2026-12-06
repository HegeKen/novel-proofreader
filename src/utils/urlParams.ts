// ============================================================
// URL 参数读写：用 history.replaceState 把导航/弹窗状态编码进 URL，
// 使整页刷新后能回落原状态（当前页面 Home/主界面、打开的 modal）。
// 主界面的 bookId/chapter/readingMode 也在此统一管理。
// ============================================================

interface URLParams {
	bookId?: number;
	chapter?: number;
	readingMode?: "true" | "false";
	// "true" 停在首页，"false" 进入主界面；缺失时由调用方按既有规则推断
	home?: "true" | "false";
	// HomePage 上当前打开的弹窗：下载应用 / 文本对比
	modal?: "download" | "diff";
}

export type URLModal = NonNullable<URLParams["modal"]>;

export function parseURLParams(): URLParams {
	if (typeof window === "undefined") return {};

	const params = new URLSearchParams(window.location.search);
	const modalRaw = params.get("modal");
	const modal: URLParams["modal"] = modalRaw === "download" || modalRaw === "diff" ? modalRaw : undefined;
	return {
		bookId: params.has("bookId") ? parseInt(params.get("bookId")!, 10) : undefined,
		chapter: params.has("chapter") ? parseInt(params.get("chapter")!, 10) : undefined,
		readingMode: (params.get("readingMode") as URLParams["readingMode"]) ?? undefined,
		home: (params.get("home") as URLParams["home"]) ?? undefined,
		modal,
	};
}

export function updateURLParams(updates: Partial<URLParams>) {
	if (typeof window === "undefined") return;

	const params = new URLSearchParams(window.location.search);

	for (const [key, value] of Object.entries(updates)) {
		if (value === undefined || value === null) {
			params.delete(key);
		} else {
			params.set(key, String(value));
		}
	}

	const newURL = params.toString()
		? `${window.location.pathname}?${params.toString()}`
		: window.location.pathname;

	window.history.replaceState(null, "", newURL);
}
