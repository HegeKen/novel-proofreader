// ============================================================
// 高峰时段提示横幅：DeepSeek 峰谷定价提醒
// ============================================================
import { useEffect, useState } from "react";
import { Icons } from "./Icons";

// 高峰时段定义（北京时间 UTC+8）
// 参考官方定价文档：https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
// DeepSeek 峰谷定价：空闲时段价格为高峰时段价格的一半（高峰 = 空闲 × 2）
// 高峰时段为北京时间周一至周五 9:00-12:00、14:00-18:00（其余为空闲时段），周末全天按空闲时段价格计费
const PEAK_PERIODS = [
	{ start: 9, end: 12 },
	{ start: 14, end: 18 },
];

/** 获取当前北京时间对应的日期（用于读取 UTC 字段得到北京时间） */
function getBeijingNow(): Date {
	return new Date(Date.now() + 8 * 3600 * 1000);
}

/** 判断当前是否处于高峰时段（周末全天按低谷价计费，不区分峰谷） */
function isInPeakPeriod(): boolean {
	const beijingNow = getBeijingNow();
	// 周末（0=周日，6=周六）全天统一按低谷时段价格，无高峰时段
	const day = beijingNow.getUTCDay();
	if (day === 0 || day === 6) return false;
	const hour = beijingNow.getUTCHours();
	return PEAK_PERIODS.some((p) => hour >= p.start && hour < p.end);
}

/** 根据 baseURL 和 model 判断提供商是否有峰谷定价 */
function hasPeakPricing(baseURL: string, model: string): boolean {
	const url = baseURL.toLowerCase();
	const mdl = model.toLowerCase();
	// DeepSeek 官方 API
	if (url.includes("deepseek")) return true;
	// SiliconFlow 代理 DeepSeek 模型
	if (url.includes("siliconflow") && mdl.includes("deepseek")) return true;
	// 腾讯云 TokenHub 透传 DeepSeek
	if (url.includes("tencent") && mdl.includes("deepseek")) return true;
	return false;
}

interface PeakHourBannerProps {
	/** API baseURL */
	baseURL: string;
	/** 模型名称 */
	model: string;
}

/** 高峰时段滚动横幅 */
export function PeakHourBanner({ baseURL, model }: PeakHourBannerProps) {
	const [inPeak, setInPeak] = useState(false);

	useEffect(() => {
		const check = () => {
			setInPeak(hasPeakPricing(baseURL, model) && isInPeakPeriod());
		};
		check();
		const interval = setInterval(check, 90000);
		return () => clearInterval(interval);
	}, [baseURL, model]);

	if (!inPeak) return null;

	return (
		<div className="peak-banner" role="status">
			<span className="peak-banner-icon">
				<Icons.alertTriangle size={14} />
			</span>
			<div className="peak-banner-marquee">
				<span className="peak-banner-text">
					当前处于 DeepSeek 高峰时段（北京时间周一至周五 9:00-12:00 / 14:00-18:00），高峰时段价格为空闲时段的 2 倍，请注意用量控制
					&emsp;&emsp;&emsp;&emsp;
					当前处于 DeepSeek 高峰时段（北京时间周一至周五 9:00-12:00 / 14:00-18:00），高峰时段价格为空闲时段的 2 倍，请注意用量控制
					&emsp;&emsp;&emsp;&emsp;
				</span>
			</div>
		</div>
	);
}
