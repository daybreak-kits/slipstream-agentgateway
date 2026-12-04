import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AddressTestOut } from "@/generated/contract";
import { ApiError } from "@/lib/control-plane/errors";
import type {
  SettingsAddressSnapshot,
  SettingsAddressSource,
} from "@/lib/control-plane/operations/settings";

import { ConnectionAddressesTile, type ConnectionAddressesTileProps } from "./connection-addresses";
import {
  addressEffectiveLabel,
  addressSaveRequest,
  addressSourceLabel,
  addressTestTarget,
  addressTestUnavailableHint,
  connectionAddressErrors,
  type ConnectionAddressKey,
  type ConnectionAddressValues,
} from "./connection-addresses-model";

/**
 * W10 票 03：运营设置页的「连接地址」统一分区。
 *
 * 断言页面能表达的事实：三个字段同屏、只有一个保存动作、来源/生效值来自快照、
 * 公开留空是“跟随浏览器”、只读无保存、409 提供重新加载；管理绑定地址不出现。
 */
const VALUES: ConnectionAddressValues = {
  gateway_base_url: "",
  gateway_internal_url: "",
  gateway_admin_url: "",
};

const SNAPSHOT: SettingsAddressSnapshot = {
  items: [
    {
      key: "gateway_base_url",
      label: "网关公开接入地址",
      value: "",
      effective: "",
      source: "browser",
    },
    {
      key: "gateway_internal_url",
      label: "网关内网接入地址",
      value: "",
      effective: "https://api.example.com",
      source: "public",
    },
    {
      key: "gateway_admin_url",
      label: "网关管理接口地址",
      value: "",
      effective: "http://127.0.0.1:15000",
      source: "local",
    },
  ],
  versions: { ops: 3 },
  updated_at_ms: 0,
};

const CONFLICT = new ApiError(409, "CONFLICT", "版本冲突", "", {
  latest_version: 4,
  updated_at_ms: 1_700_000_000_000,
});

function props(
  overrides: Partial<ConnectionAddressesTileProps> = {},
): ConnectionAddressesTileProps {
  return {
    values: VALUES,
    snapshot: SNAPSHOT,
    snapshotLoading: false,
    snapshotError: null,
    canWrite: true,
    dirtyFields: new Set<ConnectionAddressKey>(),
    saving: false,
    clientErrors: {},
    formError: null,
    conflictError: null,
    onTest: () => undefined,
    onChange: () => undefined,
    onReset: () => undefined,
    onResetAll: () => undefined,
    onClearAll: () => undefined,
    onSave: () => undefined,
    onReload: () => undefined,
    ...overrides,
  };
}

function render(overrides: Partial<ConnectionAddressesTileProps> = {}): string {
  return renderToStaticMarkup(createElement(ConnectionAddressesTile, props(overrides)));
}

function countSaveButtons(html: string): number {
  return html.split(">保存<").length - 1;
}

function countTestButtons(html: string): number {
  return html.split(">测试连接<").length - 1;
}

/** The opening tag of the button whose label first appears at `label`. */
function buttonMarkupFor(html: string, label: string): string {
  const end = html.indexOf(label);
  const start = html.lastIndexOf("<button", end);
  return html.slice(start, end);
}

