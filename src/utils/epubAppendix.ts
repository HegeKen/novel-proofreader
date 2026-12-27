// ============================================================
// EPUB 附录构建 — 将小说领域对象映射为 EPUB 附录数据（含封面与角色图片）
// ============================================================
import type { EpubAppendix } from "./epub";
import type { Novel, CharacterInfo, NovelEvent, CharacterRelationship } from "../types";
import { getRoleName, RELATION_TYPE_OPTIONS } from "./characterRoles";
import { AVATAR_SHOT_OPTIONS } from "./avatarGenerator";

/** 画面类型 → 中文展示标签（头像 / 半身照 / 全身照 / 三视图） */
const SHOT_LABELS: Record<string, string> = Object.fromEntries(
	AVATAR_SHOT_OPTIONS.map((option) => [option.value, option.label]),
);

/**
 * 由小说与角色/大事记/关系数据构建 EPUB 附录。
 * 携带小说封面、角色当前头像与各画面类型生成图（半身照/全身照/三视图等），
 * 供 buildEpub 嵌入封面页与角色附录图片。
 */
export function buildNovelEpubAppendix(
	novel: Pick<Novel, "cover">,
	characters: CharacterInfo[],
	events: NovelEvent[],
	relationships: CharacterRelationship[],
): EpubAppendix {
	return {
		cover: novel.cover,
		characters: characters.map((c) => ({
			name: c.name,
			gender: c.gender === "male" ? "男" : c.gender === "female" ? "女" : "其他",
			role: c.role ? getRoleName(c.role) : undefined,
			age: c.age,
			identity: c.identity,
			personality: c.personality,
			appearance: c.appearance,
			background: c.background,
			notes: c.notes,
			avatar: c.avatar,
			images: Object.entries(c.avatarShots ?? {})
				.filter(([, dataUrl]) => Boolean(dataUrl))
				.map(([shotType, dataUrl]) => ({
					label: SHOT_LABELS[shotType] ?? shotType,
					dataUrl: dataUrl as string,
				})),
		})),
		events: events.map((e) => ({
			title: e.title,
			description: e.description,
			timeInfo: e.timeInfo,
			chapter: e.chapter,
			volume: e.volume,
			image: e.image,
		})),
		relationships: relationships.map((r) => {
			const source = characters.find((c) => c.id === r.sourceId);
			const target = characters.find((c) => c.id === r.targetId);
			const relationLabels = (r.relationType ?? []).map(
				(type) => RELATION_TYPE_OPTIONS.find((option) => option.value === type)?.label ?? type,
			);
			return {
				sourceName: source?.name ?? "未知角色",
				targetName: target?.name ?? "未知角色",
				relationTypes: r.customRelationType ? [...relationLabels, r.customRelationType] : relationLabels,
				sourceNicknames: r.sourceNickname,
				targetNicknames: r.targetNickname,
			};
		}),
	};
}
