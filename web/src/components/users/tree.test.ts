import { describe, expect, it } from "vitest";

import type { UserTreeNode } from "@/types";

import { isStrictDescendant } from "./tree";

function node(id: string, parent: string | null): UserTreeNode {
  return {
    id,
    name: id,
    username: id,
    balance_micro: 0,
    role: "customer",
    parent_user_id: parent,
    status: "active",
    depth: parent === null ? 0 : 1,
    direct_children: 0,
    subtree_size: 1,
    key_count: 0,
    created_at_ms: 0,
    updated_at_ms: 0,
    version: 1,
  };
}

describe("isStrictDescendant", () => {
  const byId = new Map(
    [
      node("root", null),
      node("reseller", "root"),
      node("child", "reseller"),
      node("grand", "child"),
      node("sibling", "root"),
    ].map((item) => [item.id, item]),
  );

  it("沿父链识别严格后代，不包括自己", () => {
    expect(isStrictDescendant("child", "reseller", byId)).toBe(true);
    expect(isStrictDescendant("grand", "reseller", byId)).toBe(true);
    expect(isStrictDescendant("reseller", "reseller", byId)).toBe(false);
  });

  it("祖先、兄弟与不在作用域内的目标都不是后代", () => {
    expect(isStrictDescendant("root", "reseller", byId)).toBe(false);
    expect(isStrictDescendant("sibling", "reseller", byId)).toBe(false);
    expect(isStrictDescendant("missing", "reseller", byId)).toBe(false);
  });

  it("父链断掉时保守返回 false", () => {
    const broken = new Map([node("orphan", "gone")].map((item) => [item.id, item]));
    expect(isStrictDescendant("orphan", "reseller", broken)).toBe(false);
  });
});
