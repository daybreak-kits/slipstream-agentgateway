import type { ConfigDiffLineOut, ConfigRevisionDiffOut } from "@/generated/contract";
import type { ConfigRevision } from "@/types";

import { clone } from "./memory-adapter";
import { configRevisions, mockSession } from "./memory/fixtures";
import type { ApplyRevision, ConfigOperations } from "./operations/config";
import { paginateRows } from "./types";

function nextRevisionId(): string {
  return "cr_" + String(configRevisions.length + 1).padStart(2, "0");
}

function fail(status: number, code: string, message: string): Error {
  return Object.assign(new Error(message), { status, code });
}

function newRevision(
  reason: string,
  trigger: ConfigRevision["trigger"] = "manual",
): ConfigRevision {
  const revision: ConfigRevision = {
    id: nextRevisionId(),
    artifact_hash: "h" + Math.random().toString(16).slice(2, 11),
    adapter_id: "openai-chat",
    operator: mockSession.username,
    reason,
    trigger,
    status: "active",
    has_full_content: true,
    error_detail: "",
    validation_note: "",
    previous_revision_id: configRevisions.find((row) => row.status === "active")?.id ?? null,
    created_at_ms: Date.now(),
  };
  for (const row of configRevisions) {
    if (row.status === "active") row.status = "superseded";
  }
  configRevisions.unshift(revision);
  return revision;
}

/** 演示用的「完整内容」：由版本自身字段拼出的稳定多行配置，足够展示逐行差异。 */
function artifactLines(id: string): string[] {
  const row =
    id === "current"
      ? configRevisions.find((item) => item.status === "active")
      : configRevisions.find((item) => item.id === id);
  if (!row) throw fail(404, "not_found", "配置版本不存在：" + id);
  if (!row.has_full_content) {
    throw fail(422, "unprocessable", "这条版本只留了摘要，没有完整内容，不能对比");
  }
  return [
    "gateway:",
    "  adapter: " + row.adapter_id,
    "  artifact: " + row.artifact_hash,
    "  operator: " + row.operator,
    "  reason: " + row.reason,
  ];
}

/** 逐行对比（最长公共子序列）：与后端同一口径，same/added/removed 带两侧行号。 */
function lineDiff(left: string[], right: string[]): ConfigDiffLineOut[] {
  const table: number[][] = Array.from({ length: left.length + 1 }, () =>
    Array.from({ length: right.length + 1 }, () => 0),
  );
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i]![j] =
        left[i] === right[j]
          ? (table[i + 1]![j + 1] ?? 0) + 1
          : Math.max(table[i + 1]![j] ?? 0, table[i]![j + 1] ?? 0);
    }
  }
  const lines: ConfigDiffLineOut[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      lines.push({ op: "same", text: left[i] ?? "", left_line: i + 1, right_line: j + 1 });
      i += 1;
      j += 1;
    } else if ((table[i + 1]![j] ?? 0) >= (table[i]![j + 1] ?? 0)) {
      lines.push({ op: "removed", text: left[i] ?? "", left_line: i + 1, right_line: null });
      i += 1;
    } else {
      lines.push({ op: "added", text: right[j] ?? "", left_line: null, right_line: j + 1 });
      j += 1;
    }
  }
  while (i < left.length) {
    lines.push({ op: "removed", text: left[i] ?? "", left_line: i + 1, right_line: null });
    i += 1;
  }
  while (j < right.length) {
    lines.push({ op: "added", text: right[j] ?? "", left_line: null, right_line: j + 1 });
    j += 1;
  }
  return lines;
}

function sideOf(id: string): ConfigRevisionDiffOut["left"] {
  if (id === "current") {
    const active = configRevisions.find((row) => row.status === "active");
    if (!active) throw fail(422, "unprocessable", "读不到当前运行的配置，暂时不能对比");
    return {
      revision_id: active.id,
      current: true,
      artifact_hash: active.artifact_hash,
      operator: active.operator,
      created_at_ms: active.created_at_ms,
    };
  }
  const row = configRevisions.find((item) => item.id === id);
  if (!row) throw fail(404, "not_found", "配置版本不存在：" + id);
  return {
    revision_id: row.id,
    current: false,
    artifact_hash: row.artifact_hash,
    operator: row.operator,
    created_at_ms: row.created_at_ms,
  };
}

/** 内存配置域：回滚/下发都生成新版本并置旧的 superseded；对比按行回 same/added/removed。 */
export function createMemoryConfig(): ConfigOperations {
  return {
    revisions: async (query) => {
      const trigger = query?.filters?.trigger;
      const rows =
        typeof trigger === "string" && trigger
          ? configRevisions.filter((row) => row.trigger === trigger)
          : configRevisions;
      const page = paginateRows(
        rows,
        query,
        (row) => row.operator + " " + row.reason + " " + row.id,
      );
      return { ...page, items: clone(page.items) };
    },
    diff: async (left, right) => {
      const lines = lineDiff(artifactLines(left), artifactLines(right));
      return {
        left: sideOf(left),
        right: sideOf(right),
        lines,
        summary: {
          same: lines.filter((line) => line.op === "same").length,
          added: lines.filter((line) => line.op === "added").length,
          removed: lines.filter((line) => line.op === "removed").length,
        },
      };
    },
    rollback: async (id) => {
      const target = configRevisions.find((row) => row.id === id);
      if (!target) throw fail(404, "not_found", "配置版本不存在：" + id);
      return newRevision("回滚到 " + id, "rollback");
    },
    apply: async (reason): Promise<ApplyRevision> => {
      const revision = newRevision(reason ?? "网关策略下发");
      return { id: revision.id, status: revision.status, artifact_hash: revision.artifact_hash };
    },
  };
}
