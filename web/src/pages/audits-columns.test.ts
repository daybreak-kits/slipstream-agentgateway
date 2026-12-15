import type { ColumnDef } from "@tanstack/react-table";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { auditColumns } from "@/pages/audits";
import type { AuditLog } from "@/types";

/**
 * 票 160：审计表的动作、对象、操作者三列说人话。
 *
 * 中文化由后端给（action_label / target_name / actor_name），原始值仍随行返回：它挂在
 * 单元格的 title 上供排障，也仍是「按动作筛选」匹配的值。详情摘要列撤掉，原始 JSON
 * 只在详情抽屉里看。
 */

function makeRow(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: "aud_1",
    actor: "usr_x",
    action: "set_transforms",
    action_label: "更新改写规则",
    target_name: "测试上游",
    actor_name: "张三",
    category: "channel",
    target: "up_x",
    detail: '{"a":1}',
    created_at: "2026-12-15T00:00:00+08:00",
    ...overrides,
  };
}

function column(header: string): ColumnDef<AuditLog, unknown> {
  const found = auditColumns({ timezone: "local", openDetail: () => {} }).find(
    (item) => item.header === header,
  );
  if (!found) throw new Error("没有这一列：" + header);
  return found;
}

function renderCell(header: string, row: AuditLog): string {
  const cell = column(header).cell as unknown as (ctx: {
    row: { original: AuditLog };
  }) => ReactElement | null;
  return renderToStaticMarkup(cell({ row: { original: row } }));
}

describe("票 160：审计表的列可读", () => {
  it("不再有详情摘要列：原始 JSON 只留在详情抽屉里", () => {
    const headers = auditColumns({ timezone: "local", openDetail: () => {} }).map(
      (item) => item.header,
    );
    expect(headers).not.toContain("详情摘要");
  });

  it("动作列显示中文名，原始动作值挂在 title 上", () => {
    const html = renderCell("动作", makeRow());
    expect(html).toContain("更新改写规则");
    expect(html).toContain('title="set_transforms"');
    // 中文动作名不是代码，不再用等宽字体。
    expect(html).not.toContain("font-mono");
  });

  it("对象列显示名称，原始 ID 挂在 title 上", () => {
    const html = renderCell("对象", makeRow());
    expect(html).toContain("测试上游");
    expect(html).toContain('title="up_x"');
  });

  it("操作者列显示人名，原始 actor 挂在 title 上", () => {
    const html = renderCell("操作者", makeRow());
    expect(html).toContain("张三");
    expect(html).toContain('title="usr_x"');
  });

  it("名称查不到时回退原始值，空对象显示短横线", () => {
    // 配置版本这类没有名称列的实体：后端已回退成原 ID，界面照原样显示。
    expect(renderCell("对象", makeRow({ target_name: "rev1", target: "rev1" }))).toContain("rev1");
    expect(renderCell("对象", makeRow({ target_name: "", target: "" }))).toContain("-");
    expect(renderCell("操作者", makeRow({ actor_name: "", actor: "system" }))).toContain("system");
  });
});
