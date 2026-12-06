import { useState, useEffect } from "react";
import { Users, Cloud, MessageSquare, Loader2, CheckCircle2, XCircle } from "lucide-react";
import { Icons } from "./Icons";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { DiffModal } from "./DiffModal";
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
		parsed = parsed.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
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
			<div className="timeline-list">
				{groupedSections.map((group, groupIdx) => (
					<div key={groupIdx} className="timeline-section">
						{group.moduleName && (
							<div className="timeline-module-title">
								<strong>{parseMarkdownText(group.moduleName)}</strong>
							</div>
						)}
						{group.items.map((item, itemIdx) => (
							<div key={itemIdx} className="timeline-item-line">
								<span className="timeline-item-number">{itemIdx + 1}.</span>
								<span className="timeline-item-text" dangerouslySetInnerHTML={{ __html: parseMarkdownText(item) }}></span>
							</div>
						))}
					</div>
				))}
				{fullChangelogLink && (
					<div className="timeline-full-changelog">
						<a href={fullChangelogLink} target="_blank" rel="noopener noreferrer" className="full-changelog-link">
							<Icons.externalLink size={12} />
							<span>Full Changelog</span>
						</a>
					</div>
				)}
			</div>
		);
	};

	const features = [
		{
			icon: Icons.search,
			title: "AI 智能校对",
			description: "基于 AI 的智能文本校对，自动检测排版错误、标点问题、用词不当等",
		},
		{
			icon: Icons.compare,
			title: "文本对比",
			description: "精确到单字符的双文本对比，高亮显示所有差异，支持从文件或小说库导入",
			onClick: () => setShowDiffModal(true),
		},
		{
			icon: Icons.book,
			title: "小说阅读",
			description: "优雅的阅读体验，支持章节拆分、阅读进度记忆",
		},
		{
			icon: Icons.brain,
			title: "AI 角色分析",
			description: "自动提取小说角色、人物关系，生成人物档案与关系图",
		},
		{
			icon: Icons.script,
			title: "剧本改编",
			description: "一键将小说转换为剧本格式，方便影视创作",
		},
		{
			icon: Icons.bookAudio,
			title: "情感朗读",
			description: "基于 TTS 的情感朗读，支持多种角色音色和语速调节",
		},
		{
			icon: Users,
			title: "人物关系图",
			description: "自动分析小说人物关系，可视化展示角色联系",
		},
		{
			icon: Icons.grammar,
			title: "变体字检查",
			description: "检测康熙变体字、半角全角字符、繁体字等，一键标准化",
		},
		{
			icon: Cloud,
			title: "数据安全",
			description: "本地处理，隐私保护，所有数据仅存储在您的设备上",
		}
	];

	const renderDownloadButton = (asset: NonNullable<GitHubRelease>["assets"][0], platformKey: string, index: number, isDownloading: boolean) => {
		const arch = getArchitecture(asset.name);
		const ext = getFileExtension(asset.name);
		const isLLM = isLLMAsset(asset.name);
		const editionLabel = isLLM ? "内置模型推理架构" : "标准版";
		const displayName = platformKey === "macos" ? arch : `${arch} (${ext})`;
		const fullName = `${displayName} · ${editionLabel}`;
		return (
			<div key={index} className="download-asset-wrapper">
				<button
					onClick={() => handleDownload(asset.browser_download_url, asset.name)}
					className={`download-asset-btn${isDownloading ? " downloading" : ""}`}
					disabled={isDownloading}
				>
					<div className="asset-icon">
						{isDownloading ? (
							<Loader2 className="animate-spin" size={16} />
						) : (
							<Icons.download size={16} />
						)}
					</div>
					<div className="asset-info">
						<div className="asset-line">
							<span className="asset-name">{displayName}</span>
							<span className="asset-size">
								{isDownloading ? "下载中..." : formatFileSize(asset.size)}
							</span>
						</div>
						<div className="asset-line">
							<span className={`asset-edition-badge ${isLLM ? "llm" : "standard"}`}>{editionLabel}</span>
							<span className="asset-version">{release?.tag_name ?? ""}</span>
						</div>
					</div>
				</button>
				<button
					className="mirror-picker-btn"
					title="选择下载源"
					onClick={(e) => {
						e.stopPropagation();
						handleOpenMirrorPicker(asset.browser_download_url, asset.name, fullName, asset.size);
					}}
				>
					<Icons.chevronDown size={14} />
				</button>
			</div>
		);
	};

	return (
		<div className="home-page">
			<header className="app-header">
				<div className="header-left">
					<h1 className="app-title">
						<a href="/" className="app-title-link">
							<img src="/icons/icon.png" alt="" className="app-icon" />
							AI排版校对助手
						</a>
					</h1>
				</div>
				<div className="header-center">
				</div>
				<div className="header-right">
					{onStart && (
						<Button onClick={handleStartApp} icon={<Icons.book size={16} />}>
							使用{targetLabel.edition}
						</Button>
					)}
					<Button onClick={() => setShowDownloadModal(true)} icon={<Icons.download size={16} />}>
						下载应用
					</Button>
				</div>
			</header>

			<section className="hero-section">
				<div className="hero-content">
					<div className="hero-icon">
						<img src="/icons/icon.png" alt="Logo" />
					</div>
					<h1 className="hero-title">AI 排版校对助手</h1>
					<p className="hero-subtitle">
						智能校对 · 小说阅读 · 剧本改编
					</p>
					<p className="hero-description">
						专为小说创作者打造的 AI 辅助工具，帮助您提升写作效率，让文字更加完美。
					</p>

					{onStart && (
					<div className="hero-actions">
						<button className="btn" onClick={handleStartApp}>
							<Icons.book size={20} />
							<span>{isWebBuild ? `立即体验网页版 V${WEB_VERSION}` : `立即体验 ${targetLabel.app}`}</span>
						</button>
						<button className="btn" onClick={() => setShowDiffModal(true)}>
							<Icons.compare size={20} />
							<span>文本对比</span>
						</button>
					</div>
				)}
				</div>
				<div className="hero-decoration">
					<div className="decoration-circle circle-1"></div>
					<div className="decoration-circle circle-2"></div>
					<div className="decoration-circle circle-3"></div>
				</div>
			</section>

			<section className="features-section">
				<h2 className="section-title">核心功能</h2>
				<div className="features-grid">
					{features.map((feature, index) => (
						<div
							key={index}
							className={`feature-card ${feature.onClick ? "feature-card-clickable" : ""}`}
							onClick={feature.onClick}
						>
							<div className="feature-icon">
								<feature.icon size={28} />
							</div>
							<h3 className="feature-title">{feature.title}</h3>
							<p className="feature-description">{feature.description}</p>
						</div>
					))}
				</div>
			</section>

			<section className="about-section">
				<h2 className="section-title">关于项目</h2>
				<div className="about-content">
					<p>
						AI 排版校对助手是一款专为小说创作者设计的工具，集成了先进的 AI 技术，
						帮助作者快速发现并修正文本中的各类问题。
					</p>
					<p>
						项目完全开源，所有代码托管在 GitHub 上，欢迎贡献代码或提出建议。
					</p>
					<div className="about-links">
						<a
							href="https://github.com/HegeKen/novel-proofreader"
							target="_blank"
							rel="noopener noreferrer"
							className="about-link"
						>
							<Icons.codeXml size={18} />
							<span>GitHub</span>
						</a>
						<a
							href="https://github.com/HegeKen/novel-proofreader/issues"
							target="_blank"
							rel="noopener noreferrer"
							className="about-link"
						>
							<MessageSquare size={18} />
							<span>反馈建议</span>
						</a>
					</div>
				</div>

				<div className="changelog-section">
					<h3 className="changelog-title">更新日志</h3>
					<div className="timeline">
						{allReleases.length > 0 ? (
							allReleases.map((rel, index) => (
								<div key={index} className="timeline-item">
									<div className="timeline-line">
										<div className={`timeline-dot ${index === 0 ? 'timeline-dot-active' : ''}`}>
											{index === 0 ? '+' : '✓'}
										</div>
										{index < allReleases.length - 1 && <div className="timeline-connector"></div>}
									</div>
									<div className="timeline-content">
										<div className="timeline-header">
											<span className="timeline-version">版本: {rel.tag_name}</span>
											<span className="timeline-date">更新时间: {new Date(rel.published_at).toLocaleDateString("zh-CN")}</span>
										</div>
										<div className="timeline-body">
											{parseChangelogSimple(rel.body || "")}
										</div>
									</div>
								</div>
							))
						) : (
							<p className="changelog-empty">暂无更新日志</p>
						)}
					</div>
				</div>
			</section>

			{/* 下载应用弹窗 */}
			<Modal open={showDownloadModal} onClose={() => setShowDownloadModal(false)} title="下载应用" icon={<Icons.download size={16} />}>
				<div className="config-section">
					<div className="api-mirror-radio-group" role="radiogroup" aria-label="API 请求源">
						<span className="api-mirror-radio-label">
							<Icons.server size={14} />
							API 源
						</span>
						{CORS_PROXIES.map((p, i) => (
							<label
								key={p.name}
								className={`api-mirror-radio ${selectedApiProxyIndex === i ? "active" : ""}`}
								title={p.description}
							>
								<input
									type="radio"
									name="api-proxy"
									value={String(i)}
									checked={selectedApiProxyIndex === i}
									onChange={() => setSelectedApiProxyIndex(i)}
								/>
								<span>{p.name}</span>
							</label>
						))}
					</div>
				</div>
				{hasUpdate && release?.tag_name && (
					<div className="config-section">
						<p className="modal-description notice notice-warn">
							🚀 发现新版本 {release.tag_name}，当前版本 {currentVersion}，建议更新以获取最新功能
						</p>
					</div>
				)}
				{loading ? (
					<div className="config-section">
						<div className="loading-spinner">
							<Loader2 className="animate-spin" size={24} />
						</div>
					</div>
				) : release?.assets && release.assets.length > 0 ? (
					<>
						<div className="config-section">
							<p className="modal-description notice notice-info">
								💡 如果 GitHub 官方源下载较慢，系统会自动尝试多个镜像加速源
							</p>
						</div>
						<div className="config-section">
							<label className="platforms-toggle toggle-label-inline">
								<span className="toggle-switch-small">
									<input
										type="checkbox"
										checked={showAllPlatforms}
										onChange={(e) => setShowAllPlatforms(e.target.checked)}
									/>
									<span className="toggle-slider-small"></span>
								</span>
								<span className="toggle-text-small">显示全部平台安装包{isWebBuild ? "（网页版默认开启）" : ""}</span>
							</label>
						</div>
						<div className="config-section">
							<div className="download-platforms-list">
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
									const assetPairs: typeof assets[] = [];
									for (let i = 0; i < sortedAssets.length; i += 2) {
										assetPairs.push(sortedAssets.slice(i, i + 2));
									}
									return (
										<div key={platform.key} className="download-platform-section">
											<div className="platform-header">
												<platform.icon size={18} />
												<span className="platform-name">{platform.name}</span>
											</div>
											<div className="platform-assets">
												{assetPairs.map((pair, pairIndex) => (
													<div key={pairIndex} className="asset-pair-row">
														{pair.map((asset, assetIndex) =>
															renderDownloadButton(asset, platform.key, pairIndex * 2 + assetIndex, downloadingAsset === asset.name)
														)}
														{pair.length === 1 && <div className="asset-pair-spacer" />}
													</div>
												))}
											</div>
										</div>
									);
								})}
							</div>
						</div>
					</>
				) : (
					<div className="config-section">
						<EmptyState
							icon={<Icons.download size={24} />}
							message="暂无可用下载"
						/>
					</div>
				)}
				<div className="character-actions-fab-wrapper">
					<button className="btn" onClick={() => setShowDownloadModal(false)}>
						<Icons.x size={18} />
						<span>关闭</span>
					</button>
				</div>
			</Modal>

			{/* 镜像源选择弹窗 */}
			<Modal open={!!mirrorPickerAsset} onClose={handleCloseMirrorPicker} title="选择下载源" icon={<Icons.download size={16} />}>
				{mirrorPickerAsset && (
					<>
						<div className="config-section">
							<div className="mirror-picker-info">
								<span className="mirror-picker-file">{mirrorPickerAsset.displayName}</span>
								<span className="mirror-picker-size">{formatFileSize(mirrorPickerAsset.size)}</span>
							</div>
						</div>
						<div className="config-section">
							<div className="mirror-picker-list">
								{GITHUB_MIRRORS.map((mirror) => {
									const mirrorKey = mirror.name;
									const isDownloadingThis = downloadingMirror === mirrorKey;
									const result = mirrorResults[mirrorKey];
									return (
										<button
											key={mirrorKey}
											className={`mirror-picker-item ${result === "success" ? "success" : ""} ${result === "error" ? "error" : ""}`}
											onClick={() => handleMirrorDownload(mirror)}
											disabled={isDownloadingThis || result === "success"}
										>
											<div className="mirror-picker-item-left">
												<div className="mirror-picker-item-icon">
													{isDownloadingThis ? (
														<Loader2 className="animate-spin" size={18} />
													) : result === "success" ? (
														<CheckCircle2 size={18} />
													) : result === "error" ? (
														<XCircle size={18} />
													) : (
														<Icons.download size={18} />
													)}
												</div>
												<div className="mirror-picker-item-info">
													<span className="mirror-picker-item-name">{mirror.name}</span>
													<span className="mirror-picker-item-desc">{mirror.description}</span>
												</div>
											</div>
											{result === "success" && (
												<span className="mirror-picker-item-status">下载成功</span>
											)}
											{result === "error" && (
												<span className="mirror-picker-item-status error">下载失败</span>
											)}
										</button>
									);
								})}
							</div>
						</div>
					</>
				)}
				<div className="character-actions-fab-wrapper">
					<button className="btn" onClick={handleCloseMirrorPicker}>
						<Icons.x size={18} />
						<span>关闭</span>
					</button>
				</div>
			</Modal>

			<DiffModal open={showDiffModal} onClose={() => setShowDiffModal(false)} />

			<footer className="footer">
				<p>
					© 2026 AI 排版校对助手 · 基于 React + Tauri 构建
				</p>
			</footer>
		</div>
	);
}
