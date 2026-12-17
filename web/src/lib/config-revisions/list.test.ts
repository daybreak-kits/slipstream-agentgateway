import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  canRollbackRevision,
  revisionListFilters,
  revisionRollbackBlock,
  revisionTriggerDescription,
  revisionTriggerLabel,
  retryReason,
  rollbackAppliedDescription,
  SUMMARY_ONLY_LABEL,
} from "./list";

describe("触发原因词表只有一份（票 196）", () => {
  it("识别集合来自生成的 TriggerKind 常量，不再手抄三值", () => {
    const source = readFileSync(new URL("./list.ts", import.meta.url), "utf8");
    expect(source).toContain("Object.values(TriggerKind)");
    expect(source).not.toContain('value === "manual"');
  });
});

describe("配置版本列表的默认范围（票 61）", () => {
  it("默认只列人工下发的版本：trigger=manual 走后端筛选", () => {
    expect(revisionListFilters(false)).toEqual({ trigger: "manual" });
  });

  it("开关打开后不再加 trigger 条件：自动调整与回滚记录一并取出", () => {
    expect(revisionListFilters(true)).toEqual({});
  });
});

describe("触发原因的词表", () => {
  it("三种触发原因用中文短标签", () => {
    expect(revisionTriggerLabel("manual")).toBe("人工下发");
    expect(revisionTriggerLabel("auto")).toBe("自动调整");
    expect(revisionTriggerLabel("rollback")).toBe("回滚");
  });

  it("后端将来新增的触发原因原样显示，不白屏", () => {
    expect(revisionTriggerLabel("other")).toBe("other");
    expect(revisionTriggerLabel(null)).toBe("未知");
  });

  it("每种触发原因都有一句说明，供详情与表头提示使用", () => {
    expect(revisionTriggerDescription("manual")).toContain("保存");
    expect(revisionTriggerDescription("auto")).toContain("自动");
    expect(revisionTriggerDescription("rollback")).toContain("回滚");
  });
});

describe("回滚与对比的资格", () => {
  it("只有摘要的记录不能回滚，文案写明只留了摘要", () => {
    const row = { has_full_content: false, trigger: "manual" as const };
    expect(canRollbackRevision(row)).toBe(false);
    expect(revisionRollbackBlock(row)).toContain(SUMMARY_ONLY_LABEL);
    expect(SUMMARY_ONLY_LABEL).toBe("只留了摘要");
  });

  it("自动调整的记录不作为回滚目标", () => {
    const row = { has_full_content: true, trigger: "auto" as const };
    expect(canRollbackRevision(row)).toBe(false);
    expect(revisionRollbackBlock(row)).toContain("自动调整");
  });

  it("保留完整内容的人工与回滚记录可以回滚", () => {
    expect(canRollbackRevision({ has_full_content: true, trigger: "manual" })).toBe(true);
    expect(canRollbackRevision({ has_full_content: true, trigger: "rollback" })).toBe(true);
    expect(revisionRollbackBlock({ has_full_content: true, trigger: "rollback" })).toBeNull();
  });
});

describe("回滚的结果说明", () => {
  const target = { id: "rev_05" };

  it("生成了新的回滚版本时说清两个版本号", () => {
    expect(
      rollbackAppliedDescription(target, {
        id: "rev_09",
        trigger: "rollback",
        reason: "rollback to rev_05",
      }),
    ).toBe("已回滚到版本 rev_05，生成新版本 rev_09；基座网关已确认生效");
  });

  it("内容本来一致、没有新增版本时如实说明", () => {
    expect(
      rollbackAppliedDescription(target, {
        id: "rev_07",
        trigger: "manual",
        reason: "保存上游",
      }),
    ).toBe("已回滚到版本 rev_05；基座网关的配置本来就是这个版本，没有新增版本");
  });
});

describe("失败后重试的下发原因", () => {
  it("带上失败的版本号，便于在备注里认出来", () => {
    expect(retryReason({ id: "rev_08" })).toBe("配置版本：重试失败的下发（rev_08）");
  });

  it("没有具体版本时也给一句完整说明", () => {
    expect(retryReason(null)).toBe("配置版本：重试失败的下发");
  });
});

describe("触发原因的色调", () => {
  it("人工中性、自动调整信息色、回滚警告色，未知值落中性", async () => {
    const { revisionTriggerTone } = await import("./list");
    expect(revisionTriggerTone("manual")).toBe("neutral");
    expect(revisionTriggerTone("auto")).toBe("info");
    expect(revisionTriggerTone("rollback")).toBe("warning");
    expect(revisionTriggerTone("")).toBe("neutral");
  });
});
