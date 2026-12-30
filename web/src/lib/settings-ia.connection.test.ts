import { describe, expect, it } from "vitest";

import { connectionInfoState } from "./settings-ia";

describe("连接信息四态判定", () => {
  it("首次失败且无数据是 error，不得落到未启用/未配置", () => {
    expect(connectionInfoState({ data: undefined, isPending: false, isError: true })).toBe("error");
  });
  it("有缓存数据的刷新失败是 stale，保留旧值并标可能过期", () => {
    expect(
      connectionInfoState({
        data: { gateway_base_url: "https://gw.example" },
        isPending: false,
        isError: true,
      }),
    ).toBe("stale");
  });
  it("无数据加载中是 loading，成功后是 ready", () => {
    expect(connectionInfoState({ data: undefined, isPending: true, isError: false })).toBe(
      "loading",
    );
    expect(
      connectionInfoState({ data: { gateway_base_url: null }, isPending: false, isError: false }),
    ).toBe("ready");
  });
});
