import { describe, expect, it } from "vitest";

import {
  swapMemberSlots,
  targetsPayload,
  validateMembers,
  type MemberDraft,
} from "./member-drafts";
import { conditionalFallback, memberLayers } from "./member-chip";

function member(
  id: string,
  priority: string,
  weight: string,
  when: string,
): MemberDraft {
  return { upstream_model_id: id, priority, weight, when };
}

const labelOf = (id: string) => id;

describe("成员编排拖动：成员换位、路由配置留在槽位", () => {
  it("把末位兜底 D 拖到首位 A：D 用 A 原来的优先级/权重/条件，A 接任空条件兜底，B/C 不动", () => {
    const before = [
      member("A", "1", "2", "user.tier == 'gold'"),
      member("B", "2", "3", "user.tier == 'silver'"),
      member("C", "5", "4", "user.tier == 'bronze'"),
      member("D", "9", "7", ""),
    ];
    const after = swapMemberSlots(before, "D", "A");
    expect(after).toEqual([
      member("D", "1", "2", "user.tier == 'gold'"),
      member("B", "2", "3", "user.tier == 'silver'"),
      member("C", "5", "4", "user.tier == 'bronze'"),
      member("A", "9", "7", ""),
    ]);
    expect(before.map((item) => item.upstream_model_id)).toEqual(["A", "B", "C", "D"]);
    expect(validateMembers(after, "conditional")).toEqual([]);
    expect(conditionalFallback(after, labelOf, "conditional")?.member.upstream_model_id).toBe("A");
    expect(memberLayers(after, labelOf, "conditional").at(-1)?.chips.at(-1)?.fallback).toBe(true);
  });

  it("反向把非兜底成员拖到末位：兜底身份转给新末位成员，完整配置两两交换", () => {
    const before = [
      member("A", "1", "2", "kind == 'chat'"),
      member("B", "4", "6", "kind == 'embed'"),
      member("C", "8", "9", ""),
    ];
    const after = swapMemberSlots(before, "A", "C");
    expect(after).toEqual([
      member("C", "1", "2", "kind == 'chat'"),
      member("B", "4", "6", "kind == 'embed'"),
      member("A", "8", "9", ""),
    ]);
    expect(validateMembers(after, "conditional")).toEqual([]);
    expect(conditionalFallback(after, labelOf, "conditional")?.member.upstream_model_id).toBe("A");
  });

  it("failover / weighted 同样对换三项原始值，权重不跟成员身份走", () => {
    const before = [member("A", "0", "10", "x"), member("B", "3", "30", "y")];
    const after = swapMemberSlots(before, "A", "B");
    expect(after).toEqual([member("B", "0", "10", "x"), member("A", "3", "30", "y")]);
    expect(validateMembers(after, "failover")).toEqual([]);
    expect(validateMembers(after, "weighted")).toEqual([]);
  });

  it("同优先级与乱序草稿按界面稳定顺序换位：数值相同也交换相对位置及权重/条件", () => {
    const before = [
      member("A", "1", "10", "a"),
      member("B", "1", "20", "b"),
      member("C", "0", "30", "c"),
    ];
    const after = swapMemberSlots(before, "A", "B");
    expect(after).toEqual([
      member("C", "0", "30", "c"),
      member("B", "1", "10", "a"),
      member("A", "1", "20", "b"),
    ]);
    expect(memberLayers(after, labelOf, "weighted").flatMap((layer) => layer.chips.map((chip) => chip.member.upstream_model_id))).toEqual(["C", "B", "A"]);
  });

  it("保存载荷按新优先级稳定提交；拖回原位可逆；未知/自身目标不改变草稿", () => {
    const before = [member("A", "5", "1", "x"), member("B", "1", "2", "y"), member("C", "3", "3", "")];
    const moved = swapMemberSlots(before, "A", "B");
    expect(moved.map((item) => item.upstream_model_id)).toEqual(["A", "C", "B"]);
    expect(targetsPayload(moved).map((item) => [item.upstream_model_id, item.priority, item.weight])).toEqual([
      ["A", 1, 2],
      ["C", 3, 3],
      ["B", 5, 1],
    ]);
    const restored = swapMemberSlots(moved, "A", "B");
    expect([...restored].sort((a, b) => a.upstream_model_id.localeCompare(b.upstream_model_id))).toEqual(
      [...before].sort((a, b) => a.upstream_model_id.localeCompare(b.upstream_model_id)),
    );
    expect(swapMemberSlots(before, "A", "A")).toBe(before);
    expect(swapMemberSlots(before, "A", "missing")).toBe(before);
    expect(swapMemberSlots(before, "", "A")).toBe(before);
  });
});
