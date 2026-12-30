import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BatchFailureAlert, BatchReceiptAlert, type BatchReceipt } from "./batch-receipt";

const receipt: BatchReceipt = {
  title: "批量关闭",
  outcome: {
    changed: ["u1"],
    missing: ["u2"],
    failed: [{ id: "u3", message: "根用户不可停用" }],
  },
  names: { u1: "张运营", u2: "李离职", u3: "根用户" },
};

describe("A43-06 批量操作回执（v4.3 FB-05）", () => {
  it("部分失败时逐项列出已生效、已不存在与失败对象和原因，并留在页内可关闭", () => {
    const html = renderToStaticMarkup(
      createElement(BatchReceiptAlert, { receipt, onDismiss: () => undefined }),
    );
    expect(html).toContain('data-slot="batch-receipt"');
    expect(html).toContain('data-batch-state="partial"');
    expect(html).toContain("部分没有生效");
    expect(html).toContain("张运营");
    expect(html).toContain("李离职");
    expect(html).toContain("根用户：根用户不可停用");
    expect(html).toContain("关闭回执");
  });

  it("全部生效时用成功态并列出已生效对象；整批失败也有页内错误提示", () => {
    const ok = renderToStaticMarkup(
      createElement(BatchReceiptAlert, {
        receipt: { ...receipt, title: "批量启用", outcome: { changed: ["u1"], missing: [], failed: [] } },
        onDismiss: () => undefined,
      }),
    );
    expect(ok).toContain('data-batch-state="success"');
    expect(ok).toContain("已生效（1）：");
    expect(ok).toContain("张运营");
    const failed = renderToStaticMarkup(
      createElement(BatchFailureAlert, {
        failure: { title: "批量删除", message: "选中里有一个不可删除，整批未执行" },
        onDismiss: () => undefined,
      }),
    );
    expect(failed).toContain("批量删除没有执行");
    expect(failed).toContain("整批未执行");
  });

  it("用户面板批量启停先走 L2 确认（默认焦点取消），不再点击即提交", () => {
    const source = readFileSync(new URL("./users-panel.tsx", import.meta.url), "utf8");
    expect(source).not.toContain('onClick={() => batchAction.mutate({ action: "enable" })}');
    expect(source).not.toContain('onClick={() => batchAction.mutate({ action: "disable" })}');
    expect(source).toContain('onClick={() => askBatchToggle("enable")}');
    expect(source).toContain('onClick={() => askBatchToggle("disable")}');
    expect(source).toContain('initialFocus="cancel"');
    expect(source).toContain('destructive={batchConfirm.action === "disable"}');
    expect(source).not.toContain("reportBatchResult");
    expect(source).toContain("<BatchReceiptAlert receipt={batchReceipt}");
  });
});
