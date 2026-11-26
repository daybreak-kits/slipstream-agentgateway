import { beforeEach, describe, expect, it, vi } from "vitest";

const { getPublicModel, getUpstream, getKey } = vi.hoisted(() => ({
  getPublicModel: vi.fn(),
  getUpstream: vi.fn(),
  getKey: vi.fn(),
}));

vi.mock("./index", () => ({
  controlPlane: {
    models: { getPublicModel },
    upstreams: { get: getUpstream },
    clientKeys: { get: getKey },
  },
}));

import {
  loadClientKeyLatest,
  loadPublicModelLatest,
  loadUpstreamLatest,
  reloadLatestRow,
} from "./latest-row";

describe("票 51「加载最新内容」按 id 重取（30 处接线点）", () => {
  beforeEach(() => {
    getPublicModel.mockReset();
    getUpstream.mockReset();
    getKey.mockReset();
  });

  it("公开模型编辑器按 id 取详情并回填", async () => {
    const row = { id: "pm_01", version: 4 };
    getPublicModel.mockResolvedValue(row);
    const apply = vi.fn();
    await reloadLatestRow(() => loadPublicModelLatest("pm_01"), apply);
    expect(getPublicModel).toHaveBeenCalledWith("pm_01");
    expect(apply).toHaveBeenCalledWith(row);
  });

  it("上游编辑按 id 取详情并回填", async () => {
    const row = { id: "up_01", version: 9 };
    getUpstream.mockResolvedValue(row);
    const apply = vi.fn();
    await reloadLatestRow(() => loadUpstreamLatest("up_01"), apply);
    expect(getUpstream).toHaveBeenCalledWith("up_01");
    expect(apply).toHaveBeenCalledWith(row);
  });

  it("连接密钥按 id 取详情并回填", async () => {
    const row = { id: "ak_01", version: 2 };
    getKey.mockResolvedValue(row);
    const apply = vi.fn();
    await reloadLatestRow(() => loadClientKeyLatest("ak_01"), apply);
    expect(getKey).toHaveBeenCalledWith("ak_01");
    expect(apply).toHaveBeenCalledWith(row);
  });

  it("重取失败不调用回填", async () => {
    getKey.mockRejectedValue(new Error("boom"));
    const apply = vi.fn();
    await expect(reloadLatestRow(() => loadClientKeyLatest("ak_01"), apply)).rejects.toThrow(
      "boom",
    );
    expect(apply).not.toHaveBeenCalled();
  });
});
