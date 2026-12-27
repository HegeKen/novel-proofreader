// ============================================================
// 小说设置 — 基本信息（名称 / 作者 / 简介 / 连载状态 / 封面）
// ============================================================
import { useCallback, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useNovelStore } from "../../stores/novelStore";
import { useCharacterStore } from "../../stores/characterStore";
import { useUIStore } from "../../stores/uiStore";
import type { NovelStatus } from "../../types";
import { Icons } from "../Icons";
import { CoverGenerateModal } from "../CoverGenerateModal";
import { AutoResizeTextarea } from "../AutoResizeTextarea";
import { Button, Field, Input, Select } from "../ui";
import { formatDateTime } from "../../utils/formatters";
import { logger } from "../../utils/logger";
import { parseNovelMetaFromText, parseNovelTags } from "../../utils/novelMetaParser";
import { persistGeneratedNovelCover } from "../../utils/characterImageStorage";

interface Props {
	novelId: string;
}

interface NovelInfoForm {
	name: string;
	author: string;
	description: string;
	tags: string;
	status: NovelStatus;
	cover: string;
}

/** 将标签输入框文本归一化为去重标签数组 */
function normalizeTagsInput(value: string): string[] {
	return parseNovelTags(value);
}

const STATUS_OPTIONS = [
	{ value: "ongoing", label: "连载中" },
	{ value: "completed", label: "已完结" },
];

/** 封面允许的最大原始文件体积（超出直接提示，避免误选超大图） */
const MAX_COVER_FILE_SIZE = 8 * 1024 * 1024;
/** 压缩后的封面最大宽高，控制 base64 体积以免撑爆本地存储 */
const COVER_MAX_WIDTH = 360;
const COVER_MAX_HEIGHT = 520;

/** 读取图片并压缩为 JPEG data URL 作为封面 */
function readCoverAsDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const objectUrl = URL.createObjectURL(file);
		const image = new Image();
		image.onload = () => {
			URL.revokeObjectURL(objectUrl);
			const scale = Math.min(
				1,
				COVER_MAX_WIDTH / image.naturalWidth,
				COVER_MAX_HEIGHT / image.naturalHeight,
			);
			const width = Math.max(1, Math.round(image.naturalWidth * scale));
			const height = Math.max(1, Math.round(image.naturalHeight * scale));
			const canvas = document.createElement("canvas");
			canvas.width = width;
			canvas.height = height;
			const ctx = canvas.getContext("2d");
			if (!ctx) {
				reject(new Error("无法处理封面图片"));
				return;
			}
			// 透明底图片转 JPEG 时先铺白底，避免背景发黑
			ctx.fillStyle = "white";
			ctx.fillRect(0, 0, width, height);
			ctx.drawImage(image, 0, 0, width, height);
			resolve(canvas.toDataURL("image/jpeg", 0.85));
		};
		image.onerror = () => {
			URL.revokeObjectURL(objectUrl);
			reject(new Error("图片加载失败"));
		};
		image.src = objectUrl;
	});
}

/** 根据小说当前数据构建初始表单，并离线解析正文开头填充尚未保存的字段 */
function buildInitialForm(novel: {
	name: string;
	author?: string;
	description?: string;
	tags?: string[];
	status?: NovelStatus;
	cover?: string;
	fullText: string;
}): { form: NovelInfoForm; detected: string[] } {
	const form: NovelInfoForm = {
		name: novel.name,
		author: novel.author ?? "",
		description: novel.description ?? "",
		tags: novel.tags?.join("、") ?? "",
		status: novel.status ?? "ongoing",
		cover: novel.cover ?? "",
	};
	const detected: string[] = [];
	const guess = parseNovelMetaFromText(novel.fullText);
	const hasSavedMeta = Boolean(novel.author || novel.description || novel.tags?.length);
	if (guess.name && !hasSavedMeta && guess.name !== form.name) {
		form.name = guess.name;
		detected.push("名称");
	}
	if (guess.author && !form.author) {
		form.author = guess.author;
		detected.push("作者");
	}
	if (guess.description && !form.description) {
		form.description = guess.description;
		detected.push("简介");
	}
	if (guess.tags?.length && !form.tags) {
		form.tags = guess.tags.join("、");
		detected.push("标签");
	}
	return { form, detected };
}

/** 字数格式化：按万为单位展示大数字 */
function formatCharCount(text: string): string {
	const count = text.replace(/\s/g, "").length;
	if (count >= 10000) return `${(count / 10000).toFixed(1)} 万字`;
	return `${count} 字`;
}

