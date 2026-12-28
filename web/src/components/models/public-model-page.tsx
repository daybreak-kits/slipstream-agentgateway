import { ArrowLeft, ChevronDown } from "lucide-react";
import { Link } from "react-router-dom";

import { SectionCard } from "@/components/governance/panel";
import { PageHeader } from "@/components/layout/page-header";
import { availabilityText, availabilityTone } from "@/components/models/availability";
import { conditionalFallback, memberLabeler } from "@/components/models/member-chip";
import type { AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { MemberChipFlow } from "@/components/models/member-chip-flow";
import type { MemberDraft } from "@/components/models/member-drafts";
import { ROUTING_LABELS, toInt } from "@/components/models/model-vocab";
import {
  permissionSaveBlockers,
  PERMISSION_SCOPE,
  validateForm,
  type PublicModelPermissions,
  type PublicModelForm,
} from "@/components/models/public-model-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { Checkbox } from "@/components/ui/checkbox";
import { DetailList, DetailRow } from "@/components/ui/detail-row";
import { DirtyField, DirtySaveButton, DirtySummary, SaveBar } from "@/components/ui/dirty-field";
import { Field, RequiredFieldsNote } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  SAVE_PENDING_LABEL,
  SAVE_VERIFYING_TEXT,
  SaveFeedback,
  type SaveFeedbackController,
} from "@/lib/save-feedback";
import { conflictNoticeOf } from "@/lib/control-plane/errors";
import { fmtMs } from "@/lib/format";
import { formatDateTime, useTimezone } from "@/lib/time";
import type { DirtyFieldsState } from "@/lib/use-dirty-fields";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { PublicModel, RoutingMode, UpstreamModel } from "@/types";

/**
 * 公开模型单页编辑器的展示层（ticket 13 落地，W6 ticket 14 紧凑化重排，票 95 改贴底保存栏）：
 * 页头只留名称/分类/状态，保存与未保存数量固定在底部常驻操作栏（滚到哪都能看见）；
 * 基本信息三列（名称/备注/启用）、策略三张横向卡片；只读摘要折叠（details）不占主编辑区；
 * 成员编排是左 6 右 6 的两栏容器（内部滚动，见 MemberChipFlow）。
 *
 * 容器（public-model-editor.tsx）负责取数、草稿与单 PATCH 提交；这里只接收
 * props 渲染用户能看到的 DOM，SSR 门禁直接断言这份 DOM，不进入组件内部状态。
 */
export interface PublicModelPageViewProps {
  model: PublicModel;
  form: PublicModelForm;
  /** 候选上游模型的服务端搜索（每页 25 条，票 53）。 */
  loadCandidates: (args: AsyncComboboxLoadArgs) => Promise<ListEnvelope<UpstreamModel>>;
  /** 服务端 targets 的 id → 名称兜底（上游模型列表不含已被删除的引用行时仍可显示）。 */
  fallbackNames: Map<string, string>;
  dirty: DirtyFieldsState<PublicModelForm>;
  /** W9：成员草稿相对 baseline 的差异条数（页头公开模型名旁展示）。 */
  memberDiffCount: number;
  saving: boolean;
  feedback: SaveFeedbackController;
  reloadingLatest: boolean;
  onReloadLatest: () => void | Promise<void>;
  /** F31：按动作拆分的写权限（基础写 / 成员写）。 */
  permissions: PublicModelPermissions;
  /** F07：显式加载最新内容并保留本地草稿后的核对提示。 */
  recoveryNotice?: string | null;
  /** 上游模型已关闭的成员 id：行上标「不会下发」（成员仍在配置里，保存也不报错）。 */
  closedMembers: Set<string>;
  onFormChange: (patch: Partial<PublicModelForm>) => void;
  onMembersChange: (members: MemberDraft[]) => void;
  onResetField: (field: keyof PublicModelForm) => void;
  onResetAll: () => void;
  onSave: () => void;
}

