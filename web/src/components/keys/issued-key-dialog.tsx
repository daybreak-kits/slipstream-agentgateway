import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { CodeBlock } from "@/components/ui/code-block";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs } from "@/components/ui/tabs";
import { callSamples } from "@/lib/call-samples";
import { copyText } from "@/lib/clipboard";
import { controlPlane } from "@/lib/control-plane";
import { ONBOARDING_QUERY_KEY } from "@/lib/control-plane/operations/onboarding";
import { usePermissions } from "@/lib/permissions";
import { queryOptions } from "@/lib/query-options";
import { toast } from "@/lib/notify";
import { connectionInfoState, useConnection } from "@/lib/settings-ia";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import { useTryOnce } from "@/lib/use-try-once";
import { dataPlanePortCopy, effectiveBaseUrl, isDataPlaneEnabled } from "@/lib/url";

/**
 * 签发成功的弹窗（W10 票 64 乙-2）：一次性明文 + 以这把密钥和第一个可用公开
 * 模型名填好的 curl/Python 示例 + 复制 + 「试一次」。
 *
 * 「试一次」复用模型试验的基座网关通道（不新造接口）：后端用当前账号最早的启用
 * 密钥替他发一条最小对话；余额不足或没有密钥时把原因原样写出来。
 */
export function IssuedKeyDialog({
  open,
  secret,
  onClose,
}: {
  open: boolean;
  /** 仅弹窗存活期持有的明文；关闭即丢弃。 */
  secret: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const connection = useConnection();
  const tryOnce = useTryOnce();
  const [copiedGeneration, setCopiedGeneration] = useState<number | null>(null);
  const copyAttemptRef = useRef(0);
  const copyGenerationRef = useRef(0);
  const lastCopyInputRef = useRef<string | null>(null);
  const copyInput = (open ? "open:" : "closed:") + secret;
  // 每次重开、关闭或换明文都立即进入新代际；不等 passive effect，首帧也不会继承“已复制”。
  if (lastCopyInputRef.current !== copyInput) {
    lastCopyInputRef.current = copyInput;
    copyGenerationRef.current += 1;
  }
  // 即使关闭/重开时恰好复用同一明文，单调代际也不相同，synthetic 同值快照不会串状态。
  const copiedSecret = open && copiedGeneration === copyGenerationRef.current;
  const connectionState = connectionInfoState(connection);
  const connectionUnavailable = connectionState === "error";
  const connectionStale = connectionState === "stale";
  // 卸载后使所有迟到剪贴板回调失效，不再写状态或弹结果提示。
  useEffect(
    () => () => {
      copyGenerationRef.current += 1;
    },
    [],
  );

  // A43-04：明文只显示一次。未复制成功前关闭（Esc、遮罩、关闭按钮）先确认，避免永久丢失。
  // copiedSecret 由 (open, secret) 的复制代际派生：重开/换明文立即失效，迟到复制结果也不能污染新密钥。
  const guard = useDialogDraftGuard({
    dirty: open && secret !== "" && !copiedSecret,
    onClose,
    title: "关闭后无法再次查看这把密钥？",
    description: "这把新密钥的明文还没有复制，关闭后将无法再次查看，只能重新生成。",
    confirmLabel: "仍要关闭",
  });

  const models = useQuery({
    queryKey: ["my-models", "issued-key"],
    queryFn: () => controlPlane.playground.myModels({ pageSize: 25 }),
    enabled: open,
    retry: false,
    ...queryOptions.detail(),
  });
  const modelName = models.data?.items[0]?.name ?? "";
  const dataPlaneEnabled = isDataPlaneEnabled(connection.data);
  const baseUrl = dataPlaneEnabled ? effectiveBaseUrl(connection.data) + "/v1" : "";
  const samples =
    baseUrl !== "" && modelName !== ""
      ? callSamples({ baseUrl, key: secret, model: modelName })
      : null;

  const copySecret = async () => {
    const generation = copyGenerationRef.current;
    const attempt = ++copyAttemptRef.current;
    const ok = await copyText(secret);
    // 只接受“当前仍打开同一代明文，且仍是最后一次复制请求”的成功/失败，旧完成不得覆盖新状态。
    if (copyGenerationRef.current !== generation || copyAttemptRef.current !== attempt) return;
    if (ok) {
      setCopiedGeneration(generation);
      toast.success("已复制");
    } else {
      toast.error("复制失败", {
        description: "浏览器剪贴板不可用或未授权，请手动抄录上方明文。",
      });
    }
  };

  const runOnce = async () => {
    if (modelName === "") return;
    const ok = await tryOnce.run(modelName);
    if (ok) void queryClient.invalidateQueries({ queryKey: ONBOARDING_QUERY_KEY });
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) guard.requestClose();
        }}
      >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>连接密钥已签发</DialogTitle>
          <DialogDescription>
            明文只显示这一次，关闭后不再可见；示例已用这把密钥与第一个可用的公开模型名填好，复制即可运行。
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          <div className="min-w-0 space-y-4">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <p className="min-w-0 flex-1 break-all rounded-md border border-border bg-surface-2 p-3 font-mono text-base text-title tnum">
                {secret}
              </p>
              <Button
                variant="secondary"
                size="sm"
                className="shrink-0 whitespace-nowrap"
                onClick={() => void copySecret()}
              >
                {copiedSecret ? "已复制" : "复制密钥"}
              </Button>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-2sm">
                <span className="font-medium text-title">调用示例</span>
                {models.isPending ? (
                  <span className="text-2xs text-faint">正在读取公开模型…</span>
                ) : models.isError ? (
                  <span className="text-2xs text-danger-text">读取公开模型失败</span>
                ) : modelName !== "" ? (
                  <span className="flex items-center gap-1.5 text-2xs text-faint">
                    模型 <Badge tone="info">{modelName}</Badge>（第一个可用的公开模型）
                  </span>
                ) : null}
              </div>

              {connectionStale && models.isSuccess && modelName !== "" ? (
                <p
                  role="status"
                  data-slot="issued-connection-stale"
                  className="flex flex-wrap items-center gap-2 text-2sm text-warning-text"
                >
                  连接信息刷新失败，以下示例基于上次读取结果，可能已过期。
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={connection.isFetching}
                    loadingLabel="重试中…"
                    onClick={() => void connection.refetch()}
                  >
                    重试
                  </Button>
                </p>
              ) : null}

              {models.isPending ? (
                <p className="text-2sm text-faint">读取公开模型后填入示例…</p>
              ) : models.isError ? (
                <p className="text-2sm text-danger-text">
                  读取公开模型失败：
                  {models.error instanceof Error ? models.error.message : "未知错误"}
                  。可到「模型管理 · 公开模型」确认至少启用了一个公开模型，再重试。
                </p>
              ) : modelName === "" ? (
                <NoPublicModelNotice canWritePublicModels={can("public_models:write")} />
              ) : connectionUnavailable ? (
                <div
                  role="alert"
                  data-slot="issued-connection-error"
                  className="space-y-2 text-2sm text-danger-text"
                >
                  <p>读取基座网关连接信息失败，暂时无法生成调用示例；这不代表网关未启用。</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={connection.isFetching}
                    loadingLabel="重试中…"
                    onClick={() => void connection.refetch()}
                  >
                    重试
                  </Button>
                </div>
              ) : connectionState === "loading" ? (
                <p className="text-2sm text-faint">正在读取基座网关连接信息…</p>
              ) : !dataPlaneEnabled ? (
                <p className="text-2sm text-faint">{dataPlanePortCopy("example-disabled")}</p>
              ) : samples ? (
                <Tabs
                  items={[
                    {
                      key: "curl",
                      label: "curl",
                      content: <CodeBlock code={samples.curl} label="curl 示例" />,
                    },
                    {
                      key: "python",
                      label: "Python",
                      content: <CodeBlock code={samples.python} label="Python 示例" />,
                    },
                  ]}
                />
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2" role="status" aria-live="polite">
              <Button
                variant="primary"
                size="sm"
                onClick={() => void runOnce()}
                loading={tryOnce.status === "running"}
                loadingLabel="正在试…"
                disabled={modelName === ""}
                title={
                  modelName === ""
                    ? "先有一个可用的公开模型才能试一次"
                    : "用当前账号的有效密钥发一条最小对话"
                }
              >
                试一次
              </Button>
              {modelName === "" && (
                <span className="text-2xs text-faint">
                  还没有可用的公开模型：先去「模型管理 › 公开模型」登记并配价，再回来试。
                </span>
              )}
              {tryOnce.status !== "idle" ? (
                <span
                  className={
                    "text-2xs " +
                    (tryOnce.status === "ok"
                      ? "text-success-text"
                      : tryOnce.status === "error"
                        ? "text-danger-text"
                        : "text-faint")
                  }
                >
                  {tryOnce.message}
                </span>
              ) : (
                <span className="text-2xs text-faint">
                  用当前账号的有效密钥发一条最小对话，报告结果。
                </span>
              )}
            </div>
          </div>
        </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={guard.requestClose}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}

/** 没有可用的公开模型：说清原因与去处（管理员给入口，其他人给话术）。 */
function NoPublicModelNotice({ canWritePublicModels }: { canWritePublicModels: boolean }) {
  return (
    <p className="text-2sm text-faint">
      还没有可用的公开模型，示例里的 model 无值可填。{" "}
      {canWritePublicModels ? (
        <>
          请到{" "}
          <Link className="text-primary underline-offset-2 hover:underline" to="/models?tab=public">
            模型管理 · 公开模型
          </Link>{" "}
          新建或启用一个公开模型，再到密钥管理页重新签发。
        </>
      ) : (
        "请联系管理员在「模型管理 · 公开模型」里新建或启用一个公开模型。"
      )}
    </p>
  );
}
