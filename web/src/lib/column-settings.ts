/**
 * 列显隐存储（DESIGN.md 第 10 节；票 182 统一口径）。
 *
 * 一种格式：页面键（slipstream.cols.<page>）+ 版本后缀（.v<版本>）+ 直存隐藏列 key 数组。
 * 所有表格（票 185 起只剩 DataTable 一套）都走这里，不再各写一份读写。
 *
 * 版本后缀沿用票 92 的约定：默认露出列变了就升版，旧版键不读（直接换一套默认列）。
 * 升版时只改本文件的 COLUMN_SETTINGS_VERSION，调用方的页面键保持 slipstream.cols.<page>。
 *
 * 2026-12-16 维护者裁定：不留旧格式兼容层。票 182 之前的三种旧格式（模型页的裸数组、
 * 价目页三段共用 map、DataTable 的裸页面键）一律不读——升级后列显隐回到默认列，
 * 换来的是只有一套键、没有「读到旧键就回写」的隐式迁移路径。
 */
export const COLUMN_SETTINGS_VERSION = 2;

/** 页面键 → 真实存储键（页面键只写一遍，版本号只在拼键时出现）。 */
export function columnSettingsKey(pageKey: string): string {
  return pageKey + ".v" + COLUMN_SETTINGS_VERSION;
}

/** 解析 JSON 字符串数组；不是数组 / 解析失败返回 undefined（按「没有记录」处理）。 */
function parseHidden(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return undefined;
  }
}

/**
 * 读隐藏列：只读新键；没有记录回 defaultHidden。
 * 存储不可用（隐私模式）时回 defaultHidden，只在当前会话生效。
 */
export function readHiddenColumns(
  pageKey: string | undefined,
  defaultHidden: string[] = [],
): string[] {
  if (!pageKey) return defaultHidden;
  try {
    const stored = parseHidden(localStorage.getItem(columnSettingsKey(pageKey)));
    if (stored) return stored;
  } catch {
    // 存储不可用：列设置只在当前会话生效
  }
  return defaultHidden;
}

/** 写隐藏列：只写新键（直存数组）。 */
export function writeHiddenColumns(pageKey: string | undefined, hidden: string[]): void {
  if (!pageKey) return;
  try {
    localStorage.setItem(columnSettingsKey(pageKey), JSON.stringify(hidden));
  } catch {
    // 存储不可用（隐私模式）时列设置只在当前会话生效
  }
}
