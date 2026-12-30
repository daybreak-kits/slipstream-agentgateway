import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { AuthFailuresPanel } from "@/components/audits/auth-failures-panel";
import { RecentApplySection } from "@/components/ops-settings/system-status-sections";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";

import { StaleDataNotice } from "./stale-data-notice";

function renderAuthPanel(client: QueryClient): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ["/audits?page=1"] },
      createElement(QueryClientProvider, { client }, createElement(AuthFailuresPanel)),
    ),
  );
}

const failureRow = {
  event_id: "evt-1",
  started_at_ms: 1_760_000_000_000,
  completed_at_ms: 1_760_000_000_050,
  duration_ms: 50,
  http_status: 401,
  source_addr: "10.9.8.7",
  http_method: "POST",
  http_path: "/v1/chat/completions",
  user_agent_name: "probe-agent",
  error: "invalid api key",
  trace_id: "trace-1",
};

describe("A43-02 刷新失败保留旧数据并标明可能过期（v4.3 FB-13）", () => {
  it("StaleDataNotice 明说上次加载、可能过期并提供重试", () => {
    const html = renderToStaticMarkup(
      createElement(StaleDataNotice, { what: "用户列表", onRetry: () => undefined }),
    );
    expect(html).toContain('data-slot="stale-data-notice"');
    expect(html).toContain("刷新失败，当前显示的是上次加载的用户列表");
    expect(html).toContain("可能已过期");
    expect(html).toContain("重试");
  });

  it("认证失败面板：已有缓存数据时重取失败仍显示旧行与过期提示，不替换成错误空态", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ["auth-failures", 1, DEFAULT_PAGE_SIZE];
    client.setQueryData(key, {
      items: [failureRow],
      total: 1,
      total_capped: false,
      next_offset: null,
    });
    const query = client.getQueryCache().find({ queryKey: key });
    query?.setState({ status: "error", error: new Error("网络中断"), fetchStatus: "idle" });
    const html = renderAuthPanel(client);
    expect(html).toContain("probe-agent");
    expect(html).toContain("10.9.8.7");
    expect(html).toContain("刷新失败，当前显示的是上次加载的认证失败记录");
    expect(html).toContain("可能已过期");
    expect(html).not.toContain("加载失败：网络中断");
  });

  it("认证失败面板：仍把无缓存时的错误交给 DataTable 完整错误态", () => {
    const source = readFileSync(
      new URL("../audits/auth-failures-panel.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain("query.isError && query.data === undefined && query.error instanceof Error");
    expect(source).toContain("query.isError && query.data !== undefined ? (");
    expect(source).toContain("onRetry={() => void query.refetch()}");
  });

  it("页面接线：本域主要读取方只在无数据时显示整页错误，有数据时展示 StaleDataNotice", () => {
    const read = (relative: string) =>
      readFileSync(new URL(relative, import.meta.url), "utf8");
    expect(read("../../pages/client_keys.tsx")).toContain(
      "error={qKeys.isError && qKeys.data === undefined ? (qKeys.error as Error).message : null}",
    );
    expect(read("../../pages/users.tsx")).toContain("tree.isError && tree.data === undefined ? (");
    expect(read("../../pages/roles.tsx")).toContain("rolesQ.isError && rolesQ.data === undefined ? (");
    expect(read("../../pages/audits.tsx")).toContain(
      "error={isError && data === undefined ? (error as Error).message : null}",
    );
    expect(read("../users/ledger-drawer.tsx")).toContain("ledger.isError && ledger.data === undefined ? (");
    expect(read("../ops-settings/fx-section.tsx")).toContain("if (fx.isError && data === undefined)");
    expect(read("../settings/oidc-bindings.tsx")).toContain("if (bindings.data === undefined)");
  });
});

describe("A43-08 最近一次下发：读取失败不冒充空数据", () => {
  const base = {
    revision: undefined,
    canRead: true,
    loading: false,
    lastApplyConfirmed: null,
  } as const;
  const renderRecent = (props: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(RecentApplySection, { ...base, ...props } as never),
      ),
    );

  it("无缓存时失败显示错误与重试，不显示「还没有下发记录」", () => {
    const html = renderRecent({
      error: "网络中断",
      errorWithData: false,
      onRetry: () => undefined,
      retrying: false,
    });
    expect(html).toContain("最近一次下发读取失败");
    expect(html).toContain("当前无法确认有没有下发记录");
    expect(html).toContain("重试");
    expect(html).not.toContain("还没有下发记录");
  });

  it("有上次成功缓存时标明可能过期；上次成功就是空也不冒充当前为空", () => {
    const html = renderRecent({
      error: "网络中断",
      errorWithData: true,
      onRetry: () => undefined,
      retrying: false,
    });
    expect(html).toContain("刷新失败，当前显示的是上次加载的最近一次下发");
    expect(html).not.toContain("还没有下发记录");
  });
});

