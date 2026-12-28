import type { MemberDraft } from "@/components/models/member-drafts";
import { toInt } from "@/components/models/model-vocab";
import type { ModelTarget, RoutingMode, Upstream, UpstreamModel } from "@/types";

/**
 * 公开模型成员编排的展示与分组纯逻辑（W5 ticket 14）。
 *
 * 成员展示名统一为「上游渠道/模型」（如 zai-01/glm-5.3），与 GLOSSARY 一致：
 * 不再用 ticket 13 的「模型名 · 上游名」。这里只做纯函数，SSR 门禁
 * （check-semantic-dirty.mjs 第 9 段）直接断言返回值，组件只负责渲染。
 */

/** 成员展示名统一为「上游渠道/模型」；上游渠道缺失时只显示模型名。 */
export function memberChipLabel(upstreamName: string | undefined, modelName: string): string {
  const channel = (upstreamName ?? "").trim();
  const model = modelName.trim();
  return channel === "" ? model : channel + "/" + model;
}

/**
 * 成员 id → 展示名；上游模型列表里没有这一行时，回退服务端 targets 拼好的
 * 「上游名/模型名」（W11 票82：upstream_name + upstream_model_name）或裸 id。
 */
export function memberLabeler(
  upstreamModels: UpstreamModel[],
  fallbackNames: Map<string, string>,
): (upstreamModelId: string) => string {
  const byId = new Map(upstreamModels.map((model) => [model.id, model]));
  return (upstreamModelId) => {
    const model = byId.get(upstreamModelId);
    if (model) return memberChipLabel(model.upstream_name, model.name);
    return fallbackNames.get(upstreamModelId) ?? upstreamModelId;
  };
}

export interface MemberChip {
  member: MemberDraft;
  /** 草稿下标：编辑态按它定位成员（分层只改展示顺序，不改草稿顺序）。 */
  index: number;
  label: string;
  /** 分层后的全局 1-based 顺序：conditional 的顺序徽标。 */
  order: number;
  /** conditional 末位兜底成员（when 留空）。 */
  fallback: boolean;
}

export interface MemberLayer {
  priority: number;
  /** 「第 N 层」：同 priority 即同层，failover 下同层 P2C 平权。 */
  title: string;
  chips: MemberChip[];
}

function chipsOf(
  members: MemberDraft[],
  labelOf: (upstreamModelId: string) => string,
): MemberChip[] {
  return members
    .map((member, index) => ({
      member,
      index,
      label: labelOf(member.upstream_model_id),
      order: index + 1,
      fallback: false,
    }))
    .sort((left, right) => toInt(left.member.priority) - toInt(right.member.priority));
}

function fallbackOf(sortedChips: MemberChip[], mode: RoutingMode): MemberChip | null {
  if (mode !== "conditional") return null;
  const last = sortedChips[sortedChips.length - 1];
  return last !== undefined && last.member.when.trim() === "" ? last : null;
}

/** 按 priority 升序分层：同 priority 归入同一层，层内保持草稿顺序；order 是全局顺序。 */
export function memberLayers(
  members: MemberDraft[],
  labelOf: (upstreamModelId: string) => string,
  mode: RoutingMode,
): MemberLayer[] {
  const sorted = chipsOf(members, labelOf);
  sorted.forEach((chip, index) => {
    chip.order = index + 1;
  });
  const fallback = fallbackOf(sorted, mode);
  if (fallback !== null) fallback.fallback = true;
  const layers: MemberLayer[] = [];
  for (const chip of sorted) {
    const priority = toInt(chip.member.priority);
    const last = layers[layers.length - 1];
    if (last !== undefined && last.priority === priority) last.chips.push(chip);
    else layers.push({ priority, title: "第 " + (layers.length + 1) + " 层", chips: [chip] });
  }
  return layers;
}

/** conditional 末位兜底成员：按 priority 排序后的最后一位且 when 留空；其他模式为 null。 */
export function conditionalFallback(
  members: MemberDraft[],
  labelOf: (upstreamModelId: string) => string,
  mode: RoutingMode,
): MemberChip | null {
  return fallbackOf(chipsOf(members, labelOf), mode);
}

/**
 * E20（P0-RESULTS §E20）：conditional 模式 × 成员引用的上游配了多把密钥 →
 * AG conditional targets first-match 首条独占，密钥平权与密钥级容错不生效，
 * 渲染时每目标只使用第一把密钥。key_count 缺失（旧载荷）时按未知处理，不误报。
 *
 * F35：风险不能依赖本次会话点选过哪些候选。已保存成员从服务端 targets 带入
 * upstream_name（按当前上游列表解析），新加成员用会话里选中的 UpstreamModel
 * （按 upstream_id 解析）；同一成员优先采用已保存配置的当前对应关系，避免
 * 旧的选择缓存盖过刷新后的模型归属。草稿移除成员或上游密钥数变化都在下一次
 * 计算立即生效。
 */
export function conditionalMultiKeyHint(
  members: MemberDraft[],
  upstreamModels: UpstreamModel[],
  upstreams: Upstream[],
  savedTargets: readonly (Pick<ModelTarget, "upstream_model_id" | "upstream_name"> &
    Partial<Pick<ModelTarget, "enabled" | "upstream_model_enabled">>)[] = [],
): string | null {
  const multiKey = members.some((member) => {
    const saved = savedTargets.find(
      (item) => item.upstream_model_id === member.upstream_model_id,
    );
    // 成员本身或上游模型已关闭时不会进入下发配置，不冒报多密钥风险。
    if (saved !== undefined && (saved.enabled === false || saved.upstream_model_enabled === false)) {
      return false;
    }
    const savedUpstream =
      saved === undefined
        ? undefined
        : upstreams.find((item) => item.name === saved.upstream_name.trim());
    if (savedUpstream !== undefined) {
      if (savedUpstream.enabled === false) return false;
      const keyCount: number | undefined = savedUpstream.key_count;
      return (keyCount ?? 0) > 1;
    }
    const model = upstreamModels.find((item) => item.id === member.upstream_model_id);
    if (model === undefined) return false;
    const upstream = upstreams.find((item) => item.id === model.upstream_id);
    if (upstream?.enabled === false) return false;
    const keyCount: number | undefined = upstream?.key_count;
    return (keyCount ?? 0) > 1;
  });
  return multiKey
    ? "conditional 模式下密钥平权与密钥级容错不生效（E20），每目标仅使用第一把密钥"
    : null;
}