describe("ConnectionAddressesTile", () => {
  it("renders the three addresses in one section with a single save action", () => {
    const html = render();

    expect(html).toContain("连接地址");
    expect(html).toContain("网关公开接入地址");
    expect(html).toContain("网关内网接入地址");
    expect(html).toContain("网关管理接口地址");
    expect(html).toContain("三个地址共用一次保存");
    expect(html).toContain("自动拼 /v1");
    expect(html).toContain("自动拼 /api");
    expect(html).toContain("模型测试");
    expect(html).toContain("模型试验");
    expect(html).toContain("data_plane_base_url");
    expect(html).toContain("客户拿到的连接信息仍然只有公开接入地址");
    expect(html).toContain("绑定地址");
    expect(countSaveButtons(html)).toBe(1);
  });

  it("shows the effective value and source from the address snapshot", () => {
    const html = render();

    // 公开地址为空：跟随浏览器，但没有部署端口时不伪造地址。
    expect(html).toContain("当前生效：跟随浏览器 · 当前部署未提供端口（来源：跟随浏览器）");
    expect(html).toContain("当前生效：https://api.example.com（来源：公开地址回退）");
    expect(html).toContain("当前生效：http://127.0.0.1:15000（来源：本机默认）");
  });

  it("fills the browser-following public address with the deployment port", () => {
    // 服务端对留空公开地址只回 source=browser、effective 为空；页面用 default_port 补出
    // 浏览器实际会用的地址，同时保留「跟随浏览器」的来源标注。
    const html = render({ defaultPort: 3600 });

    expect(html).toContain("当前生效：http://localhost:3600（来源：跟随浏览器）");
    expect(html).not.toContain("当前生效：跟随浏览器 ·");
  });

  it("keeps a configured public address instead of overwriting it with the browser default", () => {
    const configured: SettingsAddressSnapshot = {
      ...SNAPSHOT,
      items: SNAPSHOT.items.map((item) =>
        item.key === "gateway_base_url"
          ? {
              ...item,
              value: "https://api.example.com",
              effective: "https://api.example.com",
              source: "setting",
            }
          : item,
      ),
    };
    const html = render({ defaultPort: 3600, snapshot: configured });

    expect(html).toContain("当前生效：https://api.example.com（来源：设置值）");
    expect(html).not.toContain("当前生效：http://localhost:3600");
  });

  it("never renders the management binding address or its env name", () => {
    const html = render({
      snapshot: {
        ...SNAPSHOT,
        items: SNAPSHOT.items.map((item) =>
          item.key === "gateway_admin_url" ? { ...item, effective: "", source: "bind" } : item,
        ),
      },
    });

    expect(html).toContain("由部署绑定决定（地址不展示）");
    expect(html).toContain("部署绑定");
    expect(html).not.toContain("http://127.0.0.1:15000");
    expect(html).not.toContain("0.0.0.0");
    expect(html).not.toContain("SLIPSTREAM_AG_ADMIN_ADDR");
  });

  it("is read-only without settings:write", () => {
    const html = render({ canWrite: false });

    expect(html).toContain("只读（缺少 settings:write）");
    expect(countSaveButtons(html)).toBe(0);
  });

  it("shows field-level errors and disables the shared save when any address is invalid", () => {
    const html = render({
      values: { ...VALUES, gateway_base_url: "https://api.example.com/v1" },
      dirtyFields: new Set<ConnectionAddressKey>(["gateway_base_url"]),
      clientErrors: { gateway_base_url: "只填基址，不能以 /v1 或 /api 结尾；系统会自动拼接 /v1" },
    });

    expect(html).toContain("只填基址");
    expect(html).toContain("disabled");
  });

  it("shows the 409 conflict notice with a reload action and keeps the draft", () => {
    const html = render({
      values: { ...VALUES, gateway_internal_url: "http://gateway.lan:3600" },
      dirtyFields: new Set<ConnectionAddressKey>(["gateway_internal_url"]),
      conflictError: CONFLICT,
    });

    expect(html).toContain("别人已经改过");
    expect(html).toContain("加载最新内容");
    expect(html).toContain("http://gateway.lan:3600");
  });

  it("renders a server-side failure without losing the three drafts", () => {
    const html = render({
      values: { ...VALUES, gateway_admin_url: "http://gateway:15000" },
      formError: "网关管理接口地址只填基址",
    });

    expect(html).toContain("这次没有生效");
    expect(html).toContain("网关管理接口地址只填基址");
    expect(html).toContain("http://gateway:15000");
  });
});

function probeResult(overrides: Partial<AddressTestOut> = {}): AddressTestOut {
  return {
    probe_url: "http://gateway.lan:3600/v1/models",
    http_status: 200,
    content_type: "application/json",
    is_json: true,
    ok: true,
    message: "连接正常：返回了 JSON（HTTP 200）",
    elapsed_ms: 12,
    ...overrides,
  };
}

