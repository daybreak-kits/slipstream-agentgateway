import type { UserTreeNode } from "@/types";

export interface TreeRow {
  node: UserTreeNode;
  level: number;
}

/** 判断 target 是否落在 ancestor 的严格子树里（排除自己；父链断掉或目标不可见时保守为 false）。 */
export function isStrictDescendant(
  targetId: string,
  ancestorId: string,
  byId: ReadonlyMap<string, Pick<UserTreeNode, "id" | "parent_user_id">>,
): boolean {
  if (targetId === ancestorId) return false;
  const visited = new Set<string>();
  let current = byId.get(targetId);
  while (current !== undefined && current.parent_user_id !== null) {
    if (current.parent_user_id === ancestorId) return true;
    if (visited.has(current.parent_user_id)) return false;
    visited.add(current.parent_user_id);
    current = byId.get(current.parent_user_id);
  }
  return false;
}

/** 作用域内的森林按父子关系展开；跨分支的边不会出现（后端已过滤）。 */
export function buildTreeRows(nodes: UserTreeNode[], rootIds: string[]): TreeRow[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Map<string, UserTreeNode[]>();
  for (const node of nodes) {
    if (node.parent_user_id === null || !byId.has(node.parent_user_id)) continue;
    const bucket = children.get(node.parent_user_id) ?? [];
    bucket.push(node);
    children.set(node.parent_user_id, bucket);
  }
  for (const bucket of children.values()) {
    bucket.sort((a, b) => a.created_at_ms - b.created_at_ms || a.id.localeCompare(b.id));
  }
  const ordered: TreeRow[] = [];
  const visited = new Set<string>();
  const walk = (id: string, level: number) => {
    const node = byId.get(id);
    if (node === undefined || visited.has(id)) return;
    visited.add(id);
    ordered.push({ node, level });
    for (const child of children.get(id) ?? []) walk(child.id, level + 1);
  };
  for (const rootId of rootIds) walk(rootId, 0);
  for (const node of nodes) if (!visited.has(node.id)) walk(node.id, 0);
  return ordered;
}
