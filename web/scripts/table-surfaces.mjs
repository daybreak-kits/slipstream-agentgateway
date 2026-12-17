#!/usr/bin/env node
/**
 * 「全站带行操作的表」清单的派生（票 195；规范 6.4、7.7）。
 *
 * 此前 check-ui-foundation 手抄了 12 个带操作列的文件，再加 2 个自己写 <table> 的裸表。
 * 毛病是新增页静默漏检：后来加的表格只有写清单的人记得补。这里改为从源码派生：
 *
 *   - deriveActionTables：文件里声明了操作列（`key/id: "actions"`）就算；
 *   - deriveRawActionTables：文件里自己写表格元素（<table> / <Table>）并且有操作列
 *     （声明了 actions 列或写了「操作」表头）——它们必须复用 lib/table-columns 的冻结列类；
 *   - deriveIdentifierMarks：`identifier: true` 的分布（一张表可以有多列标识列）。
 *
 * 派生只看源码文本，不跑渲染：清单不再是一份要人手维护的数据，新增页自动纳入。
 */

/** 操作列的两种写法：DataTable 的列定义（key/id: "actions"）。 */
export const ACTION_COLUMN_PATTERN = /(?:^|[^\w])(?:id|key):\s*"actions"/gu;

/** 自己写表格元素：ui 原语 <Table> 或原生 <table>。 */
export const RAW_TABLE_PATTERN = /<(?:table|Table)[\s>]/u;

/** 操作列的第三种写法：裸表直接写「操作」表头。 */
export const ACTION_HEADER_PATTERN = /(?:>|\s)操作(?:<|\s)/u;

/** 文件里声明了几条操作列。 */
export function countActionColumns(text) {
  return [...text.matchAll(ACTION_COLUMN_PATTERN)].length;
}

/** 派生：声明了操作列的表格文件（按文件顺序，含条数）。 */
export function deriveActionTables(sources) {
  return sources
    .map((source) => ({ path: source.path, actions: countActionColumns(source.text) }))
    .filter((table) => table.actions > 0);
}

/** 派生：自己写表格元素又有操作列的裸表。 */
export function deriveRawActionTables(sources) {
  return sources
    .filter((source) => RAW_TABLE_PATTERN.test(source.text))
    .filter(
      (source) => countActionColumns(source.text) > 0 || ACTION_HEADER_PATTERN.test(source.text),
    )
    .map((source) => ({ path: source.path }));
}

/** 派生：`identifier: true` 落在哪些文件、各几处。 */
export function deriveIdentifierMarks(sources) {
  return sources
    .map((source) => ({ path: source.path, count: [...source.text.matchAll(/identifier:\s*true/gu)].length }))
    .filter((entry) => entry.count > 0);
}
