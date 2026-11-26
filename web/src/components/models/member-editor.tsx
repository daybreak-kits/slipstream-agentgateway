import { useMemo, useState } from "react";

import { conditionalMultiKeyHint, memberChipLabel } from "@/components/models/member-chip";
import { type MemberDraft, nextPriority } from "@/components/models/member-drafts";
import {
  AsyncCombobox,
  type AsyncComboboxLoadArgs,
} from "@/components/ui/async-combobox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ACTION_ICONS } from "@/lib/icons";
import { useUpstreams } from "@/lib/use-upstreams";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { RoutingMode, UpstreamModel } from "@/types";

function memberInputs(
  member: MemberDraft,
  index: number,
  mode: RoutingMode,
  update: (index: number, patch: Partial<MemberDraft>) => void,
): React.ReactNode {
  return (
    <>
      <Input
        className="col-span-2"
        aria-label="优先级"
        inputMode="numeric"
        placeholder="优先级"
        value={member.priority}
        onChange={(e) => update(index, { priority: e.target.value })}
      />
      <Input
        className="col-span-2"
        aria-label="权重"
        inputMode="numeric"
        placeholder="权重"
        value={member.weight}
        disabled={mode !== "weighted"}
        onChange={(e) => update(index, { weight: e.target.value })}
      />
      <Input
        className="col-span-3"
        aria-label="条件"
        placeholder="条件表达式"
        value={member.when}
        disabled={mode !== "conditional"}
        onChange={(e) => update(index, { when: e.target.value })}
      />
    </>
  );
}

/**
 * 紧凑成员编排（创建公开模型的弹窗内用）：输入即搜索挑选 + 行内调 priority/weight/when。
 *
 * 票 53：候选不再一次取回 200 条；下拉每次只取 25 条，输入即搜索、可继续翻页。
 * 选中的行在本地缓存展示名（上游渠道/模型），其余仍以 id 兜底。
 */
export function MemberEditor({
  members,
  mode,
  onChange,
  load,
}: {
  members: MemberDraft[];
  mode: RoutingMode;
  onChange: (next: MemberDraft[]) => void;
  /** 候选上游模型：调用方接 GET /api/v1/upstream-models 的 q/offset（每页 25）。 */
  load: (args: AsyncComboboxLoadArgs) => Promise<ListEnvelope<UpstreamModel>>;
}) {
  const [pick, setPick] = useState("");
  const [picked, setPicked] = useState<Map<string, UpstreamModel>>(() => new Map());
  const upstreams = useUpstreams();
  const pickedModels = useMemo(() => [...picked.values()], [picked]);
  const e20Hint = useMemo(
    () => conditionalMultiKeyHint(members, pickedModels, upstreams),
    [members, pickedModels, upstreams],
  );
  const labelOf = (modelId: string) => {
    const model = picked.get(modelId);
    return model ? memberChipLabel(model.upstream_name, model.name) : modelId;
  };
  const update = (index: number, patch: Partial<MemberDraft>) => {
    onChange(members.map((member, i) => (i === index ? { ...member, ...patch } : member)));
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <AsyncCombobox<UpstreamModel>
          className="max-w-64"
          placeholder="选择上游模型加入成员"
          searchPlaceholder="搜索上游模型名称或上游"
          value={pick}
          selectedLabel={pick === "" ? undefined : labelOf(pick)}
          load={load}
          getValue={(model) => model.id}
          getLabel={(model) => memberChipLabel(model.upstream_name, model.name)}
          getDescription={(model) => model.model_type}
          onSelectItem={(model) => {
            setPicked((current) => {
              const next = new Map(current);
              next.set(model.id, model);
              return next;
            });
          }}
          onChange={setPick}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={pick === "" || members.some((item) => item.upstream_model_id === pick)}
          onClick={() => {
            onChange([
              ...members,
              {
                upstream_model_id: pick,
                priority: String(nextPriority(members)),
                weight: "",
                when: "",
              },
            ]);
            setPick("");
          }}
        >
          <ACTION_ICONS.add className="h-3.5 w-3.5" /> 添加成员
        </Button>
        <span className="text-2xs text-faint">优先级数值小优先；加权分流按权重整数比例。</span>
      </div>
      <div className="max-h-64 space-y-2 overflow-auto pr-1">
        {members.map((member, index) => (
          <div
            key={member.upstream_model_id + ":" + index}
            className="grid grid-cols-12 items-center gap-1 rounded-md border border-border p-2"
          >
            <span
              className="col-span-4 truncate text-2sm text-body"
              title={labelOf(member.upstream_model_id)}
            >
              {labelOf(member.upstream_model_id)}
            </span>
            {memberInputs(member, index, mode, update)}
            <Button
              variant="ghost"
              size="sm"
              className="col-span-1 text-danger-text"
              onClick={() => onChange(members.filter((_, i) => i !== index))}
            >
              <ACTION_ICONS.clear className="h-3.5 w-3.5" /> 移除
            </Button>
          </div>
        ))}
        {members.length === 0 ? (
          <p className="text-2xs text-faint">暂无成员；创建公开模型时至少需要一个成员才能路由。</p>
        ) : null}
      </div>
      {e20Hint ? <p className="text-2xs text-warning-text">{e20Hint}</p> : null}
    </div>
  );
}
