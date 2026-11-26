import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  GatewayRuntime,
  JobStatus,
  StartupStatus,
  UsagePullStatus,
} from "@/lib/control-plane/operations/system";
import type { ConfigRevision } from "@/types";

import {
  GatewayStatusSection,
  JobsSection,
  PullAndAttemptSection,
  RecentApplySection,
  StartupStatusSection,
} from "./system-status-sections";

function runtime(overrides: Partial<GatewayRuntime> = {}): GatewayRuntime {
  return {
    admin_enabled: true,
    online: true,
    version: "1.2.3",
    synchronized: true,
    last_error: "",
    checked_at_ms: 1_760_000_000_000,
    checked_at: "2026-10-09T12:00:00+08:00",
    config_state: "ok",
    config_state_label: "已同步",
    last_apply_confirmed: true,
    last_attempt_push_at_ms: null,
    last_attempt_push_at: null,
    ...overrides,
  };
}

const usage: UsagePullStatus = {
  last_success_at_ms: 1_760_000_000_000,
  last_success_at: "2026-10-09T12:00:00+08:00",
  last_status: "ok",
  last_run_at_ms: 1_760_000_000_000,
  last_run_at: "2026-10-09T12:00:00+08:00",
  interval_seconds: 60,
  next_run_at_ms: 1_760_000_060_000,
  next_run_at: "2026-10-09T12:01:00+08:00",
};

const revision: ConfigRevision = {
  id: "cr_42",
  artifact_hash: "abc",
  adapter_id: "openai-chat",
  operator: "ops-admin",
  reason: "手动下发",
  trigger: "manual",
  status: "active",
  has_full_content: true,
  previous_revision_id: null,
  error_detail: "",
  validation_note: "",
  created_at_ms: 1_760_000_000_000,
};

const startup: StartupStatus = {
  refused: false,
  necessary: [{ key: "db", label: "数据库连接", ok: true, detail: "正常" }],
  degraded: [{ key: "admin", label: "基座网关管理接口", ok: false, detail: "未启用" }],
  necessary_ok: true,
};

const job: JobStatus = {
  job: "usage_pull",
  label: "使用日志回流",
  last_run_at_ms: 1_760_000_000_000,
  last_run_at: "2026-10-09T12:00:00+08:00",
  last_status: "ok",
  consecutive_failures: 0,
  next_run_at_ms: 1_760_000_060_000,
  next_run_at: "2026-10-09T12:01:00+08:00",
  recent_runs: [
    {
      started_at_ms: 1_759_999_999_800,
      finished_at_ms: 1_760_000_000_000,
      duration_ms: 200,
      ok: true,
      skipped: false,
      summary: "拉到 12 条",
      error: null,
    },
  ],
};

describe("系统状态分区（票 60 乙-4）", () => {
  it("离线时给出离线与降级提示，并说明配置是否生效无法确认", () => {
    const html = renderToStaticMarkup(
      createElement(GatewayStatusSection, {
        runtime: runtime({ online: false, config_state: "unknown" }),
      }),
    );
    expect(html).toContain("网关离线");
    expect(html).toContain("配置是否生效无法确认");
    expect(html).toContain("降级");
  });

  it("在线但配置没生效时单独提示，不把在线当正常", () => {
    const html = renderToStaticMarkup(
      createElement(GatewayStatusSection, {
        runtime: runtime({ config_state: "abnormal", synchronized: false }),
      }),
    );
    expect(html).toContain("配置异常");
    expect(html).toContain("在线但配置没有生效");
  });

  it("启动检查列出必要项与降级项", () => {
    const html = renderToStaticMarkup(
      createElement(StartupStatusSection, { startup }),
    );
    expect(html).toContain("必要项");
    expect(html).toContain("数据库连接");
    expect(html).toContain("降级");
    expect(html).toContain("基座网关管理接口");
  });

  it("后台任务显示中文名、上次/下次与最近运行记录", () => {
    const html = renderToStaticMarkup(createElement(JobsSection, { jobs: [job] }));
    expect(html).toContain("使用日志回流");
    expect(html).toContain("拉到 12 条");
    expect(html).toContain("下次运行");
    expect(html).toContain("展开最近运行");
  });

  it("最近一次下发显示操作人与结果", () => {
    const html = renderToStaticMarkup(
      createElement(RecentApplySection, {
        revision,
        canRead: true,
        lastApplyConfirmed: true,
      }),
    );
    expect(html).toContain("ops-admin");
    expect(html).toContain("人工");
    expect(html).toContain("已生效");
    expect(html).toContain("基座网关已确认");
  });

  it("尝试链从未收到时显示「还没收到过」，收到后显示时间", () => {
    const never = renderToStaticMarkup(
      createElement(PullAndAttemptSection, {
        usagePull: usage,
        lastAttemptPushAtMs: null,
      }),
    );
    expect(never).toContain("使用日志约 60 秒回流一次");
    expect(never).toContain("上次收到尝试链");
    expect(never).toContain("还没收到过");
    const got = renderToStaticMarkup(
      createElement(PullAndAttemptSection, {
        usagePull: usage,
        lastAttemptPushAtMs: 1_760_000_000_000,
      }),
    );
    expect(got).not.toContain("还没收到过");
  });
});
