// ============================================================
// macOS 系统权限引导
// ============================================================
import { invoke } from "@tauri-apps/api/core";
import { getBuildTarget } from "../lib/backend/runtime";

/** 是否 macOS 桌面端（Web 端按目标平台判定为 web，不展示桌面权限引导） */
export function isMacOSPlatform(): boolean {
	return getBuildTarget() === "macos";
}

/** 打开「隐私与安全性 → 完全磁盘访问权限」设置面板 */
export async function openFullDiskAccessSettings(): Promise<void> {
	await invoke("macos_open_full_disk_access_settings");
}

/** 查询当前是否已获得「完全磁盘访问权限」（非 macOS 或调用失败时返回 false） */
export async function checkFullDiskAccess(): Promise<boolean> {
	try {
		return await invoke<boolean>("macos_check_full_disk_access");
	} catch {
		return false;
	}
}