describe("A43-03/04/07/09 接线契约（真实状态机已由 SaveFeedback 单测覆盖）", () => {
  const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");

  it("A43-04 签发密钥弹窗未复制关闭先确认，打开新密钥重置复制状态", () => {
    const source = read("../keys/issued-key-dialog.tsx");
    expect(source).toContain("useDialogDraftGuard");
    // 核心域把复制成功态收敛为 (open, secret) 代际派生；管理域的关闭保护必须消费同一真源。
    expect(source).toContain("const copiedSecret = open && copiedGeneration === copyGenerationRef.current;");
    expect(source).toContain("setCopiedGeneration(generation)");
    expect(source).toContain("copyGenerationRef.current !== generation || copyAttemptRef.current !== attempt");
    expect(source).toContain("dirty: open && secret !== \"\" && !copiedSecret");
    expect(source).toContain("onClick={guard.requestClose}");
    expect(source).toContain("guard.requestClose();");
    expect(source).toContain("{guard.confirmNode}");
  });

  it("A43-07 连接/系统/汇率均接入 SaveFeedback，不确定超时由统一状态机锁定", () => {
    const ops = read("../../pages/ops_settings.tsx");
    const fx = read("../ops-settings/fx-section.tsx");
    expect(ops.match(/useSaveFeedback\(save,/g)?.length ?? 0).toBe(2);
    expect(ops).toContain("saveLocked={saveFeedback.locked}");
    // 连接分区把统一保存反馈与“核对成功但未写入”的结论放进同一个 saveFeedback 槽位：
    // 两条都必须由本分区状态驱动；允许 JSX 排版变化，不再锁死单行 fragment 字面。
    expect(ops).toMatch(
      /saveFeedback=\{\s*<>\s*<SaveFeedback feedback=\{saveFeedback\} onReload=\{reloadLatest\} \/>\s*<OpsVerificationNotice notice=\{verificationNotice\} \/>\s*<\/>\s*\}/,
    );
    expect(ops.match(/<SaveFeedback feedback=\{saveFeedback\} onReload=\{reloadLatest\} \/>/g)).toHaveLength(2);
    expect(ops.match(/<OpsVerificationNotice notice=\{verificationNotice\} \/>/g)).toHaveLength(2);
    expect(ops).not.toContain("saveFailureReason");
    expect(ops).not.toContain("这次没有生效");
    expect(fx).toContain("useSaveFeedback(save,");
    expect(fx).toContain("<SaveFeedback feedback={saveFeedback} onReload={reloadLatest} />");
    expect(fx).toContain("if (saveFeedback.locked) return;");
    expect(fx).not.toContain("这次没有生效");
  });

  it("A43-03 运营连接/汇率按 settings 查询状态分支，权限单独判定", () => {
    const ops = read("../../pages/ops_settings.tsx");
    expect(ops).not.toContain("canWrite && settings.isSuccess");
    expect(ops).toContain('title="连接地址加载失败"');
    expect(ops).toContain('title="汇率设置加载失败"');
    expect(ops).toContain('what="连接地址设置"');
    expect(ops).toContain('what="汇率设置"');
    expect(ops).toContain("canWrite={canWrite}");
  });

  it("A43-09 主题状态卡如实区分本机生效、保存中、保存失败与已同步", () => {
    const settings = read("../../pages/settings.tsx");
    expect(settings).toContain("已在本机生效，正在保存到用户设置…");
    expect(settings).toContain("已在本机生效，但保存到用户设置失败");
    expect(settings).toContain("已同步到用户设置");
    expect(settings).not.toContain('toast.error("主题已在本机生效');
    expect(settings).toContain("disabled={save.isPending}");
  });
});
