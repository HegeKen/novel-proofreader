// ============================================================
// 首页 / 产品落地页 — 极简中性风格
// 左侧产品名与一句话说明 + 主/次操作，右侧版本信息，下方更新日志
// ============================================================
import { useEffect, useState } from "react";
import { Icons } from "./Icons";
import { DiffModal } from "./DiffModal";
import { Badge, Button, Dialog, IconButton, Segmented, Spinner, Switch } from "./ui";
import { logger } from "../utils/logger";
import { useUIStore } from "../stores/uiStore";
import { WEB_VERSION, getCurrentVersion } from "../utils/version";
import { getBuildTarget, getBuildTargetLabel } from "../lib/backend/runtime";

import { fetchLatestReleaseWithAssets, fetchAllReleases, getAllAssetsByPlatform, tryDownloadWithMirrors, downloadFromMirror, getMirrorUrl, GITHUB_MIRRORS, CORS_PROXIES, compareVersions, type GitHubRelease, type MirrorSource } from "../utils/githubApi";
import { formatFileSize } from "../utils/formatters";
import { parseURLParams, updateURLParams } from "../utils/urlParams";

interface HomePageProps {
	onStart?: () => void;
}

export function HomePage({ onStart }: HomePageProps) {
	const [release, setRelease] = useState<GitHubRelease | null>(null);
	const [loading, setLoading] = useState(true);
	const [allReleases, setAllReleases] = useState<GitHubRelease[]>([]);
	// 弹窗开关：初始值从 URL 读取，刷新后自动回落原状态
	const [showDownloadModal, setShowDownloadModal] = useState<boolean>(() => parseURLParams().modal === "download");
	const [downloadingAsset, setDownloadingAsset] = useState<string | null>(null);
	const [showDiffModal, setShowDiffModal] = useState<boolean>(() => parseURLParams().modal === "diff");
	// 完整更新日志弹窗（首页只展示最近若干条）
	const [showChangelogModal, setShowChangelogModal] = useState(false);

	// 镜像源选择弹窗状态
	const [mirrorPickerAsset, setMirrorPickerAsset] = useState<{ url: string; fileName: string; displayName: string; size: number } | null>(null);
	const [downloadingMirror, setDownloadingMirror] = useState<string>("");
	const [mirrorResults, setMirrorResults] = useState<Record<string, "success" | "error">>({});

	// API CORS 代理选择（用于获取 Releases 列表）
	const [selectedApiProxyIndex, setSelectedApiProxyIndex] = useState<number>(0);
	const selectedApiProxy = CORS_PROXIES[selectedApiProxyIndex];

	// 版本比对状态
	const [currentVersion, setCurrentVersion] = useState<string>("");
	const [hasUpdate, setHasUpdate] = useState(false);

	// 按实际打包主体显示按钮文案（macOS / Windows / Linux / Android / 网页版）
	const buildTarget = getBuildTarget();
	const targetLabel = getBuildTargetLabel(buildTarget);
	const isWebBuild = buildTarget === "web";

	// 下载弹窗：是否显示全部平台的安装包（桌面端默认只显示当前平台，网页默认全部）
	const [showAllPlatforms, setShowAllPlatforms] = useState<boolean>(isWebBuild);

	// 把当前打开的弹窗编码进 URL（download/diff），刷新后自动回落；离开首页时清理
	useEffect(() => {
		const modal: "download" | "diff" | undefined = showDownloadModal
			? "download"
			: showDiffModal
				? "diff"
				: undefined;
		updateURLParams({ modal });
		return () => {
			// 组件卸载（离开首页）时清掉弹窗参数，避免主界面 URL 残留
			updateURLParams({ modal: undefined });
		};
	}, [showDownloadModal, showDiffModal]);

	useEffect(() => {
		(async () => {
			const version = await getCurrentVersion();
			setCurrentVersion(version);
		})();
	}, []);

	useEffect(() => {
		let cancelled = false;
		(async () => {
			setLoading(true);
			const [releaseData, releasesData] = await Promise.all([
				fetchLatestReleaseWithAssets("HegeKen/novel-proofreader", selectedApiProxy),
				fetchAllReleases("HegeKen/novel-proofreader", selectedApiProxy),
			]);
			if (cancelled) return;
			setRelease(releaseData);
			setAllReleases(releasesData);

			if (releaseData?.tag_name && currentVersion) {
				const needsUpdate = compareVersions(currentVersion, releaseData.tag_name) === -1;
				setHasUpdate(needsUpdate);
			}

			setLoading(false);
		})();
		return () => { cancelled = true; };
	}, [selectedApiProxy, currentVersion]);

	const handleStartApp = () => {
		onStart?.();
	};

	const handleDownload = async (url: string, fileName: string) => {
		if (downloadingAsset === fileName) return;
		setDownloadingAsset(fileName);
		try {
			await tryDownloadWithMirrors(url, fileName);
		} catch (error) {
			logger.errorGeneric('HomePage - Download failed:', error);
			useUIStore.getState().showToast("下载失败，请稍后重试或尝试其他镜像源", "error");
		} finally {
			setDownloadingAsset(null);
		}
	};

	const handleOpenMirrorPicker = (url: string, fileName: string, displayName: string, size: number) => {
		setMirrorPickerAsset({ url, fileName, displayName, size });
		setDownloadingMirror("");
		setMirrorResults({});
	};

	const handleCloseMirrorPicker = () => {
		setMirrorPickerAsset(null);
		setDownloadingMirror("");
		setMirrorResults({});
	};

	const handleMirrorDownload = async (mirror: MirrorSource) => {
		if (!mirrorPickerAsset) return;
		const mirrorKey = mirror.name;
		setDownloadingMirror(mirrorKey);

		try {
			const mirrorUrl = getMirrorUrl(mirrorPickerAsset.url, mirror);
			await downloadFromMirror(mirrorUrl, mirrorPickerAsset.fileName);
			setMirrorResults(prev => ({ ...prev, [mirrorKey]: "success" }));
		} catch (error) {
			logger.errorGeneric(`HomePage - Download from ${mirror.name} failed:`, error);
			setMirrorResults(prev => ({ ...prev, [mirrorKey]: "error" }));
		} finally {
			setDownloadingMirror("");
		}
	};

	const getArchitecture = (fileName: string): string => {
		const lowerName = fileName.toLowerCase();
		if (lowerName.includes("aarch64") || lowerName.includes("arm64")) return "ARM64";
		if (lowerName.includes("x86_64") || lowerName.includes("amd64") || lowerName.includes("x64")) return "x64";
		if (lowerName.includes("ia32") || lowerName.includes("x86") || lowerName.includes("i386")) return "x86";
		if (lowerName.includes("arm")) return "ARM";
		return "通用";
	};

	// 是否为「内置模型推理架构」版本（资产名含 local-llm）
	const isLLMAsset = (fileName: string): boolean =>
		fileName.toLowerCase().includes("local-llm");

	const getFileExtension = (fileName: string): string => {
		const match = fileName.match(/\.([^.]+)$/);
		return match ? match[1].toUpperCase() : "";
	};

	// 处理 Markdown 样式的文本，将 `code` 转换为 code 标签
	const parseMarkdownText = (text: string) => {
		let parsed = text;
		parsed = parsed.replace(/&/g, '&amp;');
		parsed = parsed.replace(/</g, '&lt;');
		parsed = parsed.replace(/>/g, '&gt;');
		parsed = parsed.replace(/"/g, '&quot;');
		parsed = parsed.replace(/'/g, '&#039;');
		parsed = parsed.replace(/`([^`]+)`/g, '<code class="home-inline-code">$1</code>');
		parsed = parsed.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
		return parsed;
	};

	const parseChangelogSimple = (body: string) => {
		// 从 body 中提取 Full Changelog 链接
		let fullChangelogLink: string | null = null;
		const fullChangelogMatch = body.match(/Full\s+Changelog\s*:?\s*`?(https?:\/\/[^\s`]+)/i);
		if (fullChangelogMatch) {
			fullChangelogLink = fullChangelogMatch[1];
		}

		const lines = body.split("\n");
		const sections: { type: "module" | "item"; content: string }[] = [];

		lines.forEach(line => {
			const trimmedLine = line.trim();
			// 跳过 Full Changelog 行
			if (/Full\s+Changelog/i.test(trimmedLine)) {
				return;
			}
			const moduleMatch = trimmedLine.match(/^\*\*([^*]+)\*\*/);
			if (moduleMatch) {
				sections.push({ type: "module", content: moduleMatch[1].trim() });
			} else if (trimmedLine.startsWith("- ") || trimmedLine.startsWith("* ") || trimmedLine.startsWith("• ")) {
				sections.push({ type: "item", content: trimmedLine.slice(2).trim() });
			} else if (trimmedLine && !trimmedLine.startsWith("#") && !trimmedLine.startsWith("##")) {
				sections.push({ type: "item", content: trimmedLine });
			}
		});

		const groupedSections: { moduleName?: string; items: string[] }[] = [];
		let currentGroup: { moduleName?: string; items: string[] } = { items: [] };

		sections.forEach(section => {
			if (section.type === "module") {
				if (currentGroup.items.length > 0 || currentGroup.moduleName) {
					groupedSections.push(currentGroup);
				}
				currentGroup = { moduleName: section.content, items: [] };
			} else {
				currentGroup.items.push(section.content);
			}
		});

		if (currentGroup.items.length > 0 || currentGroup.moduleName) {
			groupedSections.push(currentGroup);
		}

		return (
			<div className="home-changelog-list">
				{groupedSections.map((group, groupIdx) => (
					<div key={groupIdx} className="home-changelog-group">
						{group.moduleName && (
							<div className="home-changelog-group-title">
								<strong>{parseMarkdownText(group.moduleName)}</strong>
							</div>
						)}
						{group.items.map((item, itemIdx) => (
							<div key={itemIdx} className="home-changelog-item">
								<span className="home-changelog-index">{itemIdx + 1}.</span>
								<span className="home-changelog-text" dangerouslySetInnerHTML={{ __html: parseMarkdownText(item) }}></span>
							</div>
						))}
					</div>
				))}
				{fullChangelogLink && (
					<div className="home-changelog-more">
						<a href={fullChangelogLink} target="_blank" rel="noopener noreferrer" className="home-changelog-link">
							<Icons.externalLink size={12} />
							<span>Full Changelog</span>
						</a>
					</div>
				)}
			</div>
		);
	};

	const features: {
		icon: typeof Icons.search;
		title: string;
		description: string;
		onClick?: () => void;
		actionText?: string;
	}[] = [
		{
			icon: Icons.search,
			title: "AI 智能校对",
			description: "云端 API、本地服务与内置模型三引擎，检测错别字、排版与病句",
		},
		{
			icon: Icons.compare,
			title: "文本对比",
			description: "精确到单字符的双文本对比，高亮全部差异",
			onClick: () => setShowDiffModal(true),
			actionText: "打开对比",
		},
		{
			icon: Icons.book,
			title: "小说阅读",
			description: "章节拆分、阅读进度记忆的阅读体验",
		},
		{
			icon: Icons.brain,
			title: "AI 角色分析",
			description: "自动提取角色、人物关系与人物档案",
		},
		{
			icon: Icons.script,
			title: "剧本改编",
			description: "一键将小说转换为剧本格式，方便影视创作",
		},
		{
			icon: Icons.bookAudio,
			title: "情感朗读",
			description: "基于 TTS 的情感朗读，支持多种角色音色",
		},
		{
			icon: Icons.headphones,
			title: "有声书制作",
			description: "AI 切分角色批量配音，可导出 Premiere / 达芬奇剪辑工程",
		},
		{
			icon: Icons.music,
			title: "音效库",
			description: "按情绪自动匹配环境音，混入朗读与有声书",
		},
		{
			icon: Icons.users,
			title: "人物关系图",
			description: "可视化展示角色之间的联系与阵营",
		},
		{
			icon: Icons.grammar,
			title: "变体字检查",
			description: "检测康熙变体字、全角半角与繁体字",
		},
		{
			icon: Icons.network,
			title: "多端同步",
			description: "局域网直连同步角色、音色与配音数据",
		},
		{
			icon: Icons.saveOriginal,
			title: "数据安全",
			description: "本地处理与存储，数据不离开你的设备",
		}
	];

	// 单条安装包行：点击下载，右侧按钮打开镜像源选择
	const renderAssetRow = (
		asset: NonNullable<GitHubRelease>["assets"][0],
		platformKey: string,
		isDownloading: boolean,
	) => {
		const arch = getArchitecture(asset.name);
		const ext = getFileExtension(asset.name);
		const isLLM = isLLMAsset(asset.name);
		const editionLabel = isLLM ? "内置模型推理架构" : "标准版";
		const displayName = platformKey === "macos" ? arch : `${arch} (${ext})`;
		const fullName = `${displayName} · ${editionLabel}`;
		return (
			<div key={asset.name} className="home-asset">
				<button
					type="button"
					className="home-asset-main"
					onClick={() => handleDownload(asset.browser_download_url, asset.name)}
					disabled={isDownloading}
				>
					<span className="home-asset-icon">
						{isDownloading ? (
							<Icons.loader2 size={16} className="spin" />
						) : (
							<Icons.download size={16} />
						)}
					</span>
					<span className="home-asset-info">
						<span className="home-asset-name">{displayName}</span>
						<span className="home-asset-meta">
							<Badge tone={isLLM ? "accent" : "neutral"}>{editionLabel}</Badge>
							<span className="home-asset-version">{release?.tag_name ?? ""}</span>
							<span className="home-asset-size">{isDownloading ? "下载中…" : formatFileSize(asset.size)}</span>
						</span>
					</span>
				</button>
				<IconButton
					label="选择下载源"
					size="sm"
					onClick={() => handleOpenMirrorPicker(asset.browser_download_url, asset.name, fullName, asset.size)}
				>
					<Icons.chevronDown size={14} />
				</IconButton>
			</div>
		);
	};

	// 单条更新日志：首页列表与「完整更新日志」弹窗共用
	const renderRelease = (rel: GitHubRelease, index: number) => (
		<div key={`${rel.tag_name}-${index}`} className="home-release">
			<div className="home-release-meta">
				<span className="home-release-version">版本 {rel.tag_name}</span>
				<span className="home-release-date">{new Date(rel.published_at).toLocaleDateString("zh-CN")}</span>
				{index === 0 && <Badge tone="accent">最新</Badge>}
			</div>
			<div className="home-release-body">
				{parseChangelogSimple(rel.body || "")}
			</div>
		</div>
	);

	return (
		<div className="home-page">
			<header className="home-topbar">
				<a href="/" className="home-brand">
					<img src="/icons/icon.png" alt="" className="home-brand-logo" />
					<span className="home-brand-name">AI排版校对助手</span>
				</a>
				<div className="home-topbar-actions">
					<Button variant="ghost" size="sm" onClick={() => setShowDownloadModal(true)}>
						<Icons.download size={15} />
						<span>下载</span>
					</Button>
					{onStart && (
						<Button variant="primary" size="sm" onClick={handleStartApp}>
							<Icons.book size={15} />
							<span>使用{targetLabel.edition}</span>
						</Button>
					)}
				</div>
			</header>

			<main className="home-main">
				<section className="home-hero">
					<div className="home-hero-copy">
						<h1 className="home-title">AI 排版校对助手</h1>
						<p className="home-tagline">
							专为小说创作者打造的 AI 校对与阅读工具，本地处理，数据不出设备。
						</p>
						<div className="home-actions">
							{onStart && (
								<Button variant="primary" size="lg" onClick={handleStartApp}>
									<Icons.book size={16} />
									<span>{isWebBuild ? `立即体验网页版 V${WEB_VERSION}` : `立即体验 ${targetLabel.app}`}</span>
								</Button>
							)}
							<Button variant="outline" size="lg" onClick={() => setShowDiffModal(true)}>
								<Icons.compare size={16} />
								<span>文本对比</span>
							</Button>
						</div>
					</div>

					{/* 版本信息 */}
					<aside className="home-version" aria-label="版本信息">
						<div className="home-version-head">
							<span>版本信息</span>
							{loading ? (
								<Spinner />
							) : hasUpdate ? (
								<Badge tone="accent">有新版本</Badge>
							) : (
								<Badge tone="success">已是最新</Badge>
							)}
						</div>
						<div className="home-version-rows">
							<div className="home-version-row">
								<span className="home-version-key">当前版本</span>
								<span className="home-version-val">{currentVersion ? `V${currentVersion}` : "—"}</span>
							</div>
							<div className="home-version-row">
								<span className="home-version-key">最新版本</span>
								<span className="home-version-val">{release?.tag_name ?? "—"}</span>
							</div>
							<div className="home-version-row">
								<span className="home-version-key">运行平台</span>
								<span className="home-version-val">{targetLabel.app}</span>
							</div>
							<div className="home-version-row">
								<span className="home-version-key">更新时间</span>
								<span className="home-version-val">
									{release?.published_at ? new Date(release.published_at).toLocaleDateString("zh-CN") : "—"}
								</span>
							</div>
						</div>
						<div className="home-version-actions">
							<Button variant="secondary" size="sm" block onClick={() => setShowDownloadModal(true)}>
								<Icons.download size={15} />
								<span>{hasUpdate ? "下载新版本" : "下载应用"}</span>
							</Button>
							<Button variant="ghost" size="sm" block onClick={() => setShowChangelogModal(true)}>
								<Icons.history size={15} />
								<span>全部更新日志</span>
							</Button>
						</div>
					</aside>
				</section>

				<section className="home-features">
					<div className="home-section-head">
						<h2 className="home-section-title">核心功能</h2>
						<span className="home-section-desc">完全开源，所有数据存储在本地</span>
					</div>
					<div className="home-feature-grid">
						{features.map((feature, index) => {
							const content = (
								<>
									<span className="home-feature-icon">
										<feature.icon size={18} />
									</span>
									<span className="home-feature-title">
										{feature.title}
										{feature.onClick && <Icons.chevronRight size={14} />}
									</span>
									<span className="home-feature-desc">{feature.description}</span>
								</>
							);
							return feature.onClick ? (
								<button
									key={index}
									type="button"
									className="home-feature home-feature--action"
									onClick={feature.onClick}
									title={feature.actionText}
								>
									{content}
								</button>
							) : (
								<div key={index} className="home-feature">
									{content}
								</div>
							);
						})}
					</div>
				</section>

				<section className="home-changelog">
					<div className="home-section-head">
						<h2 className="home-section-title">更新日志</h2>
						{allReleases.length > 3 && (
							<Button variant="ghost" size="sm" onClick={() => setShowChangelogModal(true)}>
								<span>全部版本</span>
								<Icons.chevronRight size={14} />
							</Button>
						)}
					</div>
					<div className="home-release-list">
						{allReleases.length > 0 ? (
							allReleases.slice(0, 3).map((rel, index) => renderRelease(rel, index))
						) : (
							<div className="ui-empty">
								<span className="ui-empty-icon">
									<Icons.history size={18} />
								</span>
								<span className="ui-empty-title">暂无更新日志</span>
								<span className="ui-empty-hint">请检查网络，或稍后重试</span>
							</div>
						)}
					</div>
				</section>
			</main>

			<footer className="home-footer">
				<span>© 2026 AI 排版校对助手 · 基于 React + Tauri 构建</span>
				<div className="home-footer-links">
					<a
						href="https://github.com/HegeKen/novel-proofreader"
						target="_blank"
						rel="noopener noreferrer"
						className="home-footer-link"
					>
						<Icons.codeXml size={14} />
						<span>GitHub</span>
					</a>
					<a
						href="https://github.com/HegeKen/novel-proofreader/issues"
						target="_blank"
						rel="noopener noreferrer"
						className="home-footer-link"
					>
						<Icons.messageSquare size={14} />
						<span>反馈建议</span>
					</a>
				</div>
			</footer>

			{/* 下载应用弹窗 */}
			<Dialog
				open={showDownloadModal}
				onClose={() => setShowDownloadModal(false)}
				title="下载应用"
				icon={<Icons.download size={15} />}
				size="lg"
				footer={
					<Button variant="secondary" onClick={() => setShowDownloadModal(false)}>
						<Icons.close size={15} />
						<span>关闭</span>
					</Button>
				}
			>
				<div className="home-dialog">
					<div className="home-dialog-section">
						<div className="home-dialog-row">
							<span className="home-dialog-label">
								<Icons.server size={14} />
								API 源
							</span>
							<Segmented
								value={String(selectedApiProxyIndex)}
								onChange={(value) => setSelectedApiProxyIndex(Number(value))}
								options={CORS_PROXIES.map((p, i) => ({ value: String(i), label: p.name }))}
							/>
						</div>
						<p className="home-hint">{selectedApiProxy.description}</p>
					</div>

					{hasUpdate && release?.tag_name && (
						<p className="home-notice home-notice--warn">
							发现新版本 {release.tag_name}，当前版本 {currentVersion}，建议更新以获取最新功能
						</p>
					)}

					{loading ? (
						<div className="home-loading">
							<Spinner />
							<span>正在获取版本信息…</span>
						</div>
					) : release?.assets && release.assets.length > 0 ? (
						<>
							<p className="home-notice">
								如果 GitHub 官方源下载较慢，系统会自动尝试多个镜像加速源
							</p>

							<div className="home-switch-row">
								<Switch
									id="home-show-all-platforms"
									checked={showAllPlatforms}
									onCheckedChange={setShowAllPlatforms}
								/>
								<label
									htmlFor="home-show-all-platforms"
									className="home-switch-text"
									onClick={() => setShowAllPlatforms(prev => !prev)}
								>
									显示全部平台安装包{isWebBuild ? "（网页版默认开启）" : ""}
								</label>
							</div>

							<div className="home-platform-list">
								{[
									{ key: "macos", name: "macOS", icon: Icons.laptop },
									{ key: "windows", name: "Windows", icon: Icons.monitor },
									{ key: "linux", name: "Linux", icon: Icons.server },
									{ key: "android", name: "Android", icon: Icons.smartphone },
								].map(platform => {
									// 桌面端默认只显示当前平台；开启「全部」或网页/未知平台时显示全部
									const showThis =
										showAllPlatforms ||
										buildTarget === "web" ||
										buildTarget === "unknown" ||
										platform.key === buildTarget;
									if (!showThis) return null;
									const assets = getAllAssetsByPlatform(release.assets, platform.key as "macos" | "windows" | "linux" | "android");
									if (assets.length === 0) return null;
									// 标准版（不内置模型推理架构）排前，内置模型推理架构版本排后（稳定排序，不打乱原有架构顺序）
									const sortedAssets = [...assets].sort((a, b) => {
										const aLLM = isLLMAsset(a.name) ? 1 : 0;
										const bLLM = isLLMAsset(b.name) ? 1 : 0;
										return aLLM - bLLM;
									});
									return (
										<div key={platform.key} className="home-platform">
											<div className="home-platform-head">
												<platform.icon size={15} />
												<span className="home-platform-name">{platform.name}</span>
											</div>
											<div className="home-asset-list">
												{sortedAssets.map(asset =>
													renderAssetRow(asset, platform.key, downloadingAsset === asset.name)
												)}
											</div>
										</div>
									);
								})}
							</div>
						</>
					) : (
						<div className="ui-empty">
							<span className="ui-empty-icon">
								<Icons.download size={18} />
							</span>
							<span className="ui-empty-title">暂无可用下载</span>
							<span className="ui-empty-hint">请切换 API 源后重试</span>
						</div>
					)}
				</div>
			</Dialog>

			{/* 镜像源选择弹窗 */}
			<Dialog
				open={!!mirrorPickerAsset}
				onClose={handleCloseMirrorPicker}
				title="选择下载源"
				icon={<Icons.download size={15} />}
				size="md"
				footer={
					<Button variant="secondary" onClick={handleCloseMirrorPicker}>
						<Icons.close size={15} />
						<span>关闭</span>
					</Button>
				}
			>
				{mirrorPickerAsset && (
					<div className="home-dialog">
						<div className="home-file-info">
							<span className="home-file-name">{mirrorPickerAsset.displayName}</span>
							<span className="home-file-size">{formatFileSize(mirrorPickerAsset.size)}</span>
						</div>
						<div className="home-mirror-list">
							{GITHUB_MIRRORS.map((mirror) => {
								const mirrorKey = mirror.name;
								const isDownloadingThis = downloadingMirror === mirrorKey;
								const result = mirrorResults[mirrorKey];
								return (
									<button
										key={mirrorKey}
										type="button"
										className={`home-mirror${result === "success" ? " home-mirror--success" : ""}${result === "error" ? " home-mirror--error" : ""}`}
										onClick={() => handleMirrorDownload(mirror)}
										disabled={isDownloadingThis || result === "success"}
									>
										<span className="home-mirror-icon">
											{isDownloadingThis ? (
												<Icons.loader2 size={16} className="spin" />
											) : result === "success" ? (
												<Icons.checkCircle size={16} />
											) : result === "error" ? (
												<Icons.xCircle size={16} />
											) : (
												<Icons.download size={16} />
											)}
										</span>
										<span className="home-mirror-info">
											<span className="home-mirror-name">{mirror.name}</span>
											<span className="home-mirror-desc">{mirror.description}</span>
										</span>
										{result === "success" && <span className="home-mirror-status">下载成功</span>}
										{result === "error" && <span className="home-mirror-status home-mirror-status--error">下载失败</span>}
									</button>
								);
							})}
						</div>
					</div>
				)}
			</Dialog>

			{/* 完整更新日志弹窗 */}
			<Dialog
				open={showChangelogModal}
				onClose={() => setShowChangelogModal(false)}
				title="更新日志"
				icon={<Icons.history size={15} />}
				size="lg"
				footer={
					<Button variant="secondary" onClick={() => setShowChangelogModal(false)}>
						<span>关闭</span>
					</Button>
				}
			>
				<div className="home-release-list">
					{allReleases.length > 0 ? (
						allReleases.map((rel, index) => renderRelease(rel, index))
					) : (
						<div className="ui-empty">
							<span className="ui-empty-icon">
								<Icons.history size={18} />
							</span>
							<span className="ui-empty-title">暂无更新日志</span>
						</div>
					)}
				</div>
			</Dialog>

			<DiffModal open={showDiffModal} onClose={() => setShowDiffModal(false)} />
		</div>
	);
}
