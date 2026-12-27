// ============================================================
// 基础弹窗 — Radix Dialog 封装
// 提供焦点陷阱 / Esc 关闭 / 滚动锁 / ARIA 语义；视觉为 .ui-dialog
// ============================================================
import { createContext } from "react";
import type { ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Icons } from "../Icons";
import { cn } from "../../utils/cn";

/** 弹窗底部操作栏上下文：底部按钮在移动端也需保留文字（见设计稿画板⑥④） */
// eslint-disable-next-line react-refresh/only-export-components -- 与 Dialog 成对使用的上下文
export const DialogFooterContext = createContext(false);

/** 统一关闭按钮 */
export function CloseButton({
	onClick,
	size = 16,
	className,
}: {
	onClick: () => void;
	size?: number;
	className?: string;
}) {
	return (
		<DialogPrimitive.Close asChild>
			<button type="button" className={cn("ui-dialog-close", className)} onClick={onClick} aria-label="关闭">
				<Icons.close size={size} />
			</button>
		</DialogPrimitive.Close>
	);
}

export type DialogSize = "sm" | "md" | "lg" | "xl" | "full";

export interface DialogProps {
	open: boolean;
	onClose: () => void;
	title: ReactNode;
	icon?: ReactNode;
	/** 内容区额外 className */
	className?: string;
	/** 内容区域 className（默认 ui-dialog-body） */
	bodyClassName?: string;
	children: ReactNode;
	/** 底部操作栏 */
	footer?: ReactNode;
	/** 底部操作栏布局：默认右对齐 */
	footerAlign?: "end" | "between";
	/** 是否 Portal 到 body */
	portal?: boolean;
	/** Portal 挂载目标，默认 document.body；嵌套弹窗可指向父弹窗容器以保留其层叠上下文 */
	portalContainer?: HTMLElement | null;
	/** 遮罩层额外 className */
	overlayClassName?: string;
	size?: DialogSize;
	/** 隐藏标题栏（自带头部的自定义布局） */
	hideHeader?: boolean;
	/** 点击遮罩是否关闭 */
	closeOnOverlayClick?: boolean;
	/** 标题右侧、关闭按钮之前的额外内容 */
	headerExtra?: ReactNode;
	/** 内联为页面级面板：不带传送门 / 遮罩 / 焦点陷阱，用于移动端 tab */
	inline?: boolean;
	/** 最小化回调：传入后标题栏显示最小化按钮 */
	onMinimize?: () => void;
	/** 最小化按钮提示文案（默认「最小化」） */
	minimizeLabel?: string;
}

export function Dialog({
	open,
	onClose,
	title,
	icon,
	className,
	bodyClassName,
	children,
	footer,
	footerAlign = "end",
	portalContainer,
	overlayClassName,
	size = "lg",
	hideHeader,
	closeOnOverlayClick = true,
	headerExtra,
	inline = false,
	onMinimize,
	minimizeLabel = "最小化",
}: DialogProps) {
	const content = (
		<DialogPrimitive.Content
			className={cn("ui-dialog", `ui-dialog--${size}`, inline && "ui-dialog--inline", className)}
			aria-describedby={undefined}
			onOpenAutoFocus={inline ? (event) => event.preventDefault() : undefined}
			onPointerDownOutside={(event) => {
				// 悬浮窗位于弹窗之外，点击恢复时不应被当作点击遮罩而关闭下方弹窗
				const target = event.target as Element | null;
				const isFloatingWindow = !!target?.closest?.(".task-float");
				if (inline || !closeOnOverlayClick || isFloatingWindow) event.preventDefault();
			}}
			onFocusOutside={(event) => {
				if (inline) event.preventDefault();
			}}
		>
			{hideHeader ? (
				<DialogPrimitive.Title className="sr-only">
					{typeof title === "string" ? title : "对话框"}
				</DialogPrimitive.Title>
			) : (
				<div className="ui-dialog-header">
					<DialogPrimitive.Title asChild>
						<div className="ui-dialog-title">
							{icon && <span className="ui-dialog-title-icon">{icon}</span>}
							<span className="truncate">{title}</span>
						</div>
					</DialogPrimitive.Title>
					{headerExtra}
					{onMinimize && (
						<button
							type="button"
							className="ui-dialog-close ui-dialog-minimize"
							onClick={onMinimize}
							aria-label={minimizeLabel}
							title={minimizeLabel}
						>
							<Icons.minus size={16} />
						</button>
					)}
					<CloseButton onClick={onClose} />
				</div>
			)}
			<div className={cn("ui-dialog-body", bodyClassName)}>{children}</div>
			{footer && (
				<div className={cn("ui-dialog-footer", footerAlign === "between" && "ui-dialog-footer--split")}>
					<DialogFooterContext.Provider value={true}>{footer}</DialogFooterContext.Provider>
				</div>
			)}
		</DialogPrimitive.Content>
	);

	// 内联模式：作为页面级 tab 内容渲染，不带 Portal / Overlay / 焦点陷阱 / 滚动锁
	if (inline) {
		return (
			<DialogPrimitive.Root
				open={open}
				modal={false}
				onOpenChange={(next) => {
					if (!next) onClose();
				}}
			>
				{content}
			</DialogPrimitive.Root>
		);
	}

	return (
		<DialogPrimitive.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<DialogPrimitive.Portal container={portalContainer ?? undefined}>
				<DialogPrimitive.Overlay className={cn("ui-overlay", overlayClassName)}>
					{content}
				</DialogPrimitive.Overlay>
			</DialogPrimitive.Portal>
		</DialogPrimitive.Root>
	);
}
