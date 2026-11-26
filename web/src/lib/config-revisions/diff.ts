/**
 * 配置版本文字对比的展示口径（票 61）。
 *
 * 后端只回逐行的 same/added/removed（ADR-037 第 9 条），方向是「左侧 → 右侧」：
 * 左侧是用户选的对比基准（另一条记录或当前运行版本），右侧是正在查看的这条版本。
 * 因此绿色（新增）是右侧有、左侧没有的行，红色（删除）相反。
 */
import type {
  ConfigDiffLineOut,
  ConfigDiffSideOut,
  ConfigDiffSummaryOut,
} from "@/generated/contract";
import type { ConfigRevision } from "@/types";

export type DiffLineOp = ConfigDiffLineOut["op"];

const DIFF_SIGNS: Record<DiffLineOp, string> = {
  same: " ",
  added: "+",
  removed: "-",
};

/** 逐行左侧的行号标记；没有行号的一侧显示空串，让表格对齐。 */
export function diffLineSign(op: DiffLineOp): string {
  return DIFF_SIGNS[op];
}

export interface DiffGutter {
  left: string;
  right: string;
}

/** 两侧行号列：新增行只有右侧，删除行只有左侧。 */
export function diffLineGutter(
  line: Pick<ConfigDiffLineOut, "left_line" | "right_line">,
): DiffGutter {
  return {
    left: line.left_line === null ? "" : String(line.left_line),
    right: line.right_line === null ? "" : String(line.right_line),
  };
}

/** 摘要计数：相同 N 行，新增 N 行，删除 N 行。 */
export function diffSummaryText(summary: ConfigDiffSummaryOut): string {
  return (
    "相同 " +
    String(summary.same) +
    " 行，新增 " +
    String(summary.added) +
    " 行，删除 " +
    String(summary.removed) +
    " 行"
  );
}

/** 对比一侧的称呼：磁盘上正在生效的一侧叫「当前运行版本」，留档的一侧写版本号。 */
export function diffSideLabel(side: Pick<ConfigDiffSideOut, "current" | "revision_id">): string {
  return side.current ? "当前运行版本" : "版本 " + (side.revision_id ?? "未知");
}

/** 只留了摘要的记录没有完整内容，不能参与文字对比。 */
export function isDiffable(row: Pick<ConfigRevision, "has_full_content">): boolean {
  return row.has_full_content;
}

/** 对比候选：保留完整内容，并排除正在查看的这一条（不和自己比）。 */
export function diffCandidateRevisions<T extends Pick<ConfigRevision, "id" | "has_full_content">>(
  rows: T[],
  currentId: string,
): T[] {
  return rows.filter((row) => row.has_full_content && row.id !== currentId);
}
