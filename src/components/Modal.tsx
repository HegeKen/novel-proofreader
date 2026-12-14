// ============================================================
// 通用弹窗外壳组件 — 统一 modal-overlay / config-header / 关闭按钮
// 底层由 Radix Dialog 提供焦点陷阱 / Esc 关闭 / 滚动锁
// ============================================================
import { Dialog, type DialogProps } from "./ui/dialog";

export { CloseButton } from "./ui/dialog";

export type ModalProps = DialogProps;

export function Modal(props: DialogProps) {
	return <Dialog {...props} />;
}
