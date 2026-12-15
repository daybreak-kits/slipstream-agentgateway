import { describe, expect, it } from "vitest";

import {
  batchDeleteDescription,
  batchDeleteTitle,
  modelsPanelBatch,
} from "./models-batch";

/**
 * 票 134：上游详情「路由与模型」面板的批量能力口径。
 *
 * 勾选列同时服务两类批量（上游模型启停/删除 与 公开状态），所以它的显形不能只跟
 * upstream_models:write 走，否则只有 public_models:write 的角色会连公开状态批量一起失去；
 * 批量条里的按钮各按自己的权限键显形。
 */
describe("modelsPanelBatch", () => {
  it("只有上游模型写权限：勾选列与启停/删除显形，不出现公开状态批量", () => {
    expect(modelsPanelBatch(true, false)).toEqual({
      showSelection: true,
      upstreamActions: true,
      publicState: false,
    });
  });

  it("只有公开模型写权限：勾选列仍显形，只出现公开状态批量", () => {
    expect(modelsPanelBatch(false, true)).toEqual({
      showSelection: true,
      upstreamActions: false,
      publicState: true,
    });
  });

  it("两个权限都有：两类批量都在", () => {
    expect(modelsPanelBatch(true, true)).toEqual({
      showSelection: true,
      upstreamActions: true,
      publicState: true,
    });
  });

  it("两个权限都没有：不显形勾选列", () => {
    expect(modelsPanelBatch(false, false)).toEqual({
      showSelection: false,
      upstreamActions: false,
      publicState: false,
    });
  });
});

describe("批量删除确认文案", () => {
  it("标题写明选中条数与对象", () => {
    expect(batchDeleteTitle(395)).toBe("删除选中的 395 个上游模型？");
  });

  it("说明写清后果、全有或全无与不可逆", () => {
    const text = batchDeleteDescription(395);
    expect(text).toContain("395");
    expect(text).toContain("任一条不可删则整批都不会删除");
    expect(text).toContain("此操作不可逆");
  });
});
