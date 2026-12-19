// ============================================================
// 错误边界 — 捕获渲染异常并展示友好的错误页面
// ============================================================
import { Component, type ReactNode } from "react";
import { Icons } from "./Icons";
import { logger } from "../utils/logger";
import { Button } from "./Button";

interface Props {
	children: ReactNode;
	fallback?: ReactNode;
	/** 边界内组件名，用于错误提示与日志定位 */
	name?: string;
	/** 发生渲染异常时回调，外层可据此展示 Toast 等全局提示 */
	onError?: (error: Error) => void;
	/** 局部崩溃时展示的可重试文案，优先级低于显式 fallback */
	fallbackLabel?: string;
}

interface State {
	hasError: boolean;
	error?: Error;
}

export class ErrorBoundary extends Component<Props, State> {
	state: State = { hasError: false };

	static getDerivedStateFromError(error: Error): State {
		return { hasError: true, error };
	}

	componentDidCatch(error: Error, info: React.ErrorInfo) {
		const label = this.props.name ? `[ErrorBoundary:${this.props.name}]` : "[ErrorBoundary]";
		logger.errorGeneric(label, error, info.componentStack);
		// fallback 会被直接使用，此处必须显式通知，避免弹窗崩溃后静默消失
		this.props.onError?.(error);
	}

	handleReset = () => {
		this.setState({ hasError: false, error: undefined });
	};

	handleReload = () => {
		window.location.reload();
	};

	handleCopy = () => {
		const text = `${this.state.error?.message}\n${this.state.error?.stack}`;
		navigator.clipboard.writeText(text).catch(() => {});
	};

	render() {
		if (this.state.hasError) {
			if (this.props.fallback) return this.props.fallback;

			// 局部兜底：不再静默消失，给出可点击重试的轻量提示
			if (this.props.fallbackLabel) {
				return (
					<button type="button" className="err-inline" onClick={this.handleReset}>
						<span className="err-inline-icon">
							<Icons.alertCircle size={16} />
						</span>
						<span>{this.props.fallbackLabel}加载失败，点击重试</span>
					</button>
				);
			}

			return (
				<div className="err-page">
					<div className="err-card">
						<span className="err-icon">
							<Icons.alertCircle size={22} />
						</span>
						<h2 className="err-title">应用出现异常</h2>
						<p className="err-message">{this.state.error?.message}</p>
						<div className="err-actions">
							<Button variant="secondary" size="sm" onClick={this.handleReset} icon={<Icons.reset size={14} />}>
								重试
							</Button>
							<Button variant="secondary" size="sm" onClick={this.handleReload} icon={<Icons.refreshCw size={14} />}>
								重新加载
							</Button>
							<Button variant="ghost" size="sm" onClick={this.handleCopy} icon={<Icons.copy size={14} />}>
								复制错误
							</Button>
						</div>
					</div>
				</div>
			);
		}
		return this.props.children;
	}
}
