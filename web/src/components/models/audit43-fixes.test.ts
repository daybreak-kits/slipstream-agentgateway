/**
 * v4.3 模型/上游域修复回归（RED-02 / RED-05 / FB-05 / FB-04 / FB-13 / RED-03 / ERR-01 / INT-01/02/07）。
 * 覆盖：原生控件收口、密钥失败分类与保留、不确定写锁定、过期数据提示、L2 确认与页内回执。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FilePicker } from "@/components/ui/file-picker";
import { QueryStaleNotice } from "@/components/models/query-stale-notice";
import { classifyKeyAddError } from "@/components/upstreams/shared";
import {
  ApiError,
  networkError,
  responseLostError,
  timeoutError,
} from "@/lib/control-plane/errors";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("RED-02 原生控件收口到原语", () => {
  it("FilePicker 用可见 Button 承担键盘与可访问名，原生 input 仅作隐藏载体", () => {
    const html = renderToStaticMarkup(
      createElement(FilePicker, {
        onFile: () => undefined,
        inputAriaLabel: "选择价目 JSON 文件",
        children: "选择文件",
      }),
    );
    expect(html).toContain('<button');
    expect(html).toContain('type="button"');
    expect(html).toContain(">选择文件</button>");
    expect(html).toContain('type="file"');
    expect(html).toContain('class="sr-only"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('aria-label="选择价目 JSON 文件"');
  });

  it("价目导入与 models.dev 候选卡不再在业务文件里直接写原生 button/input", () => {
    const priceIo = read("../pricing/price-io.tsx");
    const bindDialog = read("./modelsdev-bind-dialog.tsx");
    expect(priceIo).not.toMatch(/<(?:button|input)\b/);
    expect(bindDialog).not.toMatch(/<(?:button|input)\b/);
    expect(priceIo).toContain("<FilePicker");
    expect(bindDialog).toContain("<Button");
    expect(bindDialog).toContain("aria-pressed={selected}");
    expect(bindDialog).not.toContain("红线 2 例外");
  });
});

describe("RED-05 / FB-05 / FB-04 密钥追加失败分类与保留", () => {
  it("timeout/network_error/response_lost 归为不确定；409 归重复；明确拒绝归 failed", () => {
    expect(classifyKeyAddError(timeoutError("/api/v1/upstreams", 30000))).toBe("uncertain");
    expect(classifyKeyAddError(networkError("网络不可达"))).toBe("uncertain");
    expect(classifyKeyAddError(responseLostError("/api/v1/keys"))).toBe("uncertain");
    expect(classifyKeyAddError(new ApiError(409, "DUPLICATE", "already exists"))).toBe("duplicate");
    expect(classifyKeyAddError(new ApiError(422, "VALIDATION_ERROR", "invalid"))).toBe("failed");
    expect(classifyKeyAddError(new Error("unknown"))).toBe("failed");
  });

  it("新建上游补录失败保留逐条草稿并允许重试，不再只计数或声称可在源密钥面板重试", () => {
    const page = read("../../pages/upstream_detail.tsx");
    expect(page).toContain("FailedPendingKey[]");
    expect(page).toContain("setSupplementFailures");
    expect(page).toContain("data-slot=\"supplement-key-failures\"");
    expect(page).toContain("丢弃草稿");
    expect(page).toContain("重试补录");
    expect(page).toContain("结果不确定的条目不会自动重试");
    expect(page).not.toContain("可在源密钥面板重试");
    expect(page).toContain("const retrySupplement = useMutation");
  });

  it("批量粘贴部分失败保留弹窗、逐条原因、未成功明文与不确定锁", () => {
    const keys = read("../upstreams/keys-panel.tsx");
    expect(keys).toContain("const [batchReport, setBatchReport]");
    expect(keys).toContain("report.failed.map((item) => item.entry.apiKey).join");
    expect(keys).toContain("未成功的条目已保留在输入框");
    expect(keys).toContain("存在结果不确定的条目");
    expect(keys).toContain("if (kind === \"duplicate\")");
    expect(keys).toContain("locked={isUncertainWriteError(add.error)}");
    expect(keys).toContain("locked={isUncertainWriteError(replace.error)}");
    expect(keys).toContain("const renameLocked = isUncertainWriteError(rename.error)");
    expect(keys).not.toContain("isTimeoutError");
  });
});

describe("FB-04 上游模型抽屉不确定写锁定", () => {
  it("不确定错误锁保存按钮、保留草稿并提供刷新核对；不自动重试", () => {
    const drawer = read("./upstream-model-drawer.tsx");
    expect(drawer).toContain("if (isUncertainWriteError(e)) setSaveUncertain(true)");
    expect(drawer).toContain("disabled={invalid || !canCost || saveUncertain}");
    expect(drawer).toContain("const verifyUncertainSave = async () =>");
    expect(drawer).toContain("data-slot=\"upstream-model-save-uncertain\"");
    expect(drawer).toContain("请勿重复保存");
  });
});

describe("独立复核退回修复 B1/M1/低风险（行为测试见 upstream-reload.test.ts、public-state-pending.test.ts）", () => {
  it("B1 新建不确定不调用空 id 详情/列表回填，只给人工核对与显式放弃；已有 id 仍走校验后的真实回读", () => {
    const page = read("../../pages/upstream_detail.tsx");
    expect(page).toContain("if (isNew || id.trim() === \"\") throw new Error(NEW_UPSTREAM_UNVERIFIABLE_MESSAGE)");
    expect(page).toContain("await loadVerifiedUpstreamRow(id, loadUpstreamLatest, (row) => {");
    expect(page).not.toContain("loadUpstreamLatest(id)");
    expect(page).not.toContain("reloadLatestRow");
    expect(page).toContain("newUncertainLocked ? (");
    expect(page).toContain("<NewUpstreamUncertainAlert");
    expect(page).toContain("onAbandon={() => setAbandonNewConfirm(true)}");
    expect(page).toContain("const discardNewUncertainDraft = () => {");
    expect(page).toContain("saveFeedback.reset();");
    expect(page).toContain("setDraft(draftOf(null));");
    expect(page).toContain("setPendingKeys([]);");
    expect(page).toContain("title=\"放弃新建草稿并解锁？\"");
    expect(page).toContain("只会清空本页内存中的表单与全部待保存密钥明文，不会删除任何上游");
    expect(page).toContain("initialFocus=\"cancel\"");
    expect(page).toContain("可能重复创建渠道");
    expect(page).toContain("新建结果不确定：可能已创建，本页无法自动核对");
  });

  it("补录失败明文不因详情加载/读取失败被隐藏，并参与离页脏守卫直到用户处置", () => {
    const page = read("../../pages/upstream_detail.tsx");
    expect(page).toContain("const supplementDirty =");
    expect(page).toContain("supplementFailures.upstreamId === id");
    expect(page).not.toContain("upstream?.id === supplementFailures.upstreamId");
    expect(page).toContain("dirty = draftDirty || newDraftDirty || transformsDirty || supplementDirty");
    expect(page).toContain("即使详情暂时取不到，它们也不会被隐藏或清空");
    expect(page).toContain("{supplementAlert}");
    expect(page).toContain("<Skeleton className=\"h-64 w-full\" />");
    expect(page).toContain("上游不存在或加载失败");
  });

  it("重命名锁真禁编辑，关闭/完成都等待真实密钥列表核对在途，失败保留草稿与锁", () => {
    const keys = read("../upstreams/keys-panel.tsx");
    expect(keys).toContain("const [renameVerifying, setRenameVerifying] = useState(false)");
    expect(keys).toContain("disabled={rename.isPending || renameLocked || renameVerifying}");
    expect(keys).toContain("if (rename.isPending || renameLocked || renameVerifying) return;");
    expect(keys).toContain("const verifyRenameAndClose = async (): Promise<void> => {");
    expect(keys).toContain("const result = await q.refetch();");
    expect(keys).toContain("if (result.isError) throw result.error ?? new Error(\"刷新密钥列表失败\");");
    expect(keys).toContain("setRenameVerifyError(saveFailureReason(error));");
    expect(keys).toContain("if (renameLocked) {");
    expect(keys).toContain("void verifyRenameAndClose();");
    expect(keys).toContain("data-slot=\"rename-key-uncertain-lock\"");
    expect(keys).toContain("核对失败：{renameVerifyError}");
    expect(keys).toContain("当前备注输入已锁定");
    expect(keys).toContain("上次提交结果不确定：先刷新核对密钥列表；核对成功前输入与提交保持锁定");
  });

  it("M1 行与批量按钮按 mutation variables 的 ids/action/scope 归因", () => {
    const state = read("./public-state.ts");
    expect(state).toContain("export function publicStateRowPending");
    expect(state).toContain("export function publicStateBatchButtonPending");
    expect(state).toContain("variables.scope === \"row\"");
    expect(state).toContain("variables?.scope === \"batch\"");
    const cell = read("./public-state-cell.tsx");
    expect(cell).toContain("publicStateBatchButtonPending(\"enable\", mutation)");
    expect(cell).toContain("publicStateBatchButtonPending(\"disable\", mutation)");
    expect(cell).toContain("scope: \"batch\"");
    expect(cell).not.toContain("mutation.isPending && mutation.variables?.action");
    for (const source of [read("./upstream-models-tab.tsx"), read("../upstreams/models-panel.tsx")]) {
      expect(source).toContain("pending={publicStateRowPending(row, publicState)}");
      expect(source).toContain("busy={publicState.isPending}");
      expect(source).toContain('onToggle={(request) => publicState.mutate({ ...request, scope: "row" })}');
    }
  });
});

describe("FB-13 / RED-03 刷新失败保留旧值、假空态与错误态", () => {
  it("QueryStaleNotice 标明可能过期并提供重试动作", () => {
    const html = renderToStaticMarkup(
      createElement(QueryStaleNotice, { error: new Error("网络中断"), what: "上游模型", onRetry: () => undefined }),
    );
    expect(html).toContain('data-slot="stale-data-notice"');
    expect(html).toContain("可能已过期");
    expect(html).toContain("网络中断");
    expect(html).toContain("重试");
  });

  it("轮询列表有数据时失败不再交给 DataTable 的错误分支覆盖旧行，并展示过期提示", () => {
    for (const [file, token] of [
      ["../../pages/upstreams.tsx", "上游渠道"],
      ["../upstreams/models-panel.tsx", "路由与模型"],
      ["./upstream-models-tab.tsx", "上游模型"],
      ["./public-models-tab.tsx", "公开模型"],
      ["../pricing/cache-prices.tsx", "缓存价"],
      ["../pricing/upstream-prices.tsx", "上游进价"],
    ] as const) {
      const source = read(file);
      expect(source, file).toContain("<QueryStaleNotice");
      expect(source, file).toContain(token);
      if (file.includes("/pages/upstreams") || file.includes("models-panel") || file.includes("-models-tab")) {
        expect(source, file).toContain("error={q.isError && !q.data ? (q.error as Error).message : null}");
      }
    }
    expect(read("../pricing/cache-prices.tsx")).toContain("error={modelsQuery.data ? null : error}");
    expect(read("../pricing/upstream-prices.tsx")).toContain("error={modelsQuery.data ? null : modelError}");
  });

  it("公开售价第二段请求在途保持骨架，不再把售价未到渲染成「还没有公开模型」；缺失行有显式提示", () => {
    const prices = read("../pricing/public-prices.tsx");
    expect(prices).toContain("const pricePendingForPage = pageModelIds.length > 0 && pricesQuery.isPending");
    expect(prices).toContain("const tableLoading = modelsQuery.isLoading || pricePendingForPage");
    expect(prices).toContain("loading={tableLoading}");
    expect(prices).toContain("public-price-missing");
    expect(prices).toContain("有 {missingPriceCount} 个公开模型未返回售价");
  });

  it("自动注册组首载/失败不再因 total=0 整组消失，旧行刷新失败保留并标过期", () => {
    const tab = read("./public-models-tab.tsx");
    expect(tab).toContain("const showAutoGroup = autoGroupVisible(autoCount) || qAuto.isPending || qAuto.isError");
    expect(tab).toContain('{showAutoGroup ? (');
    expect(tab).toContain("自动注册（读取失败）");
    expect(tab).toContain("{qAuto.isError && qAuto.data ? (");
    expect(tab).toContain('what="自动注册行"');
  });

  it("持久化模型测试结果读取失败有提示与重试，不再静默当成未测试", () => {
    const panel = read("../upstreams/models-panel.tsx");
    expect(panel).toContain("resultsQ.isError ? (");
    expect(panel).toContain("持久化测试结果读取失败");
    expect(panel).toContain("void resultsQ.refetch()");
  });
});

describe("INT-10 / ERR-01 / INT-01/02 / INT-07 交互约束", () => {
  it("模型管理切页签先检查共享脏源并复用 ConfirmDialog，取消保留价目草稿", () => {
    const page = read("../../pages/models.tsx");
    expect(page).toContain("const requestTab = (next: string) =>");
    expect(page).toContain("if (isDirty())");
    expect(page).toContain("setPendingTab(next)");
    expect(page).toContain("onValueChange={requestTab}");
    expect(page).toContain("initialFocus");
    expect(page).toContain("放弃修改");
    expect(page).not.toContain("onValueChange={setTab}");
  });

  it("批量启停/公开状态必须经确认；部分失败保留勾选与页内回执", () => {
    const upstreams = read("../../pages/upstreams.tsx");
    expect(upstreams).toContain("const [pendingBatch, setPendingBatch]");
    expect(upstreams).toContain("initialFocus=\"cancel\"");
    expect(upstreams).toContain("data-slot=\"batch-receipt\"");
    expect(upstreams).toContain("setSelected(new Set([...result.failed.map((item) => item.id), ...result.missing]))");
    expect(upstreams).toContain("announceSavePartial");
    for (const file of ["./upstream-models-tab.tsx", "./public-models-tab.tsx", "../upstreams/models-panel.tsx"]) {
      const source = read(file);
      expect(source, file).toContain("BatchReceiptAlert");
      expect(source, file).toContain("setPendingBatchAction");
      expect(source, file).toContain("initialFocus=\"cancel\"");
      expect(source, file).toContain("executeBatch");
      expect(source, file).toContain("bad.size > 0 ? new Set(ids.filter((id) => bad.has(id))) : new Set()");
    }
    const cell = read("./public-state-cell.tsx");
    expect(cell).toContain("批量公开/隐藏会同时改变多条对外直连别名");
    expect(cell).toContain('initialFocus="cancel"');
    expect(cell).toContain("onDone: (result: ModelBatchResult) => void");
  });

  it("异步启停/公开状态有进行中标签，并在 mutation 层同步单飞防连点", () => {
    const availability = read("./availability.ts");
    expect(availability).toContain("const guardedMutate: typeof mutation.mutate");
    expect(availability).toContain("if (inFlightRef.current) return");
    expect(availability).toContain("inFlightRef.current = false");
    const state = read("./public-state.ts");
    expect(state).toContain("const guardedMutate: typeof mutation.mutate");
    for (const file of ["./upstream-models-tab.tsx", "./public-models-tab.tsx", "../upstreams/models-panel.tsx", "./public-state-cell.tsx"]) {
      const source = read(file);
      expect(source, file).toContain("loadingLabel=");
      expect(source, file).toMatch(/关闭中…|启用中…|解除中…|隐藏中…|公开中…/);
    }
  });

  it("可见标签：models.dev 搜索、批量粘贴密钥、价目 JSON 编辑均有关联的 Label", () => {
    const bind = read("./modelsdev-bind-dialog.tsx");
    expect(bind).toContain('<Label htmlFor="modelsdev-bind-search">搜索 models.dev 快照</Label>');
    const keys = read("../upstreams/keys-panel.tsx");
    expect(keys).toContain('<Field label="密钥列表（每行一把）">');
    expect(keys).toContain('id="batch-paste-keys"');
    const json = read("../pricing/price-json-view.tsx");
    expect(json).toContain('<Label htmlFor="price-json-editor">');
    expect(json).toContain('id="price-json-editor"');
  });
});
