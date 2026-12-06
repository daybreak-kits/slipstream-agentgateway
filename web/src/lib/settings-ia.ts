import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { BOOTSTRAP_QUERY_KEY, useBootstrap } from "./bootstrap";
import { controlPlane } from "./control-plane";
import type { SettingsAddressSnapshot } from "./control-plane/operations/settings";
import { queryOptions } from "./query-options";
import { applyTheme, THEME_STORAGE_KEY, type Theme } from "./theme";
import type { ConnectionInfo, UserPreferences } from "@/types";

/** ticket 16：用户设置 / 运营设置的数据层，读写既有用户平台接口。 */

export const CONNECTION_QUERY_KEY = ["settings", "connection"] as const;

/**
 * 两个设置页的页签地址（票 96，规范 8.2）：子导航改用统一页签原语后，地址形状不变。
 * 页签换 URL 只走这两个函数，测试与路由表共用同一份定义。
 */
export function settingsSectionPath(key: string): string {
  return "/settings/" + key;
}

export function opsSettingsSectionPath(key: string): string {
  return "/ops-settings/" + key;
}
export const ADDRESSES_QUERY_KEY = ["settings", "addresses"] as const;

export const DEFAULT_PREFERENCES: UserPreferences = {
  theme: "system",
};

/** URL 校验：http(s) + 主机名，不允许账号密码/query/hash；空串 = 自动。 */
export function validateBaseUrl(input: string): string | null {
  const value = input.trim();
  if (value.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "请输入完整地址，例如 https://api.example.com";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    return "协议只能是 http 或 https";
  if (!parsed.hostname) return "地址必须包含主机名";
  if (parsed.username || parsed.password) return "地址不能包含账号密码";
  if (parsed.search || parsed.hash) return "地址不能包含查询参数或锚点";
  return null;
}

const DIAL_BASE_FORBIDDEN_ENDPOINT_SUFFIXES = [
  "/v1/chat/completions",
  "/v1/models",
  "/v1/embeddings",
  "/api/runtime",
  "/api/config/effective",
] as const;

/**
 * 拨号基址只收版本段之前的部分（W10 票 01/02）：系统自己拼 systemPath，
 * 用户误填 /v1、/api 或完整端点会拼出 /api/api、/v1/v1 这类路径，保存前拒绝。
 */
function validateDialBaseUrl(input: string, systemPath: "/v1" | "/api"): string | null {
  const baseError = validateBaseUrl(input);
  if (baseError !== null) return baseError;
  const value = input.trim();
  if (value.length === 0) return null;
  const path = new URL(value).pathname.replace(/\/+$/, "").toLowerCase();
  const segments = path.split("/").filter(Boolean);
  const last = segments[segments.length - 1];
  if (last === "v1" || last === "api") {
    return `只填基址，不能以 /v1 或 /api 结尾；系统会自动拼接 ${systemPath}`;
  }
  if (
    DIAL_BASE_FORBIDDEN_ENDPOINT_SUFFIXES.some(
      (suffix) => path === suffix || path.endsWith(suffix),
    )
  ) {
    return "只填基址，不能包含完整端点；去掉 /v1/... 或 /api/... 后重试";
  }
  return null;
}

/** 管理接口地址：系统拼 /api（W10 票 01）。 */
export function validateAdminBaseUrl(input: string): string | null {
  return validateDialBaseUrl(input, "/api");
}

/** 内网接入地址：系统拼 /v1（W10 票 02）。 */
export function validateInternalBaseUrl(input: string): string | null {
  return validateDialBaseUrl(input, "/v1");
}

/**
 * 公开接入地址：系统同样拼 /v1，规则与内网地址完全一致（W10 票 03）。
 * 直接复用内网校验，避免两份同形实现后续漂移。
 */
export const validatePublicBaseUrl = validateInternalBaseUrl;

export async function fetchConnection(): Promise<ConnectionInfo> {
  return controlPlane.settings.connection();
}

export async function savePreferences(next: UserPreferences): Promise<UserPreferences> {
  return controlPlane.settings.savePreferences(next);
}

export async function saveProfile(name: string): Promise<void> {
  await controlPlane.settings.saveProfile({ name });
}

/** 读取连接地址；接口不可用（mock/旧后端）时回退默认值，页面不白屏。 */
export function useConnection() {
  return useQuery({
    queryKey: CONNECTION_QUERY_KEY,
    queryFn: fetchConnection,
    ...queryOptions.detail(),
    retry: false,
  });
}

export async function fetchAddressSnapshot(): Promise<SettingsAddressSnapshot> {
  return controlPlane.settings.getSettingsAddresses();
}

/** 读取三地址快照：生效值与来源；管理绑定地址不在响应里。 */
export function useAddressSnapshot() {
  return useQuery({
    queryKey: ADDRESSES_QUERY_KEY,
    queryFn: fetchAddressSnapshot,
    ...queryOptions.detail(),
    retry: false,
  });
}

/**
 * 读偏好并把主题落到本浏览器（服务端是跨浏览器真源，localStorage 只做首屏加速）。
 *
 * 票 66 丙-3：偏好随启动接口一次带回，不再单独发 GET /auth/preferences；保存后
 * 直接改启动缓存，顶栏与设置页立刻看到同一份值。
 */
export function usePreferencesSync(): {
  preferences: UserPreferences;
  theme: Theme;
  isLoading: boolean;
} {
  const bootstrap = useBootstrap();
  const preferences = bootstrap.data?.preferences ?? DEFAULT_PREFERENCES;
  const theme = preferences.theme;
  // 只有拿到服务端数据才回写本地主题；请求失败时保留本浏览器已有选择。
  if (
    bootstrap.data &&
    typeof window !== "undefined" &&
    localStorage.getItem(THEME_STORAGE_KEY) !== theme
  ) {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    applyTheme(theme);
  }
  return { preferences, theme, isLoading: bootstrap.isPending };
}

export function useSavePreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: savePreferences,
    onSuccess: (data) => {
      queryClient.setQueryData(BOOTSTRAP_QUERY_KEY, (previous) =>
        previous ? { ...previous, preferences: data } : previous,
      );
      localStorage.setItem(THEME_STORAGE_KEY, data.theme);
      applyTheme(data.theme);
    },
  });
}

export function useSaveProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: saveProfile,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BOOTSTRAP_QUERY_KEY });
    },
  });
}
