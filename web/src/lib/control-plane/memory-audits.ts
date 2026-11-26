/** 审计域的内存实现：fixtures 行上做子串筛选与分页（语义对齐后端路由）。 */

import type { AuditLog, AuditLogList } from "@/types";

import type { AuditsOperations } from "./operations/audits";
import * as fixtures from "./memory/fixtures";
import { paginateRows } from "./types";

export function createMemoryAudits(): AuditsOperations {
  return {
    list: async (query) => {
      const actor = (query.actor ?? "").toLowerCase();
      const action = (query.action ?? "").toLowerCase();
      let rows: AuditLog[] = fixtures.auditLogs.slice();
      if (action) rows = rows.filter((row) => row.action.toLowerCase().includes(action));
      if (actor) rows = rows.filter((row) => row.actor.toLowerCase().includes(actor));
      const page = paginateRows(rows, { pageSize: query.pageSize, offset: query.offset });
      const payload: AuditLogList = { ...page, items: structuredClone(page.items) };
      return payload;
    },
  };
}
