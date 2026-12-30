import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DirtyFooter, DirtySummary } from "@/components/ui/dirty-field";
import {
  OpsVerificationNotice,
  SERVER_NOT_WRITTEN_NOTICE,
  opsDraftMatchesServer,
  reconcileOpsDraftAfterServer,
} from "./ops-save-verification";
import { fxDraftMatchesServer, fxServerSnapshotOf } from "./fx-draft";

const OLD = { report_currency: "USD", timezone: "UTC-verify", payload_logging: "metadata" };
const DIRTY = { ...OLD, timezone: "Etc/Verify" };

describe("B43 运营设置核对失败不得重置草稿（真实组件红例的纯状态边界）", () => {
  it("旧实现无条件 setDraft(baseline) 会覆盖；新收敛在同值/失败/未落库时保留同一草稿引用", () => {
    // 旧效应等价：每次父级重渲染得到新 baseline 就 setDraft(baseline)。
    const oldEffect = (draft: typeof DIRTY, generatedBaseline: typeof OLD) => generatedBaseline;
    expect(oldEffect(DIRTY, { ...OLD })).toEqual(OLD); // 红：用户输入被旧服务器值覆盖
    // 新收敛：即使调用方重新生成等值基线对象，也不产生新草稿。
    const preserved = reconcileOpsDraftAfterServer(DIRTY, OLD, { ...OLD });
    expect(preserved).toBe(DIRTY);
    expect(preserved.timezone).toBe("Etc/Verify");
    expect(opsDraftMatchesServer({ ...OLD }, preserved)).toBe(false); // 核对成功但仍旧值 → dirty 保留
  });

  it("服务端确认保存成功才收口；规范空白与真实服务端推进按语义处理", () => {
    const saved = { ...OLD, timezone: "Etc/Verify" };
    expect(opsDraftMatchesServer(saved, { ...DIRTY, timezone: "Etc/Verify  " })).toBe(true);
    expect(reconcileOpsDraftAfterServer({ ...DIRTY, timezone: "Etc/Verify  " }, OLD, saved)).toBe(saved);
    const advanced = { ...OLD, timezone: "America/New_York" };
    // 别人已推进服务端版本：保留本地未保存草稿，不用他人值静默覆盖。
    expect(reconcileOpsDraftAfterServer(DIRTY, OLD, advanced)).toBe(DIRTY);
    // 本地无改动时跟随已确认的新成功基线。
    expect(reconcileOpsDraftAfterServer(OLD, OLD, advanced)).toBe(advanced);
  });
});

describe("B43 核对成功但服务器未写入：措辞与可见摘要", () => {
  it("明文说明服务器未写入、草稿已保留、可人工再保存、不会自动重放", () => {
    const html = renderToStaticMarkup(createElement(OpsVerificationNotice, { notice: SERVER_NOT_WRITTEN_NOTICE }));
    expect(html).toContain("ops-save-verification-notice");
    expect(html).toContain("服务器未写入");
    expect(html).toContain("你的草稿已保留");
    expect(html).toContain("可核对后手动再保存");
    expect(html).toContain("不会自动重放保存请求");
    expect(html).not.toContain("保存成功");
    expect(renderToStaticMarkup(createElement(OpsVerificationNotice, { notice: null }))).toBe("");
  });

  it("locked 摘要不渲染 Spinner/保存中，只显示待核对原因；真实 saving 才进行中", () => {
    const locked = renderToStaticMarkup(createElement(DirtySummary, { count: 3, locked: true }));
    expect(locked).toContain('data-locked="true"');
    expect(locked).toContain("保存结果待核对，请先刷新核对；暂不能再次保存");
    expect(locked).not.toContain("保存中");
    expect(locked).not.toContain("<svg");
    const footer = renderToStaticMarkup(createElement(DirtyFooter, { count: 1, saving: true, locked: true }));
    expect(footer).toContain("保存结果待核对");
    expect(footer).not.toContain("保存中");
    const reallySaving = renderToStaticMarkup(createElement(DirtySummary, { count: 1, saving: true }));
    expect(reallySaving).toContain("保存中…");
    expect(reallySaving).not.toContain('data-locked="true"');
  });

  it("三个运营保存分区都接入未写入通知；页面对派生源数据 memo 且不把 locked 当成 saving", () => {
    const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");
    const ops = read("../../pages/ops_settings.tsx");
    const fx = read("./fx-section.tsx");
    const tile = read("./connection-addresses.tsx");
    expect(ops.match(/<OpsVerificationNotice notice={verificationNotice} \/>/g)?.length ?? 0).toBe(2);
    expect(ops).toContain("useMemo(() => normalizeSettings(settings.data), [settings.data])");
    expect(ops).toContain("useMemo(() => schema.data?.groups ?? [], [schema.data])");
    expect(ops).toContain("const systemItems = useMemo(() => items.filter((item) => !ownedKeys.has(item.key)), [items, ownedKeys])");
    expect(ops).toContain("reconcileOpsDraftAfterServer(current, previousBaseline, baseline)");
    expect(ops).not.toContain("setDraft(baseline);\n  }, [baseline]);");
    expect(ops).not.toContain("save.isPending || saveFeedback.locked");
    expect(ops).toContain("saving={save.isPending}\n          locked={saveFeedback.locked}");
    expect(fx).toContain("<OpsVerificationNotice notice={verificationNotice} />");
    expect(fx).toContain("saving={save.isPending}\n              locked={saveFeedback.locked}");
    expect(fx).not.toContain("save.isPending || saveFeedback.locked");
    expect(tile).toContain("saving={saving}\n            locked={saveLocked}");
    expect(tile).not.toContain("saving={saving || saveLocked}");
  });
});

describe("B43 汇率核对以规范数值判断是否落库", () => {
  const oldPayload = {
    values: { fx_mode: "manual", fx_api_url: "", fx_extract_mode: "field", fx_rules_json: "{}" },
    rates: [{ currency: "CNY", rate_micro: 138889 }],
  };
  const oldServer = fxServerSnapshotOf(oldPayload as never);
  const draft = { form: { ...oldServer.form, mode: "api" }, rates: [{ currency: "CNY", rate: "0.2" }] };
  it("服务器旧快照不确认修改；保存后的规范快照才确认", () => {
    expect(fxDraftMatchesServer(oldServer, draft)).toBe(false);
    const saved = fxServerSnapshotOf({ ...oldPayload, values: { ...oldPayload.values, fx_mode: "api" }, rates: [{ currency: "CNY", rate_micro: 200000 }] } as never);
    expect(fxDraftMatchesServer(saved, { ...draft, rates: [{ currency: "CNY", rate: "0.200000" }] })).toBe(true);
    const partialSaved = fxServerSnapshotOf({ ...oldPayload, values: { ...oldPayload.values, fx_mode: "api" } } as never);
    expect(fxDraftMatchesServer(partialSaved, draft)).toBe(false); // 只写入模式、汇率仍是旧值不算保存全部草稿
    expect(fxDraftMatchesServer(saved, { ...draft, rates: [{ currency: "CNY", rate: "0.138889" }] })).toBe(false);
  });
});