export function PublicModelPageView({
  model,
  form,
  loadCandidates,
  fallbackNames,
  dirty,
  memberDiffCount,
  saving,
  feedback,
  reloadingLatest,
  onReloadLatest,
  permissions,
  recoveryNotice = null,
  closedMembers,
  onFormChange,
  onMembersChange,
  onResetField,
  onResetAll,
  onSave,
}: PublicModelPageViewProps) {
  const { mode } = useTimezone();
  const routing = ROUTING_LABELS[form.routing_mode];
  // 单权基础角色新建时不带 targets：后端的无成员创建合法，前端不再用「至少一个成员」挡死。
  // 双权新建保留原有先编排至少一个成员的体验；已有模型的成员始终按完整规则校验。
  const allowEmptyMembers = model.id === "new" && !permissions.canWriteTargets;
  const formErrors = validateForm(form, { allowEmptyMembers });
  const memberErrors = formErrors.filter((error) => error !== "名称不能为空");
  const readOnly = !permissions.canWriteBasics;
  const targetsReadOnly = readOnly || !permissions.canWriteTargets;
  const basicDisabled = readOnly || saving;
  const targetsDisabled = targetsReadOnly || saving;

  // 页头状态按草稿预览：启停开关一动，徽章立即反映保存后的状态。
  const statusRow = {
    enabled: form.enabled,
    cooldown_until_ms: model.cooldown_until_ms,
    availability: model.availability,
  };
  const statusText = availabilityText(statusRow);
  const statusTone = availabilityTone(statusRow);

  // 已知名称只来自服务端 targets；新加的成员在保存前用 id 展示（MemberChipFlow 内部有选中缓存）。
  const labelOf = memberLabeler([], fallbackNames);
  const fallback = conditionalFallback(form.members, labelOf, form.routing_mode);
  const fallbackLabel = fallback === null ? null : fallback.label;
  const layerPriorities = Array.from(
    new Set(form.members.map((member) => toInt(member.priority))),
  ).sort((left, right) => left - right);

  const permissionBlockers = permissionSaveBlockers(permissions, dirty.dirtyFields);
  const blockedReasons: string[] = [...permissionBlockers];
  if (formErrors.length > 0)
    blockedReasons.push("有 " + formErrors.length + " 处校验未通过，无法保存");
  // F03：待核对/核对中优先解释锁定原因，绝不让保存按钮看起来仍可重提。
  const saveLockReason = feedback.verifying
    ? SAVE_VERIFYING_TEXT
    : feedback.locked
      ? feedback.phase === "inconsistent"
        ? "线上配置状态待核对：先点「刷新核对」，确认线上状态并恢复真实基线后再保存。"
        : feedback.phase === "applied"
          ? "上次保存已写入但运行状态未确认：先点「刷新核对」，确认最新状态后再保存。"
          : "上次保存结果不确定：先点上方「刷新核对」，确认服务端有没有保存，完成前不能再次保存。"
      : null;
  const saveDisabledReason =
    saveLockReason ?? (blockedReasons.length > 0 ? blockedReasons.join("；") : undefined);
  const conflict = conflictNoticeOf(feedback.error);
  const conflictDescription =
    conflict?.kind === "version"
      ? "别人已经改过这个公开模型（最新版本 " +
        conflict.latestVersion +
        "，修改于 " +
        fmtMs(conflict.updatedAtMs) +
        "）。你的本地修改不会被清掉；点「加载最新内容」后，未改动的字段会更新到最新版本，你的修改仍保留在草稿里供核对后再保存。"
      : "别人已经改过这个公开模型。你的本地修改不会被清掉；点「加载最新内容」后，未改动的字段会更新到最新版本，你的修改仍保留在草稿里供核对后再保存。";

  // 页面骨架（规范 6.3 表单页 / 应用型）：页头固定，表单区自己滚动，贴底保存栏常驻。
  return (
    <div className="flex h-full min-h-0 flex-col gap-3" data-slot="public-model-page">
      <Link
        to="/models?tab=public"
        className="shrink-0 inline-flex items-center gap-1 text-2sm text-primary-text hover:underline"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> 返回模型管理
      </Link>

      {/* sticky 页头：只放名称、分类与状态；保存与未保存数量在页面底部的常驻操作栏。 */}
      <PageHeader
        className="shrink-0 border-b border-border bg-surface px-4 pb-3 pt-2"
        title={form.name.trim() || model.name || "新建公开模型"}
        titleExtra={
          memberDiffCount > 0 ? (
            <Badge
              tone="warning"
              className="tnum shrink-0"
              data-slot="member-diff-count"
              title="成员草稿相对已保存版本的差异条数"
            >
              成员已修改 {memberDiffCount} 项
            </Badge>
          ) : null
        }
        actions={
          <div className="flex flex-wrap items-center gap-2" data-slot="page-head-badges">
            <Badge tone="primary">{routing.label}</Badge>
            <StatusBadge tone={statusTone}>{statusText}</StatusBadge>
          </div>
        }
      >
        <SaveFeedback
          feedback={feedback}
          onReload={onReloadLatest}
          reloading={reloadingLatest}
          conflictDescription={conflictDescription}
          className="mt-2"
        />
      </PageHeader>

      {/* 表单顶部必填说明（规范 12）：本页只有「名称」必填，星号见字段标签。 */}
      <RequiredFieldsNote className="shrink-0" />

      {readOnly ? (
        <Alert variant="warning" data-slot="permission-alert" className="shrink-0">
          <AlertTitle>缺少权限，页面只读</AlertTitle>
          <AlertDescription className="space-y-1 text-2sm">
            {permissions.missing.map((permission) => (
              <div key={permission}>
                <span className="font-mono">{permission}</span>：不能修改
                {PERMISSION_SCOPE[permission] ?? "该配置"}
              </div>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}

      {recoveryNotice ? (
        <Alert variant="info" data-slot="rebase-notice" className="shrink-0">
          <AlertTitle>已加载最新内容，请核对草稿</AlertTitle>
          <AlertDescription>{recoveryNotice}</AlertDescription>
        </Alert>
      ) : null}

      {/* 表单区：内容超出时在页头与保存栏之间自己滚动（页头、保存栏都不随内容滚走）。 */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
      <SectionCard
        title="基本信息"
        description="名称、备注与启用三列并排；与策略、成员一起在同一个事务里提交。"
      >
        <fieldset disabled={basicDisabled} className="m-0 min-w-0 border-0 p-0">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 max-w-3xl" data-slot="basic-fields-grid">
            <div data-slot="field-name" className="min-w-0">
              <DirtyField
                dirty={dirty.isDirtyField("name")}
                onReset={() => onResetField("name")}
                resetLabel="撤销名称"
              >
                <Field label="名称" hint="用户请求时使用的模型名；保存时不能为空" required>
                  <Input
                    value={form.name}
                    onChange={(event) => onFormChange({ name: event.target.value })}
                    placeholder="如 glm-5.3"
                  />
                </Field>
              </DirtyField>
            </div>
            <div data-slot="field-note" className="min-w-0">
              <DirtyField
                dirty={dirty.isDirtyField("note")}
                onReset={() => onResetField("note")}
                resetLabel="撤销备注"
              >
                <Field label="备注">
                  <Input
                    value={form.note}
                    onChange={(event) => onFormChange({ note: event.target.value })}
                    placeholder="选填"
                  />
                </Field>
              </DirtyField>
            </div>
            <div data-slot="field-enabled" className="min-w-0">
              <DirtyField
                dirty={dirty.isDirtyField("enabled")}
                onReset={() => onResetField("enabled")}
                resetLabel="撤销启用状态"
              >
                <Field
                  label="启用"
                  hint="公开模型只有启用/关闭；可用性措施（冷却）挂在上游模型，不在此页（ADR-025）。"
                >
                  <div className="flex h-8 items-center">
                    <Checkbox
                      checked={form.enabled}
                      aria-label="启用"
                      onCheckedChange={(checked) => onFormChange({ enabled: checked === true })}
                    />
                  </div>
                  {model.disabled_by_upstream ? (
                    <p
                      className="mt-1 text-2xs text-warning-text"
                      data-slot="disabled-by-upstream-note"
                    >
                      已随上游模型一起关闭：重新启用上游模型会自动恢复；在这里手动勾选则解除连带。
                    </p>
                  ) : null}
                </Field>
              </DirtyField>
            </div>
          </div>
        </fieldset>
      </SectionCard>

      <SectionCard
        title="策略"
        description="三种路由模式横向对比；与基本信息、成员一起在同一个事务里提交。"
      >
        <fieldset disabled={basicDisabled} className="m-0 min-w-0 border-0 p-0">
          <DirtyField
            dirty={dirty.isDirtyField("routing_mode")}
            onReset={() => onResetField("routing_mode")}
            resetLabel="撤销策略"
          >
            <RadioGroup
              value={form.routing_mode}
              onValueChange={(value) => onFormChange({ routing_mode: value as RoutingMode })}
              // W9：三张策略卡等宽等高（grid items-stretch + 卡片 h-full），每张都带一句短说明。
              className="grid grid-cols-1 items-stretch gap-2 md:grid-cols-3 max-w-3xl"
              data-slot="strategy-cards"
            >
              {(Object.keys(ROUTING_LABELS) as RoutingMode[]).map((modeKey) => (
                <label
                  key={modeKey}
                  data-slot="strategy-card"
                  className="flex h-full items-start gap-2 rounded-md border border-border p-2.5 text-2sm"
                >
                  <RadioGroupItem value={modeKey} className="mt-0.5 shrink-0" />
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="block font-medium text-body">
                      {ROUTING_LABELS[modeKey].label}
                    </span>
                    <span className="block text-2xs leading-4 text-faint">
                      {ROUTING_LABELS[modeKey].desc}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          </DirtyField>
        </fieldset>
      </SectionCard>

      <SectionCard
        title="成员编排"
        description="保存时按优先级整批替换；优先级数值小优先，同层 P2C 平权。"
      >
        {!permissions.canWriteTargets && !readOnly ? (
          <Alert
            id="public-model-targets-permission"
            variant="warning"
            data-slot="targets-permission-alert"
          >
            <AlertTitle>缺少权限，成员编排只读</AlertTitle>
            <AlertDescription>
              当前账号缺少 <span className="font-mono">model_targets:write</span>
              ：不能增删或修改成员；仍可修改并保存基本信息、策略、备注与启用状态。
            </AlertDescription>
          </Alert>
        ) : null}
        <DirtyField
          dirty={dirty.isDirtyField("members")}
          onReset={() => onResetField("members")}
          resetLabel="撤销成员编排"
        >
          <div className="space-y-3">
            <p className="max-w-[40em] text-2xs text-faint" data-slot="member-rules">
              {allowEmptyMembers ? "创建时可先不添加成员，保存后可在本页继续编排；" : "规则：至少保留 1 个成员；"}
              成员不可重复；条件路由模式下只有末位成员可以留空条件（兜底）。
            </p>
            <fieldset
              disabled={targetsDisabled}
              aria-describedby={
                targetsReadOnly && !readOnly ? "public-model-targets-permission" : undefined
              }
              className="m-0 min-w-0 border-0 p-0"
            >
              <MemberChipFlow
                members={form.members}
                fallbackNames={fallbackNames}
                mode={form.routing_mode}
                onChange={onMembersChange}
                load={loadCandidates}
                closedMembers={closedMembers}
                savedTargets={model.targets}
              />
            </fieldset>
            {fallbackLabel !== null ? (
              <p className="text-2xs text-info-text" data-slot="conditional-fallback">
                条件路由末位兜底：{fallbackLabel}（条件留空，前面成员都不命中时使用）
              </p>
            ) : null}
            {memberErrors.length > 0 ? (
              <ul className="space-y-0.5 text-2xs text-danger-text" data-slot="member-errors">
                {memberErrors.map((error) => (
                  <li key={error}>● {error}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </DirtyField>
      </SectionCard>

      {/* 只读摘要折叠（details）：收起时不占主编辑区，展开才出现按草稿计算的渲染语义。 */}
      <details
        className="rounded-card border border-border bg-surface"
        data-slot="readonly-summary"
      >
        <summary className="flex cursor-pointer select-none list-none items-center justify-between gap-2 px-4 py-2.5 [&::-webkit-details-marker]:hidden">
          <span>
            <span className="text-sm font-semibold text-title">只读摘要</span>
            <span className="ml-2 text-2xs font-normal text-faint">
              按当前草稿计算的渲染语义；保存后生效。
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-faint transition-transform [[open]>&]:rotate-180"
          />
        </summary>
        <div className="min-w-0 border-t border-border px-4 py-2" data-slot="public-model-summary">
          <DetailList>
          <DetailRow label="模型 ID">
            <span className="break-all font-mono text-2xs">
              {model.id === "new" ? "保存后生成" : model.id}
            </span>
          </DetailRow>
          <DetailRow label="渲染策略">
            <div className="font-medium">{routing.label}</div>
            <div className="text-2xs text-faint">{routing.desc}</div>
          </DetailRow>
          <DetailRow label="成员构成">
            {form.members.length} 个成员
            {form.members.length > 0
              ? "；" + layerPriorities.length + " 个优先级层（" + layerPriorities.join(" / ") + "）"
              : ""}
            {form.routing_mode === "failover" ? "；按优先级数值小优先逐层尝试" : null}
          </DetailRow>
          {form.routing_mode === "conditional" ? (
            <DetailRow label="末位兜底">
              {fallbackLabel !== null
                ? fallbackLabel + "（条件留空）"
                : "缺少兜底：末位成员必须留空条件"}
            </DetailRow>
          ) : null}
          <DetailRow label="启用状态">
            {statusText}。公开模型只支持启用/关闭；可用性措施（冷却）挂在上游模型（ADR-025）。
          </DetailRow>
          <DetailRow label="创建时间">
            {model.id === "new" ? "保存后生成" : formatDateTime(model.created_at_ms, mode)}
          </DetailRow>
          </DetailList>
        </div>
      </details>

      </div>

      {/* 贴底常驻操作栏（规范 6.3 / 12，票 95）：页头不再放保存；左侧未保存摘要与
          保存受阻原因，右侧唯一主操作「保存」。 */}
      <SaveBar
        className="shrink-0"
        left={
          <div className="flex flex-wrap items-center gap-2">
            <DirtySummary
              count={dirty.dirtyCount}
              onResetAll={onResetAll}
              saving={saving || feedback.locked}
            />
            {blockedReasons.length > 0 ? (
              <span
                className="text-2xs text-danger-text"
                data-slot="save-blocked"
                title={blockedReasons.join("；")}
              >
                {blockedReasons.join("；")}
              </span>
            ) : null}
          </div>
        }
      >
        <DirtySaveButton
          dirty={dirty.isDirty}
          pending={saving}
          savingLabel={SAVE_PENDING_LABEL}
          disabled={
            basicDisabled ||
            feedback.locked ||
            permissionBlockers.length > 0 ||
            formErrors.length > 0
          }
          title={saveDisabledReason}
          onClick={onSave}
        >
          保存
        </DirtySaveButton>
      </SaveBar>
    </div>
  );
}
