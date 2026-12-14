// ============================================================
// 通用确认弹窗 — 基于 Dialog 原语，替代原生 window.confirm
// ============================================================
import React from "react";
import { Icons } from "../Icons";
import { Dialog } from "../ui/dialog";
import { Button } from "../ui/button";

interface ConfirmModalProps {
	show: boolean;
	title?: string;
	message: string;
	confirmText?: string;
	cancelText?: string;
	danger?: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
	show,
	title = "确认操作",
	message,
	confirmText = "确定",
	cancelText = "取消",
	danger = false,
	onConfirm,
	onCancel,
}) => {
	return (
		<Dialog
			open={show}
			onClose={onCancel}
			title={title}
			icon={danger ? <Icons.alertTriangle size={16} /> : <Icons.info size={16} />}
			size="sm"
			footer={
				<>
					<Button variant="secondary" onClick={onCancel}>
						{cancelText}
					</Button>
					<Button variant={danger ? "danger" : "primary"} onClick={onConfirm}>
						{confirmText}
					</Button>
				</>
			}
		>
			<p className="ui-dialog-description" style={{ whiteSpace: "pre-line" }}>
				{message}
			</p>
		</Dialog>
	);
};
