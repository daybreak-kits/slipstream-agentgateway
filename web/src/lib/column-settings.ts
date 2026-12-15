/**
 * 列显隐存储（DESIGN.md 第 10 节；票 182 统一口径）。
 *
 * 一种格式：页面键（slipstream.cols.<page>）+ 版本后缀（.v<版本>）+ 直存隐藏列 key 数组。
 * DataTable / ModelsTable / PriceTable 三套表格都走这里，不再各写一份读写。
 *
 * 版本后缀沿用票 92 的约定：默认露出列变了就升版，旧版键不读（直接换一套默认列）。
 * 升版时只改本文件的 COLUMN_SETTINGS_VERSION，调用方的页面键保持 slipstream.cols.<page>。
 *
 * 旧格式（票 182 之前，没有版本后缀）做一次性迁移，避免用户的列显隐被重置：
 *  - 模型页：隐藏列数组直接存在页面键上；
 *  - 价目页：三段（upstream / public / cache）共用一张 map，按段名存数组。
 * 迁移只在目标页面键还没有记录时发生：读到旧值就写进新键，之后只认新键。
 * 旧键不删除——回滚到旧版本仍能读到用户原来的设置。
 */
export const COLUMN_SETTINGS_VERSION = 2;

/** 页面键 → 真实存储键（页面键只写一遍，版本号只在拼键时出现）。 */
export function columnSettingsKey(pageKey: string): string {
  return pageKey + ".v" + COLUMN_SETTINGS_VERSION;
}

/** 旧格式的读法：键默认与页面键相同（没有版本后缀的裸数组），或按段名从一张 map 里取。 */
export interface ColumnSettingsLegacy {
  /** 旧存储键；旧格式直接存在页面键上时省略。 */
  key?: string;
  /** 旧格式是一张按段存的 map（价目页）时，本页面对应的段名。 */
  section?: string;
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

function readLegacy(pageKey: string, legacy?: ColumnSettingsLegacy): string[] | undefined {
  if (legacy?.section !== undefined) {
    const raw = localStorage.getItem(legacy.key ?? pageKey);
    if (!raw) return undefined;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return undefined;
      return parseHidden(JSON.stringify((parsed as Record<string, unknown>)[legacy.section]));
    } catch {
      return undefined;
    }
  }
  return parseHidden(localStorage.getItem(legacy?.key ?? pageKey));
}

/**
 * 读隐藏列：新键 → 旧键（迁移一次）/ defaultHidden。
 * 存储不可用（隐私模式）时回 defaultHidden，只在当前会话生效。
 */
export function readHiddenColumns(
  pageKey: string | undefined,
  defaultHidden: string[] = [],
  legacy?: ColumnSettingsLegacy,
): string[] {
  if (!pageKey) return defaultHidden;
  try {
    const stored = parseHidden(localStorage.getItem(columnSettingsKey(pageKey)));
    if (stored) return stored;
    const migrated = readLegacy(pageKey, legacy);
    if (migrated) {
      writeHiddenColumns(pageKey, migrated);
      return migrated;
    }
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
