import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/control-plane/errors";
import type { SettingsAddressSnapshot } from "@/lib/control-plane/operations/settings";

import { ConnectionAddressesTile, type ConnectionAddressesTileProps } from "./connection-addresses";
import {
  addressEffectiveLabel,
  addressSaveRequest,
  addressSourceLabel,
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

function props(overrides: Partial<ConnectionAddressesTileProps> = {}): ConnectionAddressesTileProps {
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
          ? { ...item, value: "https://api.example.com", effective: "https://api.example.com", source: "setting" }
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
          item.key === "gateway_admin_url"
            ? { ...item, effective: "", source: "bind" }
            : item,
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
