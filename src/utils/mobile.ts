// ============================================================
// 移动端判断工具函数
// ============================================================

/**
 * 判断当前是否为移动端设备（手机或平板竖屏）
 * 阈值 960px 覆盖常见平板竖屏视口（如小米平板 776px），避免多栏布局挤占中间阅读区
 * @returns true 表示移动端，false 表示桌面端
 */
export function isMobileDevice(): boolean {
	if (typeof window === "undefined") return false;
	return window.innerWidth <= 960;
}

/**
 * 判断当前是否为平板设备（961-1280px，覆盖常见平板横屏视口）
 * @returns true 表示平板
 */
export function isTabletDevice(): boolean {
	if (typeof window === "undefined") return false;
	const width = window.innerWidth;
	return width > 960 && width <= 1280;
}

/**
 * 获取设备类型
 * @returns "mobile" | "tablet" | "desktop"
 */
export function getDeviceType(): "mobile" | "tablet" | "desktop" {
	if (typeof window === "undefined") return "desktop";
	const width = window.innerWidth;
	if (width <= 960) return "mobile";
	if (width <= 1280) return "tablet";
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