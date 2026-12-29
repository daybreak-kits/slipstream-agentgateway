import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { defaultNewRolePermissions } from "@/lib/roles";
import type { PermissionGroup } from "@/lib/roles";

import { RolePermissionEditor } from "./role-permission-editor";

const MANAGE_DESCRIPTION =
  "高危能力：决定受批来源是否被运行并接触秘密，只应授予可信管理员；按既有规则可由 roles:write 显式授予自定义角色，但不因普通角色编辑权成为普通权限";
const USE_DESCRIPTION =
  "默认授予所有目标活跃账号（含内置管理员、分销商、客户与自定义角色）；可在消费侧目录中发现已开放且就绪的受管服务，并由实时使用授权判定是否获准；真实工具调用转发与执行器尚未交付，不授予任何管理能力";

const GROUPS: PermissionGroup[] = [
  {
    group: "MCP",
    permissions: [
      {
        key: "mcp:manage",
        label: "管理托管 MCP",
        description: MANAGE_DESCRIPTION,
        high_risk: true,
        default_for_new_role: false,
      },
      {
        key: "mcp:use",
        label: "使用已开放的 MCP",
        description: USE_DESCRIPTION,
        high_risk: false,
        default_for_new_role: true,
      },
    ],
  },
];

function renderEditor(value: ReadonlySet<string>, readOnly = false): string {
  return renderToStaticMarkup(
    createElement(RolePermissionEditor, { groups: GROUPS, value, onChange: () => {}, readOnly }),
  );
}

function checkboxTag(html: string, label: string): string {
  const match = html.match(new RegExp('<button[^>]*aria-label="' + label + '"[^>]*>'));
  if (match === null) throw new Error("未找到权限勾选框：" + label);
  return match[0];
}

/** 去掉标签与属性，只看用户实际能读到的矩阵正文（title 属性不算常驻说明）。 */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ");
}

describe("ticket 01：MCP 权限矩阵的默认勾选与高危警示", () => {
  it("新自定义角色默认勾选 mcp:use，不默认授予 mcp:manage", () => {
    const defaults = defaultNewRolePermissions(GROUPS);
    expect(defaults).toEqual(["mcp:use"]);
    const html = renderEditor(new Set(defaults));
    expect(checkboxTag(html, "使用已开放的 MCP（mcp:use）")).toContain('aria-checked="true"');
    expect(checkboxTag(html, "管理托管 MCP（mcp:manage）")).toContain('aria-checked="false"');
  });

  it("矩阵直接写明 mcp:use 是默认使用能力，不授予管理能力", () => {
    const html = renderEditor(new Set());
    const text = visibleText(html);
    expect(text).toContain("默认授予所有目标活跃账号");
    expect(text).toContain("发现已开放且就绪的受管服务");
    expect(text).toContain("实时使用授权判定是否获准");
    expect(text).toContain("真实工具调用转发与执行器尚未交付");
    expect(text).not.toContain("可发现并调用已开放");
    expect(text).toContain("不授予任何管理能力");
  });

  it("矩阵始终把 mcp:manage 标为高危并说明会运行受批来源、接触秘密", () => {
    const html = renderEditor(new Set());
    const text = visibleText(html);
    expect(text).toContain("决定受批来源是否被运行并接触秘密");
    expect(text).toContain("只应授予可信管理员");
  });

  it("勾选 mcp:manage 时出现独立高危警示；只读摘要也保留警示与勾选状态", () => {
    const editable = renderEditor(new Set(["mcp:manage", "mcp:use"]));
    expect(editable).toContain('data-slot="high-risk-permission-warning"');
    expect(editable).toContain("管理托管 MCP");
    const readOnly = renderEditor(new Set(["mcp:manage", "mcp:use"]), true);
    expect(readOnly).toContain('data-slot="high-risk-permission-warning"');
    expect(checkboxTag(readOnly, "管理托管 MCP（mcp:manage）")).toContain("disabled");
    expect(checkboxTag(readOnly, "使用已开放的 MCP（mcp:use）")).toContain('aria-checked="true"');
  });
});
