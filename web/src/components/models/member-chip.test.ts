import { describe, expect, it } from "vitest";

import { conditionalMultiKeyHint, memberChipLabel, memberLabeler } from "./member-chip";
import type { Upstream, UpstreamModel } from "@/types";

/** 只提供展示名需要的字段；其余字段由类型断言补齐（单元测试不跑真实载荷）。 */
const upstreamModel = (row: { id: string; upstream_name: string; name: string }): UpstreamModel =>
  row as unknown as UpstreamModel;

describe("成员标签（票82：上游名/模型名）", () => {
  it("统一拼成「上游名/模型名」并 trim", () => {
    expect(memberChipLabel("zai-01", "glm-5.3")).toBe("zai-01/glm-5.3");
    expect(memberChipLabel(" zai-01 ", " glm-5.3 ")).toBe("zai-01/glm-5.3");
  });

  it("上游名缺失时只显示模型名，不拼出空的上游前缀", () => {
    expect(memberChipLabel(undefined, "glm-5.3")).toBe("glm-5.3");
    expect(memberChipLabel("   ", "glm-5.3")).toBe("glm-5.3");
  });

  it("同名模型靠上游名区分（不按模型名猜上游）", () => {
    const labelOf = memberLabeler(
      [
        upstreamModel({ id: "um_zai", upstream_name: "zai-01", name: "glm-5.3" }),
        upstreamModel({ id: "um_nebula", upstream_name: "nebula-01", name: "glm-5.3" }),
      ],
      new Map(),
    );
    expect(labelOf("um_zai")).toBe("zai-01/glm-5.3");
    expect(labelOf("um_nebula")).toBe("nebula-01/glm-5.3");
    expect(labelOf("um_zai")).not.toBe(labelOf("um_nebula"));
  });

  it("上游模型列表没有这一行时，回退服务端 ModelTargetOut 已拼好的全名（票82 已选成员）", () => {
    // 编辑页用 upstream_name + upstream_model_name 组成展示名再进 fallbackNames，
    // 所以持久化成员（不在已选候选缓存里）也能显示「上游/模型」，不再只剩模型名。
    const fallbackNames = new Map([["um_1", memberChipLabel("zai-01", "glm-5.3")]]);
    const labelOf = memberLabeler([], fallbackNames);
    expect(labelOf("um_1")).toBe("zai-01/glm-5.3");
  });

  it("兜底也没有时显示成员 id，不显示空串", () => {
    expect(memberLabeler([], new Map())("um_missing")).toBe("um_missing");
  });
});

