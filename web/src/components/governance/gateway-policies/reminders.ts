import type { PromptInjectionItemConfig } from "@/lib/policies";

/**
 * 提示词注入（用户自定义提醒）的纯函数核心：表单校验、随机短 ID 与对草稿列表的不可变编辑。
 * 页面与单测共用这一份，不在组件里散落规则。
 */

export const PROMPT_INJECTION_ID_PATTERN = /^[0-9a-f]{4}$/;
export const PROMPT_INJECTION_NAME_MAX = 120;
export const PROMPT_INJECTION_RESERVED_MARKER = "SLIPSTREAM-REMINDER";

export type PromptInjectionRole = PromptInjectionItemConfig["role"];

export const PROMPT_INJECTION_ROLES: readonly PromptInjectionRole[] = [
  "system",
  "developer",
  "user",
  "assistant",
];

export interface PromptInjectionRoleOption {
  value: PromptInjectionRole;
  label: string;
  hint: string;
}

/** 目标角色的中文标签与原词（界面、读屏与验收共用一份）。 */
export const PROMPT_INJECTION_ROLE_OPTIONS: readonly PromptInjectionRoleOption[] = [
  { value: "system", label: "系统 system", hint: "追加到首条 system 消息的 content 尾部" },
  {
    value: "developer",
    label: "开发者 developer",
    hint: "追加到首条 developer 消息的 content 尾部",
  },
  { value: "user", label: "用户 user", hint: "追加到首条 user 消息的 content 尾部" },
  {
    value: "assistant",
    label: "助手 assistant",
    hint: "追加到首条 assistant 消息的 content 尾部",
  },
];

export function promptInjectionRoleLabel(role: string): string {
  return PROMPT_INJECTION_ROLE_OPTIONS.find((option) => option.value === role)?.label ?? role;
}

/** 随机字节来源可注入，单测用固定序列验证格式与碰撞重抽；浏览器默认走 crypto.getRandomValues。 */
export type PromptInjectionRandomBytes = (bytes: Uint8Array) => Uint8Array;

const cryptoRandomBytes: PromptInjectionRandomBytes = (bytes) =>
  globalThis.crypto.getRandomValues(bytes);

