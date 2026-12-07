import { useState } from "react";
import { useNovelStore } from "../../stores/novelStore";
import { useCharacterStore } from "../../stores/characterStore";
import { useRoleplayStore } from "../../stores/roleplayStore";
import { useUIStore } from "../../stores/uiStore";
import { isMacOSPlatform, openFullDiskAccessSettings } from "../../utils/systemPermissions";
import { exportAppBackup, importAppBackup, restoreAppBackup } from "../../utils/appBackup";
import { logger } from "../../utils/logger";
import { Icons } from "../Icons";
import { ConfirmModal } from "./ConfirmModal";

export function DataManagementSection() {
	const novels = useNovelStore((s) => s.novels);
	const removeNovel = useNovelStore((s) => s.removeNovel);
	const clearAllCache = useNovelStore((s) => s.clearAllCache);
	const novelCharacters = useCharacterStore((s) => s.novelCharacters);
	const clearNovelData = useCharacterStore((s) => s.clearNovelData);
	const rebuildStatistics = useCharacterStore((s) => s.rebuildStatistics);
	const clearRoleplayNovelData = useRoleplayStore((s) => s.clearNovelData);
	const rebuildRoleplayStatistics = useRoleplayStore((s) => s.rebuildStatistics);
	const totalNovels = novels.length;
	const totalCharacters = Object.values(novelCharacters).reduce((acc, chars) => acc + chars.length, 0);
	const novelListTotalCharacters = novels.reduce((acc, novel) => acc + (novelCharacters[novel.id]?.length ?? 0), 0);
	const hasStatsMismatch = totalCharacters !== novelListTotalCharacters;

	const showToast = useUIStore((s) => s.showToast);
	const isMacOS = isMacOSPlatform();
	const [backupOperation, setBackupOperation] = useState<"export" | "import" | null>(null);

	const handleOpenFullDiskAccess = async () => {
		try {
			await openFullDiskAccessSettings();
			showToast("请在系统设置中把 Proof Reader 添加到「完全磁盘访问权限」", "info", 6000);
		} catch (err) {
			showToast(err instanceof Error ? err.message : String(err), "error");
		}
	};

	const [confirmModal, setConfirmModal] = useState<{
		show: boolean;
		title?: string;
		message: string;
		danger?: boolean;
		confirmText?: string;
		onConfirm: () => void;
	}>({ show: false, message: "", onConfirm: () => {} });

	const performExport = async () => {
		setBackupOperation("export");
		try {
			const result = await exportAppBackup();
			if (result === "success") showToast("全量备份已完成", "success");
			if (result === "started") showToast("备份下载已开始，大型模型需要更长的打包时间", "success", 5000);
		} catch (error) {
			logger.errorGeneric("[Backup] 导出失败", error);
			showToast(`备份失败：${error instanceof Error ? error.message : String(error)}`, "error", 6000);
		} finally {
			setBackupOperation(null);
		}
	};

	const handleExportBackup = () => {
		setConfirmModal({
			show: true,
			title: "备份全部 App 数据",
			message: "备份将包含书籍正文、角色、API 设置与密钥、本地模型、替换词等全部应用数据。\n\n任何获得备份文件的人都可能使用其中的 API Key，请将文件保存在安全位置。",
			confirmText: "开始备份",
			onConfirm: () => { void performExport(); },
		});
	};

	const performImport = async () => {
		setBackupOperation("import");
		try {
			const data = await importAppBackup();
			if (!data) return;
			await restoreAppBackup(data);
			showToast("备份导入完成，即将重新加载应用", "success");
			window.setTimeout(() => window.location.reload(), 800);
		} catch (error) {
			useNovelStore.getState().saveCurrentNovel();
			logger.errorGeneric("[Backup] 导入失败", error);
			showToast(`导入失败：${error instanceof Error ? error.message : String(error)}`, "error", 6000);
		} finally {
			setBackupOperation(null);
		}
	};

	const handleImportBackup = () => {
		setConfirmModal({
			show: true,
			title: "导入全量备份",
			message: "导入后，备份中的设置、书籍和角色将替换当前数据，同名本地模型文件也会被覆盖。\n\n建议先备份当前数据。确认后继续选择 ZIP 备份文件。",
			danger: true,
			confirmText: "选择备份文件",
			onConfirm: () => { void performImport(); },
		});
	};

	const handleClearNovelData = (novelId: string, novelName: string) => {
		setConfirmModal({
			show: true,
			title: "清除数据",
			message: `确定要清除"${novelName}"的所有数据吗？\n\n这将删除该小说的角色、关系、世界观等所有关联数据。\n此操作不可恢复！`,
			danger: true,
			onConfirm: () => {
				clearNovelData(novelId);
				clearRoleplayNovelData(novelId);
				window.location.reload();
			},
		});
	};

	const handleDeleteNovel = (novelId: string, novelName: string) => {
		setConfirmModal({
			show: true,
			title: "删除小说",
			message: `确定要删除小说"${novelName}"吗？\n\n这将删除小说本身及其所有关联数据。\n此操作不可恢复！`,
			danger: true,
			onConfirm: () => {
				removeNovel(novelId);
				clearNovelData(novelId);
				clearRoleplayNovelData(novelId);
				window.location.reload();
			},
		});
	};

	const handleClearAll = () => {
		setConfirmModal({
			show: true,
			title: "清除所有数据",
			message: "确定要清除所有数据吗？\n\n此操作将清除所有小说、角色信息和编号，恢复为初始状态。\n此操作不可恢复！",
			danger: true,
			onConfirm: () => {
				clearAllCache();
				// 只清除小说、角色和角色扮演数据的持久化缓存（保留 AI 配置等其他设置）
				localStorage.removeItem("novel-proofreader-novels");
				localStorage.removeItem("novel-proofreader-characters");
				localStorage.removeItem("novel-proofreader-roleplay");
				window.location.reload();
			},
		});
	};

	const handleRebuildStatistics = () => {
		setConfirmModal({
			show: true,
			title: "重建统计数据",
			message: `检测到统计数据不一致（统计角色数 ${totalCharacters} ≠ 小说列表角色数之和 ${novelListTotalCharacters}）。\n\n将根据小说列表中的角色信息重建统计，移除已删除小说的残留角色数据。\n此操作不可恢复！`,
			danger: true,
			onConfirm: () => {
				rebuildStatistics(novels.map(n => n.id));
				rebuildRoleplayStatistics(novels.map(n => n.id));
			},
		});
	};

	return (
		<div className="config-section data-management-section">
			<div className="data-stats">
				<div className="stat-item">
					<Icons.book size={20} />
					<div className="stat-info">
						<span className="stat-value">{totalNovels}</span>
						<span className="stat-label">小说数量</span>
					</div>
				</div>
				<div className="stat-divider"></div>
				<div className="stat-item">
					<Icons.user size={20} />
					<div className="stat-info">
						<span className="stat-value">{totalCharacters}</span>
						<span className="stat-label">角色数量</span>
					</div>
				</div>
			</div>

			{hasStatsMismatch && (
				<div className="stats-mismatch-banner">
					<div className="mismatch-info">
						<Icons.alertCircle size={16} />
						<span>统计数据不一致：总角色数（{totalCharacters}）≠ 小说列表角色数之和（{novelListTotalCharacters}）</span>
					</div>
					<button className="rebuild-stats-btn" onClick={handleRebuildStatistics}>
						<Icons.refreshCw size={14} />
						重建统计数据
					</button>
				</div>
			)}

			<div className="data-action-card data-action-card--backup">
				<div className="action-header">
					<div className="action-icon backup"><Icons.saveOriginal size={20} /></div>
					<div className="action-title">
						<span className="action-label">数据备份与恢复</span>
						<span className="action-desc">
							将书籍正文、角色与关系、AI/API 设置、本地模型、语音与校对设置、替换词、阅读进度等打包为一个 ZIP 文件。
						</span>
					</div>
				</div>
				<div className="action-footer backup-action-footer">
					<span className="backup-sensitive"><Icons.alertCircle size={14} />备份包含 API Key 等敏感信息，请妥善保管；模型越大，备份文件越大。</span>
					<div className="backup-action-buttons">
						<button className="btn btn-primary" onClick={handleExportBackup} disabled={backupOperation !== null}>
							{backupOperation === "export" ? <Icons.loader2 size={14} className="spin" /> : <Icons.download size={14} />}
							{backupOperation === "export" ? "正在备份" : "备份全部数据"}
						</button>
						<button className="btn btn-secondary" onClick={handleImportBackup} disabled={backupOperation !== null}>
							{backupOperation === "import" ? <Icons.loader2 size={14} className="spin" /> : <Icons.upload size={14} />}
							{backupOperation === "import" ? "正在导入" : "导入备份"}
						</button>
					</div>
				</div>
			</div>

			{/* 小说列表 */}
			{novels.length > 0 && (
				<div className="novel-list-section">
					<div className="section-sub-label"><Icons.book size={14} />小说列表</div>
					<div className="novel-list">
						{novels.map(novel => {
							const characters = novelCharacters[novel.id] ?? [];
							return (
								<div key={novel.id} className="novel-item">
									<div className="novel-info">
										<div className="novel-name">{novel.name}</div>
										<div className="novel-meta">
											<span className="novel-chapters">{novel.chapters?.length ?? 0} 章</span>
											<span className="novel-divider">·</span>
											<span className="novel-characters">{characters.length} 角色</span>
										</div>
									</div>
									<div className="novel-actions">
										<button
											className="action-btn"
											onClick={() => handleClearNovelData(novel.id, novel.name)}
											title="清除数据"
										>
											<Icons.brushCleaning size={14} />
										</button>
										<button
											className="action-btn"
											onClick={() => handleDeleteNovel(novel.id, novel.name)}
											title="删除小说"
										>
											<Icons.trash2 size={14} />
										</button>
									</div>
								</div>
							);
						})}
					</div>
				</div>
			)}

			{/* macOS 完全磁盘访问权限 */}
			{isMacOS && (
				<div className="data-action-card data-action-card--spaced">
					<div className="action-header">
						<div className="action-icon"><Icons.laptop size={20} /></div>
						<div className="action-title">
							<span className="action-label">macOS 完全磁盘访问权限</span>
							<span className="action-desc">
								macOS 不允许应用自动申请或自动授予「完全磁盘访问权限」。
								若需要读取下载、桌面等目录中的模型文件，请打开系统设置，点击「+」手动添加 Proof Reader 并开启开关。
							</span>
						</div>
					</div>
					<div className="action-footer">
						<span className="action-warning">
							模型已放在应用数据目录时无需此权限；应用更新后如权限失效，需要重新添加。
						</span>
						<button className="btn" onClick={handleOpenFullDiskAccess}>
							<Icons.import size={14} />打开系统设置
						</button>
					</div>
				</div>
			)}

			{/* 清除所有数据 */}
			<div className="data-action-card">
				<div className="action-header">
					<div className="action-icon warning"><Icons.alertTriangle size={20} /></div>
					<div className="action-title">
						<span className="action-label">清除所有数据</span>
						<span className="action-desc">此操作将清除所有小说、角色信息和编号，恢复为初始状态。</span>
					</div>
				</div>
				<div className="action-footer">
					<span className="action-warning">⚠️ 此操作不可撤销，请谨慎操作！</span>
					<button className="clear-cache-btn" onClick={handleClearAll}>
						<Icons.trash2 size={14} />确认清除
					</button>
				</div>
			</div>

			<ConfirmModal
				show={confirmModal.show}
				title={confirmModal.title}
				message={confirmModal.message}
				danger={confirmModal.danger}
				confirmText={confirmModal.confirmText ?? "确定"}
				cancelText="取消"
				onConfirm={() => {
					confirmModal.onConfirm();
					setConfirmModal(prev => ({ ...prev, show: false }));
				}}
				onCancel={() => setConfirmModal(prev => ({ ...prev, show: false }))}
			/>
		</div>
	);
}