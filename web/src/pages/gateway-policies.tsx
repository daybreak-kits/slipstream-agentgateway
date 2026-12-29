import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useReducer, useState } from "react";
import { toast } from "@/lib/notify";

import { describeError } from "@/components/governance/gateway-policies";
import {
  INITIAL_POLICY_BUNDLE_DRAFT_STATE,
  appliedHeadingFor,
  appliedVariantFor,
  describeBundleApplied,
  describeReconcile,
  policyBundleDraftReducer,
  submitPolicyBundle,
  type PolicyBundleBase,
  type PolicyBundleDrafts,
} from "@/components/governance/gateway-policies/bundle-save";
import { GuardrailsTab } from "@/components/governance/gateway-policies/guardrails-tab";
import { McpTab } from "@/components/governance/gateway-policies/mcp-tab";
import { PoliciesTab } from "@/components/governance/gateway-policies/policies-tab";
import { RemindersTab } from "@/components/governance/gateway-policies/reminders-tab";
import {
  countDirtyGuardrails,
  countDirtyMcp,
  countDirtyPolicies,
  policyDraftProblem,
} from "@/components/governance/gateway-policies/helpers";
import { PageHeader } from "@/components/layout/page-header";
import { ErrorState } from "@/components/governance/panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SaveBar } from "@/components/ui/dirty-field";
import { RequiredFieldsNote } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { TabBar } from "@/components/ui/tabs";
import { controlPlane } from "@/lib/control-plane";
import { ApiError } from "@/lib/control-plane/errors";
import { ACTION_ICONS } from "@/lib/icons";
import type { McpServersResponse } from "@/lib/policies";
import { usePermissions } from "@/lib/permissions";
import {
  SAVE_VERIFYING_TEXT,
  SaveFeedback,
  announceSaveFailed,
  useSaveFeedback,
} from "@/lib/save-feedback";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import { usePageTab } from "@/lib/use-page-tab";
import { ConfigRevisionsTab } from "@/pages/config_revisions";

/** 无 mcp:manage 时页面使用的空投影：不请求、不展示、也绝不接触管理态 MCP 原文。 */
const NO_MCP_ACCESS_DATA: McpServersResponse = {
  servers: [],
  port: null,
  defaults: { servers: [], port: null },
  supported: false,
  transports: {},
  note: "当前账号没有 MCP 管理权限",
  updated_at_ms: 0,
  version: 0,
};

/**
 * 网关策略（ADR-023 第 3 条）：流量策略 / 护栏 / MCP / 提示词注入 / 配置版本单页多 Tab。
 *
 * 共用保存链：前三个 Tab 的编辑都只写各自草稿（Tab 切换不丢）；
 * 页级动作条统一「试运行校验 → 保存」——一次确认只发一个 `PUT /api/v1/policy-bundle`，
 * 后端在同一事务写所选分区并只下发一次（G1 方案 A），响应已带 applied；保存链不再调用 config.apply。
 * 成功才清本次提交的草稿；
 * 失败/超时三份草稿全部保留，刷新核对只按服务端真实版本收敛，不再清空全部草稿；
 * 手动下发只在运营设置「系统状态」里保留一个入口，供失败后重试用。
 *
 * W10 票62：「配置版本」并进第四个页签（?tab=revisions，按 config:read 显隐）；
 * 配置发布与回滚本就在同一条保存链上，回滚反馈在这一页里完成，不再单独一页。
 */