describe("ConnectionAddressesTile connection tests", () => {
  it("renders one test action per address, separate from the single save action", () => {
    const html = render();

    expect(countTestButtons(html)).toBe(3);
    expect(countSaveButtons(html)).toBe(1);
  });

  it("labels snapshot and browser fallbacks when the input is empty", () => {
    const html = render({ defaultPort: 3600 });

    expect(html).toContain("将测试当前生效地址");
    expect(html).toContain("将测试浏览器默认地址");
  });

  it("disables the test action with a hint when there is nothing to dial", () => {
    const html = render({ defaultPort: null });

    expect(html).toContain("没有可测试的地址；请填写地址");
    expect(buttonMarkupFor(html, "测试连接")).toContain("disabled");
  });

  it("renders a healthy JSON result inline", () => {
    const html = render({ testResults: { gateway_base_url: probeResult() } });

    expect(html).toContain("连接正常");
    expect(html).toContain("连接正常：返回了 JSON（HTTP 200）");
    expect(html).toContain("http://gateway.lan:3600/v1/models");
    expect(html).toContain("HTTP 200");
    expect(html).toContain("12 ms");
  });

  it("renders a non-JSON result as a failure", () => {
    const html = render({
      testResults: {
        gateway_internal_url: probeResult({
          is_json: false,
          ok: false,
          content_type: "text/html; charset=utf-8",
          message: "连接失败：返回的不是 JSON（HTTP 200）",
        }),
      },
    });

    expect(html).toContain("连接失败");
    expect(html).toContain("不是 JSON");
    expect(html).toContain("text/html; charset=utf-8");
  });

  it("renders a network failure without an HTTP status", () => {
    const html = render({
      testResults: {
        gateway_admin_url: probeResult({
          http_status: null,
          is_json: false,
          ok: false,
          content_type: "",
          message: "连接失败：connection refused",
        }),
      },
    });

    expect(html).toContain("连接失败：connection refused");
    expect(html).toContain("HTTP 无响应");
    expect(html).toContain("无 Content-Type");
  });

  it("shows a request error inline without disabling the save action", () => {
    const html = render({
      values: { ...VALUES, gateway_base_url: "http://gateway.lan:3600" },
      dirtyFields: new Set<ConnectionAddressKey>(["gateway_base_url"]),
      testErrors: { gateway_base_url: "缺少 settings:read" },
    });

    expect(html).toContain("测试失败：缺少 settings:read");
    expect(buttonMarkupFor(html, "保存")).not.toContain("disabled");
  });

  it("shows the probing state and hides the previous result", () => {
    const html = render({
      testingField: "gateway_internal_url",
      testResults: { gateway_internal_url: probeResult() },
    });

    expect(html).toContain("测试中…");
    expect(html).toContain("正在探测，最多 3 秒…");
    expect(html).not.toContain("连接正常：返回了 JSON（HTTP 200）");
  });
});

describe("addressTestTarget", () => {
  const snapshotItem = (
    overrides: Partial<SettingsAddressSnapshot["items"][number]>,
  ): SettingsAddressSnapshot["items"][number] => ({
    key: "gateway_internal_url",
    label: "网关内网接入地址",
    value: "",
    effective: "http://gateway.lan:3600",
    source: "local",
    ...overrides,
  });

  it("prefers the current input over every fallback", () => {
    expect(
      addressTestTarget(
        "gateway_internal_url",
        "  http://typed.example:3600  ",
        snapshotItem({}),
        "http://localhost:3600",
      ),
    ).toEqual({ baseUrl: "http://typed.example:3600", source: "input" });
  });

  it("falls back to the same field's snapshot effective value", () => {
    expect(addressTestTarget("gateway_internal_url", "", snapshotItem({}), null)).toEqual({
      baseUrl: "http://gateway.lan:3600",
      source: "snapshot",
    });
  });

  it("uses the browser default only for the public address", () => {
    expect(
      addressTestTarget(
        "gateway_base_url",
        "",
        snapshotItem({ effective: "" }),
        "http://localhost:3600",
      ),
    ).toEqual({ baseUrl: "http://localhost:3600", source: "browser" });
    expect(
      addressTestTarget(
        "gateway_internal_url",
        "",
        snapshotItem({ effective: "" }),
        "http://localhost:3600",
      ),
    ).toBeNull();
  });

  it("returns null when the input, snapshot and browser default are all empty", () => {
    expect(
      addressTestTarget("gateway_base_url", "   ", snapshotItem({ effective: "" }), null),
    ).toBeNull();
  });
});

describe("addressTestUnavailableHint", () => {
  const snapshotItem = (source: SettingsAddressSource) => ({
    key: "gateway_admin_url",
    label: "网关管理接口地址",
    value: "",
    effective: "",
    source,
  });

  it("explains the snapshot loading and failure states", () => {
    expect(
      addressTestUnavailableHint({ key: "gateway_base_url", snapshotLoading: true }),
    ).toContain("读取");
    expect(
      addressTestUnavailableHint({
        key: "gateway_base_url",
        snapshotError: "boom",
      }),
    ).toContain("读取失败");
  });

  it("explains why a management bind or disabled address cannot be dialed", () => {
    expect(
      addressTestUnavailableHint({
        key: "gateway_admin_url",
        item: snapshotItem("bind"),
      }),
    ).toContain("地址不展示");
    expect(
      addressTestUnavailableHint({
        key: "gateway_admin_url",
        item: snapshotItem("disabled"),
      }),
    ).toContain("未启用");
  });

  it("falls back to the generic fill-in hint", () => {
    expect(
      addressTestUnavailableHint({ key: "gateway_base_url", item: snapshotItem("browser") }),
    ).toContain("请填写地址");
  });
});

