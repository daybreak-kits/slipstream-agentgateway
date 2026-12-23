import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "@/lib/notify";

import { describeError } from "@/components/governance/gateway-policies";
import { GuardrailsTab } from "@/components/governance/gateway-policies/guardrails-tab";
import { McpTab } from "@/components/governance/gateway-policies/mcp-tab";
import { PoliciesTab } from "@/components/governance/gateway-policies/policies-tab";
import {
  countDirtyGuardrails,
  countDirtyMcp,
  countDirtyPolicies,
  policyDraftProblem,
  promptInjectionGuide,
  type McpDraftDocument,
} from "@/components/governance/gateway-policies/helpers";
import { PageHeader } from "@/components/layout/page-header";
import { ErrorState } from "@/components/governance/panel";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SaveBar } from "@/components/ui/dirty-field";
import { RequiredFieldsNote } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { TabBar } from "@/components/ui/tabs";
import { controlPlane } from "@/lib/control-plane";
import { ApiError } from "@/lib/control-plane/errors";
import { ACTION_ICONS } from "@/lib/icons";
import { usePermissions } from "@/lib/permissions";
import { SaveFeedback, announceSaveFailed, useSaveFeedback } from "@/lib/save-feedback";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import { usePageTab } from "@/lib/use-page-tab";
import type { GuardrailConfig, PolicyConfig } from "@/lib/policies";
import { ConfigRevisionsTab } from "@/pages/config_revisions";

