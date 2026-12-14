// ============================================================
// 样式类名合并工具 — clsx + tailwind-merge
// 新 UI 组件统一用它拼接 className，避免条件类名重复冲突
// ============================================================
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
	return twMerge(clsx(inputs));
}