export function NovelInfoSection({ novelId }: Props) {
	const novel = useNovelStore((s) => s.novels.find((n) => n.id === novelId));
	const updateNovelMeta = useNovelStore((s) => s.updateNovelMeta);
	// 封面使用世界观概述（而非小说简介），并识别概述中提及的角色以引用其头像
	const worldOverview = useCharacterStore((s) => s.worldbuilding[novelId]?.description ?? "");
	const novelCharactersMap = useCharacterStore((s) => s.novelCharacters);
	const characters = useMemo(() => novelCharactersMap[novelId] ?? [], [novelCharactersMap, novelId]);
	const coverInputRef = useRef<HTMLInputElement>(null);
	const [isReadingCover, setIsReadingCover] = useState(false);
	const [isCoverModalOpen, setIsCoverModalOpen] = useState(false);
	const [initialState] = useState(() =>
		novel
			? buildInitialForm(novel)
			: { form: { name: "", author: "", description: "", tags: "", status: "ongoing" as NovelStatus, cover: "" }, detected: [] },
	);
	const [form, setForm] = useState<NovelInfoForm>(initialState.form);
	const [detectedFields, setDetectedFields] = useState<string[]>(initialState.detected);

	const isDirty = useMemo(() => {
		if (!novel) return false;
		return (
			form.name.trim() !== novel.name ||
			form.author.trim() !== (novel.author ?? "") ||
			form.description.trim() !== (novel.description ?? "") ||
			normalizeTagsInput(form.tags).join("|") !== (novel.tags ?? []).join("|") ||
			form.status !== (novel.status ?? "ongoing") ||
			form.cover !== (novel.cover ?? "")
		);
	}, [form, novel]);

	const chapterCount = useMemo(
		() => (novel?.chapters ?? []).filter((chapter) => chapter.title && chapter.content !== undefined).length,
		[novel?.chapters],
	);

	const handlePickCover = useCallback(() => {
		coverInputRef.current?.click();
	}, []);

	const handleCoverChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		// 允许重复选择同一文件
		event.target.value = "";
		if (!file) return;
		if (!file.type.startsWith("image/")) {
			useUIStore.getState().showToast("请选择图片文件作为封面", "warning");
			return;
		}
		if (file.size > MAX_COVER_FILE_SIZE) {
			useUIStore.getState().showToast("封面图片过大（不超过 8MB）", "warning");
			return;
		}
		setIsReadingCover(true);
		try {
			const dataUrl = await readCoverAsDataUrl(file);
			setForm((prev) => ({ ...prev, cover: dataUrl }));
		} catch (error) {
			logger.errorGeneric("[NovelInfoSection]", "封面图片处理失败:", error);
			useUIStore.getState().showToast("封面图片处理失败，请更换图片重试", "error");
		} finally {
			setIsReadingCover(false);
		}
	}, []);

	/** AI 生成封面后立即保存到小说元数据，便于小说列表及时展示 */
	const handleApplyGeneratedCover = useCallback(
		(dataUrl: string) => {
			setForm((prev) => ({ ...prev, cover: dataUrl }));
			updateNovelMeta(novelId, { cover: dataUrl });
			void persistGeneratedNovelCover(novelId, dataUrl);
			useUIStore.getState().showToast("封面已生成并保存", "success");
		},
		[novelId, updateNovelMeta],
	);

	const handleReset = useCallback(() => {
		if (!novel) return;
		setForm({
			name: novel.name,
			author: novel.author ?? "",
			description: novel.description ?? "",
			tags: novel.tags?.join("、") ?? "",
			status: novel.status ?? "ongoing",
			cover: novel.cover ?? "",
		});
		setDetectedFields([]);
	}, [novel]);

	/** 手动从正文开头离线识别并填充全部命中的字段 */
	const handleDetectFromText = useCallback(() => {
		if (!novel) return;
		const guess = parseNovelMetaFromText(novel.fullText);
		const applied: string[] = [];
		const next: Partial<NovelInfoForm> = {};
		if (guess.name) {
			next.name = guess.name;
			applied.push("名称");
		}
		if (guess.author) {
			next.author = guess.author;
			applied.push("作者");
		}
		if (guess.description) {
			next.description = guess.description;
			applied.push("简介");
		}
		if (guess.tags?.length) {
			next.tags = guess.tags.join("、");
			applied.push("标签");
		}
		if (applied.length === 0) {
			useUIStore.getState().showToast("未在正文开头识别到名称、作者、简介或标签", "info");
			return;
		}
		setForm((prev) => ({ ...prev, ...next }));
		setDetectedFields(applied);
		useUIStore.getState().showToast(`已从正文识别并填充：${applied.join("、")}`, "success");
	}, [novel]);

	const handleSave = useCallback(() => {
		if (!novel) return;
		const name = form.name.trim();
		if (!name) {
			useUIStore.getState().showToast("请输入小说名称", "warning");
			return;
		}
		const author = form.author.trim();
		const description = form.description.trim();
		const tags = normalizeTagsInput(form.tags);
		updateNovelMeta(novelId, {
			name,
			author: author || undefined,
			description: description || undefined,
			tags: tags.length > 0 ? tags : undefined,
			status: form.status,
			cover: form.cover || undefined,
		});
		setForm((prev) => ({ ...prev, name, author, description, tags: tags.join("、") }));
		setDetectedFields([]);
		useUIStore.getState().showToast("小说信息已保存", "success");
	}, [novel, form, novelId, updateNovelMeta]);

	if (!novel) {
		return (
			<div className="novel-info-empty">
				<Icons.book size={22} />
				<p>未找到该小说信息</p>
			</div>
		);
	}

	return (
		<div className="novel-info-section">
			<div className="novel-info-cover-col">
				<div className="novel-info-cover-frame">
					{form.cover ? (
						<img src={form.cover} alt="小说封面" className="novel-info-cover-img" />
					) : (
						<div className="novel-info-cover-placeholder">
							<Icons.book size={28} />
							<span>暂无封面</span>
						</div>
					)}
				</div>
				<input
					ref={coverInputRef}
					type="file"
					accept="image/*"
					className="novel-info-cover-input"
					onChange={handleCoverChange}
				/>
				<div className="novel-info-cover-actions">
					<Button size="sm" variant="secondary" onClick={handlePickCover} disabled={isReadingCover}>
						{isReadingCover ? <Icons.loader2 size={14} className="animate-spin" /> : <Icons.upload size={14} />}
						<span>{form.cover ? "更换封面" : "上传封面"}</span>
					</Button>
					<Button
						size="sm"
						variant="secondary"
						onClick={() => setIsCoverModalOpen(true)}
						disabled={isReadingCover}
					>
						<Icons.sparkle size={14} />
						<span>AI 生成封面</span>
					</Button>
					{form.cover && (
						<Button
							size="sm"
							variant="ghost"
							onClick={() => setForm((prev) => ({ ...prev, cover: "" }))}
							disabled={isReadingCover}
						>
							<Icons.x size={14} />
							<span>移除</span>
						</Button>
					)}
				</div>
				<p className="novel-info-cover-hint">支持 JPG / PNG / WebP，自动压缩保存</p>
			</div>

			<div className="novel-info-fields">
				<div className="novel-info-stats">
					<span className="novel-info-stat">
						<Icons.list size={12} />
						{chapterCount} 章
					</span>
					<span className="novel-info-stat">
						<Icons.file size={12} />
						{formatCharCount(novel.fullText)}
					</span>
					<span className="novel-info-stat">
						<Icons.calendar size={12} />
						导入于 {formatDateTime(novel.importedAt)}
					</span>
				</div>

				{detectedFields.length > 0 && (
					<p className="novel-info-detect-hint">
						<Icons.sparkle size={12} />
						已从正文开头离线识别并填充：{detectedFields.join("、")}，请确认后保存
					</p>
				)}

				<Field label="小说名称">
					{/* 超长书名自动换行并随内容增高，避免单行截断 */}
					<AutoResizeTextarea
						className="ui-textarea novel-info-name-input"
						value={form.name}
						onChange={(event) =>
							setForm((prev) => ({ ...prev, name: event.target.value.replace(/[\r\n]+/g, "") }))
						}
						onKeyDown={(event) => {
							if (event.key === "Enter") event.preventDefault();
						}}
						placeholder="请输入小说名称"
						maxLength={80}
						minHeight={34}
						maxHeight={320}
						capToViewport={false}
					/>
				</Field>

				<div className="novel-info-row">
					<Field label="作者">
						<Input
							value={form.author}
							onChange={(event) => setForm((prev) => ({ ...prev, author: event.target.value }))}
							placeholder="请输入作者"
							maxLength={60}
						/>
					</Field>
					<Field label="连载状态">
						<Select
							value={form.status}
							onChange={(value) => setForm((prev) => ({ ...prev, status: value as NovelStatus }))}
							options={STATUS_OPTIONS}
						/>
					</Field>
				</div>

				<Field label="标签" hint="多个标签用逗号或顿号分隔">
					<Input
						value={form.tags}
						onChange={(event) => setForm((prev) => ({ ...prev, tags: event.target.value }))}
						placeholder="如：悬疑、科幻、群像"
						maxLength={200}
					/>
				</Field>

				<Field label="简介" hint="用于概览故事内容，可留空">
					{/* 简介随内容自动增高完整展示，不再限制在固定高度内滚动/截断 */}
					<AutoResizeTextarea
						className="ui-textarea novel-info-desc-input"
						value={form.description}
						onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))}
						placeholder="请输入小说简介"
						rows={5}
						maxLength={2000}
						minHeight={112}
						maxHeight={4000}
						capToViewport={false}
					/>
				</Field>

				<div className="novel-info-actions">
					<div className="novel-info-actions-main">
						<Button size="sm" variant="secondary" onClick={handleDetectFromText}>
							<Icons.sparkle size={14} />
							<span>从正文识别</span>
						</Button>
						<Button size="sm" variant="ghost" onClick={handleReset} disabled={!isDirty}>
							<Icons.refresh size={14} />
							<span>重置</span>
						</Button>
					</div>
					<Button size="sm" variant="primary" onClick={handleSave} disabled={!isDirty}>
						<Icons.save size={14} />
						<span>保存修改</span>
					</Button>
				</div>
			</div>

			<CoverGenerateModal
				open={isCoverModalOpen}
				onClose={() => setIsCoverModalOpen(false)}
				novel={{
					name: form.name,
					author: form.author,
					worldOverview,
					tags: normalizeTagsInput(form.tags),
				}}
				characters={characters}
				currentCover={form.cover || undefined}
				onApply={handleApplyGeneratedCover}
			/>
		</div>
	);
}