/**
 * 网关策略（ADR-023 第 3 条）：流量策略 / 护栏 / MCP / 配置版本单页四 Tab。
 *
 * 共用保存链：前三个 Tab 的编辑都只写各自草稿（Tab 切换不丢）；
 * 页级动作条统一「试运行校验 → 保存」——保存按分区顺序 PUT，后端在保存内
 * 完成下发并等基座网关确认（票 56）。失败时由后端回滚事务，前端只展示原因；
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
  });

  // 三份草稿：null = 该 Tab 无未保存修改；挂在页级，Tab 切换不丢。
  const [policyDraft, setPolicyDraft] = useState<PolicyConfig | null>(null);
  const [guardrailDraft, setGuardrailDraft] = useState<GuardrailConfig | null>(null);
  const [mcpDraft, setMcpDraft] = useState<McpDraftDocument | null>(null);
  const [validating, setValidating] = useState(false);
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false);

  const dirtyPolicies =
    policies.data === undefined ? 0 : countDirtyPolicies(policies.data.config, policyDraft);
  const dirtyGuardrails =
    guardrails.data === undefined
      ? 0
      : countDirtyGuardrails(guardrails.data.config, guardrailDraft);
  const dirtyMcp =
    mcpServers.data === undefined
      ? 0
      : countDirtyMcp({ servers: mcpServers.data.servers, port: mcpServers.data.port }, mcpDraft);
  const dirtyTotal = dirtyPolicies + dirtyGuardrails + dirtyMcp;
  // ADR-024 成对规则的前端门禁：4xx codes + 不完整健康组时禁止校验/保存。
  // 票 215：提示词注入覆盖的首行标记校验需要有效态下发的标记（前端不另存）。
  const injectionGuide =
    policies.data === undefined
      ? undefined
      : promptInjectionGuide(policies.data.effective.prompt_injection);
  const policyProblem = policyDraftProblem(policyDraft, { promptInjection: injectionGuide });
  // W4-G：三份草稿都挂页级，改了没保存就点侧栏离开 → 出确认框（hook 拦 <a> 与刷新）。
  const leaveGuard = useDirtyGuard(dirtyTotal > 0);

  // 票 139（规范 10.3、10.6）：保存前出影响摘要确认——分区名与条数直接用保存栏
  // 已经算好的三份计数，不另算一套；没有待保存改动时保存按钮本就禁用，不会走到这里。
  const dirtyZones = [
    { label: "流量策略", count: dirtyPolicies },
    { label: "护栏", count: dirtyGuardrails },
    { label: "MCP", count: dirtyMcp },
  ].filter((zone) => zone.count > 0);

  const clearDrafts = () => {
    setPolicyDraft(null);
    setGuardrailDraft(null);
    setMcpDraft(null);
  };

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["policies"] });
    void queryClient.invalidateQueries({ queryKey: ["guardrails"] });
    void queryClient.invalidateQueries({ queryKey: ["mcp-servers"] });
    void queryClient.invalidateQueries({ queryKey: ["config-status"] });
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
      if (mcpDraft !== null && mcpServers.data !== undefined) {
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
          action: { label: "重试", onClick: () => { void validateAll(); } },
        });
      }
    } catch (error) {
      toast.error("校验请求失败", {
        description: describeError(error),
        action: { label: "重试", onClick: () => { void validateAll(); } },
      });
    } finally {
      setValidating(false);
    }
  };

  /**
   * 保存即生效（票 56）：PUT 只负责写库，下发与基座网关确认由后端在同一个
   * 保存事务里完成；这里不再显式调用 config.apply，失败时后端已回滚。
   */
  const save = useMutation({
    mutationFn: async (): Promise<string[]> => {
      const savedTabs: string[] = [];
      if (policyDraft !== null) {
        await controlPlane.governance.savePolicies(policyDraft, policies.data?.version);
        savedTabs.push("流量策略");
      }
      if (guardrailDraft !== null) {
        await controlPlane.governance.saveGuardrails(guardrailDraft, guardrails.data?.version);
        savedTabs.push("护栏");
      }
      if (mcpDraft !== null) {
        await controlPlane.governance.saveMcpServers(mcpDraft, mcpServers.data?.version);
        savedTabs.push("MCP");
      }
      return savedTabs;
    },
    onSuccess: () => {
      clearDrafts();
      invalidateAll();
    },
  });
  const saveFeedback = useSaveFeedback(save, {
    describeApplied: (savedTabs) =>
      savedTabs.length === 0
        ? "没有待保存的改动"
        : savedTabs.join("、") + " 已写入并下发，基座网关已确认（配置版本已留档）",
  });
  const saving = save.isPending;
  const busy = validating || saving;
  // 票 211：保存（预检/下发）失败的原因行进全局改写规则段卡，不只留在通知里。
  const saveErrorLines =
    save.isError && save.error instanceof ApiError ? save.error.errorLines() : [];

  const saveAll = () => {
    if (save.isPending) return;
    if (policyDraft !== null) {
      const problem = policyDraftProblem(policyDraft, { promptInjection: injectionGuide });
      if (problem !== null) {
        announceSaveFailed(new Error(problem));
        return;
      }
    }
    setConfirmSaveOpen(true);
  };

  const confirmSave = () => {
    save.mutate();
  };

  const pending = policies.isPending || guardrails.isPending || mcpServers.isPending;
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
      : mcpServers.isError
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
    mcpServers.data === undefined
  ) {
    return (
      <ErrorState
        title={loadError?.title ?? "网关策略加载失败"}
        description={loadError?.description ?? "用户平台返回了空响应。"}
        onRetry={() => {
          void policies.refetch();
          void guardrails.refetch();
          void mcpServers.refetch();
        }}
        retrying={policies.isFetching || guardrails.isFetching || mcpServers.isFetching}
      />
    );
  }

  return (
    // 票 81 一屏布局：页头、页签条与底部保存栏固定；内容区 flex-1 min-h-0 里，
    // 三个表单页签各自内部滚动、配置版本页签是填满的表格 —— 切换页签时内容区高度不变，
    // 主滚动容器不会忽有忽无。三个面板仍保持挂载（仅切换显示类），草稿与原始 JSON 编辑态不丢。
    // 票 95：页级保存从页头工具条移到贴底常驻操作栏（规范 6.3），页签条上移贴页头。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="网关策略"
        description="默认关闭，保持现有行为；重试与健康驱逐只对显式开启的策略生效。保存后自动下发，基座网关确认才算生效。"
      />
      {/* 表单顶部必填说明（规范 12）：必填字段集中在「流量策略」的重试与健康驱逐组。 */}
      <RequiredFieldsNote className="shrink-0" />

      {/* 保存结果反馈留在页头下方（保存发生在底栏，反馈紧跟页头不随内容滚动）。 */}
      {showSaveBar && (
        <SaveFeedback
          className="shrink-0"
          feedback={saveFeedback}
          reloading={policies.isFetching || guardrails.isFetching || mcpServers.isFetching}
          onReload={() => {
            save.reset();
            clearDrafts();
            invalidateAll();
          }}
        />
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
              onDraftChange={setPolicyDraft}
              canWrite={canWrite}
              dirtyCount={dirtyPolicies}
              saveErrorLines={saveErrorLines}
              onReload={() => void policies.refetch()}
            />
          </div>
        </div>
        <div className={tab === "guardrails" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
          <div className="p-1.5">
            <GuardrailsTab
              data={guardrails.data}
              draft={guardrailDraft}
              onDraftChange={setGuardrailDraft}
              canWrite={canWrite}
              dirtyCount={dirtyGuardrails}
            />
          </div>
        </div>
        <div className={tab === "mcp" ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}>
          <div className="p-1.5">
            <McpTab
              data={mcpServers.data}
              draft={mcpDraft}
              onDraftChange={setMcpDraft}
              canWrite={canWrite}
              dirtyCount={dirtyMcp}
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
                  ? "没有待保存修改：保存与试运行保持禁用；改动任一分区后按钮才可用。三个分区共用一条保存链：写入 → 下发 → 等基座网关确认 → 配置版本留档。"
                  : `待保存修改 ${dirtyTotal} 处：流量策略 ${dirtyPolicies} · 护栏 ${dirtyGuardrails} · MCP ${dirtyMcp}`}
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
                  saveFeedback.locked
                    ? "请求超时后先点上方「刷新核对」，确认服务端有没有写入再保存"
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
              将下发到基座网关并立即影响线上流量；基座网关确认后配置版本才留档。
            </span>
            <span className="mt-1 block" data-slot="save-confirm-prompt-injection">
              提示词注入：切档会改变每个 chat 请求的输入用量。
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
