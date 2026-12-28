import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notify";

import {
  availabilityText,
  availabilityTone,
  conflictDescription,
  useAvailabilityMutation,
  useAvailabilityRulesQuery,
} from "@/components/models/availability";
import {
  CooldownControlPanel,
  PeriodicCooldownFields,
  SingleCooldownFields,
  type CooldownMode,
  type PeriodicCooldownInput,
} from "@/components/models/cooldown-panel";
import { cooldownModeState } from "@/components/models/cooldown-state";
import { Field, RequiredFieldsNote } from "@/components/ui/field";
import { ModelsDevBindDialog } from "@/components/models/modelsdev-bind-dialog";
import {
  rebaseUpstreamFormAfterAdopt,
  type UpstreamAdoptNotice,
  type UpstreamFormState,
} from "@/components/models/upstream-model-adopt";
import {
  asModelTypeSource,
  asParamsSource,
  MODEL_TYPES,
  parametersOf,
  toInt,
  toggleReasoningLevel,
  TYPE_SOURCE_LABELS,
} from "@/components/models/model-vocab";
import { ActionButton } from "@/components/ui/action-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { loadUpstreamModelLatest, reloadLatestRow } from "@/lib/control-plane/latest-row";
import {
  SAVE_PENDING_LABEL,
  SaveSlowHint,
  announceSaveApplied,
  announceSaveFailed,
} from "@/lib/save-feedback";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DirtyCountBadge,
  DirtyField,
  DirtyFooter,
  DirtySaveButton,
} from "@/components/ui/dirty-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { UpstreamModelCreate } from "@/generated/contract";
import { controlPlane } from "@/lib/control-plane";
import { sameJson } from "@/lib/dirty-fields";
import { REASONING_LEVELS, REASONING_LEVEL_LABELS } from "@/lib/chat";
import { formatDateTime, useTimezone } from "@/lib/time";
import { useDirtyFields } from "@/lib/use-dirty-fields";
import { usePermissions } from "@/lib/permissions";
import { readCostFields } from "@/lib/pricing/cost-fields";
import {
  validateCostField,
  validateRequiredMarkupField,
} from "@/lib/pricing/rules";
import type {
  AdoptModelsDevResult,
  ModelParameters,
  ModelParamsSource,
  ModelTypeSource,
  Upstream,
  UpstreamModel,
} from "@/types";

const INPUT_TYPES = ["text", "image", "audio", "video", "file"] as const;
const OUTPUT_TYPES = ["text", "image", "audio", "embedding"] as const;

/** W4-H：兑入结果的键 → 中文标签（toast 逐键可读）。 */
const ADOPT_KEY_LABELS: Record<string, string> = {
  "parameters.max_input_tokens": "最大输入词元",
  "parameters.max_output_tokens": "最大输出词元",
  "parameters.reasoning_level": "推理档位",
  "parameters.input_types": "输入类型",
  "parameters.output_types": "输出类型",
  "parameters.tool_call": "工具调用",
  "parameters.reasoning": "推理",
  "parameters.attachment": "附件",
  "parameters.structured_output": "结构化输出",
  cost_input_per_1m: "输入成本/1M",
  cost_output_per_1m: "输出成本/1M",
};

function adoptSummary(result: AdoptModelsDevResult): { title: string; description: string } {
  const label = (key: string) => ADOPT_KEY_LABELS[key] ?? key;
  const filled = (result.filled ?? []).map(label);
  const skipped = Object.entries(result.results ?? {})
    .filter(([key, status]) => status !== "filled" && !(result.filled ?? []).includes(key))
    .map(([key, status]) =>
      status === "skipped-no-fx" ? label(key) + "（缺美元汇率）" : label(key),
    );
  return {
    title: filled.length > 0 ? `已兑入 ${filled.length} 项` : "没有需要兑入的空键",
    description: [
      filled.length > 0 ? "已填：" + filled.join("、") : "",
      skipped.length > 0 ? "保留手改：" + skipped.join("、") : "",
    ]
      .filter(Boolean)
      .join("；"),
  };
}

