import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { KIND_LABEL, KIND_TONE, ledgerKindLabel, ledgerKindTone } from "./ledger-meta";

/**
 * 票 196：账本行只有契约一种定义。
 *
 * 手写的 LedgerEntry 曾与生成的 LedgerEntryOut 分叉：缺 user_id / source_currency / fx_missing，
 * ref_type 可空，还留着旧 mock 的 ts 字段。页面读不到币种与汇率缺失标记，而类型检查不报错。
 * 这里钉住「不再手写第二份」并钉住调用点都拿生成类型。
 */
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("账本行类型只有生成契约一份（票 196）", () => {
  it("governance/types.ts 不再手写 LedgerEntry", () => {
    expect(read("./types.ts")).not.toContain("interface LedgerEntry");
  });

  it("三个调用点都用生成的 LedgerEntryOut", () => {
    const consumers = [
      "../../lib/control-plane/http-adapter.ts",
      "../../lib/control-plane/operations/users.ts",
      "../users/ledger-drawer.tsx",
    ];
    for (const rel of consumers) {
      const source = read(rel);
      expect(source, rel).toContain("LedgerEntryOut");
      expect(source, rel).not.toContain("@/components/governance/types");
    }
  });

  it("抽屉不再消费旧 mock 的 ts 字段", () => {
    expect(read("../users/ledger-drawer.tsx")).not.toContain("entry.ts");
  });

  it("后端 kind 是自由字符串：只认词表四值，未知值原样显示、落中性色；历史 refund 只读标注", () => {
    expect(ledgerKindLabel("topup")).toBe(KIND_LABEL.topup);
    expect(ledgerKindTone("adjust")).toBe(KIND_TONE.adjust);
    expect(ledgerKindLabel("refund")).toBe("历史退款（只读）");
    expect(KIND_LABEL.adjust).toBe("调整");
    expect(ledgerKindLabel("bogus")).toBe("bogus");
    expect(ledgerKindTone("bogus")).toBe("neutral");
    expect(ledgerKindLabel("")).toBe("未知");
  });
});