describe("F35：E20 conditional 多密钥提示从已保存成员与当前上游数据推导", () => {
  const upstream = (row: { id: string; name: string; key_count?: number; enabled?: boolean }): Upstream =>
    row as unknown as Upstream;
  const knownModel = (row: { id: string; upstream_id: string }): UpstreamModel =>
    row as unknown as UpstreamModel;
  const savedTarget = (row: {
    upstream_model_id: string;
    upstream_name: string;
    enabled?: boolean;
    upstream_model_enabled?: boolean;
  }) => ({ ...row });
  const members = [
    { upstream_model_id: "um_saved", priority: "1", weight: "", when: 'request.tier == "pro"' },
    { upstream_model_id: "um_fallback", priority: "2", weight: "", when: "" },
  ];
  const upstreams = [
    upstream({ id: "up_multi", name: "multi-upstream", key_count: 3 }),
    upstream({ id: "up_single", name: "single-upstream", key_count: 1 }),
  ];

  it("打开已有 conditional 模型：未手动点选任何候选，已保存成员指向多密钥上游也立即告警", () => {
    expect(
      conditionalMultiKeyHint(
        members,
        [],
        upstreams,
        [
          savedTarget({ upstream_model_id: "um_saved", upstream_name: "multi-upstream" }),
          savedTarget({ upstream_model_id: "um_fallback", upstream_name: "single-upstream" }),
        ],
      ),
    ).toContain("每目标仅使用第一把密钥");
  });

  it("已保存成员全在单密钥上游时不误报；新增成员指向多密钥上游时与已有成员同一判定", () => {
    const singleTargets = [
      savedTarget({ upstream_model_id: "um_saved", upstream_name: "single-upstream" }),
      savedTarget({ upstream_model_id: "um_fallback", upstream_name: "single-upstream" }),
    ];
    expect(conditionalMultiKeyHint(members, [], upstreams, singleTargets)).toBeNull();
    expect(
      conditionalMultiKeyHint(
        [
          ...members,
          { upstream_model_id: "um_new", priority: "3", weight: "", when: "" },
        ],
        [knownModel({ id: "um_new", upstream_id: "up_multi" })],
        upstreams,
        singleTargets,
      ),
    ).not.toBeNull();
  });

  it("会话旧缓存与已保存配置不一致时以当前保存配置/上游列表为准；移除成员或密钥变少即消失", () => {
    const staleKnown = [knownModel({ id: "um_saved", upstream_id: "up_multi" })];
    const nowSingleTargets = [
      savedTarget({ upstream_model_id: "um_saved", upstream_name: "single-upstream" }),
    ];
    expect(conditionalMultiKeyHint(members, staleKnown, upstreams, nowSingleTargets)).toBeNull();
    const refreshedUpstreams = [
      upstream({ id: "up_multi", name: "multi-upstream", key_count: 1 }),
      upstream({ id: "up_single", name: "single-upstream", key_count: 1 }),
    ];
    expect(
      conditionalMultiKeyHint(
        members,
        [],
        refreshedUpstreams,
        [savedTarget({ upstream_model_id: "um_saved", upstream_name: "multi-upstream" })],
      ),
    ).toBeNull();
    // 移除正在编辑的成员后只剩单密钥成员。
    expect(
      conditionalMultiKeyHint(
        [members[1]!],
        [],
        upstreams,
        [
          savedTarget({ upstream_model_id: "um_saved", upstream_name: "multi-upstream" }),
          savedTarget({ upstream_model_id: "um_fallback", upstream_name: "single-upstream" }),
        ],
      ),
    ).toBeNull();
  });

  it("key_count 缺失按未知处理不误报；上游已被删除/改名找不到也按未知处理", () => {
    const legacyUpstreams = [upstream({ id: "up_legacy", name: "legacy-upstream" })];
    expect(
      conditionalMultiKeyHint(
        members,
        [],
        legacyUpstreams,
        [savedTarget({ upstream_model_id: "um_saved", upstream_name: "legacy-upstream" })],
      ),
    ).toBeNull();
    expect(
      conditionalMultiKeyHint(
        members,
        [],
        upstreams,
        [savedTarget({ upstream_model_id: "um_saved", upstream_name: "deleted-upstream" })],
      ),
    ).toBeNull();
  });

  it("成员/上游模型或整个上游关闭后不再虚报多密钥告警；重新启用后告警恢复", () => {
    const allActive = [savedTarget({ upstream_model_id: "um_saved", upstream_name: "multi-upstream" })];
    const closedMember = [
      savedTarget({
        upstream_model_id: "um_saved",
        upstream_name: "multi-upstream",
        enabled: false,
      }),
    ];
    const closedModel = [
      savedTarget({
        upstream_model_id: "um_saved",
        upstream_name: "multi-upstream",
        upstream_model_enabled: false,
      }),
    ];
    const oneMember = [members[0]!];
    expect(conditionalMultiKeyHint(oneMember, [], upstreams, allActive)).not.toBeNull();
    expect(conditionalMultiKeyHint(oneMember, [], upstreams, closedMember)).toBeNull();
    expect(conditionalMultiKeyHint(oneMember, [], upstreams, closedModel)).toBeNull();
    expect(
      conditionalMultiKeyHint(oneMember, [], [upstream({ id: "up_multi", name: "multi-upstream", key_count: 3, enabled: false })], allActive),
    ).toBeNull();
    expect(conditionalMultiKeyHint(oneMember, [], upstreams, allActive)).not.toBeNull();
  });
});
