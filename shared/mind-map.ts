import type { MindMapNode } from "./types.ts";

export const MIND_MAP_NODE_WIDTH = 184;
export const MIND_MAP_NODE_HEIGHT = 64;
export const MIND_MAP_BRANCH_GAP = 260;
export const MIND_MAP_ROW_GAP = 92;
export const MIND_MAP_COLORS = [
  "#8b5543",
  "#3f6f72",
  "#6f7550",
  "#9a6a2f",
  "#6c5f85",
  "#4e6d8d",
];

export interface MindMapPosition {
  x: number;
  y: number;
}

export function mindMapNodeSummary(node: MindMapNode) {
  // Older maps stored their explanation in note; keep it readable without a migration.
  return node.summary?.trim() || node.note?.trim() || "";
}

export function mindMapChildren(nodes: MindMapNode[], parentId: string) {
  return nodes.filter((node) => node.parentId === parentId);
}

export function mindMapDescendants(nodes: MindMapNode[], id: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const node of nodes) if (node.parentId) { const list = children.get(node.parentId) || []; list.push(node.id); children.set(node.parentId, list); }
  const found = new Set<string>(), stack = [id];
  while (stack.length) { const next = stack.pop()!; if (found.has(next)) continue; found.add(next); for (const child of children.get(next) || []) stack.push(child); }
  return found;
}

export function visibleMindMapNodes(nodes: MindMapNode[], rootId: string) {
  const byParent = new Map<string, MindMapNode[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const children = byParent.get(node.parentId) || [];
    children.push(node);
    byParent.set(node.parentId, children);
  }
  const visible: MindMapNode[] = [], byId = new Map(nodes.map(node => [node.id, node])), seen = new Set<string>(), stack = [rootId];
  while (stack.length) { const id = stack.pop()!, node = byId.get(id); if (!node || seen.has(id)) continue; seen.add(id); visible.push(node); if (!node.collapsed) for (const child of (byParent.get(id) || []).toReversed()) stack.push(child.id); }
  return visible;
}

export function validateMindMapNodes(nodes: MindMapNode[], rootId: string) {
  if (!nodes.length) throw Error("思维导图至少需要一个根节点");
  const ids = new Set(nodes.map((node) => node.id));
  if (ids.size !== nodes.length) throw Error("思维导图包含重复节点");
  const roots = nodes.filter((node) => !node.parentId);
  if (roots.length !== 1 || roots[0].id !== rootId)
    throw Error("思维导图必须有且只有一个根节点");
  for (const node of nodes) {
    if (!node.text.trim()) throw Error("节点标题不能为空");
    if (node.parentId && !ids.has(node.parentId))
      throw Error("节点的父级不存在");
    if (node.parentId === node.id) throw Error("节点不能连接到自身");
  }
  const connected = mindMapDescendants(nodes, rootId);
  if (connected.size !== nodes.length) throw Error("所有节点都必须连接到根节点，且不能包含循环连接");
}

export function layoutMindMap(nodes: MindMapNode[], rootId: string) {
  const visible = visibleMindMapNodes(nodes, rootId);
  const visibleIds = new Set(visible.map((node) => node.id));
  const children = new Map<string, MindMapNode[]>();
  for (const node of visible) {
    if (!node.parentId || !visibleIds.has(node.parentId)) continue;
    const list = children.get(node.parentId) || [];
    list.push(node);
    children.set(node.parentId, list);
  }
  const positions = new Map<string, MindMapPosition>();
  const spanCache = new Map<string, number>();
  for (const node of visible.toReversed()) spanCache.set(node.id, Math.max(1, (children.get(node.id) || []).reduce((sum, child) => sum + (spanCache.get(child.id) || 1), 0)));
  const span = (id: string) => spanCache.get(id) || 1;
  const root = visible.find((node) => node.id === rootId);
  if (!root) return positions;
  positions.set(rootId, {
    x: -MIND_MAP_NODE_WIDTH / 2,
    y: -MIND_MAP_NODE_HEIGHT / 2,
  });
  const rootChildren = children.get(rootId) || [];
  const sideFor = (node: MindMapNode, index: number) =>
    node.side || (index % 2 ? "left" : "right");
  const right = rootChildren.filter(
    (node, index) => sideFor(node, index) === "right",
  );
  const left = rootChildren.filter(
    (node, index) => sideFor(node, index) === "left",
  );
  const placeBranch = (
    node: MindMapNode,
    depth: number,
    side: -1 | 1,
    top: number,
  ) => {
    const stack = [{ node, depth, top }];
    while (stack.length) {
      const current = stack.pop()!, branchSpan = span(current.node.id);
      positions.set(current.node.id, { x: side * current.depth * MIND_MAP_BRANCH_GAP - MIND_MAP_NODE_WIDTH / 2, y: current.top + branchSpan * MIND_MAP_ROW_GAP / 2 - MIND_MAP_NODE_HEIGHT / 2 });
      let cursor = current.top;
      const pending = [];
      for (const child of children.get(current.node.id) || []) { pending.push({ node: child, depth: current.depth + 1, top: cursor }); cursor += span(child.id) * MIND_MAP_ROW_GAP; }
      for (const child of pending.toReversed()) stack.push(child);
    }
  };
  const placeSide = (items: MindMapNode[], side: -1 | 1) => {
    const total = items.reduce((sum, node) => sum + span(node.id), 0);
    let cursor = (-total * MIND_MAP_ROW_GAP) / 2;
    for (const node of items) {
      placeBranch(node, 1, side, cursor);
      cursor += span(node.id) * MIND_MAP_ROW_GAP;
    }
  };
  placeSide(right, 1);
  placeSide(left, -1);
  return positions;
}

export function mindMapBounds(positions: Map<string, MindMapPosition>) {
  const values = [...positions.values()];
  if (!values.length)
    return {
      x: 0,
      y: 0,
      width: MIND_MAP_NODE_WIDTH,
      height: MIND_MAP_NODE_HEIGHT,
    };
  const minX = values.reduce((n, value) => Math.min(n, value.x), Infinity);
  const minY = values.reduce((n, value) => Math.min(n, value.y), Infinity);
  const maxX = values.reduce((n, value) => Math.max(n, value.x + MIND_MAP_NODE_WIDTH), -Infinity);
  const maxY = values.reduce((n, value) => Math.max(n, value.y + MIND_MAP_NODE_HEIGHT), -Infinity);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
