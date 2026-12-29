import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ConnectionTab } from "./connection-tab";
import type { UpstreamDraft } from "./shared";

// 连接页签里的密钥/状态面板自带查询与权限 hook；本测试只渲染连接信息表单，不挂应用数据层。
vi.mock("./keys-panel", () => ({ PendingKeysPanel: () => null, UpstreamKeysPanel: () => null }));
vi.mock("./status-panel", () => ({ UpstreamStatusPanel: () => null }));

const draft: UpstreamDraft = {
  name: "demo",
  alias: "",
  baseUrl: "https://api.example.com/v1",
  apiStyle: "auto",
  enabled: true,
};

function render(nameError?: string | null): string {
  return renderToStaticMarkup(
    createElement(ConnectionTab, {
      isNew: true,
      upstream: null,
      draft,
      onDraftChange: vi.fn(),
      nameError,
      pendingKeys: [],
      onPendingKeysChange: vi.fn(),
      probe: null,
      keyTests: null,
      modelCount: 0,
      onGoModels: vi.fn(),
    }),
  );
}

function tagWith(html: string, attribute: string): string {
  return html.match(new RegExp("<[^>]*" + attribute + "[^>]*>"))?.[0] ?? "";
}

/** A11Y-04：上游标志的重名错误必须由字段通过 aria-describedby 指向，不能只依赖动态 role=alert。 */
describe("上游连接信息：重名错误的字段关联", () => {
  it("nameError 存在时 Input 标为 invalid 并指向错误文案 id，错误节点带 id 与 alert", () => {
    const html = render("上游标志已存在");
    expect(tagWith(html, 'id="up-name"')).toContain('aria-invalid="true"');
    expect(tagWith(html, 'id="up-name"')).toContain('aria-describedby="up-name-error"');
    expect(tagWith(html, 'id="up-name-error"')).toContain('role="alert"');
    expect(html).toContain("上游标志已存在");
  });

  it("没有重名错误时不留下悬空描述或无效状态", () => {
    const html = render(null);
    expect(tagWith(html, 'id="up-name"')).not.toContain("aria-invalid");
    expect(tagWith(html, 'id="up-name"')).not.toContain("aria-describedby");
    expect(html).not.toContain('id="up-name-error"');
  });
});