/** 抽一个 4 位小写十六进制 ID（不做去重；去重走 generatePromptInjectionId）。 */
export function randomPromptInjectionId(
  randomBytes: PromptInjectionRandomBytes = cryptoRandomBytes,
): string {
  const bytes = randomBytes(new Uint8Array(2));
  return Array.from(bytes.slice(0, 2), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * 为新增条目生成服务端不可变 ID：4 位小写十六进制，与当前列表重复就用新的随机字节重抽。
 * 只在创建时生成；改名、启停、重排、编辑都不改已有条目的 ID。
 */
export function generatePromptInjectionId(
  existingIds: Iterable<string>,
  randomBytes: PromptInjectionRandomBytes = cryptoRandomBytes,
): string {
  const taken = existingIds instanceof Set ? existingIds : new Set(existingIds);
  if (taken.size >= 0x10000) {
    throw new Error("提示词注入条目已达 65536 条，没有可用的 4 位十六进制 ID；请先删除不用的条目。");
  }
  for (;;) {
    const id = randomPromptInjectionId(randomBytes);
    if (!taken.has(id)) return id;
  }
}

export interface PromptInjectionFormValues {
  name: string;
  role: PromptInjectionRole;
  text: string;
  enabled: boolean;
}

export interface PromptInjectionFormErrors {
  name?: string;
  role?: string;
  text?: string;
}

/** 名称与正文保存/失焦时统一 trim 首尾空白；角色与启用状态原样保留。 */
export function trimPromptInjectionForm(values: PromptInjectionFormValues): PromptInjectionFormValues {
  return { ...values, name: values.name.trim(), text: values.text.trim() };
}

export function promptInjectionNameProblem(raw: string): string | null {
  const name = raw.trim();
  if (name === "") {
    return "名称不能为空：请填写提示词名称（首尾空白会自动去掉）。";
  }
  if (name.length > PROMPT_INJECTION_NAME_MAX) {
    return (
      "名称过长（去掉首尾空白后 " +
      name.length +
      " 个字符，最多 " +
      PROMPT_INJECTION_NAME_MAX +
      " 个字符）：请删减名称后再保存。"
    );
  }
  return null;
}

export function promptInjectionTextProblem(raw: string): string | null {
  const text = raw.trim();
  if (text === "") {
    return "提示词正文不能为空：请填写要追加到目标角色首条消息末尾的内容。";
  }
  if (text.includes(PROMPT_INJECTION_RESERVED_MARKER)) {
    return (
      "提示词正文不能包含保留子串 " +
      PROMPT_INJECTION_RESERVED_MARKER +
      "（系统用它标记注入边界）：请删除该子串后再保存。"
    );
  }
  return null;
}

/** 表单校验：返回逐字段错误，全部通过时 errors 为空对象。错误文案写明哪一步、为什么、怎么办。 */
export function promptInjectionFormErrors(values: PromptInjectionFormValues): PromptInjectionFormErrors {
  const errors: PromptInjectionFormErrors = {};
  const nameProblem = promptInjectionNameProblem(values.name);
  if (nameProblem !== null) errors.name = nameProblem;
  const textProblem = promptInjectionTextProblem(values.text);
  if (textProblem !== null) errors.text = textProblem;
  if (!PROMPT_INJECTION_ROLES.includes(values.role)) {
    errors.role =
      "目标角色只能从 系统 system、开发者 developer、用户 user、助手 assistant 中单选一个，请重新选择。";
  }
  return errors;
}

/** 校验通过后组装保存到草稿的条目：trim 名称与正文，ID 只由调用方在创建时生成。 */
export function buildPromptInjectionItem(
  id: string,
  values: PromptInjectionFormValues,
): PromptInjectionItemConfig {
  if (!PROMPT_INJECTION_ID_PATTERN.test(id)) {
    throw new Error("提示词注入 ID 必须是 4 位小写十六进制：" + id);
  }
  const trimmed = trimPromptInjectionForm(values);
  return {
    id,
    name: trimmed.name,
    role: trimmed.role,
    text: trimmed.text,
    enabled: trimmed.enabled,
  };
}

/** enabled 缺省按 true 处理（后端默认启用）。 */
export function isPromptInjectionEnabled(item: PromptInjectionItemConfig): boolean {
  return item.enabled !== false;
}

/** 草稿级保存门禁：按列表顺序返回第一条阻断原因，null = 可保存。 */
export function promptInjectionItemsProblem(
  items: readonly PromptInjectionItemConfig[] | undefined,
): string | null {
  if (items === undefined) return null;
  const seen = new Set<string>();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined) continue;
    const trimmedName = item.name.trim();
    const label = "第 " + String(index + 1) + " 条" + (trimmedName === "" ? "" : "「" + trimmedName + "」");
    if (!PROMPT_INJECTION_ID_PATTERN.test(item.id)) {
      return (
        "提示词注入：" +
        label +
        "的 ID 不是 4 位小写十六进制（只允许 0-9、a-f）：请删除后重新新增该条。"
      );
    }
    if (seen.has(item.id)) {
      return (
        "提示词注入：" +
        label +
        "的 ID 与前面的条目重复（" +
        item.id +
        "）：请删除重复项后重新新增。"
      );
    }
    seen.add(item.id);
    if (!(PROMPT_INJECTION_ROLES as readonly string[]).includes(item.role)) {
      return "提示词注入：" + label + "的目标角色不受支持：请编辑该条并重新选择目标角色。";
    }
    const nameProblem = promptInjectionNameProblem(item.name);
    if (nameProblem !== null) return "提示词注入：" + label + "：" + nameProblem;
    const textProblem = promptInjectionTextProblem(item.text);
    if (textProblem !== null) return "提示词注入：" + label + "：" + textProblem;
  }
  return null;
}

