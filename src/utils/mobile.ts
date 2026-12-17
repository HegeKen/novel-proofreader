// ============================================================
// 移动端判断工具函数（断点阶梯的唯一来源）
// ============================================================

/**
 * 统一断点阶梯。CSS @media 必须使用相同数值，禁止散落的 480/600/900。
 * - sm 640px：手机单列布局
 * - md 960px：移动端上界，覆盖常见平板竖屏（如小米平板 776px）
 * - lg 1280px：平板上界，覆盖常见平板横屏
 */
export const BREAKPOINTS = {
	sm: 640,
	md: 960,
	lg: 1280,
} as const;

/**
 * 判断当前是否为移动端设备（手机或平板竖屏）
 * @returns true 表示移动端，false 表示桌面端
 */
export function isMobileDevice(): boolean {
	if (typeof window === "undefined") return false;
	return window.innerWidth <= BREAKPOINTS.md;
}

/**
 * 判断当前是否为平板设备（961-1280px，覆盖常见平板横屏视口）
 * @returns true 表示平板
 */
export function isTabletDevice(): boolean {
	if (typeof window === "undefined") return false;
	const width = window.innerWidth;
	return width > BREAKPOINTS.md && width <= BREAKPOINTS.lg;
}

/**
 * 获取设备类型
 * @returns "mobile" | "tablet" | "desktop"
 */
export function getDeviceType(): "mobile" | "tablet" | "desktop" {
	if (typeof window === "undefined") return "desktop";
	const width = window.innerWidth;
	if (width <= BREAKPOINTS.md) return "mobile";
	if (width <= BREAKPOINTS.lg) return "tablet";
	return "desktop";
}

/**
 * 判断当前是否为 Android 平台（仅 Tauri Android 包内的 WebView 会命中）
 * @returns true 表示 Android
 */
export function isAndroidPlatform(): boolean {
	if (typeof navigator === "undefined") return false;
	return /Android/i.test(navigator.userAgent);
}