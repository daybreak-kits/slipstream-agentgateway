import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SessionSaveNotice } from "./session-save-notice";

function render(reason: "quota" | "security" | "unavailable" | "unknown" | null): string {
  return renderToStaticMarkup(
    createElement(SessionSaveNotice, { reason, onRetry: () => undefined }),
  );
}

describe("F12 本机保存失败提示（SSR）", () => {
  it("配额满：持续可感知的警告说明仅本页有效/会丢失、建议导出并提供可用重试按钮", () => {
    const html = render("quota");
    expect(html).toContain('role="alert"');
    expect(html).toContain("会话未能保存到本机");
    expect(html).toContain("仅在本页有效");
    expect(html).toContain("刷新或关闭后会丢失");
    expect(html).toContain("导出备份");
    expect(html).toContain("存储空间不足");
    expect(html).toContain("重试保存");
    expect(html).toContain('<button type="button"');
    expect(html).not.toMatch(/<button[^>]*\sdisabled(?:\s|=|>)/);
  });

  it("隐私模式/站点存储被禁用：说明权限原因，不把写入失败说成已保存", () => {
    const html = render("security");
    expect(html).toContain("会话未能保存到本机");
    expect(html).toContain("仅在本页有效");
    expect(html).toMatch(/隐私模式|站点存储/);
    expect(html).toContain("重试保存");
    expect(html).not.toContain("已保存到本机");
  });

  it("未知/不可用原因有通用说明；恢复成功后 reason=null 提示消失", () => {
    for (const reason of ["unavailable", "unknown"] as const) {
      const html = render(reason);
      expect(html).toContain("会话未能保存到本机");
      expect(html).toContain("仅在本页有效");
      expect(html).toContain("重试保存");
    }
    expect(render(null)).toBe("");
  });
});
