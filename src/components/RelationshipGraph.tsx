import { useState, useCallback, useMemo, useRef, useEffect, forwardRef, useImperativeHandle } from "react";
import { useCharacterStore } from "../stores/characterStore";
import { useAIConfigStore } from "../stores/aiConfigStore";
import { useUIStore } from "../stores/uiStore";
import type { CharacterInfo, CharacterRelationship, RelationType } from "../types";
import { Icons } from "./Icons";
import { Dialog, Select, Button, IconButton, Input, Field, Checkbox } from "./ui";
import { CharacterAvatar } from "./CharacterAvatar";
import { ConfirmModal } from "./config/ConfirmModal";
import { sendChatCompletion, extractJSON, buildRequestConfig, RELATIONSHIP_GRAPH_LAYOUT_SYSTEM_PROMPT, RELATIONSHIP_GRAPH_RELATION_SYSTEM_PROMPT } from "../utils/aiClient";
import type { ChatMessage } from "../utils/aiClient";
import { generateId } from "../utils/id";
import { RELATION_TYPE_OPTIONS, makeRelationPairKey } from "../utils/characterRoles";
import { useElapsedBetween } from "../hooks/useElapsedTime";
import { useRelationshipAITask, startGraphAITask, finishGraphAITask } from "../hooks/useRelationshipAITask";
import { sendTaskNotification } from "../utils/notifications";
import { AutoResizeTextarea } from "./AutoResizeTextarea";
import { logger, clipForLog } from "../utils/logger";

interface RelationshipGraphProps {
	novelId: string;
	characters: CharacterInfo[];
	// 外部聚焦状态（由父组件控制）
	externalFocusedId: string | null;
	// 回调：聚焦状态改变时通知父组件
	onFocusedChange: (id: string | null) => void;
	// 外部缩放控制（可选）
	externalScale?: number;
	onScaleChange?: (scale: number) => void;
	// AI 操作状态上报（供外部渲染按钮区域时使用）
	onAIStateChange?: (state: RelationshipGraphAIState) => void;
}

// AI 操作的实时状态（生成关系 / 梳理关系 / 绘制节点位置）
export interface RelationshipGraphAIState {
	isGeneratingRelationships: boolean;
	isMergingRelationships: boolean;
	isDrawingNodePositions: boolean;
	generateElapsed: number;
	mergeElapsed: number;
	drawElapsed: number;
	generateError: string | null;
	mergeError: string | null;
	drawError: string | null;
}

// 外部可调用的 AI 操作句柄（按钮渲染在父组件时通过 ref 调用）
export interface RelationshipGraphHandle {
	generateRelationships: () => void;
	mergeRelationships: () => void;
	aiDrawNodePositions: () => void;
}

// AI 返回的字段可能是字符串、数组、null 或缺失，统一归一为字符串数组
function toStringArray(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value
			.filter((v): v is string => typeof v === "string")
			.map((v) => v.trim())
			.filter(Boolean);
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed ? [trimmed] : [];
	}
	return [];
}

const RELATION_TYPE_VALUE_SET = new Set<string>(RELATION_TYPE_OPTIONS.map((o) => o.value));
const RELATION_TYPE_LABEL_MAP = new Map<string, RelationType>(RELATION_TYPE_OPTIONS.map((o) => [o.label, o.value]));

// 将 AI 返回的关系类型归一为合法的 RelationType；无法识别的类型保留为自定义关系描述
function normalizeRelationTypes(value: unknown): { types: RelationType[]; customTypes: string[] } {
	const types: RelationType[] = [];
	const customTypes: string[] = [];
	for (const raw of toStringArray(value)) {
		const mapped = RELATION_TYPE_VALUE_SET.has(raw) ? (raw as RelationType) : RELATION_TYPE_LABEL_MAP.get(raw);
		if (mapped) {
			if (!types.includes(mapped)) types.push(mapped);
		} else if (!customTypes.includes(raw)) {
			customTypes.push(raw);
		}
	}
	if (customTypes.length > 0 && types.length === 0) {
		types.push("other");
	}
	return { types, customTypes };
}

interface GraphNode {
	character: CharacterInfo;
	x: number;
	y: number;
	connectionCount: number;
	radius: number;
}

interface GraphEdge {
	relationship: CharacterRelationship;
	sourceNode: GraphNode;
	targetNode: GraphNode;
}