describe("addressSaveRequest", () => {
  it("submits all three dirty fields with one shared ops version", () => {
    const baseline: ConnectionAddressValues = {
      gateway_base_url: "https://api.example.com",
      gateway_internal_url: "",
      gateway_admin_url: "",
    };
    const request = addressSaveRequest(
      baseline,
      {
        gateway_base_url: "https://api.example.com/gw",
        gateway_internal_url: "http://gateway.lan:3600",
        gateway_admin_url: "http://gateway:15000",
      },
      7,
    );

    expect(request.version).toBe(7);
    expect(request.values).toEqual({
      gateway_base_url: "https://api.example.com/gw",
      gateway_internal_url: "http://gateway.lan:3600",
      gateway_admin_url: "http://gateway:15000",
    });
  });

  it("keeps unchanged fields out of the atomic request and trims drafts", () => {
    const request = addressSaveRequest(
      {
        gateway_base_url: "https://api.example.com",
        gateway_internal_url: "http://gateway.lan:3600",
        gateway_admin_url: "http://gateway:15000",
      },
      {
        gateway_base_url: "  https://api.example.com  ",
        gateway_internal_url: "http://gateway.lan:3600",
        gateway_admin_url: "",
      },
      2,
    );

    expect(request.values).toEqual({ gateway_admin_url: "" });
  });
});

describe("connectionAddressErrors", () => {
  const legacyPublic: ConnectionAddressValues = {
    gateway_base_url: "https://api.example.com/v1",
    gateway_internal_url: "",
    gateway_admin_url: "",
  };

  it("does not block an untouched legacy public address", () => {
    // 升级前保存的公开地址可能以 /v1 结尾；不改它时不能拦住内网/管理地址保存。
    const values: ConnectionAddressValues = {
      ...legacyPublic,
      gateway_internal_url: "http://gateway.lan:3600",
    };

    const errors = connectionAddressErrors(
      values,
      new Set<ConnectionAddressKey>(["gateway_internal_url"]),
    );

    expect(errors.gateway_base_url).toBeNull();
    expect(errors.gateway_internal_url).toBeNull();
    expect(addressSaveRequest(legacyPublic, values, 3).values).toEqual({
      gateway_internal_url: "http://gateway.lan:3600",
    });
  });

  it("still rejects a public address the operator changed into an invalid one", () => {
    const values: ConnectionAddressValues = {
      ...legacyPublic,
      gateway_base_url: "https://api.example.com/api",
    };

    const errors = connectionAddressErrors(
      values,
      new Set<ConnectionAddressKey>(["gateway_base_url"]),
    );

    expect(errors.gateway_base_url).toContain("基址");
  });

  it("validates dirty fields on their own value", () => {
    const values: ConnectionAddressValues = {
      gateway_base_url: "https://api.example.com",
      gateway_internal_url: "ftp://gateway.lan:3600",
      gateway_admin_url: "http://gateway:15000",
    };

    const errors = connectionAddressErrors(
      values,
      new Set<ConnectionAddressKey>(["gateway_internal_url", "gateway_admin_url"]),
    );

    expect(errors.gateway_base_url).toBeNull();
    expect(errors.gateway_internal_url).not.toBeNull();
    expect(errors.gateway_admin_url).toBeNull();
  });
});

describe("address source copy", () => {
  it("maps every server source to operator language", () => {
    expect(addressSourceLabel("setting")).toBe("设置值");
    expect(addressSourceLabel("browser")).toBe("跟随浏览器");
    expect(addressSourceLabel("public")).toBe("公开地址回退");
    expect(addressSourceLabel("deployment")).toBe("部署默认");
    expect(addressSourceLabel("bind")).toBe("部署绑定");
    expect(addressSourceLabel("local")).toBe("本机默认");
    expect(addressSourceLabel("disabled")).toBe("未启用");
    expect(addressSourceLabel("unknown-new-source")).toBe("未知来源");
  });

  it("explains an empty effective value instead of printing a fake address", () => {
    expect(addressEffectiveLabel(undefined)).toBe("读取中…");
    expect(
      addressEffectiveLabel({
        key: "gateway_base_url",
        label: "网关公开接入地址",
        value: "",
        effective: "",
        source: "browser",
      }),
    ).toBe("跟随浏览器 · 当前部署未提供端口");
    expect(
      addressEffectiveLabel(
        {
          key: "gateway_base_url",
          label: "网关公开接入地址",
          value: "",
          effective: "",
          source: "browser",
        },
        "http://localhost:3600",
      ),
    ).toBe("http://localhost:3600");
    expect(
      addressEffectiveLabel({
        key: "gateway_admin_url",
        label: "网关管理接口地址",
        value: "",
        effective: "",
        source: "disabled",
      }),
    ).toBe("未启用");
    expect(
      addressEffectiveLabel({
        key: "gateway_admin_url",
        label: "网关管理接口地址",
        value: "",
        effective: "",
        source: "bind",
      }),
    ).toBe("由部署绑定决定（地址不展示）");
  });
});
