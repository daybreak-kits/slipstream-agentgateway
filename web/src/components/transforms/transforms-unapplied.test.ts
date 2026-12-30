import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatTransformsJson, parseTransformsJson } from "@/lib/transforms/document";
import { transformsEditorDirty, transformsJsonUnapplied } from "@/lib/transforms/unapplied";
import type { UpstreamTransforms } from "@/types";

const EMPTY: UpstreamTransforms = {
  request_headers: [],
  request_body: [],
  response_headers: [],
  response_body: [],
  request_params: [],
};

describe("G-04A 回归：非法 JSON 切回可视化后仍上报未应用", () => {
  it("真实 parseTransformsJson 非法输入产生 issues：JSON 视图与切回 visual 都报未应用，重新载入/清空后才解除", () => {
    const parsed = parseTransformsJson('{"request_headers": "oops"}');
    expect(parsed.document).toBeNull();
    expect(parsed.issues.length).toBeGreaterThan(0);
    const state = { jsonIssues: parsed.issues, jsonText: '{"request_headers": "oops"}', value: EMPTY };
    expect(transformsJsonUnapplied({ ...state, view: "json" })).toBe(true);
    // 切回可视化：jsonIssues/jsonText 仍留在子编辑器状态里（changeView 不清），必须继续报脏。
    expect(transformsJsonUnapplied({ ...state, view: "visual" })).toBe(true);
    // 点击「重新载入 JSON」清空问题并恢复 canonical 文本，可视化下才不报脏。
    expect(transformsJsonUnapplied({ view: "visual", jsonIssues: [], jsonText: formatTransformsJson(EMPTY), value: EMPTY })).toBe(false);
  });

  it("JSON 视图合法格式但尚未 canonical 保守报脏；canonical 后不报脏", () => {
    expect(transformsJsonUnapplied({ view: "json", jsonIssues: [], jsonText: "{\"request_headers\":[]}", value: EMPTY })).toBe(true);
    expect(transformsJsonUnapplied({ view: "json", jsonIssues: [], jsonText: formatTransformsJson(EMPTY), value: EMPTY })).toBe(false);
    expect(transformsJsonUnapplied({ view: "visual", jsonIssues: [], jsonText: "stale text", value: EMPTY })).toBe(false);
  });
});

describe("G-04B 回归：包装层把 canonical dirty 与子编辑器 unapplied 合并上报", () => {
  it("非法 JSON 不改 draft（canonicalDirty=false）时 wrapper dirty 仍为 true；正常草稿 dirty 不受影响", () => {
    expect(transformsEditorDirty({ canonicalDirty: false, unapplied: true })).toBe(true);
    expect(transformsEditorDirty({ canonicalDirty: true, unapplied: false })).toBe(true);
    expect(transformsEditorDirty({ canonicalDirty: false, unapplied: false })).toBe(false);
  });

  it("真实组件接线：子编辑器上报接到包装层 state，包装层以合并结果调用 onDirtyChange；上游详情用该状态守卫切页签/离页", () => {
    const editor = readFileSync(new URL("./transforms-editor.tsx", import.meta.url), "utf8");
    expect(editor).toContain("transformsJsonUnapplied({ view, jsonIssues, jsonText, value })");
    expect(editor).not.toContain('view === "json" && (jsonIssues.length > 0');
    expect(editor).toContain("const [unappliedJson, setUnappliedJson] = useState(false);");
    expect(editor).toContain("onUnappliedChange={setUnappliedJson}");
    expect(editor).toContain("const hasUnsavedTransforms = transformsEditorDirty({");
    expect(editor).toContain("canonicalDirty: dirty,");
    expect(editor).toContain("unapplied: unappliedJson,");
    expect(editor).toContain("onDirtyChange?.(hasUnsavedTransforms);");
    const upstream = readFileSync(new URL("../../pages/upstream_detail.tsx", import.meta.url), "utf8");
    // 模型域在集成时补入了补录失败密钥的未保存来源；未应用 JSON 仍必须参与同一个离页脏状态。
    expect(upstream).toContain(
      "const dirty = draftDirty || newDraftDirty || transformsDirty || supplementDirty;",
    );
    expect(upstream).toContain('if (activeTab === "transforms" && transformsDirty)');
    expect(upstream).toContain("<TransformsEditor upstreamId={upstream.id} onDirtyChange={setTransformsDirty} />");
  });
});
