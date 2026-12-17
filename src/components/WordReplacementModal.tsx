// ============================================================
// 敏感词替换弹窗：管理 TTS 朗读前的敏感词替换规则
// ============================================================
import { useState, useCallback } from "react";
import { Icons } from "./Icons";
import { Modal } from "./Modal";
import { EmptyState } from "./EmptyState";
import { Button } from "./Button";
import { IconButton, Input, Switch } from "./ui";
import { ConfirmModal } from "./config/ConfirmModal";
import { useWordReplacementStore, type WordReplacement } from "../stores/wordReplacementStore";

interface Props {
	open: boolean;
	onClose: () => void;
}

export function WordReplacementModal({ open, onClose }: Props) {
	const {
		replacements,
		enabled,
		setEnabled,
		addReplacement,
		removeReplacement,
		updateReplacement,
		clearAllReplacements,
	} = useWordReplacementStore();
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editOriginal, setEditOriginal] = useState("");
	const [editReplacement, setEditReplacement] = useState("");
	const [newOriginal, setNewOriginal] = useState("");
	const [newReplacement, setNewReplacement] = useState("");
	const [confirmModal, setConfirmModal] = useState<{
		show: boolean;
		message: string;
		onConfirm: () => void;
	}>({ show: false, message: "", onConfirm: () => {} });

	const handleStartEdit = useCallback((item: WordReplacement) => {
		setEditingId(item.id);
		setEditOriginal(item.original);
		setEditReplacement(item.replacement);
	}, []);

	const handleSaveEdit = useCallback(() => {
		if (editingId && editOriginal && editReplacement) {
			updateReplacement(editingId, editOriginal, editReplacement);
			setEditingId(null);
			setEditOriginal("");
			setEditReplacement("");
		}
	}, [editingId, editOriginal, editReplacement, updateReplacement]);

	const handleCancelEdit = useCallback(() => {
		setEditingId(null);
		setEditOriginal("");
		setEditReplacement("");
	}, []);

	const handleAdd = useCallback(() => {
		if (newOriginal && newReplacement) {
			addReplacement(newOriginal, newReplacement);
			setNewOriginal("");
			setNewReplacement("");
		}
	}, [newOriginal, newReplacement, addReplacement]);

	const handleClearAll = useCallback(() => {
		setConfirmModal({
			show: true,
			message: "确定要清空所有替换词组吗？",
			onConfirm: () => {
				clearAllReplacements();
				setConfirmModal(prev => ({ ...prev, show: false }));
			},
		});
	}, [clearAllReplacements]);

	if (!open) return null;

	return (
		<>
			<Modal
				open
				onClose={onClose}
				title="敏感词替换"
				icon={<Icons.punctuation size={16} />}
				size="md"
				footer={
					<>
						{replacements.length > 0 && (
							<Button variant="danger" onClick={handleClearAll}>
								<Icons.trash2 size={15} />
								<span>清空全部</span>
							</Button>
						)}
						<Button variant="primary" onClick={onClose}>
							<Icons.checkCircle size={15} />
							<span>完成</span>
						</Button>
					</>
				}
			>
				<div className="wrep-body">
					{/* 总开关 */}
					<div className="wrep-section">
						<div className="wrep-toggle-row">
							<div className="wrep-toggle-text">
								<span className="wrep-toggle-title">启用敏感词替换</span>
								<span className="ui-field-hint">
									{enabled
										? "朗读前会将文本中的敏感词替换为指定词组"
										: "已关闭：朗读时保持原文，下方规则暂不生效"}
								</span>
							</div>
							<Switch checked={enabled} onCheckedChange={setEnabled} aria-label="启用敏感词替换" />
						</div>
					</div>

					{/* 新增词组 */}
					<div className="wrep-section">
						<div className="wrep-section-label">添加替换规则</div>
						<div className="wrep-add-row">
							<Input
								type="text"
								placeholder="原始词组"
								value={newOriginal}
								onChange={(e) => setNewOriginal(e.target.value)}
							/>
							<span className="wrep-arrow">
								<Icons.chevronRight size={16} />
							</span>
							<Input
								type="text"
								placeholder="替换词组"
								value={newReplacement}
								onChange={(e) => setNewReplacement(e.target.value)}
							/>
							<Button
								variant="primary"
								icon={<Icons.plus size={14} />}
								onClick={handleAdd}
								disabled={!newOriginal || !newReplacement}
							>
								添加
							</Button>
						</div>
					</div>

					{/* 词组列表 */}
					<div className="wrep-section">
						<div className="wrep-section-head">
							<span className="wrep-section-label">替换规则列表</span>
							<span className="wrep-section-count">{replacements.length} 条</span>
						</div>
						<div className="wrep-list">
							{replacements.length === 0 ? (
								<EmptyState
									icon={<Icons.punctuation size={24} />}
									message="暂无替换规则"
									hint="添加敏感词替换规则，避免 TTS 生成被拒绝"
								/>
							) : (
								<div className="wrep-table ui-card">
									<div className="wrep-table-header">
										<span>原始词组</span>
										<span />
										<span>替换词组</span>
										<span className="wrep-table-actions">操作</span>
									</div>
									<div className="wrep-table-body">
										{replacements.map((item) => (
											<div key={item.id} className="wrep-row">
												{editingId === item.id ? (
													<>
														<Input
															type="text"
															className="wrep-edit-input"
															value={editOriginal}
															onChange={(e) => setEditOriginal(e.target.value)}
														/>
														<span className="wrep-arrow">
															<Icons.chevronRight size={14} />
														</span>
														<Input
															type="text"
															className="wrep-edit-input"
															value={editReplacement}
															onChange={(e) => setEditReplacement(e.target.value)}
														/>
														<div className="wrep-row-actions">
															<IconButton size="sm" label="保存" onClick={handleSaveEdit}>
																<Icons.check size={14} />
															</IconButton>
															<IconButton size="sm" label="取消" onClick={handleCancelEdit}>
																<Icons.x size={14} />
															</IconButton>
														</div>
													</>
												) : (
													<>
														<span className="wrep-original">{item.original}</span>
														<span className="wrep-arrow">
															<Icons.chevronRight size={14} />
														</span>
														<span className="wrep-replacement">{item.replacement}</span>
														<div className="wrep-row-actions">
															<IconButton size="sm" label="编辑" onClick={() => handleStartEdit(item)}>
																<Icons.edit size={14} />
															</IconButton>
															<IconButton
																size="sm"
																label="删除"
																className="wrep-row-danger"
																onClick={() => removeReplacement(item.id)}
															>
																<Icons.trash2 size={14} />
															</IconButton>
														</div>
													</>
												)}
											</div>
										))}
									</div>
								</div>
							)}
						</div>
					</div>

					{/* 说明 */}
					<div className="wrep-section">
						<div className="wrep-section-label">
							<Icons.sparkle size={14} />使用说明
						</div>
						<ul className="wrep-tips">
							<li>在请求 TTS 大模型前，系统会自动将文本中的敏感词替换为指定词组</li>
							<li>用顶部的「启用敏感词替换」开关可临时关闭替换，关闭后朗读保持原文</li>
							<li>替换规则按添加顺序依次执行，词组前后的空格会自动忽略</li>
							<li>支持中英文词组替换</li>
						</ul>
					</div>
				</div>
			</Modal>

			<ConfirmModal
				show={confirmModal.show}
				title="清空替换词组"
				message={confirmModal.message}
				danger
				confirmText="确定"
				cancelText="取消"
				onConfirm={confirmModal.onConfirm}
				onCancel={() => setConfirmModal(prev => ({ ...prev, show: false }))}
			/>
		</>
	);
}