/** 单条启停：只替换命中条目，其他条目与返回数组都不改原值。 */
export function setPromptInjectionEnabled(
  items: PromptInjectionItemConfig[],
  id: string,
  enabled: boolean,
): PromptInjectionItemConfig[] {
  let changed = false;
  const next = items.map((item) => {
    if (item.id !== id) return item;
    if (isPromptInjectionEnabled(item) === enabled) return item;
    changed = true;
    return { ...item, enabled };
  });
  return changed ? next : items;
}

/** 批量启停：只对选中 ID 生效；没有任何条目发生状态变化时返回原数组，不制造假脏。 */
export function setPromptInjectionEnabledFor(
  items: PromptInjectionItemConfig[],
  ids: ReadonlySet<string>,
  enabled: boolean,
): PromptInjectionItemConfig[] {
  let changed = false;
  const next = items.map((item) => {
    if (!ids.has(item.id)) return item;
    if (isPromptInjectionEnabled(item) === enabled) return item;
    changed = true;
    return { ...item, enabled };
  });
  return changed ? next : items;
}

/** 编辑保存：按相同 id 原位替换（改名不改 id、不改顺序），未命中原样返回。 */
export function replacePromptInjectionItem(
  items: PromptInjectionItemConfig[],
  updated: PromptInjectionItemConfig,
): PromptInjectionItemConfig[] {
  let found = false;
  const next = items.map((item) => {
    if (item.id !== updated.id) return item;
    found = true;
    return updated;
  });
  return found ? next : items;
}

export function appendPromptInjectionItem(
  items: PromptInjectionItemConfig[],
  item: PromptInjectionItemConfig,
): PromptInjectionItemConfig[] {
  return [...items, item];
}

/** 批量删除：返回按原顺序保留的新数组；没有命中任何 ID 时返回原数组。 */
export function deletePromptInjectionItems(
  items: PromptInjectionItemConfig[],
  ids: ReadonlySet<string>,
): PromptInjectionItemConfig[] {
  const next = items.filter((item) => !ids.has(item.id));
  return next.length === items.length ? items : next;
}

/** 上移/下移一格：越界（首项上移、末项下移）或找不到 id 时返回原数组。列表顺序即追加顺序。 */
export function movePromptInjectionItem(
  items: PromptInjectionItemConfig[],
  id: string,
  direction: "up" | "down",
): PromptInjectionItemConfig[] {
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) return items;
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= items.length) return items;
  const next = items.slice();
  const current = next[index];
  const neighbor = next[target];
  if (current === undefined || neighbor === undefined) return items;
  next[index] = neighbor;
  next[target] = current;
  return next;
}

export interface PromptInjectionBulkReasons {
  /** 批量启用禁用原因（未选中/只读/全部已启用）；空串表示可用。 */
  enableDisabledReason: string;
  /** 批量关闭禁用原因；空串表示可用。 */
  disableDisabledReason: string;
  /** 禁用时应在批量栏常显的可见原因；空串表示无需展示。 */
  visibleReason: string;
}

/** 批量启停的禁用原因与可见说明统一由此派生，不能只藏在 title。 */
export function promptInjectionBulkReasons(input: {
  canWrite: boolean;
  anySelected: boolean;
  allEnabled: boolean;
  allDisabled: boolean;
  readOnlyReason: string;
}): PromptInjectionBulkReasons {
  if (!input.canWrite) {
    return { enableDisabledReason: input.readOnlyReason, disableDisabledReason: input.readOnlyReason, visibleReason: "" };
  }
  if (!input.anySelected) {
    const reason = "先勾选至少一条提示词注入，再使用批量操作";
    return { enableDisabledReason: reason, disableDisabledReason: reason, visibleReason: reason };
  }
  const enableDisabledReason = input.allEnabled ? "选中的条目都已启用，无需重复启用" : "";
  const disableDisabledReason = input.allDisabled ? "选中的条目都已关闭，无需重复关闭" : "";
  const visibleReason = enableDisabledReason || disableDisabledReason;
  return { enableDisabledReason, disableDisabledReason, visibleReason };
}

/** 单行摘要：把换行与连续空白压成单空格，供表格单行省略显示（完整正文放 title）。 */
export function promptInjectionSummary(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
