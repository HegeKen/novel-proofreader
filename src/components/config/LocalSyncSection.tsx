// ============================================================
// 多端同步设置卡片 — 母本（提供数据）与从端（拉取覆盖）两个流程
// 仅原生端可用：母本临时开启局域网服务，从端输入地址与配对码拉取
// ============================================================
import { useEffect, useMemo, useState } from "react";
import { useNovelStore } from "../../stores/novelStore";
import { useUIStore } from "../../stores/uiStore";
import { Icons } from "../Icons";
import { Button, Input, Select } from "../ui";
import { ConfirmModal } from "./ConfirmModal";
import {
	applySyncPackage,
	exportSyncZip,
	getSyncHostInfo,
	importSyncZip,
	isLocalSyncAvailable,
	pullSyncPackage,
	startSyncHost,
	stopSyncHost,
	summarizeManifest,
} from "../../utils/localSync";
import type {
	SyncHostInfo,
	SyncManifest,
	SyncPullProgress,
	SyncStageInfo,
} from "../../utils/localSync";
import { logger } from "../../utils/logger";

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
	return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function LocalSyncSection() {
	const available = isLocalSyncAvailable();
	const novels = useNovelStore((s) => s.novels);
	const currentNovelId = useNovelStore((s) => s.currentNovelId);
	const showToast = useUIStore((s) => s.showToast);

	const novelOptions = useMemo(
		() => novels.map((novel) => ({ value: novel.id, label: novel.name })),
		[novels],
	);

	// 母本状态（默认跟随当前打开的书籍，用户可手动改选）
	const [sourceNovelOverride, setSourceNovelOverride] = useState("");
	const sourceNovelId = sourceNovelOverride || currentNovelId || novels[0]?.id || "";
	const [hostInfo, setHostInfo] = useState<SyncHostInfo | null>(null);
	const [stageInfo, setStageInfo] = useState<SyncStageInfo | null>(null);
	const [hostBusy, setHostBusy] = useState(false);
	const [exportBusy, setExportBusy] = useState(false);

	// 从端状态
	const [address, setAddress] = useState("");
	const [token, setToken] = useState("");
	const [pullBusy, setPullBusy] = useState(false);
	const [importBusy, setImportBusy] = useState(false);
	const [progress, setProgress] = useState<SyncPullProgress | null>(null);
	const [pulled, setPulled] = useState<SyncManifest | null>(null);
	const [targetNovelId, setTargetNovelId] = useState("");
	const [applyBusy, setApplyBusy] = useState(false);
	const [confirmApply, setConfirmApply] = useState(false);

	useEffect(() => {
		void getSyncHostInfo().then((info) => {
			if (info) setHostInfo(info);
		});
	}, []);

	const summary = pulled ? summarizeManifest(pulled) : null;
	const targetNovel = novels.find((novel) => novel.id === targetNovelId) ?? null;

	const handleStartHost = async () => {
		if (!sourceNovelId) {
			showToast("请先选择要同步的书籍", "error");
			return;
		}
		setHostBusy(true);
		try {
			const result = await startSyncHost(sourceNovelId);
			setHostInfo(result.info);
			setStageInfo(result.stage);
			showToast("同步服务已开启，请在另一台设备上输入地址与配对码", "success", 5000);
		} catch (error) {
			logger.errorGeneric("[LocalSync]", "开启同步服务失败:", error);
			showToast(`开启同步服务失败：${errorMessage(error)}`, "error", 6000);
		} finally {
			setHostBusy(false);
		}
	};

	const handleStopHost = async () => {
		setHostBusy(true);
		try {
			await stopSyncHost();
			setHostInfo(null);
			setStageInfo(null);
			showToast("已停止提供数据并清理暂存文件", "success");
		} catch (error) {
			logger.errorGeneric("[LocalSync]", "停止同步服务失败:", error);
			showToast(`停止同步服务失败：${errorMessage(error)}`, "error", 6000);
		} finally {
			setHostBusy(false);
		}
	};

	const handleExportZip = async () => {
		if (!sourceNovelId) {
			showToast("请先选择要导出的书籍", "error");
			return;
		}
		setExportBusy(true);
		try {
			const result = await exportSyncZip(sourceNovelId);
			if (result === "success") {
				showToast("已导出小说数据 ZIP，可拷贝到另一台设备导入", "success", 5000);
			}
		} catch (error) {
			logger.errorGeneric("[LocalSync]", "导出 ZIP 失败:", error);
			showToast(`导出 ZIP 失败：${errorMessage(error)}`, "error", 6000);
		} finally {
			setExportBusy(false);
		}
	};

	const handleCopyAddress = async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			showToast("已复制", "success");
		} catch (error) {
			logger.errorGeneric("[LocalSync]", "复制地址失败:", error);
			showToast("复制失败，请手动记录地址", "error");
		}
	};

	const acceptPulledManifest = (manifest: SyncManifest, action: string) => {
		setPulled(manifest);
		const matched = novels.find((novel) => novel.name === manifest.novel.name);
		setTargetNovelId(matched?.id ?? "");
		showToast(`已${action}《${manifest.novel.name}》的数据`, "success", 4000);
	};

	const handlePull = async () => {
		setPullBusy(true);
		setProgress(null);
		setPulled(null);
		try {
			const manifest = await pullSyncPackage(address, token, setProgress);
			acceptPulledManifest(manifest, "拉取");
		} catch (error) {
			logger.errorGeneric("[LocalSync]", "拉取同步数据失败:", error);
			showToast(`拉取失败：${errorMessage(error)}`, "error", 6000);
		} finally {
			setPullBusy(false);
			setProgress(null);
		}
	};

	const handleImportZip = async () => {
		setImportBusy(true);
		setProgress(null);
		try {
			const manifest = await importSyncZip();
			if (!manifest) return;
			acceptPulledManifest(manifest, "从 ZIP 导入");
		} catch (error) {
			logger.errorGeneric("[LocalSync]", "导入 ZIP 失败:", error);
			showToast(`导入 ZIP 失败：${errorMessage(error)}`, "error", 6000);
		} finally {
			setImportBusy(false);
		}
	};

	const handleApply = async () => {
		if (!pulled || !targetNovelId) return;
		setApplyBusy(true);
		try {
			await applySyncPackage(targetNovelId, pulled);
			setConfirmApply(false);
			showToast("同步完成，即将重新加载应用", "success", 3000);
			setTimeout(() => window.location.reload(), 800);
		} catch (error) {
			logger.errorGeneric("[LocalSync]", "写入同步数据失败:", error);
			setConfirmApply(false);
			showToast(`写入失败：${errorMessage(error)}`, "error", 6000);
		} finally {
			setApplyBusy(false);
		}
	};

	if (!available) return null;

	return (
		<>
			{/* 母本：提供数据 */}
			<div className="ui-card cfg-card">
				<div className="cfg-card-head">
					<div className="cfg-card-icon"><Icons.upload size={20} /></div>
					<div className="cfg-card-heading">
						<span className="cfg-card-label">多端同步 · 作为母本提供数据</span>
						<span className="cfg-card-desc">
							选择一本书，可临时开启局域网同步服务（另一台设备输入地址与配对码后拉取），
							也可导出 ZIP 文件离线拷贝到另一台设备导入。同步内容包括角色与音色设计、
							Base 语音参考音频、配音编排与音频、角色扮演聊天记录；数据不经过云端。
						</span>
					</div>
				</div>
				<div className="cfg-sync-row">
					<Select
						className="cfg-sync-select"
						value={sourceNovelId}
						onChange={setSourceNovelOverride}
						options={novelOptions}
						placeholder="选择要同步的书籍"
						disabled={hostInfo !== null || hostBusy || exportBusy}
					/>
					{hostInfo ? (
						<Button variant="secondary" onClick={handleStopHost} disabled={hostBusy}>
							<Icons.upload size={14} />停止提供
						</Button>
					) : (
						<Button
							variant="primary"
							onClick={handleStartHost}
							disabled={hostBusy || exportBusy || !sourceNovelId}
						>
							<Icons.upload size={14} />{hostBusy ? "正在准备…" : "开启同步服务"}
						</Button>
					)}
					<Button
						variant="secondary"
						onClick={handleExportZip}
						disabled={hostInfo !== null || hostBusy || exportBusy || !sourceNovelId}
						title={hostInfo ? "请先停止提供数据后再导出 ZIP" : "将该书数据打包为 ZIP 文件，便于离线拷贝导入"}
					>
						{exportBusy ? <Icons.loader2 size={14} className="spin" /> : <Icons.folder size={14} />}
						{exportBusy ? "正在导出…" : "导出 ZIP"}
					</Button>
				</div>
				{hostInfo && (
					<div className="cfg-sync-panel">
						{hostInfo.addresses.length === 0 ? (
							<div className="cfg-sync-field">
								<span className="cfg-sync-field-label">地址</span>
								<code className="cfg-sync-address">
									未获取到局域网 IP，请在系统设置中查看本机地址
								</code>
							</div>
						) : (
							hostInfo.addresses.map((ip, index) => {
								const text = `${ip}:${hostInfo.port}`;
								return (
									<div className="cfg-sync-field" key={text}>
										<span className="cfg-sync-field-label">{index === 0 ? "地址" : "备用"}</span>
										<code className="cfg-sync-address">{text}</code>
										<Button size="sm" variant="secondary" onClick={() => handleCopyAddress(text)}>
											<Icons.copy size={14} />复制
										</Button>
									</div>
								);
							})
						)}
						<div className="cfg-sync-field">
							<span className="cfg-sync-field-label">配对码</span>
							<code className="cfg-sync-address cfg-sync-address--token">{hostInfo.token}</code>
							<Button size="sm" variant="secondary" onClick={() => handleCopyAddress(hostInfo.token)}>
								<Icons.copy size={14} />复制
							</Button>
						</div>
						{stageInfo && (
							<span className="cfg-sync-hint">
								已暂存 {stageInfo.files} 个文件（{formatBytes(stageInfo.bytes)}），保持本页开启直到另一端拉取完成
							</span>
						)}
						<span className="cfg-sync-hint">
							拉取失败时请确认：两端连接同一 Wi-Fi、已关闭 VPN/代理；macOS 需在“系统设置 → 网络 → 防火墙”中允许本应用接受传入连接，母本设备保持屏幕常亮
						</span>
					</div>
				)}
			</div>

			{/* 从端：拉取覆盖 */}
			<div className="ui-card cfg-card">
				<div className="cfg-card-head">
					<div className="cfg-card-icon"><Icons.download size={20} /></div>
					<div className="cfg-card-heading">
						<span className="cfg-card-label">多端同步 · 从母本拉取数据</span>
						<span className="cfg-card-desc">
							输入母本显示的地址与配对码拉取数据，或直接导入母本导出的 ZIP 文件；
							获取后手动选择要覆盖的本地书籍。写入时以母本为准：该书的角色、音色、
							配音编排与音频、聊天记录会被整体替换。
						</span>
					</div>
				</div>
				<div className="cfg-sync-row">
					<Input
						className="cfg-sync-input"
						value={address}
						onChange={(event) => setAddress(event.target.value)}
						placeholder="母本地址，如 192.168.1.5:8765"
						disabled={pullBusy || importBusy}
					/>
					<Input
						className="cfg-sync-code"
						value={token}
						onChange={(event) => setToken(event.target.value.replace(/\D/g, ""))}
						placeholder="6 位配对码"
						maxLength={12}
						disabled={pullBusy || importBusy}
					/>
					<Button
						variant="primary"
						onClick={handlePull}
						disabled={pullBusy || importBusy || !address.trim() || !token.trim()}
					>
						<Icons.download size={14} />{pullBusy ? "正在拉取…" : "拉取数据"}
					</Button>
				</div>
				<div className="cfg-sync-row cfg-sync-zip-row">
					<span className="cfg-sync-hint cfg-sync-zip-hint">
						不能局域网直连？在母本选择「导出 ZIP」，把文件拷贝到本机后导入
					</span>
					<Button
						variant="secondary"
						onClick={handleImportZip}
						disabled={pullBusy || importBusy}
					>
						{importBusy ? <Icons.loader2 size={14} className="spin" /> : <Icons.import size={14} />}
						{importBusy ? "正在导入…" : "导入 ZIP"}
					</Button>
				</div>
				{pullBusy && progress && (
					<span className="cfg-sync-hint">
						已下载 {progress.done}/{progress.total} 个文件
						{progress.name
							? ` · 当前 ${progress.name.startsWith("audio/") ? "配音音频" : "音色参考音频"}`
							: ""}
					</span>
				)}
				{pulled && summary && (
					<div className="cfg-sync-panel">
						<span className="cfg-sync-hint">
							来源《{pulled.novel.name}》· 章节 {pulled.novel.chapterCount} · 角色 {summary.characterCount}
							· 关系 {summary.relationshipCount} · 配音编排 {summary.projectCount} 章 · 聊天会话 {summary.sessionCount}
							· 音色参考 {summary.referenceCount} · 配音音频 {summary.audioCount}（{formatBytes(summary.totalBytes)}）
						</span>
						<div className="cfg-sync-row">
							<Select
								className="cfg-sync-select"
								value={targetNovelId}
								onChange={setTargetNovelId}
								options={novelOptions}
								placeholder="选择要覆盖的本地书籍"
								disabled={applyBusy}
							/>
							<Button
								variant="primary"
								onClick={() => setConfirmApply(true)}
								disabled={applyBusy || !targetNovelId}
							>
								<Icons.check size={14} />{applyBusy ? "正在写入…" : "覆盖写入"}
							</Button>
						</div>
						{targetNovel && (
							<span
								className={
									targetNovel.name === pulled.novel.name
										? "cfg-sync-hint"
										: "cfg-sync-hint cfg-sync-hint--warning"
								}
							>
								{targetNovel.name === pulled.novel.name
									? "书名与母本一致，确认是同一条书目"
									: `注意：本书名《${targetNovel.name}》与母本《${pulled.novel.name}》不同，请确认是同一本书`}
							</span>
						)}
					</div>
				)}
			</div>

			<ConfirmModal
				show={confirmApply}
				title="覆盖本地书籍数据"
				message={`将用母本《${pulled?.novel.name ?? ""}》的数据整体覆盖《${targetNovel?.name ?? ""}》，包括角色与音色、Base 语音参考音频、配音编排与音频、角色扮演聊天记录。该操作不可撤销。`}
				confirmText="覆盖写入"
				danger
				onConfirm={handleApply}
				onCancel={() => setConfirmApply(false)}
			/>
		</>
	);
}
