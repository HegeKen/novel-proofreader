// ============================================================
// 关系图谱交互测试 — 有头像与无头像节点均展开人物关系，不抢占为图片预览
// ============================================================
import "fake-indexeddb/auto";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RelationshipGraph } from "../RelationshipGraph";
import { useCharacterStore } from "../../stores/characterStore";
import { useAvatarPreviewStore } from "../../utils/avatarPreview";
import type { CharacterInfo, CharacterRelationship } from "../../types";

const novelId = "graph-test-novel";
const avatarDataUrl = "data:image/png;base64,AAAA";

describe("RelationshipGraph 节点点击", () => {
	beforeEach(() => {
		useAvatarPreviewStore.setState({ image: null });
		useCharacterStore.setState({ characterRelationships: {}, nodePositions: {} });
	});

	it.each([
		{ label: "有头像", avatar: avatarDataUrl },
		{ label: "无头像", avatar: undefined },
	])("$label 时点击节点均展开该人物的全部关系，不打开头像预览", async ({ avatar }) => {
		const characters: CharacterInfo[] = [
			{ id: "char-a", name: "碧瑶", gender: "female", avatar },
			{ id: "char-b", name: "小凡", gender: "male" },
		];
		const relationship: CharacterRelationship = {
			id: "rel-a-b",
			novelId,
			sourceId: "char-a",
			targetId: "char-b",
			relationType: ["friend"],
			sourceNickname: [],
			targetNickname: [],
		};
		useCharacterStore.setState({ characterRelationships: { [novelId]: [relationship] } });
		const onFocusedChange = vi.fn();
		render(
			<RelationshipGraph
				novelId={novelId}
				characters={characters}
				externalFocusedId={null}
				onFocusedChange={onFocusedChange}
			/>,
		);

		const node = screen.getByText("碧瑶").closest(".graph-node");
		expect(node).toBeTruthy();
		const target = avatar ? node?.querySelector(".graph-node-avatar") : node;
		expect(target).toBeTruthy();
		fireEvent.pointerDown(target as Element, {
			pointerId: 1,
			pointerType: "mouse",
			button: 0,
			clientX: 20,
			clientY: 20,
		});
		fireEvent.pointerUp(target as Element, {
			pointerId: 1,
			pointerType: "mouse",
			button: 0,
			clientX: 20,
			clientY: 20,
		});

		expect(onFocusedChange).toHaveBeenCalledWith("char-a");
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText("碧瑶 的关系")).toBeTruthy();
		expect(within(dialog).getByText("小凡")).toBeTruthy();
		expect(useAvatarPreviewStore.getState().image).toBeNull();
	});

	it("移动端触摸点击有头像节点展开双人关系卡片，显示中文关系与双方固定尺寸头像", async () => {
		const characters: CharacterInfo[] = [
			{ id: "char-a", name: "碧瑶", gender: "female", avatar: avatarDataUrl },
			{ id: "char-b", name: "小凡", gender: "male", avatar: avatarDataUrl },
		];
		const relationship: CharacterRelationship = {
			id: "rel-a-b",
			novelId,
			sourceId: "char-a",
			targetId: "char-b",
			relationType: ["friend"],
			sourceNickname: ["阿瑶"],
			targetNickname: ["小凡"],
		};
		useCharacterStore.setState({ characterRelationships: { [novelId]: [relationship] } });
		render(
			<RelationshipGraph
				novelId={novelId}
				characters={characters}
				externalFocusedId={null}
				onFocusedChange={vi.fn()}
			/>,
		);

		const node = screen.getByText("碧瑶").closest(".graph-node");
		const target = node?.querySelector(".graph-node-avatar");
		expect(target).toBeTruthy();
		fireEvent.pointerDown(target as Element, {
			pointerId: 2,
			pointerType: "touch",
			button: 0,
			clientX: 20,
			clientY: 20,
		});
		fireEvent.pointerUp(target as Element, {
			pointerId: 2,
			pointerType: "touch",
			button: 0,
			clientX: 20,
			clientY: 20,
		});

		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText("碧瑶 的关系")).toBeTruthy();
		expect(within(dialog).getByText("朋友")).toBeTruthy();
		expect(within(dialog).getByText("阿瑶")).toBeTruthy();
		expect(within(dialog).getAllByText("小凡").length).toBeGreaterThan(0);
		const card = within(dialog).getByText("朋友").closest(".manage-relation-item");
		expect(card?.querySelectorAll(".relation-person")).toHaveLength(2);
		expect(card?.querySelectorAll(".avatar-circle-sm.char-avatar--has-image")).toHaveLength(2);
		expect(card?.querySelectorAll("img.char-avatar-img")).toHaveLength(2);
		expect(useAvatarPreviewStore.getState().image).toBeNull();
	});
});
