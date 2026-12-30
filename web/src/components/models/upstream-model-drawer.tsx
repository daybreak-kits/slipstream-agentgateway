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
  adoptDraftNote,
  adoptSummary,
  mergeModelsDevDraft,
  proposedFormFromPreview,
  type UpstreamAdoptNotice,
  type UpstreamFormField,
  type UpstreamFormState,
} from "@/components/models/upstream-model-adopt";
import {
  buildUpstreamModelSaveBody,
  resetUpstreamFormField,
  upstreamFormErrors,
  upstreamFormOfRow,
  upstreamInvalidReasons,
  upstreamPriceDirtyCount,
  type UpstreamPriceKey,
} from "@/components/models/upstream-model-form";
import { UpstreamModelPriceFields } from "@/components/models/upstream-model-price-fields";
import {
  asParamsSource,
  MODEL_TYPES,
  toInt,
  toggleReasoningLevel,
  TYPE_SOURCE_LABELS,
} from "@/components/models/model-vocab";
import { ActionButton } from "@/components/ui/action-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { isUncertainWriteError } from "@/lib/control-plane/errors";
import { loadUpstreamModelLatest, reloadLatestRow } from "@/lib/control-plane/latest-row";
import {
  SAVE_PENDING_LABEL,
  SAVE_UNCERTAIN_TEXT,
  SAVE_UNCERTAIN_TITLE,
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
import { controlPlane } from "@/lib/control-plane";
import { sameJson } from "@/lib/dirty-fields";
import { REASONING_LEVELS, REASONING_LEVEL_LABELS } from "@/lib/chat";
import { formatDateTime, useTimezone } from "@/lib/time";
import { useDirtyFields } from "@/lib/use-dirty-fields";
import { usePermissions } from "@/lib/permissions";
import type {
  ModelParameters,
  ModelParamsSource,
  ModelsDevDraftOut,
  ModelTypeSource,
  Upstream,
  UpstreamModel,
} from "@/types";

const INPUT_TYPES = ["text", "image", "audio", "video", "file"] as const;
const OUTPUT_TYPES = ["text", "image", "audio", "embedding"] as const;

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
  // W4-H：参数块来源徽章（manual / models.dev），随预览建议或人工编辑更新；只属于本地草稿。
  const [paramsSource, setParamsSource] = useState<ModelParamsSource>(
    asParamsSource(initial?.params_source),
  );
  const [savedParamsSource, setSavedParamsSource] = useState<ModelParamsSource>(
    asParamsSource(initial?.params_source),
  );
  const paramsSourceRef = useRef<ModelParamsSource>(paramsSource);
  paramsSourceRef.current = paramsSource;
  // W11：models.dev 绑定也是草稿——预览/解除只改本地状态，点保存才随 PATCH 持久化。
  const initialBinding = () => ({
    provider: initial?.modelsdev_provider ?? "",
    model: initial?.modelsdev_model ?? "",
  });
  const [binding, setBinding] = useState(initialBinding);
  const [savedBinding, setSavedBinding] = useState(initialBinding);
  const bindingRef = useRef(binding);
  bindingRef.current = binding;
  const bindingDirty =
    binding.provider !== savedBinding.provider || binding.model !== savedBinding.model;
  // 未命中 models.dev 时手动搜索并选取条目（打开时预填的搜索词）。
  const [bindOpen, setBindOpen] = useState(false);
  const [bindQuery, setBindQuery] = useState("");
  const [reloadingLatest, setReloadingLatest] = useState(false);
  const [saveUncertain, setSaveUncertain] = useState(false);
  const [verifyingSave, setVerifyingSave] = useState(false);
  const formOfRow = (row: UpstreamModel | null): UpstreamFormState =>
    upstreamFormOfRow(row, upstreams[0]?.id ?? "");
  const initialForm = (): UpstreamFormState => formOfRow(initial);
  const [form, setForm] = useState<UpstreamFormState>(initialForm);
  // 基线=挂载时刻的已保存表单；预览建议只改 form，绝不推进 baseline，故保存按钮与离开守卫保持脏态。
  const [baseline, setBaseline] = useState<UpstreamFormState>(initialForm);
  // 预览回包可能晚于用户继续输入，合并时读取最新已提交渲染的草稿/基线。
  const formRef = useRef<UpstreamFormState>(form);
  const baselineRef = useRef<UpstreamFormState>(baseline);
  formRef.current = form;
  baselineRef.current = baseline;
  // 只记录用户亲手改过的字段/参数键：之前由预览填入的值可在下次换候选时更新，
  // 手改值（即使恰好改回已保存基线或与上次建议相同）绝不被后续预览覆盖。
  const manualFieldsRef = useRef<Set<UpstreamFormField>>(new Set());
  const manualParameterKeysRef = useRef<Set<keyof ModelParameters>>(new Set());
  const [adoptNotice, setAdoptNotice] = useState<UpstreamAdoptNotice | null>(null);
  const {
    dirtyFields,
    dirtyCount: formDirtyCount,
    isDirty: formIsDirty,
    isDirtyField,
  } = useDirtyFields(baseline, form, {
    equals: { parameters: sameJson },
  });
  const dirtyCount = formDirtyCount + (bindingDirty ? 1 : 0);
  const isDirty = formIsDirty || bindingDirty;
  const priceErrors = upstreamFormErrors(form, canCost);
  const invalidReasons = upstreamInvalidReasons({ initial, form, canCost });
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
   * 只把只读预览建议合入本地草稿：不更新 Query 缓存、不推进 baseline、不触发 onSaved。
   * requested 为 null 表示用户刚在弹窗里明确选择条目；否则仅当绑定未被并发修改时采纳响应值。
   */
  const applyPreview = (
    preview: ModelsDevDraftOut,
    requested: { provider: string; model: string } | null,
  ): { notice: UpstreamAdoptNotice | null; draftChanged: boolean; bindingChanged: boolean } => {
    const draft = formRef.current;
    const merged = mergeModelsDevDraft({
      baseline: baselineRef.current,
      draft,
      proposal: proposedFormFromPreview(draft, preview),
      manualFields: manualFieldsRef.current,
      manualParameterKeys: manualParameterKeysRef.current,
      paramsSource: paramsSourceRef.current,
      proposalParamsSource: asParamsSource(preview.params_source),
    });
    let bindingChanged = false;
    const bindingStillRequested =
      requested === null ||
      (bindingRef.current.provider === requested.provider &&
        bindingRef.current.model === requested.model);
    if (bindingStillRequested) {
      const nextBinding = {
        provider: preview.modelsdev_provider ?? "",
        model: preview.modelsdev_model ?? "",
      };
      bindingChanged =
        nextBinding.provider !== bindingRef.current.provider ||
        nextBinding.model !== bindingRef.current.model;
      if (bindingChanged) {
        bindingRef.current = nextBinding;
        setBinding(nextBinding);
      }
    }
    formRef.current = merged.form;
    paramsSourceRef.current = merged.paramsSource;
    setForm(merged.form);
    setParamsSource(merged.paramsSource);
    setAdoptNotice(merged.notice);
    return {
      notice: merged.notice,
      draftChanged: merged.draftChanged || bindingChanged,
      bindingChanged,
    };
  };
  const notifyPreview = (
    preview: ModelsDevDraftOut,
    applied: {
      notice: UpstreamAdoptNotice | null;
      draftChanged: boolean;
      bindingChanged: boolean;
    },
  ) => {
    const summary = adoptSummary(preview);
    if (!applied.draftChanged) {
      toast.info("草稿未改动", {
        description:
          applied.notice?.message ??
          (summary.description || "没有可填入草稿的空项") +
            "；服务端数据未改动。",
      });
      return;
    }
    const description = [summary.description, adoptDraftNote(applied.notice, true).replace(/^；/, "")]
      .filter(Boolean)
      .join("；");
    const title =
      summary.title === "没有可填入草稿的建议" && applied.bindingChanged
        ? "绑定已选入本地草稿"
        : summary.title;
    toast.success(title, { description });
  };
  const save = useMutation({
    mutationFn: () => {
      if (invalidReasons.length > 0) {
        return Promise.reject(new Error("先修正表单校验问题：" + invalidReasons.join("；")));
      }
      if (!canCost) {
        return Promise.reject(new Error("保存上游模型需要成本查看权限"));
      }
      const request = buildUpstreamModelSaveBody({
        initial,
        form,
        dirtyFields,
        canCost,
        version: liveRow?.version,
        paramsSource,
        binding,
        bindingDirty,
      });
      if (request.method === "update") {
        if (initial === null) return Promise.reject(new Error("缺少上游模型，无法保存更新"));
        return controlPlane.models.updateUpstreamModel(initial.id, request.body);
      }
      return controlPlane.models.createUpstreamModel(request.body);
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
    onError: (e: Error) => {
      announceSaveFailed(e);
      // FB-04 / ERR-03：超时、断网、响应丢失可能已写入；锁定重复提交直到刷新核对。
      if (isUncertainWriteError(e)) setSaveUncertain(true);
    },
  });
  /** 核对不确定保存：以服务端最新行为基线，保留当前表单草稿，避免核对时丢掉用户输入。 */
  const verifyUncertainSave = async () => {
    if (initial === null) return;
    setVerifyingSave(true);
    try {
      const row = await loadUpstreamModelLatest(initial.id);
      qc.setQueryData(["upstream-model", initial.id], row);
      const next = formOfRow(row);
      baselineRef.current = next;
      setBaseline(next);
      setSavedParamsSource(asParamsSource(row.params_source));
      setSavedBinding({ provider: row.modelsdev_provider, model: row.modelsdev_model });
      save.reset();
      setSaveUncertain(false);
      toast.success("已刷新核对", {
        description: "已拉取服务端基线；本地草稿仍保留，如与服务端不同可确认后再次保存。",
      });
    } catch (error) {
      toast.error("核对失败，保存仍锁定", {
        description: (error as Error).message + "；请稍后重试或关闭抽屉刷新列表核对。",
      });
    } finally {
      setVerifyingSave(false);
    }
  };
  // 只读预览：把本地绑定状态（含尚未保存的手动选择或解绑）交给后端计算建议，不写库。
  // 只有下方 save.mutate 的 PATCH 才持久化参数、价格、来源与绑定。
  const adopt = useMutation({
    mutationFn: async () => {
      if (initial === null) throw new Error("新模型请先保存后再兑入");
      const requested = { provider: bindingRef.current.provider, model: bindingRef.current.model };
      const preview = await controlPlane.models.previewModelsDevDraft(initial.id, requested);
      return { preview, requested };
    },
    onSuccess: ({ preview, requested }) => {
      if (!preview.matched) {
        // 未命中不写库：直接打开手动选择弹窗，带上可用的搜索词。
        if (preview.status === "binding-missing") {
          toast.warning("绑定的 models.dev 条目已不存在", {
            description: "快照里找不到 " + (preview.model || "该条目") + "，请重新选择目标条目",
          });
          setBindQuery(preview.model ?? "");
        } else {
          toast.info("未命中 models.dev", {
            description: "可手动搜索并选择正确的条目（厂商常改标准模型名）",
          });
          setBindQuery(basenameOf(formRef.current.name));
        }
        setBindOpen(true);
        return;
      }
      notifyPreview(preview, applyPreview(preview, requested));
    },
    onError: (e: Error) =>
      toast.error("读取 models.dev 草稿建议失败", {
        description: e.message + "；草稿及服务端数据均未改动。",
        action: { label: "重试", onClick: () => adopt.mutate() },
      }),
  });
  // 手动选条目的响应同样只是预览：填入本地草稿和待保存绑定，不落库、不刷新列表。
  const handlePreview = (preview: ModelsDevDraftOut) => {
    notifyPreview(preview, applyPreview(preview, null));
  };
  const unbindDraft = () => {
    const cleared = { provider: "", model: "" };
    bindingRef.current = cleared;
    setBinding(cleared);
    setAdoptNotice(null);
    toast.info("已从草稿解除 models.dev 绑定", {
      description: "尚未保存；点「保存」后才生效，取消或关闭不会改动服务端。",
    });
  };
  /** 409 后按 id 重新取最新行：保留已填内容直到用户点「加载最新内容」。 */
  const reloadLatest = () => {
    if (initial === null) return;
    setReloadingLatest(true);
    void reloadLatestRow(
      () => loadUpstreamModelLatest(initial.id),
      (row) => {
        qc.setQueryData(["upstream-model", initial.id], row);
        const next = formOfRow(row);
        formRef.current = next;
        baselineRef.current = next;
        paramsSourceRef.current = asParamsSource(row.params_source);
        bindingRef.current = { provider: row.modelsdev_provider, model: row.modelsdev_model };
        setForm(next);
        setBaseline(next);
        setParamsSource(paramsSourceRef.current);
        setSavedParamsSource(paramsSourceRef.current);
        setBinding(bindingRef.current);
        setSavedBinding(bindingRef.current);
        manualFieldsRef.current.clear();
        manualParameterKeysRef.current.clear();
        setAdoptNotice(null);
        save.reset();
        availability.reset();
      },
    ).finally(() => setReloadingLatest(false));
  };
  const invalid = invalidReasons.length > 0;
  const resetField = <K extends keyof UpstreamFormState>(key: K) => {
    const next = resetUpstreamFormField(form, baseline, key);
    formRef.current = next;
    setForm(next);
    manualFieldsRef.current.delete(key);
    if (key === "parameters") {
      manualParameterKeysRef.current.clear();
      paramsSourceRef.current = savedParamsSource;
      setParamsSource(savedParamsSource);
    }
    // 用户已主动撤销字段草稿，旧的保留提示不再适用，避免停留在过期状态。
    setAdoptNotice(null);
  };
  const resetAll = () => {
    formRef.current = baseline;
    paramsSourceRef.current = savedParamsSource;
    bindingRef.current = savedBinding;
    setForm(baseline);
    setParamsSource(savedParamsSource);
    setBinding(savedBinding);
    manualFieldsRef.current.clear();
    manualParameterKeysRef.current.clear();
    setAdoptNotice(null);
  };
  const patchParameters = (next: ModelParameters) => {
    for (const key of Object.keys(next) as Array<keyof ModelParameters>) {
      if (!sameJson(next[key], form.parameters[key])) manualParameterKeysRef.current.add(key);
    }
    // 抽屉内的人工编辑把草稿来源标为手动；若手工改回与已保存基线完全一致，则来源也回到基线。
    const source = sameJson(next, baseline.parameters) ? savedParamsSource : "manual";
    paramsSourceRef.current = source;
    setParamsSource(source);
    setForm({ ...form, parameters: next });
  };
  const basicDirtyCount = (
    ["upstream_id", "name", "model_type", "model_type_source"] as const
  ).filter((key) => dirtyFields.has(key)).length;
  const capabilityDirtyCount = isDirtyField("parameters") ? 1 : 0;
  const priceDirtyCount = upstreamPriceDirtyCount(dirtyFields);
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
              <Alert variant="info" data-slot="upstream-adopt-draft-notice">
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

            <DrawerSection
              title="能力与参数"
              dirtyCount={capabilityDirtyCount + (bindingDirty ? 1 : 0)}
            >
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
                          ? "读取 models.dev 建议参数与进价需要成本查看权限。"
                          : "按名称匹配不准时，搜索本地快照并选取条目；只填入草稿，保存后才生效"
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
                          ? "读取 models.dev 建议参数与进价需要成本查看权限。"
                          : "按当前模型名或草稿绑定读取本地快照建议；只填空白项到草稿，点击保存后才提交"
                      }
                      aria-describedby={!canCost ? "modelsdev-cost-permission-reason" : undefined}
                      onClick={() => {
                        if (canCost) adopt.mutate();
                      }}
                    >
                      {adopt.isPending ? "读取建议中…" : "从 models.dev 兑入"}
                    </Button>
                  </div>
                ) : null}
              </div>
              {!canCost && initial !== null ? (
                <p id="modelsdev-cost-permission-reason" className="text-2xs text-faint">
                  读取 models.dev
                  的建议参数与进价需要成本查看权限；当前账号不能把建议填入草稿，也不能保存修改。
                </p>
              ) : null}
              {binding.provider || binding.model ? (
                <div className="flex flex-wrap items-center gap-2 text-2xs text-faint">
                  <span>
                    {bindingDirty ? "草稿绑定 models.dev：" : "已绑定 models.dev："}
                    <span className="ml-1 font-mono text-body">
                      {binding.provider || "?"} / {binding.model || "?"}
                    </span>
                    {bindingDirty ? <span className="ml-1 text-warning-text">尚未保存</span> : null}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-1.5 text-2xs"
                    title="只从本地草稿解除绑定；点「保存」后才生效"
                    onClick={unbindDraft}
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
              description={
                canCost ? "USD / 1M 词元 · 留空 = 未定价，0 = 免费" : "有成本查看权限才可见"
              }
            >
              <UpstreamModelPriceFields
                canCost={canCost}
                form={form}
                errors={priceErrors}
                dirtyFields={dirtyFields as ReadonlySet<UpstreamPriceKey>}
                onFieldChange={(key, value) => {
                  manualFieldsRef.current.add(key);
                  setForm({ ...form, [key]: value });
                }}
                onResetField={(key) => resetField(key)}
              />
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
              {saveUncertain ? (
                <Alert variant="warning" role="alert" data-slot="upstream-model-save-uncertain">
                  <AlertTitle>{SAVE_UNCERTAIN_TITLE}</AlertTitle>
                  <AlertDescription>
                    <p>{SAVE_UNCERTAIN_TEXT}</p>
                    {initial !== null ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="mt-2"
                        loading={verifyingSave}
                        loadingLabel="核对中…"
                        onClick={() => void verifyUncertainSave()}
                      >
                        刷新核对
                      </Button>
                    ) : (
                      <p role="alert" className="mt-1 font-medium">
                        这是新建模型：结果不确定时可能已登记。请勿重复保存；请关闭抽屉，在模型列表刷新核对，确认未创建后再重新填写。
                      </p>
                    )}
                  </AlertDescription>
                </Alert>
              ) : null}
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
                disabled={invalid || !canCost || saveUncertain}
                title={
                  saveUncertain
                    ? initial !== null
                      ? "上次保存结果不确定：先点「刷新核对」再决定是否再次保存"
                      : "上次保存结果不确定：先关闭抽屉到模型列表核对，避免重复创建"
                    : undefined
                }
                onClick={() => {
                  if (!saveUncertain) save.mutate();
                }}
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
          description="抽屉内尚未保存的模型字段（含从 models.dev 填入的建议、绑定、能力参数、价格、冷却草稿）不会提交，关闭后将丢失。"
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
          currentProvider={binding.provider || undefined}
          currentModel={binding.model || undefined}
          onPreview={handlePreview}
        />
      ) : null}
    </>
  );
}
