// ============================================================
// 外部链接打开：Tauri 端交给系统浏览器（移动端避免占用应用 WebView），Web 端新窗口打开
// ============================================================
import { invoke } from "@tauri-apps/api/core";
import { getBuildTarget } from "../lib/backend/runtime";

/** 在系统浏览器 / 新标签页中打开外部链接 */
export async function openExternalLink(url: string): Promise<void> {
	if (!url) return;
	if (getBuildTarget() !== "web") {
		try {
			await invoke("open_external_url", { url });
			return;
		} catch {
			// 原生调用失败时回退到新窗口
		}
	}
	window.open(url, "_blank", "noopener,noreferrer");
}