export function GatewayPoliciesPage() {
  const queryClient = useQueryClient();
  // 页签写进地址（?tab=），越权/未知页签回落到第一个可见页签。
  const { tabs, active: tab, setTab } = usePageTab("/gateway-policies");
  const { can } = usePermissions();
  const canWrite = can("policies:write");
  const canManageMcp = can("mcp:manage");
  const showSaveBar = tab !== "revisions";

  const policies = useQuery({
    queryKey: ["policies"],
    queryFn: () => controlPlane.governance.policies(),
  });
  const guardrails = useQuery({
    queryKey: ["guardrails"],
    queryFn: () => controlPlane.governance.guardrails(),
  });
  const mcpServers = useQuery({
    queryKey: ["mcp-servers"],
    queryFn: () => controlPlane.governance.mcpServers(),
    enabled: canManageMcp,
  });
  const mcpData = canManageMcp ? mcpServers.data : NO_MCP_ACCESS_DATA;

  // 三份草稿（提示词注入与流量策略同属 policies 文档/草稿）：null = 该 Tab 无未保存修改；挂在页级，Tab 切换不丢。
  // 状态迁移统一走纯 reducer：只有 confirmed 成功才清本次提交且未被继续编辑的草稿。
  const [draftState, dispatchDraft] = useReducer(
    policyBundleDraftReducer,
    INITIAL_POLICY_BUNDLE_DRAFT_STATE,
  );
  const { policies: policyDraft, guardrails: guardrailDraft, mcp: mcpDraft } = draftState.drafts;
  const [validating, setValidating] = useState(false);
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);

  const dirtyPolicies =
    policies.data === undefined ? 0 : countDirtyPolicies(policies.data.config, policyDraft);
  const dirtyGuardrails =
    guardrails.data === undefined
      ? 0
      : countDirtyGuardrails(guardrails.data.config, guardrailDraft);
  const dirtyMcp =
    mcpData === undefined
      ? 0
      : countDirtyMcp({ servers: mcpData.servers, port: mcpData.port }, mcpDraft);
  const dirtyTotal = dirtyPolicies + dirtyGuardrails + dirtyMcp;
  // ADR-024 成对规则与提示词注入条目校验的前端门禁：不合法时禁止校验/保存。
  const policyProblem = policyDraftProblem(policyDraft);
  // W4-G：三份草稿都挂页级，改了没保存就点侧栏离开 → 出确认框（hook 拦 <a> 与刷新）。
  const leaveGuard = useDirtyGuard(dirtyTotal > 0);

  // 票 139（规范 10.3、10.6）：保存前出影响摘要确认——分区名与条数直接用保存栏
  // 已经算好的三份计数，不另算一套；没有待保存改动时保存按钮本就禁用，不会走到这里。
  const dirtyZones = [
    { label: "流量策略（含提示词注入）", count: dirtyPolicies },
    { label: "护栏", count: dirtyGuardrails },
    ...(canManageMcp ? [{ label: "MCP", count: dirtyMcp }] : []),
  ].filter((zone) => zone.count > 0);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["policies"] });
    void queryClient.invalidateQueries({ queryKey: ["guardrails"] });
    void queryClient.invalidateQueries({ queryKey: ["mcp-servers"] });
    void queryClient.invalidateQueries({ queryKey: ["config-status"] });
  };

  /**
   * 刷新核对（G1）：只回读三份权威文档，再按真实版本/内容收敛草稿。
   * 不发送任何 PUT，不清空尚未在服务端生效的草稿；读取失败时抛给 SaveFeedback 保留锁定。
   */
  const reloadAndReconcile = async () => {
    const [p, g] = await Promise.all([policies.refetch(), guardrails.refetch()]);
    const m = canManageMcp ? await mcpServers.refetch() : undefined;
    const latestPolicies = p.data;
    const latestGuardrails = g.data;
    const latestMcp = canManageMcp ? m?.data : NO_MCP_ACCESS_DATA;
    if (
      p.isError ||
      g.isError ||
      (canManageMcp && m?.isError) ||
      latestPolicies === undefined ||
      latestGuardrails === undefined ||
      latestMcp === undefined
    ) {
      const reason =
        p.error ??
        g.error ??
        (canManageMcp ? m?.error : null) ??
        new Error("服务端返回了空的配置文档");
      // F04：失败原因由 SaveFeedback 的就地「刷新核对失败」与重试按钮唯一展示，
      // 不再额外弹一条同样内容的 toast；错误仍抛出以保留锁定与草稿。
      throw reason;
    }
    dispatchDraft({
      type: "reconcile",
      base: {
        policies: latestPolicies,
        guardrails: latestGuardrails,
        mcpServers: latestMcp,
      },
    });
  };

  const validateAll = async () => {
    setValidating(true);
    const failures: string[] = [];
    const warnings: string[] = [];
    const checked: string[] = [];
    try {
      if (policyDraft !== null && policies.data !== undefined) {
        const result = await controlPlane.governance.validatePolicies(policyDraft);
        checked.push("流量策略");
        if (result.ok) warnings.push(...result.warnings.map((item) => "流量策略：" + item));
        else failures.push("流量策略：" + (result.errors.join("；") || "未通过校验"));
      }
      if (guardrailDraft !== null && guardrails.data !== undefined) {
        const result = await controlPlane.governance.validateGuardrails(guardrailDraft);
        checked.push("护栏");
        if (result.ok) warnings.push(...result.warnings.map((item) => "护栏：" + item));
        else failures.push("护栏：" + (result.errors.join("；") || "未通过校验"));
      }
      if (canManageMcp && mcpDraft !== null && mcpServers.data !== undefined) {
        const result = await controlPlane.governance.validateMcp(mcpDraft);
        checked.push("MCP");
        if (result.ok) warnings.push(...result.warnings.map((item) => "MCP：" + item));
        else failures.push("MCP：" + (result.errors.join("；") || "未通过校验"));
      }
      if (checked.length === 0) return;
      if (failures.length === 0) {
        toast.success(checked.join("、") + " 通过基座网关校验", {
          description: warnings.length > 0 ? warnings.join("；") : "可以保存，保存后自动下发",
        });
      } else {
        toast.error("配置未通过校验", {
          description: failures.join("；"),
          action: {
            label: "重试",
            onClick: () => {
              void validateAll();
            },
          },
        });
      }
    } catch (error) {
      toast.error("校验请求失败", {
        description: describeError(error),
        action: {
          label: "重试",
          onClick: () => {
            void validateAll();
          },
        },
      });
    } finally {
      setValidating(false);
    }
  };

  /**
   * 保存即生效（G1 方案 A）：一次确认只发一个整批请求，后端在同一事务里写所选
   * 分区并只下发一次。提交时对 base 与三份草稿做快照；成功响应先写回三份权威
   * 查询缓存，再由 reducer 只清已提交且提交后未被继续编辑的分区草稿。
   */
  type PendingPolicyBundle = { base: PolicyBundleBase; drafts: PolicyBundleDrafts };
  const save = useMutation({
    mutationFn: (snapshot: PendingPolicyBundle) =>
      submitPolicyBundle(snapshot.base, snapshot.drafts, controlPlane.governance),
    onSuccess: (result) => {
      queryClient.setQueryData(["policies"], result.response.policies);
      queryClient.setQueryData(["guardrails"], result.response.guardrails);
      if (canManageMcp) queryClient.setQueryData(["mcp-servers"], result.response.mcp);
      // 只有网关明确 confirmed 才把本次提交从草稿态收敛；管理口未启用时虽已写入
      // 并推进版本，但运行态未确认，草稿保留到用户刷新核对看到服务端真实配置。
      if (result.response.applied.confirmed) {
        dispatchDraft({ type: "bundle-saved", request: result.request });
      }
      invalidateAll();
    },
  });
  const saveFeedback = useSaveFeedback(save, {
    describeApplied: (result) => describeBundleApplied(result.response, result.submitted),
  });
  const saving = save.isPending;
  const busy = validating || saving;
  const appliedTitle =
    save.isSuccess && save.data !== undefined ? appliedHeadingFor(save.data.response) : undefined;
  const appliedVariant =
    save.isSuccess && save.data !== undefined ? appliedVariantFor(save.data.response) : "success";
  const conflictDescription =
    save.isError &&
    save.error instanceof ApiError &&
    save.error.status === 409 &&
    typeof save.error.details.entity === "string"
      ? save.error.details.entity +
        " 已被其他会话更新；本次整批保存没有写入任何分区。你的三份草稿都还在：请先点「加载最新内容」读取最新版本，核对或重新表达该分区后再提交。"
      : undefined;
  // 票 211：保存（预检/下发）失败的原因行进全局改写规则段卡，不只留在通知里。
  const saveErrorLines =
    save.isError && save.error instanceof ApiError ? save.error.errorLines() : [];

  const saveAll = () => {
    if (save.isPending || saveFeedback.locked) return;
    if (policyDraft !== null) {
      const problem = policyDraftProblem(policyDraft);
      if (problem !== null) {
        announceSaveFailed(new Error(problem));
        return;
      }
    }
    setConfirmSaveOpen(true);
  };

  const confirmSave = () => {
    if (
      save.isPending ||
      saveFeedback.locked ||
      policies.data === undefined ||
      guardrails.data === undefined ||
      mcpData === undefined
    ) {
      return;
    }
    save.mutate({
      base: {
        policies: policies.data,
        guardrails: guardrails.data,
        mcpServers: mcpData,
      },
      drafts: draftState.drafts,
    });
  };

  const pending =
    policies.isPending || guardrails.isPending || (canManageMcp && mcpServers.isPending);
  const loadError = policies.isError
    ? {
        title: "策略配置加载失败",
        description: policies.error.message + "（GET /api/v1/policies）",
      }
    : guardrails.isError
      ? {
          title: "护栏配置加载失败",
          description: guardrails.error.message + "（GET /api/v1/guardrails）",
        }
      : canManageMcp && mcpServers.isError
        ? {
            title: "MCP 配置加载失败",
            description: mcpServers.error.message + "（GET /api/v1/mcp-servers）",
          }
        : null;

  if (pending) {
    return (
      <div className="space-y-3" data-slot="gateway-policies-loading">
        <Skeleton className="h-4 w-72" />
        <Skeleton className="h-44 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (
    loadError !== null ||
    policies.data === undefined ||
    guardrails.data === undefined ||
    mcpData === undefined
  ) {
    return (
      <ErrorState
        title={loadError?.title ?? "网关策略加载失败"}
        description={loadError?.description ?? "用户平台返回了空响应。"}
        onRetry={() => {
          void policies.refetch();
          void guardrails.refetch();
          if (canManageMcp) void mcpServers.refetch();
        }}
        retrying={
          policies.isFetching || guardrails.isFetching || (canManageMcp && mcpServers.isFetching)
        }
      />
    );
  }

  return (
    // 票 81 一屏布局：页头、页签条与底部保存栏固定；内容区 flex-1 min-h-0 里，
    // 三个表单页签各自内部滚动、配置版本页签是填满的表格 —— 切换页签时内容区高度不变，
    // 主滚动容器不会忽有忽无。三个面板仍保持挂载（仅切换显示类），草稿与原始 JSON 编辑态不丢。
    // 票 95：页级保存从页头工具条移到贴底常驻操作栏（规范 6.3），页签条上移贴页头。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader className="shrink-0" title="网关策略" />
      {/* 表单顶部必填说明（规范 12）：必填字段集中在「流量策略」的重试与健康驱逐组。 */}
      <RequiredFieldsNote className="shrink-0" />

      {/* 保存结果反馈留在页头下方（保存发生在底栏，反馈紧跟页头不随内容滚动）。 */}
      {showSaveBar && (
        <SaveFeedback
          className="shrink-0"
          feedback={saveFeedback}
          reloading={
            policies.isFetching || guardrails.isFetching || (canManageMcp && mcpServers.isFetching)
          }
          onReload={() => reloadAndReconcile()}
          appliedTitle={appliedTitle}
          appliedVariant={appliedVariant}
          conflictDescription={conflictDescription}
        />
      )}

      {showSaveBar && draftState.reconciled !== null && (
        <Alert variant="info" className="shrink-0" data-slot="save-reconcile-notice">
          <AlertTitle>核对结果</AlertTitle>
          <AlertDescription>{describeReconcile(draftState.reconciled)}</AlertDescription>
        </Alert>
      )}

      <TabBar
        className="shrink-0"
        ariaLabel="网关策略分区"
        items={tabs}
        value={tab}
        onValueChange={setTab}
      />

      {/* 内容区：表单页签（策略/护栏/MCP）自身内部滚动；配置版本页签是表格，自己填满剩余高度。
          三个面板保持挂载（仅切换显示类），Tab 切换不丢草稿与原始 JSON 编辑态。 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* 三个滚动容器内留 6px：首行工具条的按钮贴边，焦点描边（2px + 2px 偏移）不被
            overflow-y-auto 裁掉（规范 15.2、6.2）。 */}
        <div className={tab === "policies" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
          <div className="p-1.5">
            <PoliciesTab
              data={policies.data}
              draft={policyDraft}
              onDraftChange={(draft) => dispatchDraft({ type: "set-policies", draft })}
              canWrite={canWrite}
              dirtyCount={dirtyPolicies}
              saveErrorLines={saveErrorLines}
            />
          </div>
        </div>
        <div className={tab === "guardrails" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
          <div className="p-1.5">
            <GuardrailsTab
              data={guardrails.data}
              draft={guardrailDraft}
              onDraftChange={(draft) => dispatchDraft({ type: "set-guardrails", draft })}
              canWrite={canWrite}
              dirtyCount={dirtyGuardrails}
            />
          </div>
        </div>
        {canManageMcp ? (
          <div className={tab === "mcp" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
            <div className="p-1.5">
              <McpTab
                data={mcpData}
                draft={mcpDraft}
                onDraftChange={(draft) => dispatchDraft({ type: "set-mcp", draft })}
                canWrite={canManageMcp}
                dirtyCount={dirtyMcp}
              />
            </div>
          </div>
        ) : null}
        <div className={tab === "reminders" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
          <div className="p-1.5">
            <RemindersTab
              data={policies.data}
              draft={policyDraft}
              onDraftChange={(draft) => dispatchDraft({ type: "set-policies", draft })}
              canWrite={canWrite}
              dirtyCount={dirtyPolicies}
            />
          </div>
        </div>
        {/* 配置版本按 config:read 显隐（tabs 已过滤），只有真选中时才挂载。 */}
        {tab === "revisions" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <ConfigRevisionsTab />
          </div>
        ) : null}
      </div>

      {/* 贴底常驻操作栏（规范 6.3 / 12，票 95）：页级保存从页头移到这里——左未保存摘要与
          保存受阻原因，右「试运行校验 / 保存」。配置版本页签看已发布版本，不显示。 */}
      {showSaveBar && (
        <SaveBar
          className="shrink-0"
          left={
            <div className="flex flex-col gap-0.5">
              <span>
                {dirtyTotal === 0
                  ? canManageMcp
                    ? "没有待保存修改：保存与试运行保持禁用；改动任一分区后按钮才可用。流量策略（含提示词注入）、护栏、MCP 共用一次原子保存：所选分区一次写入、一次下发、一次确认与版本留档；任一分区失败都不会写入半批。"
                    : "没有待保存修改：保存与试运行保持禁用；改动任一分区后按钮才可用。流量策略（含提示词注入）、护栏共用一次原子保存：所选分区一次写入、一次下发、一次确认与版本留档；任一分区失败都不会写入半批。"
                  : `待保存修改 ${dirtyTotal} 处：流量策略（含提示词注入） ${dirtyPolicies} · 护栏 ${dirtyGuardrails}${
                      canManageMcp ? ` · MCP ${dirtyMcp}` : ""
                    }`}
              </span>
              {policyProblem !== null ? (
                <span className="text-warning-text" data-slot="save-blocked">
                  流量策略暂不能保存：{policyProblem}
                </span>
              ) : null}
            </div>
          }
        >
          {canWrite ? (
            <>
              <Button
                variant="secondary"
                size="lg"
                loading={validating}
                loadingLabel="校验中…"
                onClick={() => void validateAll()}
                disabled={dirtyTotal === 0 || busy || policyProblem !== null}
                title={policyProblem !== null ? "流量策略暂不能保存：" + policyProblem : undefined}
              >
                <ACTION_ICONS.dryRun className="h-3.5 w-3.5" /> 试运行校验
              </Button>
              <Button
                variant="primary"
                size="lg"
                loading={saving}
                loadingLabel={saveFeedback.buttonLabel}
                onClick={saveAll}
                disabled={dirtyTotal === 0 || busy || policyProblem !== null || saveFeedback.locked}
                title={
                  saveFeedback.verifying
                    ? SAVE_VERIFYING_TEXT
                    : saveFeedback.locked
                      ? saveFeedback.phase === "inconsistent"
                        ? "线上配置状态待核对：先点上方「刷新核对」，确认线上状态后再保存"
                        : "请求结果待核对：先点上方「刷新核对」，确认服务端有没有写入再保存"
                      : policyProblem !== null
                        ? "流量策略暂不能保存：" + policyProblem
                        : undefined
                }
              >
                <ACTION_ICONS.save className="h-3.5 w-3.5" /> {saveFeedback.buttonLabel}
              </Button>
            </>
          ) : (
            <span className="text-2xs text-faint">只读账号不能保存或试运行校验</span>
          )}
        </SaveBar>
      )}

      {/* 票 139：保存前的影响摘要（规范 10.3 普通确认、10.6 预览与影响摘要）。
          说明里必须写明会立即影响线上流量——这一页的保存不是本地草稿，是下发。 */}
      <ConfirmDialog
        open={confirmSaveOpen}
        onOpenChange={setConfirmSaveOpen}
        title={"保存并下发 " + dirtyZones.length + " 个分区？"}
        description={
          <>
            <span data-slot="save-confirm-zones">
              {dirtyZones.map((zone) => zone.label + " " + zone.count + " 处").join(" · ")}
            </span>
            <span className="mt-1 block">
              将下发到基座网关并立即影响线上流量；所选分区作为一批写入并只下发一次，任一校验、版本或下发失败都不会留下半批改动，三份草稿都会保留，可在核对后重试。
            </span>
            <span className="mt-1 block" data-slot="save-confirm-prompt-injection">
              提示词注入：启用的条目会在请求体改写完成后，按列表顺序追加到
              chat（/v1/chat/completions）请求中各首条目标角色消息的 content
              尾部；目标角色没有消息时跳过，不新建消息。每条启用的注入都会增加输入词元用量。
            </span>
          </>
        }
        confirmLabel="保存"
        requireInput="下发"
        onConfirm={confirmSave}
      />

      {leaveGuard}
    </div>
  );
}
