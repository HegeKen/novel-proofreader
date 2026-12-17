// ============================================================
// 基础消息提示 — Radix Toast 封装
// aria-live 播报 / 手势关闭 / 自动计时；视觉为 .ui-toast
// ============================================================
import type { CSSProperties } from "react";
import * as ToastPrimitive from "@radix-ui/react-toast";
import { Icons } from "../Icons";

export interface ToastMessage {
	id: string;
	type: "success" | "error" | "warning" | "info";
	message: string;
	duration?: number;
}

const ICON_MAP = {
	success: Icons.checkCircle,
	error: Icons.error,
	warning: Icons.alertTriangle,
	info: Icons.info,
} as const;

const COLOR_MAP = {
	success: "var(--green)",
	error: "var(--red)",
	warning: "var(--yellow)",
	info: "var(--accent)",
} as const;

function ToastItem({ message, onClose }: { message: ToastMessage; onClose: (id: string) => void }) {
	const IconComponent = ICON_MAP[message.type];

	return (
		<ToastPrimitive.Root
			className="ui-toast"
			duration={message.duration ?? 3000}
			style={{ "--toast-accent": COLOR_MAP[message.type] } as CSSProperties}
			onOpenChange={(open) => {
				if (!open) onClose(message.id);
			}}
		>
			<span className="ui-toast-icon">
				<IconComponent size={16} />
			</span>
			<ToastPrimitive.Description className="ui-toast-body">
				{message.message}
			</ToastPrimitive.Description>
			<ToastPrimitive.Close className="ui-toast-close" aria-label="关闭">
				<Icons.close size={14} />
			</ToastPrimitive.Close>
		</ToastPrimitive.Root>
	);
}

export interface ToastContainerProps {
	messages: ToastMessage[];
	onClose: (id: string) => void;
}

export function ToastContainer({ messages, onClose }: ToastContainerProps) {
	if (messages.length === 0) return null;

	return (
		<ToastPrimitive.Provider swipeDirection="right">
			{messages.map((msg) => (
				<ToastItem key={msg.id} message={msg} onClose={onClose} />
			))}
			<ToastPrimitive.Viewport className="ui-toast-viewport" />
		</ToastPrimitive.Provider>
	);
}
