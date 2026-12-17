// ============================================================
// 移动端状态管理 Hook
// ============================================================

import { useState, useEffect, useCallback } from "react";
import { isMobileDevice, isTabletDevice, getDeviceType } from "../utils/mobile";

/**
 * 自定义 Hook：管理移动端状态
 * 断点统一取自 utils/mobile.ts 的 BREAKPOINTS（sm=640 / md=960 / lg=1280）
 * @returns isMobile - 是否为移动端（≤960px）
 * @returns isTablet - 是否为平板（961-1280px）
 * @returns deviceType - 设备类型
 * @returns checkMobile - 手动检查移动端状态
 */
export function useMobile() {
	// 使用函数初始值来设置初始状态，避免在 useEffect 中同步调用 setState
	const [isMobile, setIsMobile] = useState(() => isMobileDevice());
	const [isTablet, setIsTablet] = useState(() => isTabletDevice());
	const [deviceType, setDeviceType] = useState(() => getDeviceType());

	const checkMobile = useCallback(() => {
		setIsMobile(isMobileDevice());
		setIsTablet(isTabletDevice());
		setDeviceType(getDeviceType());
	}, []);

	useEffect(() => {
		window.addEventListener("resize", checkMobile);
		return () => window.removeEventListener("resize", checkMobile);
	}, [checkMobile]);

	return {
		isMobile,
		isTablet,
		deviceType,
		checkMobile,
	};
}