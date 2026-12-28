import { useEffect, useMemo, useReducer, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { EmptyState, ErrorState } from "@/components/governance/panel";
import { PageHeader } from "@/components/layout/page-header";
import { memberChipLabel } from "@/components/models/member-chip";
import { PublicModelPageView } from "@/components/models/public-model-page";
import {
  changedMemberCount,
  permissionSaveBlockers,
  publicModelPermissions,
  sameMemberDrafts,
  validateForm,
} from "@/components/models/public-model-form";
import {
  initialPublicModelSession,
  publicModelRebaseNotice,
  publicModelSaveRequest,
  publicModelSessionReducer,
} from "@/components/models/public-model-edit-session";
import { Button } from "@/components/ui/button";
import type { AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { Skeleton } from "@/components/ui/skeleton";
import { controlPlane } from "@/lib/control-plane";
import { queryOptions } from "@/lib/query-options";
import { loadPublicModelLatest, reloadLatestRow } from "@/lib/control-plane/latest-row";
import { typeaheadQuery } from "@/lib/async-options";
import { useSetDetailTitle } from "@/lib/detail-title";
import { usePermissions } from "@/lib/permissions";
import { announceSaveApplied, useSaveFeedback } from "@/lib/save-feedback";
import { useDirtyFields } from "@/lib/use-dirty-fields";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import type { PublicModel } from "@/types";

/**
 * 公开模型单页编辑器（ticket 13，路由 /models/public/:id）。
 *
 * W4-C 的两个 Tab（基本信息 / 成员编排）与两个保存按钮合并为一页三段：
 * 页头 h1 + 状态 + 脏标记，底部唯一「保存」。一次保存只发一个
 * PATCH /api/v1/public-models/{id}（含 targets 整批替换），服务端在同一事务里
 * 提交基本字段、策略、启用与成员——不会出现基本信息已改、成员未改的半成功
 * （ticket 12 契约）。成员编排是 ticket 14 的分层 chip 流（MemberChipFlow），
 * 保存语义不变：草稿里的 members 与其他字段一起进入同一个 PATCH。
 */
/** 票 63：新建与编辑共用同一张整页表单；列表「新建」进来时 id 为 "new"。 */
const NEW_PUBLIC_MODEL: PublicModel = {
  id: "new",
  name: "",
  routing_mode: "failover",
  note: "",
  enabled: true,
  // 只读派生列在新建态给空值：表单只读写下面这几个可编辑字段。
  auto_generated: false,
  disabled_by_upstream: false,
  cooldown_until_ms: 0,
  availability: { state: "normal", cooldown_until_ms: 0, window_skip_until_ms: 0 },
  target_count: 0,
  targets: [],
  created_at_ms: 0,
  version: 0,
  updated_at_ms: 0,
  window_skip: null,
};

export function PublicModelEditor({ id }: { id: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const isNew = id === "new";
  // 票 51：按 id 取单条详情，不再分页扫描「第一页 50 条 = 全部」；404 直接进错误视图。
  // 票 63：新建状态不发详情请求，直接以空白表单渲染同一个整页编辑器。
  const q = useQuery({
    queryKey: ["public-model", id],
    queryFn: () => controlPlane.models.getPublicModel(id),
    enabled: !isNew,
    // 新建状态没有详情可轮询：只有已保存的公开模型才跟单条详情走轮询档。
    ...(isNew ? {} : queryOptions.poll("standard", "detail")),
  });
  const model = isNew ? NEW_PUBLIC_MODEL : (q.data ?? null);
  // 票 155：顶栏标题跟随当前详情（「公开模型 · 名称」），新建态不跟。
  useSetDetailTitle(isNew ? null : (model?.name ?? null));
  // 成员候选改为服务端搜索（票 53）：每次 25 条、可翻下一页，不再一次取 200 条。
  const loadCandidates = async ({ query, offset, pageSize, signal }: AsyncComboboxLoadArgs) =>
    controlPlane.models.listUpstreamModels(
      // 成员候选只列启用中的上游模型：关闭的模型即使是成员也不会进下发配置，
      // 让它在候选里可选只会存下一个「看着能用、实际不路由」的成员。
      typeaheadQuery(query, offset, pageSize, { enabled: true }),
      { signal },
    );

  // F07：草稿、脏标记基线与请求版本同属一个编辑会话。首次载入/保存成功/显式核对重载
  // 才推进基线；同 id 的轮询只更新页面只读元数据，绝不能改绑版本或回灌草稿。
  const [session, dispatch] = useReducer(
    publicModelSessionReducer,
    undefined,
    initialPublicModelSession,
  );
  const { draft: form, baseline, recovery } = session;
  const [reloadingLatest, setReloadingLatest] = useState(false);

  // 首次载入（或路由换到另一行）时以服务端行为准建立编辑会话；同一 id 的 refetch/轮询
  // 在 reducer 里直接忽略，草稿与 baseVersion 都保持原样。
  useEffect(() => {
    if (isNew) {
      dispatch({ type: "hydrate", key: "new", model: null });
      return;
    }
    if (model) dispatch({ type: "hydrate", key: model.id, model });
  }, [isNew, model]);

  const dirty = useDirtyFields(baseline, form, { equals: { members: sameMemberDrafts } });
  // W9：成员差异条数放在页头公开模型名旁（成员是整页最容易改乱的一段）。
  const memberDiffCount = useMemo(
    () => changedMemberCount(baseline?.members, form.members),
    [baseline, form.members],
  );
  const permissions = publicModelPermissions(can);
  const allowEmptyMembers = isNew && !permissions.canWriteTargets;
  const formErrors = validateForm(form, { allowEmptyMembers });
  const permissionBlockers = permissionSaveBlockers(permissions, dirty.dirtyFields);

  // 服务端 targets 的 id → 展示名兜底（W11 票82）：上游模型列表不含这个引用行时也要能显示，
  // 名称用后端给的 upstream_name + upstream_model_name 拼成「上游名/模型名」，同名模型才分得清。
  const fallbackNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const target of model?.targets ?? []) {
      if (target.upstream_model_id)
        map.set(
          target.upstream_model_id,
          memberChipLabel(target.upstream_name, target.upstream_model_name),
        );
    }
    return map;
  }, [model]);

  // 上游模型已关闭的成员：成员行标「不会下发」，配置照存但导出的网关配置里没有它。
  const closedMembers = useMemo(() => {
    const set = new Set<string>();
    for (const target of model?.targets ?? []) {
      if (target.upstream_model_id && target.upstream_model_enabled === false)
        set.add(target.upstream_model_id);
    }
    return set;
  }, [model]);

  // 单 PATCH 提交整页：基本字段 + 策略 + 成员整批替换，服务端单事务提交。
  // 启用只在草稿与 baseline 不一致时携带（W11 票 85）：无条件带 enabled 会清掉
  // disabled_by_upstream，让被上游连带关闭的自动注册公开模型在保存后永久恢复。
  const save = useMutation({
    mutationFn: () => {
      const request = publicModelSaveRequest(session, isNew);
      return request.kind === "create"
        ? controlPlane.models.createPublicModel(request.body)
        : controlPlane.models.updatePublicModel(id, request.body);
    },
    onSuccess: (savedRow) => {
      // 写响应带回新版本号：推进会话基线与查询缓存，连续保存不会拿旧版本重试。
      dispatch({ type: "saved", saved: savedRow });
      qc.setQueryData(["public-model", savedRow.id], savedRow);
      void qc.invalidateQueries({ queryKey: ["public-models"] });
      if (isNew) {
        announceSaveApplied("公开模型已创建并下发，基座网关已确认");
        navigate("/models/public/" + savedRow.id, { replace: true });
      }
    },
  });
  const saveFeedback = useSaveFeedback(save, {
    describeApplied: (savedRow) =>
      "公开模型已保存并下发，基座网关已确认；" +
      ((savedRow.targets?.length ?? 0) > 0
        ? "成员 " + savedRow.targets?.length + " 个已按整页提交"
        : "当前没有成员"),
  });

  /**
   * 409/超时后的「加载最新内容」：按 id 重取最新行，再把本地草稿三方合并到新基线。
   * 未改的字段采纳最新值；本地改过的字段原样保留（两边都改的字段继续提示核对），
   * 不清空用户的未保存编辑。
   */
  const reloadLatest = async (): Promise<void> => {
    // F03：新建没有可重读的行 id；不能假装「核对成功」解锁重提（那可能重复创建）。
    if (isNew) {
      throw new Error(
        "这次新建的结果尚未确认，且还没有可核对的行 id；请刷新公开模型列表确认是否已创建，再决定是否重试。",
      );
    }
    setReloadingLatest(true);
    try {
      // 让失败向上抛给 SaveFeedback：只有重取成功才解锁重试，失败时草稿与冲突提示都不动。
      await reloadLatestRow(
        () => loadPublicModelLatest(id),
        (latest) => {
          qc.setQueryData(["public-model", id], latest);
          dispatch({ type: "rebased", latest });
          save.reset();
        },
      );
    } finally {
      setReloadingLatest(false);
    }
  };

  const leaveGuard = useDirtyGuard(dirty.isDirty);

  if (!isNew && q.isPending) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (!isNew && q.isError) {
    return (
      <div className="space-y-3">
        <PageHeader title="编辑公开模型" />
        <ErrorState
          description={q.error.message}
          onRetry={() => void q.refetch()}
          retrying={q.isFetching}
        />
        <Link
          to="/models?tab=public"
          className="inline-flex items-center gap-1 text-2sm text-primary-text hover:underline"
        >
          返回模型管理
        </Link>
      </div>
    );
  }

  if (model === null) {
    return (
      <div className="space-y-3">
        <PageHeader title="公开模型不存在" />
        <EmptyState
          title="未找到该公开模型"
          description="它可能已被删除，或链接里的编号无效。"
          action={
            <Button variant="secondary" size="sm" asChild>
              <Link to="/models?tab=public">返回模型管理</Link>
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <>
      <PublicModelPageView
        model={model}
        form={form}
        loadCandidates={loadCandidates}
        fallbackNames={fallbackNames}
        dirty={dirty}
        memberDiffCount={memberDiffCount}
        saving={save.isPending}
        feedback={saveFeedback}
        reloadingLatest={reloadingLatest}
        onReloadLatest={reloadLatest}
        permissions={permissions}
        recoveryNotice={publicModelRebaseNotice(recovery)}
        closedMembers={closedMembers}
        onFormChange={(patch) => dispatch({ type: "patch", patch })}
        onMembersChange={(members) => dispatch({ type: "set-members", members })}
        onResetField={(field) => dispatch({ type: "reset-field", field })}
        onResetAll={() => dispatch({ type: "reset-all" })}
        onSave={() => {
          // 权限、校验与待核对锁定在发请求之前再守一次：核对成功前不得重提（F03）。
          if (
            !save.isPending &&
            !saveFeedback.locked &&
            permissionBlockers.length === 0 &&
            formErrors.length === 0
          ) {
            save.mutate();
          }
        }}
      />

      {leaveGuard}
    </>
  );
}
