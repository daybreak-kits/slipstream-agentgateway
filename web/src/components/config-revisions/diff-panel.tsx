import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AsyncCombobox, type AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { Spinner } from "@/components/ui/spinner";
import { DiffView } from "@/components/config-revisions/diff-view";
import { SUMMARY_ONLY_LABEL } from "@/lib/config-revisions/list";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { ConfigRevisionDiffOut } from "@/generated/contract";
import type { ConfigRevision } from "@/types";

export interface RevisionDiffPanelProps {
  row: ConfigRevision;
  /** 对比基准的版本编号，或 "current"（当前运行版本）；空串表示还没选。 */
  baseline: string;
  onBaselineChange: (baseline: string) => void;
  /** 下拉里可选的对比对象：当前运行版本 + 有完整内容的其他版本。 */
  loadCandidates: (args: AsyncComboboxLoadArgs) => Promise<ListEnvelope<ConfigRevision>>;
  diff: ConfigRevisionDiffOut | undefined;
  loading: boolean;
  error: string | null;
}

/**
 * 详情里的「文字对比」区（票 61）：选另一条记录或当前运行版本，逐行看新增/删除。
 * 只有摘要的版本没有完整内容，不给对比控件，直接说明原因。
 */
export function RevisionDiffPanel({
  row,
  baseline,
  onBaselineChange,
  loadCandidates,
  diff,
  loading,
  error,
}: RevisionDiffPanelProps) {
  return (
    <section className="space-y-1.5" data-slot="revision-diff">
      <p className="text-2xs font-medium text-title">文字对比</p>
      {!row.has_full_content ? (
        <Alert>
          <AlertTitle>{SUMMARY_ONLY_LABEL}</AlertTitle>
          <AlertDescription>
            这条版本只留了摘要，完整内容已按保留上限清理，不能参与文字对比，也不能回滚。
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <div className="max-w-sm">
            <AsyncCombobox<ConfigRevision>
              value={baseline}
              onChange={onBaselineChange}
              load={loadCandidates}
              getValue={(item) => item.id}
              getLabel={(item) => (item.id === "current" ? "当前运行版本" : "版本 " + item.id)}
              getDescription={(item) =>
                item.id === "current" ? "磁盘上正在生效的配置" : item.operator + " · " + item.reason
              }
              placeholder="选择对比基准"
              searchPlaceholder="搜索版本号或备注"
              emptyText="没有可对比的版本"
              ariaLabel="选择对比基准"
            />
          </div>
          <p className="text-2xs text-faint">
            左侧是基准，右侧是这条版本；绿色表示右侧新增的行，红色表示右侧删除的行。
          </p>
          {error !== null ? (
            <Alert variant="destructive">
              <AlertTitle>对比没做成</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : baseline === "" ? (
            <p className="text-2xs text-faint">选一条版本或当前运行版本，开始逐行对比。</p>
          ) : loading ? (
            <p role="status" className="flex items-center gap-1.5 text-2xs text-faint">
              <Spinner size="sm" label="正在取对比" />
              正在取对比…
            </p>
          ) : diff ? (
            <DiffView diff={diff} />
          ) : null}
        </>
      )}
    </section>
  );
}
