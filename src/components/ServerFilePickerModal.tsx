// ============================================================
// 服务端文件选择弹窗（Web 版）：浏览挂载目录并选择文件/文件夹
// 由 filePickerStore 命令式唤起，桌面端不会渲染
// ============================================================

import { useEffect, useMemo, useState } from "react";
import { Icons } from "./Icons";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { IconButton } from "./ui";
import { completeServerSelection, useFilePickerStore, type FilePickerOptions } from "../stores/filePickerStore";
import { listServerDir, listServerRoots, type ServerEntry, type ServerRoot } from "../lib/backend/serverFiles";
import { logger } from "../utils/logger";

const EMPTY_ENTRIES: ServerEntry[] = [];

export function ServerFilePickerModal() {
	const options = useFilePickerStore((s) => s.options);
	if (!options) return null;
	// 关闭时卸载、重开时全新挂载，选择/路径等状态自动重置
	return <ServerFilePickerContent options={options} />;
}

interface ContentProps {
	options: FilePickerOptions;
}

function ServerFilePickerContent({ options }: ContentProps) {
	// 请求结果携带其对应的路径，loading/error/entries 全部由结果派生，
	// 避免在 effect 体内同步 setState（react-hooks/set-state-in-effect）
	const [rootsResult, setRootsResult] = useState<{ roots?: ServerRoot[]; error?: string }>({});
	const [currentPath, setCurrentPath] = useState("");
	const [dirResult, setDirResult] = useState<{ path: string; entries?: ServerEntry[]; error?: string } | null>(null);
	const [selected, setSelected] = useState<string[]>([]);

	const isDirectoryMode = !!options.directory;
	const multiple = !!options.multiple;

	// 挂载时加载根目录，默认定位到第一个根目录或 defaultPath
	useEffect(() => {
		let cancelled = false;
		listServerRoots()
			.then((list) => {
				if (cancelled) return;
				setRootsResult({ roots: list });
				setCurrentPath(options.defaultPath || list[0]?.path || "");
			})
			.catch((err: unknown) => {
				if (cancelled) return;
				logger.errorGeneric("[ServerFilePicker] 获取根目录失败:", err);
				setRootsResult({ error: err instanceof Error ? err.message : String(err) });
			});
		return () => {
			cancelled = true;
		};
	}, [options.defaultPath]);

	// 目录变化时加载内容
	useEffect(() => {
		if (!currentPath) return;
		let cancelled = false;
		listServerDir(currentPath)
			.then((list) => {
				if (cancelled) return;
				setDirResult({ path: currentPath, entries: list });
			})
			.catch((err: unknown) => {
				if (cancelled) return;
				logger.errorGeneric("[ServerFilePicker] 读取目录失败:", err instanceof Error ? err.message : String(err));
				setDirResult({ path: currentPath, error: err instanceof Error ? err.message : String(err) });
			});
		return () => {
			cancelled = true;
		};
	}, [currentPath]);

	const roots = rootsResult.roots ?? [];
	const isCurrentDir = dirResult?.path === currentPath;
	const entries = isCurrentDir ? dirResult?.entries ?? EMPTY_ENTRIES : EMPTY_ENTRIES;
	const dirError = isCurrentDir ? dirResult?.error ?? null : null;
	const loading = (!rootsResult.roots && !rootsResult.error) || (currentPath !== "" && !isCurrentDir);
	const error = rootsResult.error ?? dirError;

	const allowedExtensions = useMemo(() => {
		const list = options.filters?.flatMap((filter) => filter.extensions) ?? [];
		return list.map((ext) => ext.toLowerCase());
	}, [options.filters]);

	const visibleEntries = useMemo(() => {
		return entries.filter((entry) => {
			if (entry.isDir) return true;
			if (allowedExtensions.length === 0) return true;
			const ext = entry.name.split(".").pop()?.toLowerCase() ?? "";
			return allowedExtensions.includes(ext);
		});
	}, [entries, allowedExtensions]);

	const handleEntry = (entry: ServerEntry) => {
		if (entry.isDir) {
			setCurrentPath(entry.path);
			setSelected([]);
			return;
		}
		if (multiple) {
			setSelected((prev) =>
				prev.includes(entry.path)
					? prev.filter((item) => item !== entry.path)
					: [...prev, entry.path],
			);
		} else {
			setSelected([entry.path]);
		}
	};

	const handleConfirm = () => {
		if (isDirectoryMode) {
			completeServerSelection(currentPath || null);
			return;
		}
		if (multiple) {
			completeServerSelection(selected.length > 0 ? selected : null);
		} else {
			completeServerSelection(selected[0] ?? null);
		}
	};

	const goUp = () => {
		const parent = currentPath.replace(/[\\/][^\\/]+$/, "");
		if (parent && parent !== currentPath && roots.some((root) => currentPath.startsWith(root.path))) {
			setCurrentPath(parent);
			setSelected([]);
		}
	};

	const title = options.title ?? (isDirectoryMode ? "选择服务器目录" : "选择服务器文件");

	return (
		<Modal
			open
			onClose={() => completeServerSelection(null)}
			title={title}
			icon={<Icons.server size={16} />}
			size="md"
			footer={
				<>
					<Button variant="ghost" onClick={() => completeServerSelection(null)}>
						取消
					</Button>
					<Button variant="primary" onClick={handleConfirm}>
						{isDirectoryMode ? "选择此目录" : "导入所选"}
					</Button>
				</>
			}
		>
			<div className="spicker-body">
				{roots.length > 0 && (
					<div className="spicker-roots">
						{roots.map((root) => (
							<button
								key={root.path}
								type="button"
								className={`spicker-root${currentPath === root.path ? " is-active" : ""}`}
								onClick={() => {
									setCurrentPath(root.path);
									setSelected([]);
								}}
								title={root.path}
							>
								<Icons.import size={14} />
								{root.name}
							</button>
						))}
					</div>
				)}

				<div className="spicker-path">
					<IconButton size="sm" label="上一级" onClick={goUp}>
						<Icons.arrowLeft size={16} />
					</IconButton>
					<span className="spicker-path-text">{currentPath || "未选择目录"}</span>
				</div>

				<div className="spicker-list">
					{loading && <div className="spicker-hint">加载中…</div>}
					{!loading && error && <div className="spicker-error">{error}</div>}
					{!loading && !error && visibleEntries.length === 0 && (
						<div className="spicker-hint">该目录为空</div>
					)}
					{!loading && !error && visibleEntries.map((entry) => (
						<button
							key={entry.path}
							type="button"
							className={`spicker-item${selected.includes(entry.path) ? " is-selected" : ""}`}
							onClick={() => handleEntry(entry)}
							onDoubleClick={() => {
								handleEntry(entry);
								if (!entry.isDir && !isDirectoryMode) {
									completeServerSelection(entry.path);
								}
							}}
							title={entry.path}
						>
							<span className="spicker-item-icon">
								{entry.isDir ? <Icons.folder size={16} /> : <Icons.file size={16} />}
							</span>
							<span className="spicker-item-name">{entry.name}</span>
							{entry.isDir && <Icons.chevronRight size={14} className="spicker-item-chevron" />}
							{!entry.isDir && selected.includes(entry.path) && (
								<Icons.check size={14} className="spicker-item-check" />
							)}
						</button>
					))}
				</div>
			</div>
		</Modal>
	);
}
