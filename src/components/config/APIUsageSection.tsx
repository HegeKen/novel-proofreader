// ============================================================
// API 使用统计 — 请求量 / Token / 耗时统计与近七天用量柱状图
// ============================================================
import { useState, useMemo } from "react";
import type { ReactNode } from "react";
import { useAppMetaStore } from "../../stores/appMetaStore";
import { formatLargeNumber } from "../../utils/formatters";
import { Button, Progress } from "../ui";
import { Icons } from "../Icons";

export function APIUsageSection() {
	const apiUsage = useAppMetaStore((s) => s.apiUsage);
	const resetAPIUsage = useAppMetaStore((s) => s.resetAPIUsage);
	const [hoveredDay, setHoveredDay] = useState<string | null>(null);

	const successRate = apiUsage.totalRequests > 0
		? Math.round((apiUsage.successfulRequests / apiUsage.totalRequests) * 100) : 0;
	const errorRate = apiUsage.totalRequests > 0
		? Math.round((apiUsage.failedRequests / apiUsage.totalRequests) * 100) : 0;

	const avgDuration = apiUsage.totalRequests > 0 && apiUsage.totalDuration > 0
		? Math.round(apiUsage.totalDuration / apiUsage.totalRequests) : 0;

	const formatDuration = (ms: number): string => {
		if (ms < 1000) return `${ms}ms`;
		if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
		return `${Math.floor(ms / 60000)}m ${((ms % 60000) / 1000).toFixed(0)}s`;
	};

	const recentDays = useMemo(() => {
		const days: string[] = [];
		for (let i = 6; i >= 0; i--) {
			const date = new Date();
			date.setDate(date.getDate() - i);
			days.push(date.toISOString().split('T')[0]);
		}
		return days;
	}, []);

	const maxTokenValue = useMemo(() => {
		let max = 0;
		recentDays.forEach(day => {
			const dayStats = (apiUsage.dailyStats ?? {})[day];
			if (dayStats) {
				const total = (dayStats.inputTokens ?? 0) + (dayStats.outputTokens ?? 0);
				max = Math.max(max, total);
			}
		});
		return max || 1;
	}, [apiUsage.dailyStats, recentDays]);

	const formatDate = (dateStr: string) => {
		const date = new Date(dateStr);
		return `${date.getMonth() + 1}-${date.getDate().toString().padStart(2, '0')}`;
	};

	const formatTooltipDate = (dateStr: string) => {
		const date = new Date(dateStr);
		return `${date.getFullYear()}-${(date.getMonth() + 1).toString().padStart(2, '0')}-${date.getDate().toString().padStart(2, '0')}`;
	};

	const formatTokenStat = (value: number): { short: string; full: string } => {
		const full = value.toLocaleString();
		if (value >= 1_000_000_000) return { short: `${(value / 1_000_000_000).toFixed(1)}B`, full };
		if (value >= 1_000_000) return { short: `${(value / 1_000_000).toFixed(1)}M`, full };
		if (value >= 1_000) return { short: `${(value / 1_000).toFixed(1)}K`, full };
		return { short: String(value), full };
	};

	const totalTokenStat = formatTokenStat(apiUsage.totalTokens);
	const inputTokenStat = formatTokenStat(apiUsage.inputTokens);
	const outputTokenStat = formatTokenStat(apiUsage.outputTokens);

	const stats: { label: string; value: ReactNode; title?: string }[] = [
		{ label: "总请求数", value: String(apiUsage.totalRequests) },
		{ label: "成功请求", value: String(apiUsage.successfulRequests) },
		{ label: "失败请求", value: String(apiUsage.failedRequests) },
		{ label: "Token 总量", value: totalTokenStat.short, title: totalTokenStat.full },
		{ label: "输入 Token", value: inputTokenStat.short, title: inputTokenStat.full },
		{ label: "输出 Token", value: outputTokenStat.short, title: outputTokenStat.full },
		{ label: "平均耗时", value: formatDuration(avgDuration) },
		{ label: "最快耗时", value: formatDuration(apiUsage.minDuration) },
		{ label: "最慢耗时", value: formatDuration(apiUsage.maxDuration) },
	];

	return (
		<div className="cfg-group">
			<div className="cfg-group-head">
				<div className="cfg-group-heading">
					<div className="cfg-group-title"><Icons.barChart3 size={14} />API 使用统计</div>
					<p className="cfg-group-desc">汇总本机发起的 AI 请求次数、Token 消耗与响应耗时，仅保存在本地。</p>
				</div>
				<div className="cfg-group-actions">
					<Button size="sm" variant="secondary" onClick={resetAPIUsage}>
						<Icons.refresh size={12} />
						重置统计
					</Button>
				</div>
			</div>
			<div className="cfg-group-body">
				<div className="cfg-stat-grid">
					{stats.map((stat) => (
						<div key={stat.label} className="cfg-stat" title={stat.title}>
							<span className="cfg-stat-value">{stat.value}</span>
							<span className="cfg-stat-label">{stat.label}</span>
						</div>
					))}
				</div>

				<div className="cfg-meters">
					<div className="cfg-meter">
						<div className="cfg-meter-head">
							<span>成功率</span>
							<span className="cfg-meter-value">{successRate}%</span>
						</div>
						<Progress value={successRate} className="cfg-meter-bar" />
					</div>
					<div className="cfg-meter">
						<div className="cfg-meter-head">
							<span>失败率</span>
							<span className="cfg-meter-value">{errorRate}%</span>
						</div>
						<Progress value={errorRate} className="cfg-meter-bar cfg-meter-bar--danger" />
					</div>
				</div>

				{/* 近七天柱状图 */}
				{Object.keys(apiUsage.dailyStats ?? {}).length > 0 && (
					<div className="cfg-chart">
						<div className="cfg-chart-head">
							<Icons.calendar size={12} />
							近七天用量统计
						</div>
						<div className="cfg-chart-body">
							<div className="cfg-chart-axis">
								{[maxTokenValue, maxTokenValue * 0.75, maxTokenValue * 0.5, maxTokenValue * 0.25, 0].map((value, index) => (
									<span key={index}>
										{value >= 1000000 ? `${(value / 1000000).toFixed(0)}M` : value >= 1000 ? `${(value / 1000).toFixed(0)}K` : value}
									</span>
								))}
							</div>
							<div className="cfg-chart-bars">
								{recentDays.map(day => {
									const dayStats = (apiUsage.dailyStats ?? {})[day];
									if (!dayStats) return null;

									const inputTokens = dayStats.inputTokens ?? 0;
									const outputTokens = dayStats.outputTokens ?? 0;
									const dayTotal = inputTokens + outputTokens;
									const inputHeight = (inputTokens / maxTokenValue) * 100;
									const outputHeight = (outputTokens / maxTokenValue) * 100;
									const isHovered = hoveredDay === day;

									return (
										<div
											key={day}
											className="cfg-chart-group"
											onMouseEnter={() => setHoveredDay(day)}
											onMouseLeave={() => setHoveredDay(null)}
										>
											<div className="cfg-chart-stack">
												<div
													className={isHovered ? "cfg-chart-bar cfg-chart-bar--input is-hover" : "cfg-chart-bar cfg-chart-bar--input"}
													style={{ height: `${inputHeight}%` }}
												/>
												<div
													className={isHovered ? "cfg-chart-bar cfg-chart-bar--output is-hover" : "cfg-chart-bar cfg-chart-bar--output"}
													style={{ height: `${outputHeight}%` }}
												/>
											</div>
											<div className="cfg-chart-label">{formatDate(day)}</div>
											{isHovered && (
												<div className="cfg-chart-tip">
													<span className="cfg-chart-tip-date">{formatTooltipDate(day)}</span>
													<span className="cfg-chart-tip-total">{formatLargeNumber(dayTotal)} tokens</span>
													<span className="cfg-chart-tip-row">
														<i className="cfg-legend-dot cfg-legend-dot--input" />
														输入 {formatLargeNumber(inputTokens)}
													</span>
													<span className="cfg-chart-tip-row">
														<i className="cfg-legend-dot cfg-legend-dot--output" />
														输出 {formatLargeNumber(outputTokens)}
													</span>
													<span className="cfg-chart-tip-row">
														耗时 {formatDuration(dayStats.duration || 0)}
													</span>
												</div>
											)}
										</div>
									);
								})}
							</div>
						</div>
						<div className="cfg-chart-legend">
							<span className="cfg-chart-legend-item">
								<i className="cfg-legend-dot cfg-legend-dot--input" />输入
							</span>
							<span className="cfg-chart-legend-item">
								<i className="cfg-legend-dot cfg-legend-dot--output" />输出
							</span>
						</div>
					</div>
				)}

				{/* 提供商统计 */}
				{Object.keys(apiUsage.providerStats ?? {}).length > 0 && (
					<div className="cfg-subsection">
						<div className="cfg-subsection-head"><Icons.cache size={12} />按提供商统计</div>
						<div className="cfg-list">
							{Object.entries(apiUsage.providerStats ?? {}).map(([provider, stats]) => {
								const providerAvgDuration = stats.requests > 0 && stats.duration > 0
									? Math.round(stats.duration / stats.requests) : 0;
								return (
									<div key={provider} className="cfg-list-row">
										<div className="cfg-list-main">
											<span className="cfg-list-title">{provider}</span>
										</div>
										<div className="cfg-list-meta-row">
											<span>{stats.requests} 请求</span>
											<span>{stats.success} 成功</span>
											<span>{formatDuration(providerAvgDuration)}</span>
										</div>
									</div>
								);
							})}
						</div>
					</div>
				)}
			</div>
		</div>
	);
}