/** 手动搜索的默认关键词：去掉 vendor 前缀，只留模型短名（nvidia/nemotron-3.5-embed-8b → nemotron-3.5-embed-8b）。 */
function basenameOf(name: string): string {
  const trimmed = name.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

/** 能力参数编辑块（旧系统 channel_models.parameters：两态布尔全量写入，0 表示未声明）。 */
function ParameterFields({
  value,
  onChange,
}: {
  value: ModelParameters;
  onChange: (next: ModelParameters) => void;
}) {
  const toggle = (list: string[], item: string): string[] =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
  return (
    <div className="space-y-2 rounded-md border border-border p-2">
      <div className="grid grid-cols-2 gap-2">
        <Field label="最大输入词元" hint="0 = 未声明">
          <Input
            inputMode="numeric"
            value={String(value.max_input_tokens)}
            onChange={(e) => onChange({ ...value, max_input_tokens: toInt(e.target.value) })}
          />
        </Field>
        <Field label="最大输出词元" hint="0 = 未声明">
          <Input
            inputMode="numeric"
            value={String(value.max_output_tokens)}
            onChange={(e) => onChange({ ...value, max_output_tokens: toInt(e.target.value) })}
          />
        </Field>
      </div>
      {/* W8 票06：上游模型只声明思考档位能力；默认档归公开模型/模型试验，不再在此编辑。 */}
      <Field label="思考档位" hint="留空 = 未声明，模型试验会回退全部档位">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {REASONING_LEVELS.map((level) => (
            <label key={level} className="flex items-center gap-1.5 text-2sm text-body">
              <Checkbox
                checked={value.reasoning_levels?.includes(level) === true}
                onCheckedChange={() => onChange(toggleReasoningLevel(value, level))}
              />
              {REASONING_LEVEL_LABELS[level]}
            </label>
          ))}
        </div>
      </Field>
      <Field label="输入类型" hint="至少选择 1 个" required>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {INPUT_TYPES.map((item) => (
            <label key={item} className="flex items-center gap-1.5 text-2sm text-body">
              <Checkbox
                checked={value.input_types.includes(item)}
                onCheckedChange={() =>
                  onChange({ ...value, input_types: toggle(value.input_types, item) })
                }
              />
              {item}
            </label>
          ))}
        </div>
      </Field>
      <Field label="输出类型" hint="至少选择 1 个" required>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {OUTPUT_TYPES.map((item) => (
            <label key={item} className="flex items-center gap-1.5 text-2sm text-body">
              <Checkbox
                checked={value.output_types.includes(item)}
                onCheckedChange={() =>
                  onChange({ ...value, output_types: toggle(value.output_types, item) })
                }
              />
              {item}
            </label>
          ))}
        </div>
      </Field>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {(
          [
            ["tool_call", "工具调用"],
            ["reasoning", "推理"],
            ["attachment", "附件"],
            ["structured_output", "结构化输出"],
          ] as Array<[keyof ModelParameters, string]>
        ).map(([key, label]) => (
          <label key={key} className="flex items-center gap-1.5 text-2sm text-body">
            <Checkbox
              checked={value[key] === true}
              onCheckedChange={(checked) => onChange({ ...value, [key]: checked === true })}
            />
            {label}
          </label>
        ))}
      </div>
    </div>
  );
}

/** 抽屉分组标题：标题 + 未保存计数（09 原语）。 */
function DrawerSection({
  title,
  dirtyCount,
  description,
  children,
}: {
  title: string;
  dirtyCount: number;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section data-slot="drawer-section" className="space-y-3">
      {/* W8 票06：分组标题不换行——说明占剩余宽度并省略；未保存计数走固定槽（DirtyCountBadge），
          徽章出现/消失不改变标题行高度，抽屉内容不位移。 */}
      <div className="flex items-center gap-2 border-b border-border pb-2">
        <h3 className="shrink-0 text-sm font-semibold text-title">{title}</h3>
        {description ? (
          <span className="min-w-0 flex-1 truncate text-2xs text-faint" title={description}>
            {description}
          </span>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
        <DirtyCountBadge count={dirtyCount} />
      </div>
      {children}
    </section>
  );
}

/**
 * 上游模型编辑抽屉（ticket 11，替代旧的小弹窗）：
 * - 右侧满高 h-dvh；<sm 全宽，≥sm 宽 min(820px, 100vw-2rem)（W6 ticket 09 修掉 820px 固定宽度出屏）；
 *   内容区滚动、底部动作条固定；
 * - 分组：基本信息 / 能力与参数 / 价格 / 状态与冷却；启用开关随「保存」写入，冷却即时生效；
 * - 09 脏标记原语：字段级色条 + 未保存计数 + 底部摘要 + 恢复；保存是唯一主按钮（干净时中性禁用）；
 * - 冷却双模式互斥：单次生效禁周期、周期窗口生效禁单次，说明含阻塞规则与窗口结束时间，始终只有一个「解除」。
 */
export function UpstreamModelDrawer({
  initial,
  upstreams,
  canCost,
  onClose,
  onSaved,
}: {
  initial: UpstreamModel | null;
  /** 只用到 id/name（上游详情页的 UpstreamRow 也能直接传入）。 */
  upstreams: Array<Pick<Upstream, "id" | "name">>;
  canCost: boolean;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const qc = useQueryClient();
  const { can } = usePermissions();
  const canReadRules = can("availability:read");
  const { mode: timezone } = useTimezone();
  // W4-H：参数块来源徽章（manual / models.dev），随兑入结果与手改实时更新。
  const [paramsSource, setParamsSource] = useState<ModelParamsSource>(
    asParamsSource(initial?.params_source),
  );
  // W11：未命中 models.dev 时手动搜索并绑定条目（打开时预填的搜索词）。
  const [bindOpen, setBindOpen] = useState(false);
  const [bindQuery, setBindQuery] = useState("");
  const [reloadingLatest, setReloadingLatest] = useState(false);
  const formOfRow = (row: UpstreamModel | null): UpstreamFormState => {
    const cost = readCostFields(row);
    return {
      upstream_id: row?.upstream_id ?? upstreams[0]?.id ?? "",
      name: row?.name ?? "",
      model_type: row?.model_type ?? "chat",
      model_type_source: asModelTypeSource(row?.model_type_source),
      parameters: parametersOf(row ?? {}),
      cost_input_per_1m: cost.cost_input_per_1m ?? "",
      cost_output_per_1m: cost.cost_output_per_1m ?? "",
      markup: cost.markup ?? "1.0000",
    };
  };
  const initialForm = (): UpstreamFormState => formOfRow(initial);
  const [form, setForm] = useState<UpstreamFormState>(initialForm);
  // 基线=挂载时刻的表单（编辑态=服务端行，新建态=空白默认）；保存成功前的唯一真值。
  const [baseline, setBaseline] = useState<UpstreamFormState>(initialForm);
  // F08：异步回包可能晚于用户继续输入，合并时读取最新已提交渲染的表单/基线。
  const formRef = useRef<UpstreamFormState>(form);
  const baselineRef = useRef<UpstreamFormState>(baseline);
  formRef.current = form;
  baselineRef.current = baseline;
  const [adoptNotice, setAdoptNotice] = useState<UpstreamAdoptNotice | null>(null);
  const { dirtyFields, dirtyCount, isDirty, isDirtyField } = useDirtyFields(baseline, form, {
    equals: { parameters: sameJson },
  });
  const costInputError = canCost
    ? validateCostField(form.cost_input_per_1m, "输入成本").error
    : null;
  const costOutputError = canCost
    ? validateCostField(form.cost_output_per_1m, "输出成本").error
    : null;
  const markupError = canCost ? validateRequiredMarkupField(form.markup).error : null;
  const invalidReasons = [
    form.name.trim() === "" ? "请填写模型名" : null,
    initial === null && form.upstream_id === "" ? "请选择所属上游" : null,
    costInputError,
    costOutputError,
    markupError,
  ].filter((reason): reason is string => reason !== null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // 删除周期规则是破坏性动作：先确认再提交（与「放弃修改」同一种确认框）。
  const [pendingDeleteRule, setPendingDeleteRule] = useState<string | null>(null);
  // 冷却草稿（自定义时刻/原因/周期窗口）也算未保存：关闭时一并提示。
  const [cooldownDraftDirty, setCooldownDraftDirty] = useState(false);
  // 冷却保存成功后自增：让表单回默认值，已保存的窗口不再算未保存草稿。
  const [cooldownFormEpoch, setCooldownFormEpoch] = useState(0);
  const [cooldownMode, setCooldownMode] = useState<CooldownMode>("single");

  // 冷却数据：规则可读才预判互斥；不可读时面板降级，冲突交给后端 409 兜底。
  const rulesQuery = useAvailabilityRulesQuery(initial !== null && canReadRules);
  const rules = rulesQuery.data ?? [];
  // 抽屉打开期间行状态按 id 取详情（票 51）：启用/关闭/冷却后 invalidate 带回最新行与版本号。
  const liveQ = useQuery({
    queryKey: ["upstream-model", initial?.id ?? ""],
    queryFn: () => controlPlane.models.getUpstreamModel(initial?.id ?? ""),
    enabled: initial !== null,
  });
  const liveRow = initial === null ? null : (liveQ.data ?? initial);
  const cooldown = cooldownModeState({
    row: liveRow ?? { enabled: true },
    rules: canReadRules ? rules : null,
    scope: "upstream_model",
    scopeId: initial?.id ?? "",
    nowMs: Date.now(),
    formatDeadline: (ms) => formatDateTime(ms, timezone),
  });
  // 当前选中的模式不可用时自动切到可用模式（互斥提示仍常驻显示阻塞模式原因）。
  useEffect(() => {
    if (cooldownMode === "single" && cooldown.blockedSingle && !cooldown.blockedPeriodic)
      setCooldownMode("periodic");
    if (cooldownMode === "periodic" && cooldown.blockedPeriodic && !cooldown.blockedSingle)
      setCooldownMode("single");
  }, [cooldownMode, cooldown.blockedSingle, cooldown.blockedPeriodic]);

  const availability = useAvailabilityMutation("upstream");
  const refreshCooldown = () => {
    void qc.invalidateQueries({ queryKey: ["availability-rules"] });
    void qc.invalidateQueries({ queryKey: ["upstream-models"] });
    // 周期窗口是否生效是服务端算出的行投影（cooldown_until_ms）：规则增删后必须重取
    // 详情，否则面板停在「无冷却」，要关掉抽屉重开才刷新（单次冷却靠 PATCH 响应回填）。
    if (initial !== null) {
      void qc.invalidateQueries({ queryKey: ["upstream-model", initial.id] });
    }
  };
  const setSingleCooldown = (deadline: number, note: string) => {
    if (initial === null) return;
    availability.mutate(
      {
        id: initial.id,
        action: "cooldown",
        cooldown_until_ms: deadline,
        note,
        ...(liveRow?.version !== undefined ? { version: liveRow.version } : {}),
      },
      {
        onSuccess: () => {
          refreshCooldown();
          setCooldownFormEpoch((epoch) => epoch + 1);
        },
      },
    );
  };
  const createPeriodic = useMutation({
    mutationFn: (input: PeriodicCooldownInput) => {
      if (initial === null) throw new Error("先保存上游模型，再设置周期冷却");
      return controlPlane.models.createRule({
        kind: "cooldown",
        scope: "upstream_model",
        scope_id: initial.id,
        ...input,
      });
    },
    onSuccess: () => {
      announceSaveApplied("周期冷却已设置");
      refreshCooldown();
      setCooldownFormEpoch((epoch) => epoch + 1);
    },
    onError: (e: Error) => announceSaveFailed(e, conflictDescription(e, timezone)),
  });
  const removePeriodic = useMutation({
    mutationFn: (ruleId: string) => controlPlane.models.removeRule(ruleId),
    onSuccess: () => {
      announceSaveApplied("周期冷却规则已删除，已从规则列表移除");
      refreshCooldown();
    },
    onError: (e: Error) => announceSaveFailed(e),
  });
  const releaseCooldown = () => {
    if (initial === null) return;
    availability.mutate({
      id: initial.id,
      action: "release",
      ...(liveRow?.version !== undefined ? { version: liveRow.version } : {}),
    });
  };

  const requestClose = () => {
    if (isDirty || cooldownDraftDirty) setConfirmDiscard(true);
    else onClose();
  };
  /**
   * 兑入/绑定成功后：服务端行只推进基线，按三方合并保留请求期间继续编辑的草稿（F08）。
   * 本地改过且与服务端补齐值不同的字段保留并显式提示核对；不静默覆盖、也不把草稿误当已保存。
   */
  const applyAdoptedRow = (row: UpstreamModel) => {
    const rebased = rebaseUpstreamFormAfterAdopt({
      baseline: baselineRef.current,
      draft: formRef.current,
      server: formOfRow(row),
      paramsSource,
      serverParamsSource: asParamsSource(row.params_source),
    });
    formRef.current = rebased.form;
    baselineRef.current = rebased.baseline;
    setForm(rebased.form);
    setBaseline(rebased.baseline);
    setParamsSource(rebased.paramsSource);
    setAdoptNotice(rebased.notice);
    if (initial !== null) qc.setQueryData(["upstream-model", initial.id], row);
    return rebased.notice;
  };
  const save = useMutation({
    mutationFn: () => {
      if (invalidReasons.length > 0) {
        return Promise.reject(new Error("先修正表单校验问题：" + invalidReasons.join("；")));
      }
      const body: Record<string, unknown> = {
        name: form.name.trim(),
        model_type: form.model_type,
        model_type_source: form.model_type_source,
        parameters: form.parameters,
      };
      if (canCost) {
        body.cost_input_per_1m =
          form.cost_input_per_1m.trim() === "" ? null : form.cost_input_per_1m.trim();
        body.cost_output_per_1m =
          form.cost_output_per_1m.trim() === "" ? null : form.cost_output_per_1m.trim();
        // 空倍率已是必填校验错误；凡可提交都显式带 markup，不再出现「脏计数算了、请求却省略」的假保存。
        body.markup = form.markup.trim();
      }
      if (initial !== null) {
        if (liveRow?.version !== undefined) body.version = liveRow.version;
        return controlPlane.models.updateUpstreamModel(initial.id, body);
      }
      return controlPlane.models.createUpstreamModel({
        ...body,
        upstream_id: form.upstream_id,
      } as UpstreamModelCreate);
    },
    onSuccess: (saved) => {
      announceSaveApplied(
        initial !== null ? "上游模型已更新，基座网关已确认" : "上游模型已登记，已下发",
      );
      if (initial !== null) qc.setQueryData(["upstream-model", initial.id], saved);
      void qc.invalidateQueries({ queryKey: ["upstream-models"] });
      onSaved?.();
      onClose();
    },
    onError: (e: Error) => announceSaveFailed(e),
  });
  // W4-H：从 models.dev 兑入——只填空键（0/False/默认单模态/未定价），手改永不覆盖；
  // 成功后取回最新行回填表单并更新来源徽章（兑入已落库，基线随之前移）。
  const adopt = useMutation({
    mutationFn: async () => {
      if (initial === null) throw new Error("新模型请先保存后再兑入");
      const result = await controlPlane.models.adoptModelsDev(initial.id);
      // 票 51：按 id 取回兑入后的最新行，不再用名称搜索猜同一行。
      const row = await controlPlane.models.getUpstreamModel(initial.id);
      return { result, row };
    },
    onSuccess: ({ result, row }) => {
      if (!result.matched) {
        // W11：未命中不再只报错——直接打开「手动指定条目」弹窗，带上可用的搜索词。
        if (result.status === "binding-missing") {
          toast.warning("绑定的 models.dev 条目已不存在", {
            description: "快照里找不到 " + (result.model || "该条目") + "，请重新选择目标条目",
          });
          setBindQuery(result.model ?? "");
        } else {
          toast.info("未命中 models.dev", {
            description: "可手动搜索并绑定正确的条目（厂商常改标准模型名）",
          });
          setBindQuery(basenameOf(form.name));
        }
        setBindOpen(true);
        return;
      }
      const notice = row ? applyAdoptedRow(row) : null;
      const summary = adoptSummary(result);
      const keptNote =
        notice === null
          ? ""
          : notice.conflict
            ? "；服务端补齐与你的手改冲突，已保留本地草稿，请核对抽屉内提示"
            : "；你在等待期间的手改已保留为草稿，请核对抽屉内提示";
      if ((result.filled ?? []).length > 0)
        toast.success(summary.title, { description: summary.description + keptNote });
      else toast.info(summary.title, { description: summary.description + keptNote });
      void qc.invalidateQueries({ queryKey: ["upstream-models"] });
      onSaved?.();
    },
    onError: (e: Error) =>
      toast.error("兑入失败", {
        description: e.message,
        action: { label: "重试", onClick: () => adopt.mutate() },
      }),
  });
  // W11：手动绑定后接口只回兑入结果，行仍需按 id 取回并回填；来源徽章与绑定行随之刷新。
  const handleBound = (result: AdoptModelsDevResult) => {
    if (initial === null) return;
    void controlPlane.models
      .getUpstreamModel(initial.id)
      .then((row) => {
        const notice = applyAdoptedRow(row);
        const summary = adoptSummary(result);
        const keptNote =
          notice === null
            ? ""
            : notice.conflict
              ? "；服务端补齐与你的手改冲突，已保留本地草稿，请核对抽屉内提示"
              : "；你在等待期间的手改已保留为草稿，请核对抽屉内提示";
        if ((result.filled ?? []).length > 0)
          toast.success(summary.title + "（已绑定）", {
            description: summary.description + keptNote,
          });
        else
          toast.info("已绑定 models.dev 条目", {
            description: "没有需要兑入的空键" + keptNote,
          });
        void qc.invalidateQueries({ queryKey: ["upstream-models"] });
        onSaved?.();
      })
      .catch((error: Error) =>
        toast.error("绑定成功但回填失败", {
          description: error.message,
          action: { label: "重试", onClick: () => handleBound(result) },
        }),
      );
  };
  const unbind = useMutation({
    mutationFn: async () => {
      if (initial === null) throw new Error("新模型还没有绑定");
      return controlPlane.models.clearModelsDevBinding(initial.id);
    },
    onSuccess: (row) => {
      if (initial !== null) qc.setQueryData(["upstream-model", initial.id], row);
      toast.success("已解除 models.dev 绑定", { description: "之后的兑入回到按模型名匹配" });
      void qc.invalidateQueries({ queryKey: ["upstream-models"] });
    },
    onError: (error: Error) =>
      toast.error("解除绑定失败", {
        description: error.message,
        action: { label: "重试", onClick: () => unbind.mutate() },
      }),
  });
  /** 409 后按 id 重新取最新行：保留已填内容直到用户点「加载最新内容」。 */
  const reloadLatest = () => {
    if (initial === null) return;
    setReloadingLatest(true);
    void reloadLatestRow(
      () => loadUpstreamModelLatest(initial.id),
      (row) => {
        qc.setQueryData(["upstream-model", initial.id], row);
        const next = formOfRow(row);
        setForm(next);
        setBaseline(next);
        setParamsSource(asParamsSource(row.params_source));
        save.reset();
        availability.reset();
      },
    ).finally(() => setReloadingLatest(false));
  };
  const invalid = invalidReasons.length > 0;
  const resetField = <K extends keyof UpstreamFormState>(key: K) => {
    setForm({ ...form, [key]: baseline[key] });
    // 用户已主动撤销字段草稿，旧的保留/冲突提示不再适用，避免停留在过期状态。
    setAdoptNotice(null);
  };
  const resetAll = () => {
    setForm(baseline);
    setAdoptNotice(null);
  };
  const patchParameters = (next: ModelParameters) => {
    // 抽屉内的人工编辑即时摘掉 models.dev 徽章（服务端以实际是否改动为准）。
    setParamsSource("manual");
    setForm({ ...form, parameters: next });
  };
  const basicDirtyCount = (
    ["upstream_id", "name", "model_type", "model_type_source"] as const
  ).filter((key) => dirtyFields.has(key)).length;
  const capabilityDirtyCount = isDirtyField("parameters") ? 1 : 0;
  const priceDirtyCount = (["cost_input_per_1m", "cost_output_per_1m", "markup"] as const).filter(
    (key) => dirtyFields.has(key),
  ).length;
  const upstreamName = upstreams.find((item) => item.id === form.upstream_id)?.name ?? "-";
  const statusBadge =
    liveRow !== null ? (
      <StatusBadge tone={availabilityTone(liveRow)}>{availabilityText(liveRow)}</StatusBadge>
    ) : (
      <StatusBadge tone="neutral">未保存</StatusBadge>
    );

  return (
    <>
      <Sheet
        open
        onOpenChange={(v) => {
          if (!v) requestClose();
        }}
      >
        <SheetContent
          side="right"
          data-slot="upstream-model-drawer"
          className="h-dvh w-full gap-0 border-l p-0 sm:w-[min(820px,calc(100vw-2rem))] sm:min-w-0 sm:max-w-[calc(100vw-2rem)]"
        >
          <SheetHeader className="shrink-0 space-y-1 border-b border-border px-4 py-4 pr-14 sm:pl-6 sm:pr-14">
            <SheetTitle>{initial !== null ? "编辑上游模型" : "登记上游模型"}</SheetTitle>
            <SheetDescription>
              {initial !== null
                ? `${form.name.trim() || "未命名模型"} · 上游渠道 ${upstreamName}`
                : "填写基本信息、能力与价格；保存后可在同一抽屉管理状态与冷却"}
            </SheetDescription>
          </SheetHeader>
          <SheetBody className="min-h-0 space-y-6 px-4 py-4 sm:px-6">
            {/* 表单顶部必填说明（规范 12）：必填项是「所属上游/模型名/输入类型/输出类型」，星号见各标签。 */}
            <RequiredFieldsNote />
            {adoptNotice !== null ? (
              <Alert
                variant={adoptNotice.conflict ? "warning" : "info"}
                data-slot="upstream-adopt-draft-notice"
              >
                <AlertDescription>{adoptNotice.message}</AlertDescription>
              </Alert>
            ) : null}
            <DrawerSection title="基本信息" dirtyCount={basicDirtyCount}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <DirtyField
                  dirty={isDirtyField("upstream_id")}
                  onReset={() => resetField("upstream_id")}
                >
                  <Field label="所属上游" required htmlFor="upstream-model-upstream">
                    <Select
                      value={form.upstream_id}
                      disabled={initial !== null}
                      onValueChange={(v) => setForm({ ...form, upstream_id: v })}
                    >
                      <SelectTrigger id="upstream-model-upstream">
                        <SelectValue placeholder="选择上游" />
                      </SelectTrigger>
                      <SelectContent>
                        {upstreams.map((u) => (
                          <SelectItem key={u.id} value={u.id}>
                            {u.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </DirtyField>
                <DirtyField dirty={isDirtyField("name")} onReset={() => resetField("name")}>
                  <Field label="模型名" required>
                    <Input
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="如 glm-5.3"
                      className="font-mono"
                    />
                  </Field>
                </DirtyField>
                <DirtyField
                  dirty={isDirtyField("model_type")}
                  onReset={() => resetField("model_type")}
                >
                  <Field label="类型" htmlFor="upstream-model-type">
                    <Select
                      value={form.model_type}
                      onValueChange={(v) => setForm({ ...form, model_type: v })}
                    >
                      <SelectTrigger id="upstream-model-type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {MODEL_TYPES.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </DirtyField>
                <DirtyField
                  dirty={isDirtyField("model_type_source")}
                  onReset={() => resetField("model_type_source")}
                >
                  <Field
                    label="类型来源"
                    hint="旧系统 default / upstream / manual"
                    htmlFor="upstream-model-type-source"
                  >
                    <Select
                      value={form.model_type_source}
                      onValueChange={(v) =>
                        setForm({ ...form, model_type_source: v as ModelTypeSource })
                      }
                    >
                      <SelectTrigger id="upstream-model-type-source">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(TYPE_SOURCE_LABELS) as ModelTypeSource[]).map((key) => (
                          <SelectItem key={key} value={key}>
                            {TYPE_SOURCE_LABELS[key]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </DirtyField>
              </div>
            </DrawerSection>

            <DrawerSection title="能力与参数" dirtyCount={capabilityDirtyCount}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={paramsSource === "models.dev" ? "info" : "neutral"}>
                  {paramsSource === "models.dev" ? "来源 models.dev" : "来源 手动"}
                </Badge>
                {initial !== null ? (
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2 text-2xs"
                      disabled={!canCost}
                      title={
                        !canCost
                          ? "手动绑定会写入进价，需要成本查看权限。"
                          : "按名称匹配不准时，手动搜索本地快照并绑定目标条目"
                      }
                      aria-describedby={!canCost ? "modelsdev-cost-permission-reason" : undefined}
                      onClick={() => {
                        if (!canCost) return;
                        setBindQuery(basenameOf(form.name));
                        setBindOpen(true);
                      }}
                    >
                      手动指定条目
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2 text-2xs"
                      disabled={!canCost || adopt.isPending}
                      title={
                        !canCost
                          ? "从 models.dev 兑入会写入进价，需要成本查看权限。"
                          : "从本地快照匹配能力与价格，不联网；只有本地还没有快照时才拉取一次"
                      }
                      aria-describedby={!canCost ? "modelsdev-cost-permission-reason" : undefined}
                      onClick={() => {
                        if (canCost) adopt.mutate();
                      }}
                    >
                      {adopt.isPending ? "兑入中…" : "从 models.dev 兑入"}
                    </Button>
                  </div>
                ) : null}
              </div>
              {!canCost && initial !== null ? (
                <p id="modelsdev-cost-permission-reason" className="text-2xs text-faint">
                  从 models.dev
                  兑入或手动绑定会写入进价，需要成本查看权限；当前账号仍可解除已绑定条目。
                </p>
              ) : null}
              {liveRow?.modelsdev_provider || liveRow?.modelsdev_model ? (
                <div className="flex flex-wrap items-center gap-2 text-2xs text-faint">
                  <span>
                    已绑定 models.dev：
                    <span className="ml-1 font-mono text-body">
                      {liveRow?.modelsdev_provider || "?"} / {liveRow?.modelsdev_model || "?"}
                    </span>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5 text-2xs"
                    disabled={unbind.isPending}
                    onClick={() => unbind.mutate()}
                  >
                    解除绑定
                  </Button>
                </div>
              ) : null}
              <p className="text-2xs text-faint">
                旧系统 channel_models.parameters：两态布尔全量写入，0
                表示未声明；兑入只填空键，手改值永不覆盖。
              </p>
              <DirtyField
                dirty={isDirtyField("parameters")}
                onReset={() => resetField("parameters")}
              >
                <ParameterFields value={form.parameters} onChange={patchParameters} />
              </DirtyField>
            </DrawerSection>

            <DrawerSection
              title="价格"
              dirtyCount={canCost ? priceDirtyCount : 0}
              description="有成本查看权限才可见"
            >
              {canCost ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <DirtyField
                    dirty={isDirtyField("cost_input_per_1m")}
                    onReset={() => resetField("cost_input_per_1m")}
                  >
                    <Field
                      label="输入成本 / 1M"
                      hint="元，留空 = 未定价"
                      htmlFor="upstream-model-cost-input"
                    >
                      <Input
                        id="upstream-model-cost-input"
                        value={form.cost_input_per_1m}
                        onChange={(e) => setForm({ ...form, cost_input_per_1m: e.target.value })}
                        placeholder="如 2.0000"
                        aria-invalid={costInputError !== null || undefined}
                        aria-describedby={
                          costInputError !== null ? "upstream-model-cost-input-error" : undefined
                        }
                        className="tnum"
                      />
                    </Field>
                    {costInputError !== null ? (
                      <p
                        id="upstream-model-cost-input-error"
                        role="alert"
                        className="text-2xs text-danger-text"
                      >
                        {costInputError}
                      </p>
                    ) : null}
                  </DirtyField>
                  <DirtyField
                    dirty={isDirtyField("cost_output_per_1m")}
                    onReset={() => resetField("cost_output_per_1m")}
                  >
                    <Field
                      label="输出成本 / 1M"
                      hint="元，留空 = 未定价"
                      htmlFor="upstream-model-cost-output"
                    >
                      <Input
                        id="upstream-model-cost-output"
                        value={form.cost_output_per_1m}
                        onChange={(e) => setForm({ ...form, cost_output_per_1m: e.target.value })}
                        placeholder="如 8.0000"
                        aria-invalid={costOutputError !== null || undefined}
                        aria-describedby={
                          costOutputError !== null ? "upstream-model-cost-output-error" : undefined
                        }
                        className="tnum"
                      />
                    </Field>
                    {costOutputError !== null ? (
                      <p
                        id="upstream-model-cost-output-error"
                        role="alert"
                        className="text-2xs text-danger-text"
                      >
                        {costOutputError}
                      </p>
                    ) : null}
                  </DirtyField>
                  <DirtyField dirty={isDirtyField("markup")} onReset={() => resetField("markup")}>
                    <Field
                      label="倍率"
                      hint="0.00005 至 100，如 1.2000 = 1.2 倍"
                      htmlFor="upstream-model-markup"
                    >
                      <Input
                        id="upstream-model-markup"
                        value={form.markup}
                        onChange={(e) => setForm({ ...form, markup: e.target.value })}
                        placeholder="1.0000"
                        aria-invalid={markupError !== null || undefined}
                        aria-describedby={
                          markupError !== null ? "upstream-model-markup-error" : undefined
                        }
                        className="tnum"
                      />
                    </Field>
                    {markupError !== null ? (
                      <p
                        id="upstream-model-markup-error"
                        role="alert"
                        className="text-2xs text-danger-text"
                      >
                        {markupError}
                      </p>
                    ) : null}
                  </DirtyField>
                </div>
              ) : (
                <p className="text-2xs text-faint">
                  成本与倍率需要成本查看权限；当前账号不可见也不可改。
                </p>
              )}
            </DrawerSection>

            <DrawerSection
              title="状态与冷却"
              dirtyCount={0}
              description="启用/关闭与冷却即时生效，不随「保存」写入"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-2/40 px-3 py-2">
                <span className="flex flex-wrap items-center gap-2 text-2sm text-body">
                  当前状态 {statusBadge}
                  <span className="text-2xs text-faint">
                    {liveRow === null
                      ? "保存后可在这里启用/关闭与设置冷却"
                      : "关闭是人工长期措施；启用会同时清掉冷却（周期窗口内仅跳过当前窗口）"}
                  </span>
                </span>
                {liveRow !== null ? (
                  <ActionButton
                    action={liveRow.enabled ? "disable" : "enable"}
                    variant="secondary"
                    size="sm"
                    disabled={availability.isPending}
                    onClick={() =>
                      availability.mutate({
                        id: liveRow.id,
                        action: liveRow.enabled ? "disable" : "enable",
                        ...(liveRow.version !== undefined ? { version: liveRow.version } : {}),
                      })
                    }
                  >
                    {liveRow.enabled ? "关闭" : "启用"}
                  </ActionButton>
                ) : null}
              </div>
              {initial !== null ? (
                <CooldownControlPanel
                  state={cooldown}
                  mode={cooldownMode}
                  onModeChange={setCooldownMode}
                  pending={
                    availability.isPending || createPeriodic.isPending || removePeriodic.isPending
                  }
                  onRelease={releaseCooldown}
                  rulesUnavailable={!canReadRules}
                  singleForm={
                    <SingleCooldownFields
                      pending={availability.isPending}
                      onSubmit={setSingleCooldown}
                      onDirtyChange={setCooldownDraftDirty}
                      resetSignal={cooldownFormEpoch}
                    />
                  }
                  periodicForm={
                    <PeriodicCooldownFields
                      scope="upstream_model"
                      scopeId={initial.id}
                      rules={rules}
                      pending={createPeriodic.isPending || removePeriodic.isPending}
                      onSubmit={(input) => createPeriodic.mutate(input)}
                      onRemoveRule={setPendingDeleteRule}
                      onDirtyChange={setCooldownDraftDirty}
                      resetSignal={cooldownFormEpoch}
                    />
                  }
                />
              ) : (
                <p className="text-2xs text-faint">
                  新建模型保存后，才能在这里设置启用/关闭与冷却。
                </p>
              )}
            </DrawerSection>
          </SheetBody>
          <div className="shrink-0 border-t border-border bg-surface px-4 py-3 sm:px-6">
            <div className="mb-3 space-y-2">
              <SaveSlowHint pending={save.isPending} />
              <ConflictNotice
                error={save.error ?? availability.error}
                onReload={reloadLatest}
                reloading={reloadingLatest || liveQ.isFetching}
              />
            </div>
            {!canCost ? (
              <p role="alert" className="mb-2 text-2xs text-faint">
                保存上游模型需要成本查看权限；当前账号可查看其他字段或解除绑定，但不能保存修改。
              </p>
            ) : invalid ? (
              <p role="alert" className="mb-2 text-2xs text-danger-text">
                暂不可保存：{invalidReasons.join("；")}。修正后「保存」按钮才可用。
              </p>
            ) : null}
            <DirtyFooter
              count={dirtyCount}
              onResetAll={resetAll}
              saving={save.isPending}
              className="static mx-0 mt-0 border-t-0 px-0 pb-0 pt-0"
            >
              <Button
                variant="secondary"
                size="md"
                disabled={save.isPending}
                onClick={requestClose}
              >
                取消
              </Button>
              <DirtySaveButton
                size="md"
                dirty={isDirty}
                pending={save.isPending}
                savingLabel={SAVE_PENDING_LABEL}
                disabled={invalid || !canCost}
                onClick={() => save.mutate()}
              >
                保存
              </DirtySaveButton>
            </DirtyFooter>
          </div>
        </SheetContent>
      </Sheet>
      {confirmDiscard ? (
        <ConfirmDialog
          open
          onOpenChange={(v) => {
            if (!v) setConfirmDiscard(false);
          }}
          title="放弃修改？"
          description="抽屉内已改的模型字段（含能力参数、价格、冷却草稿）不会写入，关闭后将丢失。"
          confirmLabel="放弃修改"
          destructive
          onConfirm={() => {
            setConfirmDiscard(false);
            onClose();
          }}
        />
      ) : null}
      {pendingDeleteRule !== null ? (
        <ConfirmDialog
          open
          onOpenChange={(v) => {
            if (!v) setPendingDeleteRule(null);
          }}
          title="删除这条周期冷却规则？"
          description="删除后该时间窗不再生效；已生效的窗口也会立即解除，对象恢复参与路由。"
          confirmLabel="删除规则"
          destructive
          onConfirm={() => {
            const ruleId = pendingDeleteRule;
            setPendingDeleteRule(null);
            removePeriodic.mutate(ruleId);
          }}
        />
      ) : null}
      {initial !== null ? (
        <ModelsDevBindDialog
          open={bindOpen && canCost}
          onOpenChange={setBindOpen}
          modelId={initial.id}
          initialQuery={bindQuery}
          currentProvider={liveRow?.modelsdev_provider}
          currentModel={liveRow?.modelsdev_model}
          onBound={handleBound}
        />
      ) : null}
    </>
  );
}