export const RelationshipGraph = forwardRef<RelationshipGraphHandle, RelationshipGraphProps>(function RelationshipGraph(
	{
		novelId,
		characters,
		externalFocusedId,
		onFocusedChange,
		externalScale,
		onScaleChange,
		onAIStateChange,
	}: RelationshipGraphProps,
	ref
) {
	const allRelationships = useCharacterStore((s) => s.characterRelationships);
	const relationships = useMemo(() => allRelationships[novelId] ?? [], [allRelationships, novelId]);
	const addRelationship = useCharacterStore((s) => s.addRelationship);
	const updateRelationship = useCharacterStore((s) => s.updateRelationship);
	const removeRelationship = useCharacterStore((s) => s.removeRelationship);
	const setRelationshipsForNovel = useCharacterStore((s) => s.setRelationshipsForNovel);
	const storeNodePositions = useCharacterStore((s) => s.nodePositions);
	const nodePositions = useMemo(() => storeNodePositions[novelId] ?? {}, [storeNodePositions, novelId]);

	const [showAddModal, setShowAddModal] = useState(false);
	const [editingRelation, setEditingRelation] = useState<CharacterRelationship | null>(null);
	const [showCharacterModal, setShowCharacterModal] = useState(false);
	const [selectedCharacterId, setSelectedCharacterId] = useState<string | null>(null);

	const [confirmModal, setConfirmModal] = useState<{
		show: boolean;
		message: string;
		onConfirm: () => void;
	}>({ show: false, message: "", onConfirm: () => {} });

	const aiConfig = useAIConfigStore((s) => s.aiConfig);
	// 关系图谱 AI 任务状态由模块级追踪器提供，组件卸载重挂后仍可恢复
	const graphAITask = useRelationshipAITask();
	const isGeneratingRelationships = graphAITask?.kind === "generate" && graphAITask.endedAt === null;
	const isMergingRelationships = graphAITask?.kind === "merge" && graphAITask.endedAt === null;
	const isDrawingNodePositions = graphAITask?.kind === "layout" && graphAITask.endedAt === null;
	const generateError = graphAITask?.kind === "generate" ? graphAITask.error : null;
	const mergeError = graphAITask?.kind === "merge" ? graphAITask.error : null;
	const drawError = graphAITask?.kind === "layout" ? graphAITask.error : null;
	// 关系生成/梳理/绘制已耗时（进行中动态更新，结束后保留最终值）
	const generateElapsed = useElapsedBetween(
		graphAITask?.kind === "generate" ? graphAITask.startedAt : null,
		graphAITask?.kind === "generate" ? graphAITask.endedAt : null,
	);
	const mergeElapsed = useElapsedBetween(
		graphAITask?.kind === "merge" ? graphAITask.startedAt : null,
		graphAITask?.kind === "merge" ? graphAITask.endedAt : null,
	);
	const drawElapsed = useElapsedBetween(
		graphAITask?.kind === "layout" ? graphAITask.startedAt : null,
		graphAITask?.kind === "layout" ? graphAITask.endedAt : null,
	);

	const [relationForm, setRelationForm] = useState<{
		sourceId: string;
		targetId: string;
		relationType: RelationType[];
		customRelationType: string;
		sourceNickname: string[];
		targetNickname: string[];
		newSourceNickname: string;
		newTargetNickname: string;
	}>({
		sourceId: "",
		targetId: "",
		relationType: [],
		customRelationType: "",
		sourceNickname: [],
		targetNickname: [],
		newSourceNickname: "",
		newTargetNickname: "",
	});

	const [internalScale, setInternalScale] = useState(1);
	const scale = externalScale ?? internalScale;
	// 基准比例 1 即自适应铺满视口的最大比例
	const MIN_GRAPH_SCALE = 0.3;
	const MAX_GRAPH_SCALE = 5;

	// 缩放处理函数
	const setScaleWithCallback = useCallback((newScale: number) => {
		const clampedScale = Math.min(Math.max(newScale, MIN_GRAPH_SCALE), MAX_GRAPH_SCALE);
		setInternalScale(clampedScale);
		onScaleChange?.(clampedScale);
	}, [onScaleChange]);

	const [viewportOffset, setViewportOffset] = useState({ x: 0, y: 0 });
	const [isDragging, setIsDragging] = useState(false);
	const [isNodeDragging, setIsNodeDragging] = useState(false);
	const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
	const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
	const dragOffsetRef = useRef({ x: 0, y: 0 });
	// 画布平移起点（用 ref 避免状态异步更新导致位移抖动）
	const dragStartRef = useRef({ x: 0, y: 0 });
	const nodeDragOriginRef = useRef<{ mouseX: number; mouseY: number; nodeX: number; nodeY: number; nodeId: string } | null>(null);
	// 双指缩放状态
	const pinchStateRef = useRef<{
		initialDistance: number;
		initialScale: number;
		initialCenter: { x: number; y: number };
		initialOffset: { x: number; y: number };
	} | null>(null);
	// 当前按下的指针（统一处理鼠标/触摸/触控笔，支持多指）
	const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
	useEffect(() => {
		dragOffsetRef.current = dragOffset;
	}, [dragOffset]);
	const nodeDraggedRef = useRef(false);
	const graphRef = useRef<HTMLDivElement>(null);

	const graphNodes = useMemo<GraphNode[]>(() => {
		if (characters.length === 0) return [];

		const connectionCount: Record<string, number> = {};
		characters.forEach((c) => (connectionCount[c.id] = 0));
		relationships.forEach((r) => {
			connectionCount[r.sourceId] = (connectionCount[r.sourceId] || 0) + 1;
			connectionCount[r.targetId] = (connectionCount[r.targetId] || 0) + 1;
		});

		const rolePriority: Record<string, number> = {
			protagonist: 1,
			heroine: 2,
			antagonist: 3,
			mentor: 4,
			rival: 5,
			loveInterest: 6,
			family: 7,
			friend: 8,
			supportingMale: 9,
			supportingFemale: 10,
			npc: 11,
		};

		const sortedChars = [...characters].sort((a, b) => {
			const priorityA = rolePriority[a.role || "npc"] || 11;
			const priorityB = rolePriority[b.role || "npc"] || 11;
			if (priorityA !== priorityB) return priorityA - priorityB;
			return (connectionCount[b.id] || 0) - (connectionCount[a.id] || 0);
		});

		const centerX = 0;
		const centerY = 0;
		
		const roleDistances: Record<string, number> = {
			protagonist: 0,
			heroine: 0,
			antagonist: 220,
			mentor: 180,
			rival: 220,
			loveInterest: 150,
			family: 170,
			friend: 190,
			supportingMale: 240,
			supportingFemale: 240,
			npc: 300,
		};

		const gridLayout: Record<string, { x: number; y: number }> = {};

		const placedNodes: Array<{ x: number; y: number; radius: number }> = [];

		const checkDistance = (x: number, y: number, radius: number): boolean => {
			for (const node of placedNodes) {
				const dist = Math.sqrt((x - node.x) ** 2 + (y - node.y) ** 2);
				const minDist = radius + node.radius + 8;
				if (dist < minDist) return false;
			}
			return true;
		};

		const getRadius = (char: CharacterInfo) => {
			const charConnCount = connectionCount[char.id] || 0;
			return Math.min(Math.max(28 + charConnCount * 2, 28), 50);
		};

		const placeWithCollisionCheck = (char: CharacterInfo, x: number, y: number): void => {
			const radius = getRadius(char);
			let finalX = x;
			let finalY = y;
			let attempts = 0;
			const maxAttempts = 30;

			while (!checkDistance(finalX, finalY, radius) && attempts < maxAttempts) {
				const angle = (attempts * 20) * (Math.PI / 180);
				const offset = (attempts + 1) * 20;
				finalX = x + Math.cos(angle) * offset;
				finalY = y + Math.sin(angle) * offset;
				attempts++;
			}

			gridLayout[char.id] = { x: finalX, y: finalY };
			placedNodes.push({ x: finalX, y: finalY, radius });
		};

		const protagonistChars = sortedChars.filter(c => c.role === "protagonist");
		const heroineChars = sortedChars.filter(c => c.role === "heroine");
		const antagonistChars = sortedChars.filter(c => c.role === "antagonist");
		const rivalChars = sortedChars.filter(c => c.role === "rival");
		const mentorChars = sortedChars.filter(c => c.role === "mentor");
		const loveInterestChars = sortedChars.filter(c => c.role === "loveInterest");
		const familyChars = sortedChars.filter(c => c.role === "family");
		const friendChars = sortedChars.filter(c => c.role === "friend");
		const supportingMaleChars = sortedChars.filter(c => c.role === "supportingMale");
		const supportingFemaleChars = sortedChars.filter(c => c.role === "supportingFemale");
		const npcChars = sortedChars.filter(c => !c.role || c.role === "npc");

		if (protagonistChars.length > 0) {
			placeWithCollisionCheck(protagonistChars[0], centerX, centerY);
		}

		if (heroineChars.length > 0) {
			const heroine = heroineChars[0];
			if (protagonistChars.length > 0) {
				placeWithCollisionCheck(heroine, centerX + 120, centerY);
			} else {
				placeWithCollisionCheck(heroine, centerX, centerY);
			}
		}

		const placeCharacters = (chars: CharacterInfo[], baseAngle: number, distance: number) => {
			if (chars.length === 0) return;
			if (chars.length === 1) {
				const angleRad = (baseAngle * Math.PI) / 180;
				const x = centerX + Math.cos(angleRad) * distance;
				const y = centerY + Math.sin(angleRad) * distance;
				placeWithCollisionCheck(chars[0], x, y);
			} else {
				const angleSpan = Math.min(140, chars.length * 35);
				const startAngle = baseAngle - angleSpan / 2;
				chars.forEach((char, i) => {
					const angle = startAngle + (i / (chars.length - 1)) * angleSpan;
					const angleRad = (angle * Math.PI) / 180;
					const x = centerX + Math.cos(angleRad) * distance;
					const y = centerY + Math.sin(angleRad) * distance;
					placeWithCollisionCheck(char, x, y);
				});
			}
		};

		placeCharacters(antagonistChars, 0, roleDistances.antagonist);
		placeCharacters(rivalChars, 30, roleDistances.rival);
		placeCharacters(mentorChars, 180, roleDistances.mentor);
		placeCharacters(loveInterestChars, -60, roleDistances.loveInterest);
		placeCharacters(familyChars, -120, roleDistances.family);
		placeCharacters(friendChars, 120, roleDistances.friend);
		placeCharacters(supportingMaleChars, 60, roleDistances.supportingMale);
		placeCharacters(supportingFemaleChars, -30, roleDistances.supportingFemale);

		if (npcChars.length > 0) {
			const totalNpcs = npcChars.length;
			npcChars.forEach((char, i) => {
				const angle = (i / totalNpcs) * 360 - 90;
				const angleRad = (angle * Math.PI) / 180;
				const x = centerX + Math.cos(angleRad) * roleDistances.npc;
				const y = centerY + Math.sin(angleRad) * roleDistances.npc * 0.7;
				placeWithCollisionCheck(char, x, y);
			});
		}

		return sortedChars.map((char) => {
			const customPos = nodePositions[char.id];
			const autoPos = gridLayout[char.id] || { x: centerX, y: centerY };
			const pos = customPos || autoPos;
			const radius = getRadius(char);
			return {
				character: char,
				x: pos.x,
				y: pos.y,
				connectionCount: connectionCount[char.id] || 0,
				radius,
			};
		});
	}, [characters, relationships, nodePositions]);

	const graphEdges = useMemo<GraphEdge[]>(() => {
		return relationships
			.map((rel) => {
				const sourceNode = graphNodes.find((n) => n.character.id === rel.sourceId);
				const targetNode = graphNodes.find((n) => n.character.id === rel.targetId);
				if (!sourceNode || !targetNode) return null;
				return { relationship: rel, sourceNode, targetNode };
			})
			.filter((e): e is GraphEdge => e !== null);
	}, [relationships, graphNodes]);

	const relatedCharacterIds = useMemo(() => {
		if (!externalFocusedId) return null;
		const relatedIds = new Set<string>();
		relatedIds.add(externalFocusedId);
		relationships.forEach((rel) => {
			if (rel.sourceId === externalFocusedId) {
				relatedIds.add(rel.targetId);
			} else if (rel.targetId === externalFocusedId) {
				relatedIds.add(rel.sourceId);
			}
		});
		return relatedIds;
	}, [externalFocusedId, relationships]);

	const filteredGraphNodes = useMemo(() => {
		if (!relatedCharacterIds) return graphNodes;
		return graphNodes.filter((n) => relatedCharacterIds.has(n.character.id));
	}, [graphNodes, relatedCharacterIds]);

	const filteredGraphEdges = useMemo(() => {
		if (!relatedCharacterIds) return graphEdges;
		return graphEdges.filter(
			(e) => e.relationship.sourceId === externalFocusedId || e.relationship.targetId === externalFocusedId
		);
	}, [graphEdges, externalFocusedId, relatedCharacterIds]);

	const getCharacterById = useCallback(
		(id: string) => characters.find((c) => c.id === id),
		[characters]
	);

	const getRelationBetween = useCallback(
		(sourceId: string, targetId: string) => {
			return relationships.find(
				(r) =>
					(r.sourceId === sourceId && r.targetId === targetId) ||
					(r.sourceId === targetId && r.targetId === sourceId)
			);
		},
		[relationships]
	);

	const getCharacterRelations = useCallback(
		(characterId: string) => {
			return relationships.filter(
				(r) => r.sourceId === characterId || r.targetId === characterId
			);
		},
		[relationships]
	);

	const handleNodeClick = useCallback(
		(character: CharacterInfo) => {
			setSelectedCharacterId(character.id);
			onFocusedChange(character.id);
			setShowCharacterModal(true);
		},
		[onFocusedChange]
	);

	const handleOpenAddModal = useCallback(
		(sourceId?: string, targetId?: string) => {
			setRelationForm({
				sourceId: sourceId || (characters.length > 0 ? characters[0].id : ""),
				targetId: targetId || (characters.length > 1 ? characters[1].id : ""),
				relationType: [],
				customRelationType: "",
				sourceNickname: [],
				targetNickname: [],
				newSourceNickname: "",
				newTargetNickname: "",
			});
			setEditingRelation(null);
			setShowAddModal(true);
		},
		[characters]
	);

	const handleOpenEditModal = useCallback(
		(relation: CharacterRelationship) => {
			setRelationForm({
				sourceId: relation.sourceId,
				targetId: relation.targetId,
				relationType: Array.isArray(relation.relationType) ? relation.relationType : (relation.relationType ? [relation.relationType] : []),
				customRelationType: relation.customRelationType || "",
				sourceNickname: [...relation.sourceNickname],
				targetNickname: [...relation.targetNickname],
				newSourceNickname: "",
				newTargetNickname: "",
			});
			setEditingRelation(relation);
			setShowAddModal(true);
		},
		[]
	);

	const handleAddSourceNickname = useCallback(() => {
		if (!relationForm.newSourceNickname.trim()) return;
		setRelationForm((prev) => ({
			...prev,
			sourceNickname: [...prev.sourceNickname, prev.newSourceNickname.trim()],
			newSourceNickname: "",
		}));
	}, [relationForm.newSourceNickname]);

	const handleAddTargetNickname = useCallback(() => {
		if (!relationForm.newTargetNickname.trim()) return;
		setRelationForm((prev) => ({
			...prev,
			targetNickname: [...prev.targetNickname, prev.newTargetNickname.trim()],
			newTargetNickname: "",
		}));
	}, [relationForm.newTargetNickname]);

	const handleRemoveSourceNickname = useCallback((index: number) => {
		setRelationForm((prev) => ({
			...prev,
			sourceNickname: prev.sourceNickname.filter((_, i) => i !== index),
		}));
	}, []);

	const handleRemoveTargetNickname = useCallback((index: number) => {
		setRelationForm((prev) => ({
			...prev,
			targetNickname: prev.targetNickname.filter((_, i) => i !== index),
		}));
	}, []);

	const handleSaveRelation = useCallback(() => {
		if (!relationForm.sourceId || !relationForm.targetId) return;
		if (relationForm.sourceId === relationForm.targetId) return;
		if (relationForm.sourceNickname.length === 0 || relationForm.targetNickname.length === 0) return;

		const existingRelation = getRelationBetween(relationForm.sourceId, relationForm.targetId);

		if (editingRelation) {
			updateRelationship(novelId, editingRelation.id, {
				relationType: relationForm.relationType.length > 0 ? (relationForm.relationType as RelationType[]) : undefined,
				customRelationType: relationForm.relationType.includes("other") ? relationForm.customRelationType : undefined,
				sourceNickname: relationForm.sourceNickname,
				targetNickname: relationForm.targetNickname,
			});
		} else if (existingRelation) {
			updateRelationship(novelId, existingRelation.id, {
				relationType: relationForm.relationType.length > 0 ? (relationForm.relationType as RelationType[]) : undefined,
				customRelationType: relationForm.relationType.includes("other") ? relationForm.customRelationType : undefined,
				sourceNickname: [...new Set([...existingRelation.sourceNickname, ...relationForm.sourceNickname])],
				targetNickname: [...new Set([...existingRelation.targetNickname, ...relationForm.targetNickname])],
			});
		} else {
			addRelationship(novelId, {
				sourceId: relationForm.sourceId,
				targetId: relationForm.targetId,
				relationType: relationForm.relationType.length > 0 ? (relationForm.relationType as RelationType[]) : undefined,
				customRelationType: relationForm.relationType.includes("other") ? relationForm.customRelationType : undefined,
				sourceNickname: relationForm.sourceNickname,
				targetNickname: relationForm.targetNickname,
			});
		}

		setShowAddModal(false);
	}, [
		novelId,
		relationForm,
		editingRelation,
		addRelationship,
		updateRelationship,
		getRelationBetween,
	]);

	const handleDeleteRelation = useCallback(
		(relationId: string) => {
			setConfirmModal({
				show: true,
				message: "确定要删除这个关系吗？",
				onConfirm: () => {
					removeRelationship(novelId, relationId);
					setConfirmModal(prev => ({ ...prev, show: false }));
				},
			});
		},
		[novelId, removeRelationship]
	);

	// 指针捕获：拖拽期间即使移出视口也能持续收到 pointermove（Chromium / WebKit 均稳定）
	const capturePointer = useCallback((pointerId: number) => {
		try {
			graphRef.current?.setPointerCapture(pointerId);
		} catch {
			// 指针已释放时忽略
		}
	}, []);

	// 双指缩放开始（同时取消单指拖拽）
	const beginPinch = useCallback(() => {
		const points = [...activePointersRef.current.values()];
		if (points.length < 2) return;
		const [p1, p2] = points;
		const dx = p1.x - p2.x;
		const dy = p1.y - p2.y;
		pinchStateRef.current = {
			initialDistance: Math.sqrt(dx * dx + dy * dy) || 1,
			initialScale: scale,
			initialCenter: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
			initialOffset: viewportOffset,
		};
		nodeDragOriginRef.current = null;
		setIsDragging(false);
		setIsNodeDragging(false);
		setDraggingNodeId(null);
	}, [scale, viewportOffset]);

	const handlePointerDown = useCallback(
		(e: React.PointerEvent) => {
			// 仅响应主键（鼠标左键 / 触摸 / 触控笔）
			if (e.pointerType === "mouse" && e.button !== 0) return;
			e.preventDefault();
			capturePointer(e.pointerId);
			activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

			if (activePointersRef.current.size >= 2) {
				beginPinch();
				return;
			}
			// 单指/单键拖拽背景：平移视图
			pinchStateRef.current = null;
			dragStartRef.current = { x: e.clientX, y: e.clientY };
			setIsDragging(true);
		},
		[beginPinch, capturePointer]
	);

	const handleNodePointerDown = useCallback(
		(e: React.PointerEvent, nodeId: string, nodeX: number, nodeY: number) => {
			e.stopPropagation();
			if (e.pointerType === "mouse" && e.button !== 0) return;
			capturePointer(e.pointerId);
			activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

			if (activePointersRef.current.size >= 2) {
				beginPinch();
				return;
			}
			setIsNodeDragging(true);
			setDraggingNodeId(nodeId);
			nodeDragOriginRef.current = { mouseX: e.clientX, mouseY: e.clientY, nodeX, nodeY, nodeId };
			setDragOffset({ x: 0, y: 0 });
			dragOffsetRef.current = { x: 0, y: 0 };
			nodeDraggedRef.current = false;
		},
		[beginPinch, capturePointer]
	);

	const handlePointerMove = useCallback(
		(e: React.PointerEvent) => {
			const pointers = activePointersRef.current;
			if (!pointers.has(e.pointerId)) return;
			pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

			// 双指缩放并平移视图
			if (pointers.size >= 2 && pinchStateRef.current) {
				const [p1, p2] = [...pointers.values()];
				const dx = p1.x - p2.x;
				const dy = p1.y - p2.y;
				const currentDistance = Math.sqrt(dx * dx + dy * dy);
				const currentCenter = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
				const scaleFactor = currentDistance / pinchStateRef.current.initialDistance;
				setScaleWithCallback(pinchStateRef.current.initialScale * scaleFactor);
				setViewportOffset({
					x: pinchStateRef.current.initialOffset.x + (currentCenter.x - pinchStateRef.current.initialCenter.x),
					y: pinchStateRef.current.initialOffset.y + (currentCenter.y - pinchStateRef.current.initialCenter.y),
				});
				return;
			}

			if (nodeDragOriginRef.current) {
				// 拖拽节点：换算到 SVG 坐标系（用 ref 判断，避免状态闭包滞后）
				const dx = e.clientX - nodeDragOriginRef.current.mouseX;
				const dy = e.clientY - nodeDragOriginRef.current.mouseY;
				if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
					nodeDraggedRef.current = true;
				}
				const next = { x: dx / scale, y: dy / scale };
				setDragOffset(next);
				dragOffsetRef.current = next;
			} else {
				// 拖拽背景：平移视图，便于查看放大后的图谱
				const dx = e.clientX - dragStartRef.current.x;
				const dy = e.clientY - dragStartRef.current.y;
				dragStartRef.current = { x: e.clientX, y: e.clientY };
				setViewportOffset((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
			}
		},
		[scale, setScaleWithCallback]
	);

	const handlePointerUp = useCallback(
		(e: React.PointerEvent) => {
			const pointers = activePointersRef.current;
			pointers.delete(e.pointerId);
			try {
				graphRef.current?.releasePointerCapture(e.pointerId);
			} catch {
				// 已释放时忽略
			}

			// 双指抬起一指：退出缩放，剩余手指从当前位置继续平移
			if (pointers.size === 1 && pinchStateRef.current) {
				const [remaining] = [...pointers.values()];
				pinchStateRef.current = null;
				dragStartRef.current = { x: remaining.x, y: remaining.y };
				setIsDragging(true);
				return;
			}
			if (pointers.size > 0) return;

			pinchStateRef.current = null;
			const origin = nodeDragOriginRef.current;
			if (origin) {
				const finalX = origin.nodeX + dragOffsetRef.current.x;
				const finalY = origin.nodeY + dragOffsetRef.current.y;
				const currentPositions = useCharacterStore.getState().nodePositions[novelId] ?? {};
				useCharacterStore.getState().setNodePositions(novelId, {
					...currentPositions,
					[origin.nodeId]: { x: finalX, y: finalY },
				});
				// 指针捕获会把 click 重定向到视口，故在此判断是否为“点击”而非拖拽
				if (!nodeDraggedRef.current) {
					const character = characters.find((c) => c.id === origin.nodeId);
					if (character) handleNodeClick(character);
				}
			}
			nodeDragOriginRef.current = null;
			setIsDragging(false);
			setIsNodeDragging(false);
			setDraggingNodeId(null);
		},
		[characters, handleNodeClick, novelId]
	);

	const handleWheel = useCallback((e: React.WheelEvent) => {
		e.stopPropagation();
		const delta = e.deltaY > 0 ? 0.9 : 1.1;
		setScaleWithCallback(scale * delta);
	}, [scale, setScaleWithCallback]);

	const handleResetLayout = useCallback(() => {
		// 重置回自适应边界的 100% 比例并清除平移偏移
		setScaleWithCallback(1);
		setViewportOffset({ x: 0, y: 0 });
	}, [setScaleWithCallback]);

	// 焦点改变时自动适应窗口
	useEffect(() => {
		// 延迟一点执行，确保 DOM 已更新
		const timer = setTimeout(() => {
			handleResetLayout();
		}, 100);
		return () => clearTimeout(timer);
	}, [externalFocusedId, handleResetLayout]);

	// AI生成角色关系
	const handleGenerateRelationships = useCallback(async () => {
		if (characters.length < 2) {
			useUIStore.getState().showToast("至少需要2个角色才能生成关系", "warning");
			return;
		}
		if (!aiConfig.apiKey || !aiConfig.baseURL) {
			useUIStore.getState().showToast("请先在设置中配置AI模型", "warning");
			return;
		}

		const taskStartedAt = startGraphAITask("generate");
		let taskError: string | null = null;
		let aiResponse = "";
		try {
			const charsInfo = characters.map(c => ({
				id: c.id,
				name: c.name,
				gender: c.gender,
				role: c.role || "",
				age: c.age || "",
				identity: c.identity || "",
				personality: c.personality || "",
				notes: c.notes || "",
				aliases: c.aliases || [],
				relationTerms: c.relationTerms || [],
			}));

			const existingRelationships = relationships.map(r => {
				const srcChar = characters.find(c => c.id === r.sourceId);
				const tgtChar = characters.find(c => c.id === r.targetId);
				return {
					sourceName: srcChar?.name || "未知",
					targetName: tgtChar?.name || "未知",
					relationType: r.relationType || [],
					sourceNickname: r.sourceNickname,
					targetNickname: r.targetNickname,
				};
			});

			const userPrompt = `## 角色列表
${JSON.stringify(charsInfo, null, 2)}

## 已有关系
${existingRelationships.length > 0 ? JSON.stringify(existingRelationships, null, 2) : "暂无"}

请根据以上角色信息，分析他们之间应该存在的关系，输出JSON数组。如果角色之间没有明确的关联，不要强行建立关系。`;

			const messages: ChatMessage[] = [
				{ role: "system", content: RELATIONSHIP_GRAPH_RELATION_SYSTEM_PROMPT },
				{ role: "user", content: userPrompt },
			];

			const config = buildRequestConfig(aiConfig);

			aiResponse = await sendChatCompletion(messages, config);

			// 解析JSON
			const parsed = extractJSON(aiResponse) as Array<{
				sourceName: string;
				targetName: string;
				relationType: string[];
				customRelationType?: string;
				sourceNickname: string[];
				targetNickname: string[];
			}>;

			if (!Array.isArray(parsed)) throw new Error("AI返回结果格式错误");

			const nameToId: Record<string, string> = {};
			characters.forEach(c => { nameToId[c.name] = c.id; });

			const mergedRelations: Record<string, {
				sourceName: string;
				targetName: string;
				relationType: string[];
				customRelationType?: string;
				sourceNickname: string[];
				targetNickname: string[];
			}> = {};

			for (const rel of parsed) {
				if (typeof rel?.sourceName !== "string" || typeof rel?.targetName !== "string") continue;
				const sourceName = rel.sourceName.trim();
				const targetName = rel.targetName.trim();
				if (!sourceName || !targetName) continue;
				const normalized = normalizeRelationTypes(rel.relationType);
				const relationTypes = normalized.types;
				const normalizedCustomType = rel.customRelationType || normalized.customTypes.join("、");
				const sourceNicks = toStringArray(rel.sourceNickname);
				const targetNicks = toStringArray(rel.targetNickname);
				const key = makeRelationPairKey(sourceName, targetName);
				if (!mergedRelations[key]) {
					mergedRelations[key] = {
						sourceName,
						targetName,
						relationType: relationTypes,
						customRelationType: normalizedCustomType,
						sourceNickname: sourceNicks,
						targetNickname: targetNicks,
					};
				} else {
					const existing = mergedRelations[key];
					const existingRelationTypes = new Set(existing.relationType);
					const newTypes = relationTypes.filter(t => !existingRelationTypes.has(t));
					existing.relationType = [...existing.relationType, ...newTypes];

					const existingSourceNicknames = new Set(existing.sourceNickname);
					const newSourceNicks = sourceNicks.filter(n => !existingSourceNicknames.has(n));
					existing.sourceNickname = [...existing.sourceNickname, ...newSourceNicks];

					const existingTargetNicknames = new Set(existing.targetNickname);
					const newTargetNicks = targetNicks.filter(n => !existingTargetNicknames.has(n));
					existing.targetNickname = [...existing.targetNickname, ...newTargetNicks];

					if (rel.customRelationType && !existing.customRelationType) {
						existing.customRelationType = rel.customRelationType;
					}
				}
			}

			let addedCount = 0;
			for (const rel of Object.values(mergedRelations)) {
				const sourceId = nameToId[rel.sourceName];
				const targetId = nameToId[rel.targetName];
				if (!sourceId || !targetId || sourceId === targetId) continue;

				const existing = getRelationBetween(sourceId, targetId);
				if (existing) {
					const existingRelationTypes = new Set<string>(existing.relationType || []);
					const newTypes = rel.relationType.filter(t => !existingRelationTypes.has(t)) as RelationType[];
					const existingSourceNicknames = existing.sourceNickname ?? [];
					const existingTargetNicknames = existing.targetNickname ?? [];
					const newSourceNicknames = rel.sourceNickname.filter(n => !existingSourceNicknames.includes(n));
					const newTargetNicknames = rel.targetNickname.filter(n => !existingTargetNicknames.includes(n));
					const hasNewCustomType = rel.customRelationType && (!existing.customRelationType || existing.customRelationType !== rel.customRelationType);
					if (newTypes.length > 0 || newSourceNicknames.length > 0 || newTargetNicknames.length > 0 || hasNewCustomType) {
						updateRelationship(novelId, existing.id, {
							relationType: [...existing.relationType || [], ...newTypes] as RelationType[],
							customRelationType: rel.customRelationType || existing.customRelationType,
							sourceNickname: [...existingSourceNicknames, ...newSourceNicknames],
							targetNickname: [...existingTargetNicknames, ...newTargetNicknames],
						});
						addedCount++;
					}
				} else {
					addRelationship(novelId, {
						sourceId,
						targetId,
						relationType: rel.relationType.length > 0 ? rel.relationType as RelationType[] : undefined,
						customRelationType: rel.customRelationType,
						sourceNickname: rel.sourceNickname || [],
						targetNickname: rel.targetNickname || [],
					});
					addedCount++;
				}
			}

			// 新增/更新 0 条视为异常，抛出错误以在日志中带上 AI 原始回复便于定位
			if (addedCount === 0) {
				throw new Error("AI 返回的关系未能匹配到有效角色或未产生任何新增/更新（0 条）");
			}

			useUIStore.getState().showToast(`关系生成完成，新增/更新 ${addedCount} 条关系`, "success");
			sendTaskNotification("关系生成完成", `新增/更新 ${addedCount} 条角色关系`);
		} catch (err) {
			taskError = err instanceof Error ? err.message : String(err);
			logger.errorGeneric("[RelationshipGraph]", "关系生成失败:", err, "AI回复:", clipForLog(aiResponse, 2000));
			useUIStore.getState().showToast("关系生成失败: " + taskError, "error");
		} finally {
			finishGraphAITask("generate", taskStartedAt, taskError);
		}
	}, [characters, relationships, aiConfig, novelId, addRelationship, updateRelationship, getRelationBetween]);

	// AI 梳理合并现有角色关系：将角色+关系数据发给 AI，由 AI 整合后替换现有关系
	const handleMergeRelationships = useCallback(async () => {
		if (relationships.length === 0) {
			useUIStore.getState().showToast("暂无关系可梳理", "warning");
			return;
		}
		if (!aiConfig.apiKey || !aiConfig.baseURL) {
			useUIStore.getState().showToast("请先在设置中配置AI模型", "warning");
			return;
		}

		const taskStartedAt = startGraphAITask("merge");
		let taskError: string | null = null;
		let aiResponse = "";
		try {
			// 构建角色名→ID 映射
			const nameToId: Record<string, string> = {};
			characters.forEach(c => { nameToId[c.name] = c.id; });

			// 构建当前角色关系数据
			const currentRels = relationships.map(r => {
				const srcChar = characters.find(c => c.id === r.sourceId);
				const tgtChar = characters.find(c => c.id === r.targetId);
				return {
					sourceName: srcChar?.name || "未知",
					targetName: tgtChar?.name || "未知",
					relationType: r.relationType || [],
					customRelationType: r.customRelationType || "",
					sourceNickname: r.sourceNickname || [],
					targetNickname: r.targetNickname || [],
				};
			});

			// 角色简要信息
			const charsInfo = characters.map(c => ({
				name: c.name,
				gender: c.gender,
				role: c.role || "",
				identity: c.identity || "",
				aliases: c.aliases || [],
				relationTerms: c.relationTerms || [],
			}));

			const userPrompt = `## 角色列表
${JSON.stringify(charsInfo, null, 2)}

## 现有关系（共 ${currentRels.length} 条）
${JSON.stringify(currentRels, null, 2)}

请梳理以上关系，合并重复项，输出整理后的JSON数组。`;

			const messages: ChatMessage[] = [
				{ role: "system", content: RELATIONSHIP_GRAPH_RELATION_SYSTEM_PROMPT },
				{ role: "user", content: userPrompt },
			];

			const config = buildRequestConfig(aiConfig);

			aiResponse = await sendChatCompletion(messages, config);

			// 解析JSON
			const parsed = extractJSON(aiResponse) as Array<{
				sourceName: string;
				targetName: string;
				relationType: string[];
				customRelationType?: string;
				sourceNickname: string[];
				targetNickname: string[];
			}>;

			if (!Array.isArray(parsed)) throw new Error("AI返回结果格式错误");

			// 合并同一对角色的多条关系
			const mergedMap: Record<string, typeof parsed[0]> = {};
			for (const rel of parsed) {
				if (typeof rel?.sourceName !== "string" || typeof rel?.targetName !== "string") continue;
				const sourceName = rel.sourceName.trim();
				const targetName = rel.targetName.trim();
				if (!sourceName || !targetName) continue;
				const normalized = normalizeRelationTypes(rel.relationType);
				const relationTypes = normalized.types;
				const sourceNicks = toStringArray(rel.sourceNickname);
				const targetNicks = toStringArray(rel.targetNickname);
				const key = makeRelationPairKey(sourceName, targetName);
				if (!mergedMap[key]) {
					mergedMap[key] = {
						sourceName,
						targetName,
						relationType: [...new Set(relationTypes)],
						customRelationType: rel.customRelationType || normalized.customTypes.join("、"),
						sourceNickname: sourceNicks,
						targetNickname: targetNicks,
					};
				} else {
					const existing = mergedMap[key];
					existing.relationType = [...new Set([...existing.relationType, ...relationTypes])];
					existing.sourceNickname = [...new Set([...existing.sourceNickname, ...sourceNicks])];
					existing.targetNickname = [...new Set([...existing.targetNickname, ...targetNicks])];
					if (rel.customRelationType && !existing.customRelationType) {
						existing.customRelationType = rel.customRelationType;
					}
				}
			}

			// 转换为 CharacterRelationship 格式并替换
			const newRelationships: CharacterRelationship[] = [];
			for (const rel of Object.values(mergedMap)) {
				const sourceId = nameToId[rel.sourceName];
				const targetId = nameToId[rel.targetName];
				if (!sourceId || !targetId || sourceId === targetId) continue;

				newRelationships.push({
					id: `${generateId("rel")}-${newRelationships.length}`,
					novelId,
					sourceId,
					targetId,
					relationType: rel.relationType as RelationType[],
					customRelationType: rel.customRelationType || undefined,
					sourceNickname: rel.sourceNickname || [],
					targetNickname: rel.targetNickname || [],
				});
			}

			// 梳理结果 0 条视为异常，避免清空现有关系，并在日志中带上 AI 原始回复便于定位
			if (newRelationships.length === 0) {
				throw new Error("AI 梳理结果未能匹配到有效角色或未返回任何关系（0 条）");
			}

			setRelationshipsForNovel(novelId, newRelationships);
			useUIStore.getState().showToast(`关系梳理完成，共 ${newRelationships.length} 条关系`, "success");
			sendTaskNotification("关系梳理完成", `整合为 ${newRelationships.length} 条角色关系`);
		} catch (err) {
			taskError = err instanceof Error ? err.message : String(err);
			logger.errorGeneric("[RelationshipGraph]", "关系梳理失败:", err, "AI回复:", clipForLog(aiResponse, 2000));
			useUIStore.getState().showToast("关系梳理失败: " + taskError, "error");
		} finally {
			finishGraphAITask("merge", taskStartedAt, taskError);
		}
	}, [characters, relationships, aiConfig, novelId, setRelationshipsForNovel]);

	// AI 绘制节点位置：让 AI 根据角色重要程度与关系亲密度设计最佳观看布局
	const handleAIDrawNodePositions = useCallback(async () => {
		if (characters.length === 0) {
			useUIStore.getState().showToast("暂无可绘制的角色节点", "warning");
			return;
		}
		if (!aiConfig.apiKey || !aiConfig.baseURL) {
			useUIStore.getState().showToast("请先在设置中配置AI模型", "warning");
			return;
		}

		const taskStartedAt = startGraphAITask("layout");
		let taskError: string | null = null;
		let aiResponse = "";
		try {
			const charsInfo = characters.map((c) => ({
				id: c.id,
				name: c.name,
				gender: c.gender,
				role: c.role || "npc",
				age: c.age || "",
				identity: c.identity || "",
				personality: c.personality || "",
				notes: c.notes || "",
				aliases: c.aliases || [],
				relationTerms: c.relationTerms || [],
			}));

			const relInfo = relationships.map((r) => {
				const srcChar = characters.find((c) => c.id === r.sourceId);
				const tgtChar = characters.find((c) => c.id === r.targetId);
				return {
					sourceName: srcChar?.name || "未知",
					targetName: tgtChar?.name || "未知",
					relationType: r.relationType || [],
					customRelationType: r.customRelationType || "",
				};
			});

			const userPrompt = `## 角色列表
${JSON.stringify(charsInfo, null, 2)}

## 角色关系
${relInfo.length > 0 ? JSON.stringify(relInfo, null, 2) : "暂无关系"}

请以主角与反派为两大中心、其余角色向四周散开的方式，为每个角色输出最佳观看效果的节点位置坐标（JSON数组）。`;

			const messages: ChatMessage[] = [
				{ role: "system", content: RELATIONSHIP_GRAPH_LAYOUT_SYSTEM_PROMPT },
				{ role: "user", content: userPrompt },
			];

			const config = buildRequestConfig(aiConfig);

			aiResponse = await sendChatCompletion(messages, config);

			// 解析JSON
			const parsed = extractJSON(aiResponse) as Array<{
				id?: string;
				name?: string;
				x?: unknown;
				y?: unknown;
			}>;

			if (!Array.isArray(parsed)) throw new Error("AI返回结果格式错误");

			// 按 id 或 name 匹配角色并校验坐标
			const rawPositions: Record<string, { x: number; y: number }> = {};
			for (const item of parsed) {
				const char = characters.find((c) => c.id === item.id || c.name === item.name);
				if (!char) continue;
				const x = Number(item.x);
				const y = Number(item.y);
				if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
				rawPositions[char.id] = { x, y };
			}

			if (Object.keys(rawPositions).length === 0) throw new Error("AI返回的位置数据无效");

			// 归一化：平移至中心并缩放到统一跨度，保证最佳观看效果
			const coords = Object.values(rawPositions);
			const xs = coords.map((p) => p.x);
			const ys = coords.map((p) => p.y);
			const minX = Math.min(...xs);
			const maxX = Math.max(...xs);
			const minY = Math.min(...ys);
			const maxY = Math.max(...ys);
			const centerX = (minX + maxX) / 2;
			const centerY = (minY + maxY) / 2;
			const spanX = maxX - minX || 1;
			const spanY = maxY - minY || 1;
			const targetSpan = 900;
			const scaleFactor = Math.min(targetSpan / spanX, targetSpan / spanY);
			const normalizedPositions: Record<string, { x: number; y: number }> = {};
			for (const id of Object.keys(rawPositions)) {
				normalizedPositions[id] = {
					x: Math.round((rawPositions[id].x - centerX) * scaleFactor),
					y: Math.round((rawPositions[id].y - centerY) * scaleFactor),
				};
			}

			// 与已有手动位置合并（AI 未返回的角色保留原位置），并写入 store
			const currentPositions = useCharacterStore.getState().nodePositions[novelId] ?? {};
			useCharacterStore.getState().setNodePositions(novelId, {
				...currentPositions,
				...normalizedPositions,
			});

			useUIStore.getState().showToast(`AI绘制关系布局完成，已更新 ${Object.keys(normalizedPositions).length} 个节点位置`, "success");
			sendTaskNotification("AI绘制关系布局完成", `已以主角、反派为中心绘制 ${Object.keys(normalizedPositions).length} 个角色节点位置`);

			// 延迟后自适应视口，确保布局完整可见
			setTimeout(() => {
				handleResetLayout();
			}, 150);
		} catch (err) {
			taskError = err instanceof Error ? err.message : String(err);
			logger.errorGeneric("[RelationshipGraph]", "AI绘制布局失败:", err, "AI回复:", clipForLog(aiResponse));
			useUIStore.getState().showToast("AI绘制布局失败: " + taskError, "error");
		} finally {
			finishGraphAITask("layout", taskStartedAt, taskError);
		}
	}, [characters, relationships, aiConfig,  novelId, handleResetLayout]);

	// 暴露 AI 操作给父组件（按钮渲染在 character-actions-fab-wrapper 中）
	useImperativeHandle(
		ref,
		() => ({
			generateRelationships: () => {
				handleGenerateRelationships();
			},
			mergeRelationships: () => {
				handleMergeRelationships();
			},
			aiDrawNodePositions: () => {
				handleAIDrawNodePositions();
			},
		}),
		[handleGenerateRelationships, handleMergeRelationships, handleAIDrawNodePositions]
	);

	// 上报 AI 操作状态，供父组件渲染按钮文案/禁用态
	useEffect(() => {
		onAIStateChange?.({
			isGeneratingRelationships,
			isMergingRelationships,
			isDrawingNodePositions,
			generateElapsed,
			mergeElapsed,
			drawElapsed,
			generateError,
			mergeError,
			drawError,
		});
	}, [
		onAIStateChange,
		isGeneratingRelationships,
		isMergingRelationships,
		isDrawingNodePositions,
		generateElapsed,
		mergeElapsed,
		drawElapsed,
		generateError,
		mergeError,
		drawError,
	]);

	const getSourceSuggestions = useCallback(
		(input: string) => {
			if (!input.trim()) return [];
			const targetChar = getCharacterById(relationForm.targetId);
			const suggestions: string[] = [];
			if (targetChar) {
				suggestions.push(targetChar.name, ...(targetChar.relationTerms || []));
			}
			return suggestions.filter((s) => s.toLowerCase().includes(input.toLowerCase()));
		},
		[relationForm.targetId, getCharacterById]
	);

	const getTargetSuggestions = useCallback(
		(input: string) => {
			if (!input.trim()) return [];
			const sourceChar = getCharacterById(relationForm.sourceId);
			const suggestions: string[] = [];
			if (sourceChar) {
				suggestions.push(sourceChar.name, ...(sourceChar.relationTerms || []));
			}
			return suggestions.filter((s) => s.toLowerCase().includes(input.toLowerCase()));
		},
		[relationForm.sourceId, getCharacterById]
	);

	const viewBox = useMemo(() => {
		if (filteredGraphNodes.length === 0) return "-300 -300 600 600";
		
		let minX = Infinity, maxX = -Infinity;
		let minY = Infinity, maxY = -Infinity;
		
		// 主动按节点实际边界（圆心 ± 半径）计算包围盒
		filteredGraphNodes.forEach(node => {
			minX = Math.min(minX, node.x - node.radius);
			maxX = Math.max(maxX, node.x + node.radius);
			minY = Math.min(minY, node.y - node.radius);
			maxY = Math.max(maxY, node.y + node.radius);
		});
		
		// 预留姓名/身份标签的外扩空间，保证边界紧贴内容，尽量以最大比例铺满视口
		const padding = 48;
		const width = Math.max(maxX - minX, 1) + padding * 2;
		const height = Math.max(maxY - minY, 1) + padding * 2;
		const centerX = (minX + maxX) / 2;
		const centerY = (minY + maxY) / 2;
		
		return `${centerX - width / 2} ${centerY - height / 2} ${width} ${height}`;
	}, [filteredGraphNodes]);

	if (characters.length === 0) {
		return (
			<div className="graph-empty">
				<Icons.user size={24} />
				<p className="graph-empty-title">暂无角色</p>
				<p className="graph-empty-desc">请先添加角色，再建立人物关系</p>
			</div>
		);
	}

	return (
		<div className="graph-container">
			<div className="graph-toolbar">
				<div className="graph-toolbar-info">
					<span>{filteredGraphNodes.length} 个角色</span>
					<span>{filteredGraphEdges.length} 条关系</span>
				</div>
				<div className="graph-toolbar-controls">
					<IconButton
						size="sm"
						label="放大"
						onClick={() => setScaleWithCallback(scale + 0.2)}
					>
						<Icons.plus size={16} />
					</IconButton>
					<span className="graph-scale-display">{Math.round(scale * 100)}%</span>
					<IconButton
						size="sm"
						label="缩小"
						onClick={() => setScaleWithCallback(scale - 0.2)}
					>
						<Icons.minus size={16} />
					</IconButton>
					{externalFocusedId ? (
						<Button
							size="sm"
							variant="secondary"
							className="graph-filter-reset"
							onClick={() => onFocusedChange(null)}
							title="取消聚焦"
						>
							<Icons.close size={14} />
							<span>取消聚焦</span>
						</Button>
					) : (
						<Select
							className="graph-filter"
							value={externalFocusedId || ""}
							onChange={(value) => onFocusedChange(value || null)}
							options={[
								{ value: "", label: "全部角色" },
								...characters.map((c) => ({ value: c.id, label: c.name })),
							]}
						/>
					)}
				</div>
			</div>

			<div
				className={`graph-viewport ${isDragging ? "is-dragging" : ""}`}
				ref={graphRef}
				onPointerDown={handlePointerDown}
				onPointerMove={handlePointerMove}
				onPointerUp={handlePointerUp}
				onPointerCancel={handlePointerUp}
				onWheel={handleWheel}
			>
				<div
					className="graph-content"
					style={{ transform: `translate(${viewportOffset.x}px, ${viewportOffset.y}px) scale(${scale})` }}
				>
					<svg className="graph-svg" viewBox={viewBox}>
						<defs>
							<marker
								id="arrowhead-end"
								markerWidth="10"
								markerHeight="7"
								refX="9"
								refY="3.5"
								orient="auto"
							>
								<polygon points="0 0, 10 3.5, 0 7" fill="var(--graph-edge)" />
							</marker>
							<marker
								id="arrowhead-start"
								markerWidth="10"
								markerHeight="7"
								refX="1"
								refY="3.5"
								orient="auto"
							>
								<polygon points="10 0, 0 3.5, 10 7" fill="var(--graph-edge)" />
							</marker>
						</defs>

						{filteredGraphEdges.map((edge) => {
							const isSourceDragged = isNodeDragging && draggingNodeId === edge.sourceNode.character.id;
							const isTargetDragged = isNodeDragging && draggingNodeId === edge.targetNode.character.id;
							const effectiveSourceX = edge.sourceNode.x + (isSourceDragged ? dragOffset.x : 0);
							const effectiveSourceY = edge.sourceNode.y + (isSourceDragged ? dragOffset.y : 0);
							const effectiveTargetX = edge.targetNode.x + (isTargetDragged ? dragOffset.x : 0);
							const effectiveTargetY = edge.targetNode.y + (isTargetDragged ? dragOffset.y : 0);
							const sourceRadius = edge.sourceNode.radius;
							const targetRadius = edge.targetNode.radius;
							const dx = effectiveTargetX - effectiveSourceX;
							const dy = effectiveTargetY - effectiveSourceY;
							const distance = Math.sqrt(dx * dx + dy * dy);
							const nx = dx / distance;
							const ny = dy / distance;
							
							const startX = effectiveSourceX + nx * sourceRadius;
							const startY = effectiveSourceY + ny * sourceRadius;
							const endX = effectiveTargetX - nx * targetRadius;
							const endY = effectiveTargetY - ny * targetRadius;
							
							const midX = (startX + endX) / 2;
							const midY = (startY + endY) / 2;
							
							const angle = Math.atan2(dy, dx) * (180 / Math.PI);
							const adjustedAngle = (angle > 90 || angle < -90) ? angle + 180 : angle;
							const isVerticalEdge = Math.abs(Math.abs(adjustedAngle) - 90) < 20;
							
							const rawRelationType = edge.relationship.relationType;
							const relationTypes = Array.isArray(rawRelationType) ? rawRelationType : (rawRelationType ? [rawRelationType] : []);
							const typeLabels: string[] = [];
							const typeMap: Record<string, string> = {
								couple: "夫妻",
								"father-son": "父子",
								"father-daughter": "父女",
								"mother-son": "母子",
								"mother-daughter": "母女",
								brother: "兄弟",
								sister: "姐妹",
								"brother-sister": "兄妹",
								"sister-brother": "姐弟",
								"mother-daughter-in-law": "婆媳",
								"father-daughter-in-law": "公媳",
								"mother-son-in-law": "岳母女婿",
								"father-son-in-law": "翁婿",
								"co-parents-male": "亲家公",
								"co-parents-female": "亲家母",
								lover: "恋人",
								"ex-lover": "前任",
								classmate: "同学",
								friend: "朋友",
								bestie: "闺蜜",
								rival: "竞争对手",
								"arch-enemy": "宿敌",
								enemy: "仇人",
								"master-disciple": "师徒",
								"teacher-student": "师生",
								"employer-employee": "上下级",
								colleague: "同事",
								neighbor: "邻居",
								relative: "亲戚",
								stranger: "陌生人",
							};
							relationTypes.forEach((t) => {
								if (t === "other") {
									typeLabels.push(edge.relationship.customRelationType || "其他");
								} else {
									typeLabels.push(typeMap[t as string] || t);
								}
							});
							const label = typeLabels.join("、");
							const labelWidth = Math.max(label.length * 11 + 16, 50);
							// 垂直边的标签纵向逐字排列：
							// 矩形宽度按单字宽度计算（字号 10px，中文字符宽约 10px，留内边距），
							// 高度按字符数 × 行高（行高与 tspan 的 1.2em 行距保持一致，避免文字在矩形内缩紧/溢出）
							const charWidth = 11; // 与水平 labelWidth 的单字估算一致
							const verticalRectWidth = Math.max(charWidth + 12, 22);
							const lineHeight = 14; // 与 tspan dy="1.2em"(≈12px) 匹配，留呼吸
							const verticalRectHeight = Math.max(label.split("").length * lineHeight + 12, 24);
							
							return (
								<g key={edge.relationship.id} className="graph-edge">
									<line
										x1={startX}
										y1={startY}
										x2={endX}
										y2={endY}
										className="graph-edge-line"
										markerStart="url(#arrowhead-start)"
										markerEnd="url(#arrowhead-end)"
									/>
									{label && (
										<g
											transform={`translate(${midX}, ${midY})${isVerticalEdge ? "" : ` rotate(${adjustedAngle})`}`}
											className="graph-edge-label-group"
											onClick={() => handleOpenEditModal(edge.relationship)}
										>
											<rect
												x={isVerticalEdge ? -verticalRectWidth / 2 : -labelWidth / 2}
												y={isVerticalEdge ? -verticalRectHeight / 2 : -10}
												width={isVerticalEdge ? verticalRectWidth : labelWidth}
												height={isVerticalEdge ? verticalRectHeight : 20}
												rx="3"
												className="graph-edge-label-bg"
											/>
											{isVerticalEdge ? (
												<text className="graph-edge-label-text" textAnchor="middle" dominantBaseline="central">
													{label.split('').map((char, i) => {
														// 以矩形中心为原点，按行高均匀上下排布，避免链式 dy 与 dominantBaseline 冲突导致字符重叠/缩紧
														const offset = (i - (label.length - 1) / 2) * lineHeight;
														return <tspan key={i} x="0" y={offset}>{char}</tspan>;
													})}
												</text>
											) : (
												<text className="graph-edge-label-text" textAnchor="middle" dominantBaseline="middle">
													{label}
												</text>
											)}
										</g>
									)}
								</g>
							);
						})}

						{filteredGraphNodes.map((node) => {
							const isDraggingThis = isNodeDragging && draggingNodeId === node.character.id;
							const displayX = node.x + (isDraggingThis ? dragOffset.x : 0);
							const displayY = node.y + (isDraggingThis ? dragOffset.y : 0);
							return (
							<g
								key={node.character.id}
								className={`graph-node ${isNodeDragging && draggingNodeId === node.character.id ? 'is-dragging' : ''} ${node.character.id === externalFocusedId ? 'is-focused' : ''}`}
								transform={`translate(${displayX}, ${displayY})`}
								onPointerDown={(e) => handleNodePointerDown(e, node.character.id, node.x, node.y)}
							>
								<circle r={`${node.radius}`} className={`graph-node-circle ${node.character.gender} ${node.character.role || ''} ${node.character.id === externalFocusedId ? 'is-focused' : ''}`} />
								<text className="graph-node-name" textAnchor="middle" dominantBaseline="middle">
									{node.character.name.length > Math.floor(node.radius / 7)
										? node.character.name.slice(0, Math.floor(node.radius / 7)) + "..."
										: node.character.name}
								</text>
								{node.character.role && (
									<g className="graph-role-indicator" transform={`translate(0, ${node.radius * 0.63})`}>
										<rect x="-18" y="-8" width="36" height="16" rx="4" className="graph-role-badge" />
										<text className="graph-role-label" textAnchor="middle" dominantBaseline="middle">
											{node.character.role === "protagonist" ? "男主" :
											 node.character.role === "heroine" ? "女主" :
											 node.character.role === "antagonist" ? "反派" :
											 node.character.role === "supportingMale" ? "男配" :
											 node.character.role === "supportingFemale" ? "女配" :
											 node.character.role === "mentor" ? "导师" :
											 node.character.role === "rival" ? "对手" :
											 node.character.role === "loveInterest" ? "爱慕对象" :
											 node.character.role === "family" ? "家人" :
											 node.character.role === "friend" ? "朋友" : "NPC"}
										</text>
									</g>
								)}
								{node.connectionCount > 0 && (
									<g className="graph-connection-indicator" transform={`translate(${node.radius * 0.7}, ${-node.radius * 0.7})`}>
										<circle r="10" className="graph-connection-badge" />
										<text className="graph-connection-count" textAnchor="middle" dominantBaseline="middle">
											{node.connectionCount}
										</text>
									</g>
								)}
							</g>
							);
						})}
					</svg>
				</div>
			</div>

			<Dialog
				open={showAddModal}
				onClose={() => setShowAddModal(false)}
				title={editingRelation ? "编辑关系" : "添加关系"}
				icon={<Icons.network size={16} />}
				size="md"
				className="graph-relation-dialog"
				bodyClassName="graph-relation-body"
				footer={
					<>
						{editingRelation && (
							<Button
								variant="danger"
								className="graph-relation-delete"
								onClick={() => {
									handleDeleteRelation(editingRelation.id);
									setShowAddModal(false);
								}}
							>
								<Icons.trash2 size={14} />
								删除
							</Button>
						)}
						<Button variant="secondary" onClick={() => setShowAddModal(false)}>
							取消
						</Button>
						<Button
							variant="primary"
							onClick={handleSaveRelation}
							disabled={
								!relationForm.sourceId ||
								!relationForm.targetId ||
								relationForm.sourceId === relationForm.targetId ||
								relationForm.sourceNickname.length === 0 ||
								relationForm.targetNickname.length === 0
							}
						>
							{editingRelation ? "保存" : "添加"}
						</Button>
					</>
				}
			>
				<div className="graph-relation-section">
					<Field label="源角色">
						<Select
							value={relationForm.sourceId}
							onChange={(value) =>
								setRelationForm((prev) => ({ ...prev, sourceId: value }))
							}
							options={characters.map((c) => ({ value: c.id, label: c.name }))}
							disabled={!!editingRelation}
						/>
					</Field>

					<Field
						label={
							<>
								{getCharacterById(relationForm.sourceId)?.name || "源角色"} 对{" "}
								{getCharacterById(relationForm.targetId)?.name || "目标角色"} 的称呼
							</>
						}
					>
						<div className="graph-nickname-row">
							<Input
								type="text"
								className="graph-nickname-input"
								value={relationForm.newSourceNickname}
								onChange={(e) =>
									setRelationForm((prev) => ({
										...prev,
										newSourceNickname: e.target.value,
									}))
								}
								onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddSourceNickname())}
								placeholder="输入称呼后按回车"
							/>
							<Button
								variant="primary"
								className="graph-nickname-add"
								onClick={handleAddSourceNickname}
								aria-label="添加源角色称呼"
							>
								<Icons.plus size={14} />
							</Button>
						</div>
						<div className="graph-nickname-suggestions">
							{getSourceSuggestions(relationForm.newSourceNickname).map((s, i) => (
								<Button
									key={i}
									size="sm"
									variant="secondary"
									className="graph-nickname-suggestion"
									onClick={() => {
										setRelationForm((prev) => ({
											...prev,
											sourceNickname: [...prev.sourceNickname, s],
											newSourceNickname: "",
										}));
									}}
								>
									{s}
								</Button>
							))}
						</div>
						{relationForm.sourceNickname.length > 0 && (
							<div className="graph-nickname-tags">
								{relationForm.sourceNickname.map((nick, i) => (
									<span key={i} className="graph-nickname-tag">
										{nick}
										<IconButton
											size="sm"
											label={`移除称呼 ${nick}`}
											className="graph-nickname-remove"
											onClick={() => handleRemoveSourceNickname(i)}
										>
											<Icons.x size={12} />
										</IconButton>
									</span>
								))}
							</div>
						)}
					</Field>
				</div>

				<div className="graph-relation-section">
					<Field label="目标角色">
						<Select
							value={relationForm.targetId}
							onChange={(value) =>
								setRelationForm((prev) => ({ ...prev, targetId: value }))
							}
							options={characters.map((c) => ({ value: c.id, label: c.name }))}
							disabled={!!editingRelation}
						/>
					</Field>

					<Field label="双人关系类型（可多选）">
						<div className="graph-relation-types">
							{RELATION_TYPE_OPTIONS.map((opt) => {
								const checked = relationForm.relationType.includes(opt.value);
								return (
									<label
										key={opt.value}
										className={`graph-relation-type${checked ? " is-checked" : ""}`}
									>
										<Checkbox
											checked={checked}
											onCheckedChange={() => {
												setRelationForm((prev) => {
													const current = prev.relationType;
													if (current.includes(opt.value)) {
														return { ...prev, relationType: current.filter((t) => t !== opt.value) };
													} else {
														return { ...prev, relationType: [...current, opt.value] };
													}
												});
											}}
										/>
										<span>{opt.label}</span>
									</label>
								);
							})}
						</div>
						{relationForm.relationType.includes("other") && (
							<AutoResizeTextarea
								className="ui-textarea graph-custom-relation-input"
								placeholder="请输入自定义关系类型..."
								value={relationForm.customRelationType}
								onChange={(e) =>
									setRelationForm((prev) => ({ ...prev, customRelationType: e.target.value }))
								}
								rows={2}
								maxHeight={200}
							/>
						)}
					</Field>

					<Field
						label={
							<>
								{getCharacterById(relationForm.targetId)?.name || "目标角色"} 对{" "}
								{getCharacterById(relationForm.sourceId)?.name || "源角色"} 的称呼
							</>
						}
					>
						<div className="graph-nickname-row">
							<Input
								type="text"
								className="graph-nickname-input"
								value={relationForm.newTargetNickname}
								onChange={(e) =>
									setRelationForm((prev) => ({
										...prev,
										newTargetNickname: e.target.value,
									}))
								}
								onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddTargetNickname())}
								placeholder="输入称呼后按回车"
							/>
							<Button
								variant="primary"
								className="graph-nickname-add"
								onClick={handleAddTargetNickname}
								aria-label="添加目标角色称呼"
							>
								<Icons.plus size={14} />
							</Button>
						</div>
						<div className="graph-nickname-suggestions">
							{getTargetSuggestions(relationForm.newTargetNickname).map((s, i) => (
								<Button
									key={i}
									size="sm"
									variant="secondary"
									className="graph-nickname-suggestion"
									onClick={() => {
										setRelationForm((prev) => ({
											...prev,
											targetNickname: [...prev.targetNickname, s],
											newTargetNickname: "",
										}));
									}}
								>
									{s}
								</Button>
							))}
						</div>
						{relationForm.targetNickname.length > 0 && (
							<div className="graph-nickname-tags">
								{relationForm.targetNickname.map((nick, i) => (
									<span key={i} className="graph-nickname-tag">
										{nick}
										<IconButton
											size="sm"
											label={`移除称呼 ${nick}`}
											className="graph-nickname-remove"
											onClick={() => handleRemoveTargetNickname(i)}
										>
											<Icons.x size={12} />
										</IconButton>
									</span>
								))}
							</div>
						)}
					</Field>
				</div>
			</Dialog>

					{showCharacterModal && selectedCharacterId && (
				<Dialog
					open
					onClose={() => setShowCharacterModal(false)}
					title={<>{getCharacterById(selectedCharacterId)?.name} 的关系</>}
					icon={<Icons.network size={16} />}
					size="md"
					className="graph-relation-dialog"
					bodyClassName="graph-relation-body"
					footer={
						<Button
							variant="secondary"
							onClick={() => {
								setShowCharacterModal(false);
								handleOpenAddModal(selectedCharacterId);
							}}
						>
							<Icons.plus size={14} />
							添加新关系
						</Button>
					}
				>
					<div className="graph-relations-list">
						{getCharacterRelations(selectedCharacterId).length === 0 ? (
							<div className="graph-relations-empty">
								<p>暂无关系</p>
							</div>
						) : (
							getCharacterRelations(selectedCharacterId).map((rel) => {
								const isSource = rel.sourceId === selectedCharacterId;
								const otherCharId = isSource ? rel.targetId : rel.sourceId;
								const otherChar = getCharacterById(otherCharId);
								const nicknames = isSource ? rel.sourceNickname : rel.targetNickname;
								return (
									<div key={rel.id} className="graph-relation-item">
										<div className="graph-relation-item-info">
											<CharacterAvatar character={otherChar} className="graph-relation-avatar" />
											<div className="graph-relation-details">
												<div className="graph-relation-name">{otherChar?.name || "未知"}</div>
												<div className="graph-relation-nicknames">
													{nicknames.map((nick, i) => (
														<span key={i} className="graph-nickname-badge">{nick}</span>
													))}
												</div>
											</div>
										</div>
										<div className="graph-relation-actions">
											<IconButton
												size="sm"
												label="编辑关系"
												onClick={() => {
													setShowCharacterModal(false);
													handleOpenEditModal(rel);
												}}
											>
												<Icons.edit size={14} />
											</IconButton>
											<IconButton
												size="sm"
												label="删除关系"
												className="graph-relation-action-danger"
												onClick={() => {
													handleDeleteRelation(rel.id);
												}}
											>
												<Icons.trash2 size={14} />
											</IconButton>
										</div>
									</div>
								);
							})
						)}
					</div>
				</Dialog>
				)}

				{/* 按钮区域由父组件渲染 */}

			<ConfirmModal
				show={confirmModal.show}
				title="删除关系"
				message={confirmModal.message}
				danger
				confirmText="确定"
				cancelText="取消"
				onConfirm={confirmModal.onConfirm}
				onCancel={() => setConfirmModal(prev => ({ ...prev, show: false }))}
			/>
		</div>
	);
});