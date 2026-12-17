// ============================================================
// 账户余额显示 — 查询并展示 DeepSeek 账户余额
// 仅当 API Key 已配置且 baseURL 指向 DeepSeek 官方时启用
// ============================================================
import { useCallback, useEffect, useState } from "react";
import { fetchAccountBalance, detectProvider, type AccountBalance } from "../../utils/aiClient";
import { Button } from "../ui";
import { Icons } from "../Icons";
import { logger } from "../../utils/logger";

interface BalanceSectionProps {
	/** API baseURL */
	baseUrl: string;
	/** API Key */
	apiKey: string;
}

type BalanceState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "success"; data: AccountBalance }
	| { status: "error"; message: string };

/** 判断 baseURL 是否指向 DeepSeek 官方 API（余额接口仅官方提供） */
function isDeepSeekOfficial(baseUrl: string): boolean {
	const provider = detectProvider(baseUrl);
	return provider === "deepseek" && baseUrl.toLowerCase().includes("deepseek");
}

export function BalanceSection({ baseUrl, apiKey }: BalanceSectionProps) {
	const [state, setState] = useState<BalanceState>({ status: "idle" });

	const loadBalance = useCallback(async () => {
		if (!apiKey) {
			setState({ status: "idle" });
			return;
		}
		setState({ status: "loading" });
		try {
			const data = await fetchAccountBalance({ baseURL: baseUrl, apiKey });
			setState({ status: "success", data });
		} catch (err) {
			logger.warn("[AI]", "账户余额查询失败:", err);
			setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
		}
	}, [baseUrl, apiKey]);

	// 配置变化后自动刷新一次（微任务延迟，避免 effect 中同步 setState 触发级联渲染）
	useEffect(() => {
		queueMicrotask(() => {
			if (isDeepSeekOfficial(baseUrl) && apiKey) {
				void loadBalance();
			} else {
				setState({ status: "idle" });
			}
		});
	}, [baseUrl, apiKey, loadBalance]);

	// 非 DeepSeek 官方或未配置 Key 时不渲染
	if (!isDeepSeekOfficial(baseUrl) || !apiKey) return null;

	return (
		<div className="cfg-group">
			<div className="cfg-group-head">
				<div className="cfg-group-heading">
					<div className="cfg-group-title"><Icons.wallet size={14} />账户余额</div>
					<p className="cfg-group-desc">余额数据由服务商接口实时返回，仅 DeepSeek 官方接口提供。</p>
				</div>
				<div className="cfg-group-actions">
					<Button
						size="sm"
						variant="secondary"
						onClick={loadBalance}
						disabled={state.status === "loading"}
					>
						<Icons.refreshCw size={12} className={state.status === "loading" ? "spin" : undefined} />
						刷新
					</Button>
				</div>
			</div>
			<div className="cfg-group-body">
				{state.status === "loading" && (
					<span className="cfg-hint">正在查询余额…</span>
				)}

				{state.status === "error" && (
					<div className="cfg-result cfg-result--danger">
						<div className="cfg-result-head">
							<Icons.xCircle size={16} />
							<span className="cfg-result-status">余额查询失败</span>
						</div>
						<div className="cfg-result-body"><p>{state.message}</p></div>
					</div>
				)}

				{state.status === "success" && state.data.balance_infos.length > 0 && (
					<>
						{!state.data.is_available && (
							<div className="cfg-note cfg-note--warn">
								<Icons.alertTriangle size={14} />
								<span>账户当前不可用，请检查账户状态。</span>
							</div>
						)}
						<div className="cfg-stat-grid">
							{state.data.balance_infos.map((info) => (
								<div key={info.currency} className="cfg-stat">
									<span className="cfg-stat-label">{info.currency} 余额</span>
									<span className="cfg-stat-value">
										{Number(info.total_balance).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}
									</span>
									<span className="cfg-stat-note">
										赠送 {Number(info.granted_balance).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}
										· 充值 {Number(info.topped_up_balance).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}
									</span>
								</div>
							))}
						</div>
					</>
				)}

				{state.status === "success" && state.data.balance_infos.length === 0 && (
					<span className="cfg-hint">账户暂无余额信息</span>
				)}
			</div>
		</div>
	);
}
