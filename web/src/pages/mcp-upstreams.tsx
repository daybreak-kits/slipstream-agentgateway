import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  McpUpstreamForm,
  type UpstreamFormNotice,
} from "@/components/mcp-upstreams/mcp-upstream-form";
import { MCP_UPSTREAMS_KEY, MCP_UPSTREAM_ROLES_KEY } from "@/components/mcp-upstreams/query-keys";
import {
  buildUpstreamCreateInput,
  buildUpstreamUpdateInput,
  upstreamEndpoint,
  upstreamStatus,
  type McpUpstreamFormValues,
} from "@/components/mcp-upstreams/upstream-values";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Empty } from "@/components/ui/empty";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { copyText } from "@/lib/clipboard";
import { controlPlane } from "@/lib/control-plane";
import { ApiError, isUncertainWriteError } from "@/lib/control-plane/errors";
import type {
  McpUpstream,
  McpUpstreamList,
  McpUpstreamTestResult,
} from "@/lib/control-plane/operations/mcp-upstreams";
import { fmtMs } from "@/lib/format";
import { toast } from "@/lib/notify";
import { usePermissions } from "@/lib/permissions";
import { queryOptions } from "@/lib/query-options";
import { useSaveFeedback, uncertainWriteTitle } from "@/lib/save-feedback";
import { connectionInfoState, useConnection } from "@/lib/settings-ia";
import { effectiveBaseUrl, isDataPlaneEnabled } from "@/lib/url";

type EditorState =
  { mode: "create"; key: number } | { mode: "edit"; key: number; record: McpUpstream };

interface SaveVariables {
  mode: "create" | "edit";
  values: McpUpstreamFormValues;
  record?: McpUpstream;
}

interface RowVariables {
  kind: "enable" | "disable" | "delete";
  record: McpUpstream;
}

type RowOutcome =
  { kind: "enable" | "disable"; record: McpUpstream } | { kind: "delete"; id: string };

interface RowNotice {
  variant: "success" | "warning" | "danger" | "info";
  title: string;
  text: string;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "请稍后重试。";
}

function replaceUpstream(
  previous: McpUpstreamList | undefined,
  saved: McpUpstream,
): McpUpstreamList {
  if (!previous) return { items: [saved] };
  const exists = previous.items.some((item) => item.id === saved.id);
  return {
    items: exists
      ? previous.items.map((item) => (item.id === saved.id ? saved : item))
      : [...previous.items, saved],
  };
}

interface UpstreamCardProps {
  record: McpUpstream;
  baseUrl: string;
  actionLocked: boolean;
  pendingKind: RowVariables["kind"] | null;
  testing: boolean;
  notice?: RowNotice;
  onCopy: (record: McpUpstream) => void;
  onTest: (record: McpUpstream) => void;
  onEnable: (record: McpUpstream) => void;
  onDisable: (record: McpUpstream) => void;
  onEdit: (record: McpUpstream) => void;
  onDelete: (record: McpUpstream) => void;
}

function UpstreamCard({
  record,
  baseUrl,
  actionLocked,
  pendingKind,
  testing,
  notice,
  onCopy,
  onTest,
  onEnable,
  onDisable,
  onEdit,
  onDelete,
}: UpstreamCardProps) {
  const status = upstreamStatus(record);
  const endpoint = upstreamEndpoint(record, baseUrl);
  const tested = record.last_tested_at_ms > 0;
  const connectionLabel = record.transport === "http" ? "远程 HTTP" : "本地命令（stdio）";
  return (
    <Card
      size="compact"
      role="article"
      aria-label={record.display_name}
      data-mcp-upstream-card={record.id}
      data-mcp-upstream-service={record.service_name}
      data-mcp-upstream-transport={record.transport}
    >
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <CardTitle className="break-words text-md">{record.display_name}</CardTitle>
            <p className="break-all font-mono text-2xs text-faint">{record.service_name}</p>
          </div>
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={record.transport === "http" ? "info" : "neutral"}>{connectionLabel}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {record.description ? (
          <p className="break-words text-sm text-body">{record.description}</p>
        ) : null}

        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-muted px-3 py-2">
          <div className="min-w-0 space-y-0.5">
            <div className="text-2xs text-faint">客户端接入地址</div>
            <code className="break-all font-mono text-xs text-title" data-mcp-upstream-endpoint="">
              {endpoint}
            </code>
          </div>
          <IconButton
            variant="secondary"
            size="sm"
            aria-label={"复制 " + record.display_name + " 的接入地址"}
            onClick={() => onCopy(record)}
          >
            <Copy aria-hidden="true" />
          </IconButton>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-faint">
          <span data-mcp-upstream-tool-count={tested ? record.tools.length : 0}>
            已发现工具：{tested ? record.tools.length : 0} 个
          </span>
          <span data-mcp-upstream-tested={tested ? "true" : "false"}>
            最近测试：{tested ? fmtMs(record.last_tested_at_ms) : "尚未测试"}
          </span>
        </div>
        {tested && record.tools.length > 0 ? (
          <p className="break-words text-xs text-body [overflow-wrap:anywhere]">
            <span className="text-faint">工具：</span>
            {record.tools.map((tool) => tool.name).join("、")}
          </p>
        ) : null}

        {status.isError ? (
          <Alert variant="danger" data-mcp-upstream-error="">
            <AlertTitle>{status.label}</AlertTitle>
            <AlertDescription>
              {status.detail || "最近一次连接检查未通过，请检查配置后重试。"}
            </AlertDescription>
          </Alert>
        ) : null}
        {!record.enabled && record.last_error.trim() !== "" && notice === undefined ? (
          <p className="break-words text-2xs text-warning-text" data-mcp-upstream-last-error="">
            最近一次连接或启用未通过：{record.last_error}
          </p>
        ) : null}
        {notice ? (
          <Alert variant={notice.variant} data-mcp-upstream-row-notice={record.id}>
            <AlertTitle>{notice.title}</AlertTitle>
            <AlertDescription className="break-words">{notice.text}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            variant="secondary"
            size="sm"
            loading={testing}
            loadingLabel="测试中…"
            disabled={actionLocked}
            onClick={() => onTest(record)}
          >
            测试连接
          </Button>
          {record.enabled ? (
            <Button
              variant="secondary"
              size="sm"
              loading={pendingKind === "disable"}
              loadingLabel="停用中…"
              disabled={actionLocked}
              onClick={() => onDisable(record)}
            >
              停用
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              loading={pendingKind === "enable"}
              loadingLabel="启用中…"
              disabled={actionLocked}
              onClick={() => onEnable(record)}
            >
              启用
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={actionLocked}
            onClick={() => onEdit(record)}
          >
            编辑
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-danger-text hover:bg-danger-soft hover:text-danger-text"
            loading={pendingKind === "delete"}
            loadingLabel="删除中…"
            disabled={actionLocked || record.enabled}
            title={record.enabled ? "请先停用服务，再删除" : undefined}
            onClick={() => onDelete(record)}
          >
            删除
          </Button>
          {record.enabled ? <span className="text-2xs text-faint">停用后才能删除</span> : null}
        </div>
      </CardContent>
    </Card>
  );
}

/** Ordinary MCP configuration surface: client endpoint, upstream transport and real tests. */
export function McpUpstreamsPage() {
  const { can } = usePermissions();
  const allowed = can("mcp:manage");
  const queryClient = useQueryClient();
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saveNotice, setSaveNotice] = useState<UpstreamFormNotice | null>(null);
  const [rowNotices, setRowNotices] = useState<Record<string, RowNotice>>({});
  const [deleteTarget, setDeleteTarget] = useState<McpUpstream | null>(null);
  const saveLockRef = useRef(false);
  const rowLockRef = useRef(false);
  const editorKeyRef = useRef(1);

  const upstreamsQuery = useQuery({
    queryKey: MCP_UPSTREAMS_KEY,
    queryFn: ({ signal }) => controlPlane.mcpUpstreams.list({ signal }),
    enabled: allowed,
    ...queryOptions.pollOnFocus("fast"),
  });
  const rolesQuery = useQuery({
    queryKey: MCP_UPSTREAM_ROLES_KEY,
    queryFn: ({ signal }) => controlPlane.mcpUpstreams.options({ signal }),
    enabled: allowed && editor !== null,
    ...queryOptions.detail(),
  });
  const connection = useConnection();
  const connectionState = connectionInfoState(connection);
  const baseUrl =
    connection.data && isDataPlaneEnabled(connection.data) ? effectiveBaseUrl(connection.data) : "";

  function patchCache(saved: McpUpstream) {
    queryClient.setQueryData<McpUpstreamList>(MCP_UPSTREAMS_KEY, (previous) =>
      replaceUpstream(previous, saved),
    );
  }

  function setRowNotice(id: string, notice: RowNotice | null) {
    setRowNotices((previous) => {
      const next = { ...previous };
      if (notice === null) delete next[id];
      else next[id] = notice;
      return next;
    });
  }

  const testMutation = useMutation<
    McpUpstreamTestResult,
    Error,
    { id: string; afterEnabledEdit?: boolean }
  >({
    mutationFn: ({ id }) => controlPlane.mcpUpstreams.test(id),
    onSuccess: async (result, variables) => {
      if (result.ok) {
        const count = result.tool_count;
        if (variables.afterEnabledEdit) {
          setRowNotice(variables.id, {
            variant: "info",
            title: "配置已修改并测试通过，服务当前停用",
            text:
              "已连接上游并发现 " +
              count +
              " 个工具。修改已启用的服务后需要重新启用，请点击“启用”。",
          });
          toast.success("配置已修改并测试通过，请重新启用服务");
        } else {
          setRowNotice(variables.id, {
            variant: "success",
            title: "连接成功",
            text:
              "已连接" +
              (result.server_name ? "「" + result.server_name + "」" : "上游 MCP") +
              "，发现 " +
              count +
              " 个工具" +
              (result.latency_ms > 0 ? "，耗时 " + result.latency_ms + " 毫秒。" : "。"),
          });
          toast.success("连接成功，发现 " + count + " 个工具");
        }
      } else {
        setRowNotice(variables.id, {
          variant: "warning",
          title: "连接测试未通过",
          text: variables.afterEnabledEdit
            ? "配置已保存，服务仍为停用状态；新配置未通过连接测试，请修改后重试。"
            : "上游没有返回可用的工具列表，请检查配置后重试。",
        });
      }
      await queryClient.invalidateQueries({ queryKey: MCP_UPSTREAMS_KEY });
    },
    onError: (error, variables) => {
      setRowNotice(variables.id, {
        variant: "danger",
        title: "连接测试未通过",
        text: messageOf(error),
      });
      void queryClient.invalidateQueries({ queryKey: MCP_UPSTREAMS_KEY });
    },
  });

  const rowMutation = useMutation<RowOutcome, Error, RowVariables>({
    mutationFn: async (variables) => {
      if (variables.kind === "delete") {
        await controlPlane.mcpUpstreams.remove(variables.record.id, variables.record.version);
        return { kind: "delete", id: variables.record.id };
      }
      const saved = await controlPlane.mcpUpstreams.update(variables.record.id, {
        version: variables.record.version,
        enabled: variables.kind === "enable",
      });
      return { kind: variables.kind, record: saved };
    },
    onSuccess: (outcome) => {
      if (outcome.kind === "delete") {
        const id = outcome.id;
        setDeleteTarget(null);
        setRowNotice(id, null);
        queryClient.setQueryData<McpUpstreamList>(MCP_UPSTREAMS_KEY, (previous) =>
          previous ? { items: previous.items.filter((item) => item.id !== id) } : previous,
        );
        toast.success("MCP 服务已删除");
        void queryClient.invalidateQueries({ queryKey: MCP_UPSTREAMS_KEY });
        return;
      }
      const saved = outcome.record;
      patchCache(saved);
      if (outcome.kind === "disable") {
        if (!saved.enabled) {
          setRowNotice(saved.id, null);
          toast.success("服务已停用");
        } else {
          setRowNotice(saved.id, {
            variant: "warning",
            title: "停用未生效",
            text: saved.last_error.trim() || "服务仍处于启用状态，请稍后重试或刷新核对。",
          });
        }
      } else if (saved.enabled && saved.last_error.trim() === "") {
        setRowNotice(saved.id, null);
        toast.success("服务已启用");
      } else if (saved.enabled) {
        setRowNotice(saved.id, {
          variant: "warning",
          title: "已启用但连接异常",
          text: saved.last_error.trim() || "最近一次连接检查未通过，请查看运行状态。",
        });
      } else {
        setRowNotice(saved.id, {
          variant: "warning",
          title: "已保存但未启用",
          text:
            saved.last_error.trim() ||
            "网关未能连接到该服务，请检查上游地址、认证或本地命令后重试。",
        });
      }
      void queryClient.invalidateQueries({ queryKey: MCP_UPSTREAMS_KEY });
    },
    onError: (error, variables) => {
      if (isUncertainWriteError(error)) return;
      if (variables.kind === "enable") {
        setRowNotice(variables.record.id, {
          variant: "warning",
          title: "已保存但未启用",
          text: messageOf(error),
        });
      } else if (variables.kind === "disable") {
        setRowNotice(variables.record.id, {
          variant: "danger",
          title: "停用失败",
          text: messageOf(error),
        });
      } else {
        setRowNotice(variables.record.id, {
          variant: "danger",
          title: "删除失败",
          text: messageOf(error),
        });
      }
      void queryClient.invalidateQueries({ queryKey: MCP_UPSTREAMS_KEY });
    },
  });
  const rowFeedback = useSaveFeedback(rowMutation, { idleButtonLabel: "核对" });

  const saveMutation = useMutation<McpUpstream, Error, SaveVariables>({
    mutationFn: ({ mode, values, record }) =>
      mode === "edit" && record
        ? controlPlane.mcpUpstreams.update(record.id, buildUpstreamUpdateInput(values, record))
        : controlPlane.mcpUpstreams.create(buildUpstreamCreateInput(values)),
  });
  const saveFeedback = useSaveFeedback(saveMutation, { idleButtonLabel: "保存配置" });

  const focusKey = editor?.key ?? 0;
  useEffect(() => {
    if (focusKey === 0 || typeof window === "undefined") return;
    window.scrollTo({ top: 0, behavior: "auto" });
    const frame = window.requestAnimationFrame(() => {
      const heading = document.querySelector<HTMLElement>("[data-mcp-upstream-editor] h1");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusKey]);

  function openCreate() {
    saveLockRef.current = false;
    saveFeedback.reset();
    setSaveNotice(null);
    setEditor({ mode: "create", key: editorKeyRef.current++ });
  }

  function openEdit(record: McpUpstream) {
    saveLockRef.current = false;
    saveFeedback.reset();
    setSaveNotice(null);
    setEditor({ mode: "edit", key: editorKeyRef.current++, record });
  }

  function closeEditor() {
    saveLockRef.current = false;
    setEditor(null);
    setSaveNotice(null);
    setDeleteTarget(null);
  }

  function submitValues(values: McpUpstreamFormValues) {
    if (!editor) return;
    if (
      saveMutation.isPending ||
      saveFeedback.locked ||
      saveFeedback.verifying ||
      saveLockRef.current
    ) {
      return;
    }
    saveLockRef.current = true;
    setSaveNotice(null);
    const variables: SaveVariables =
      editor.mode === "edit"
        ? { mode: "edit", values, record: editor.record }
        : { mode: "create", values };
    saveMutation.mutate(variables, {
      onSuccess: (saved) => {
        patchCache(saved);
        setEditor(null);
        setSaveNotice(null);
        toast.success("配置已保存，正在测试连接…");
        void queryClient.invalidateQueries({ queryKey: MCP_UPSTREAMS_KEY });
        if (saved.id !== "") {
          testMutation.mutate({
            id: saved.id,
            afterEnabledEdit:
              variables.mode === "edit" && variables.record?.enabled === true && !saved.enabled,
          });
        }
      },
      onSettled: () => {
        saveLockRef.current = false;
      },
    });
  }

  async function reloadForSaveFeedback() {
    if (!editor || saveMutation.isPending || saveFeedback.verifying) return;
    const requested = editor;
    const wasUncertain = isUncertainWriteError(saveFeedback.error);
    if (!wasUncertain && requested.mode === "edit") {
      const latest = await controlPlane.mcpUpstreams.get(requested.record.id);
      patchCache(latest);
      setEditor({ mode: "edit", key: editorKeyRef.current++, record: latest });
      setSaveNotice(null);
      return;
    }
    const fresh = await controlPlane.mcpUpstreams.list();
    queryClient.setQueryData(MCP_UPSTREAMS_KEY, fresh);
    if (wasUncertain) {
      setSaveNotice({
        title: "核对完成：已刷新服务列表，未自动重放保存",
        detail:
          requested.mode === "edit"
            ? "你填写的内容仍保留。请核对列表中该服务的状态与版本后再决定是否修改或保存；如果服务器版本已前进，再次保存前可能需要加载最新内容。"
            : "你填写的内容仍保留。请先核对列表中是否已出现目标服务；页面不会把同名记录自动当作本次保存成功。",
      });
    }
  }

  function runRowAction(variables: RowVariables) {
    if (
      rowMutation.isPending ||
      rowFeedback.locked ||
      rowFeedback.verifying ||
      testMutation.isPending ||
      rowLockRef.current
    ) {
      return;
    }
    rowLockRef.current = true;
    rowFeedback.reset();
    try {
      rowMutation.mutate(variables, {
        onSettled: () => {
          rowLockRef.current = false;
        },
      });
    } catch (error) {
      rowLockRef.current = false;
      throw error;
    }
  }

  function startTest(record: McpUpstream) {
    if (
      testMutation.isPending ||
      rowMutation.isPending ||
      rowFeedback.locked ||
      rowFeedback.verifying
    ) {
      return;
    }
    setRowNotice(record.id, null);
    testMutation.mutate({ id: record.id });
  }

  async function verifyRowAction() {
    if (rowMutation.isPending || rowFeedback.verifying || rowLockRef.current) return;
    setRowNotices((previous) => {
      const next = { ...previous };
      if (rowMutation.variables) delete next[rowMutation.variables.record.id];
      return next;
    });
    await rowFeedback.verify(async () => {
      const fresh = await controlPlane.mcpUpstreams.list();
      queryClient.setQueryData(MCP_UPSTREAMS_KEY, fresh);
    });
  }

  async function copyEndpoint(record: McpUpstream) {
    const value = upstreamEndpoint(record, baseUrl);
    if (await copyText(value)) toast.success("已复制接入地址");
    else
      toast.error("复制失败", {
        description: "浏览器剪贴板不可用或未授权，请手动选择地址复制。",
      });
  }

  if (!allowed) {
    return (
      <div className="space-y-4">
        <PageHeader title="MCP 服务" />
        <Card>
          <CardContent className="space-y-1 p-6 text-center">
            <p className="text-sm font-medium text-title">没有访问权限</p>
            <p className="text-2xs text-faint">
              当前账号缺少 mcp:manage，不能查看或配置 MCP 服务。
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (editor) {
    return (
      <McpUpstreamForm
        key={editor.key}
        mode={editor.mode}
        record={editor.mode === "edit" ? editor.record : null}
        roles={rolesQuery.data?.roles ?? []}
        rolesPending={rolesQuery.isPending}
        rolesError={rolesQuery.isError ? rolesQuery.error : null}
        onReloadRoles={() => void rolesQuery.refetch()}
        saving={saveMutation.isPending}
        verifying={saveFeedback.verifying}
        writeLocked={saveFeedback.locked}
        error={saveFeedback.error}
        reloadError={saveFeedback.reloadError}
        notice={saveNotice}
        onReload={
          isUncertainWriteError(saveFeedback.error) ||
          (editor.mode === "edit" &&
            saveFeedback.error instanceof ApiError &&
            saveFeedback.error.status === 409)
            ? () => void reloadForSaveFeedback()
            : undefined
        }
        onSubmit={submitValues}
        onCancel={closeEditor}
      />
    );
  }

  const upstreams = upstreamsQuery.data?.items ?? [];
  const hasData = upstreamsQuery.data !== undefined;
  const rowLocked =
    rowMutation.isPending || rowFeedback.locked || rowFeedback.verifying || testMutation.isPending;
  const uncertainRowError = rowFeedback.locked || isUncertainWriteError(rowFeedback.error);
  const pendingRow = rowMutation.isPending ? rowMutation.variables : undefined;
  const testingId = testMutation.isPending ? testMutation.variables?.id : undefined;

  return (
    <div className="space-y-4">
      <PageHeader
        title="MCP 服务"
        primaryAction={
          <Button onClick={openCreate} data-mcp-upstream-add="">
            添加 MCP 服务
          </Button>
        }
      />
      <p className="max-w-[40em] text-sm text-body">
        客户端统一通过网关 <code className="break-all font-mono text-xs">/v1/mcp/服务名称</code>{" "}
        调用；网关负责连接远程 HTTP MCP，或在隔离运行器中启动本地命令。
      </p>

      {uncertainRowError ? (
        <Alert variant="warning" data-mcp-upstream-row-uncertain="">
          <AlertTitle>{uncertainWriteTitle(rowFeedback.error) || "操作结果待核对"}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>服务操作的结果尚不确定，已锁定测试、启停、编辑和删除；请先刷新核对最新状态。</p>
            {rowFeedback.reloadError ? (
              <p className="text-2xs">
                核对失败：{rowFeedback.reloadError}。仍保持锁定，请再次重试。
              </p>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              loading={rowFeedback.verifying}
              loadingLabel="核对中…"
              onClick={() => void verifyRowAction()}
            >
              刷新核对
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {connectionState === "error" && hasData && upstreams.length > 0 ? (
        <p className="max-w-[40em] text-2xs text-faint">
          网关连接地址暂不可读取，以下显示相对接入路径，复制后请按实际网关地址补全。
        </p>
      ) : null}

      <section aria-labelledby="mcp-upstream-list-heading" className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="mcp-upstream-list-heading" className="text-lg font-semibold text-title">
            已添加的服务
          </h2>
          {hasData ? <Badge>{upstreams.length} 个</Badge> : null}
        </div>

        {upstreamsQuery.isError && hasData ? (
          <Alert variant="warning" data-mcp-upstream-stale="">
            <AlertTitle>刷新失败，以下服务信息可能已过期</AlertTitle>
            <AlertDescription className="space-y-2">
              <p>
                {messageOf(upstreamsQuery.error)}；保留上次成功加载的列表，操作结果仍以后端为准。
              </p>
              <Button
                variant="secondary"
                size="sm"
                loading={upstreamsQuery.isFetching}
                loadingLabel="重试中…"
                onClick={() => void upstreamsQuery.refetch()}
              >
                重试刷新
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {!hasData && (upstreamsQuery.isPending || upstreamsQuery.isFetching) ? (
          <div className="grid gap-4 lg:grid-cols-2" data-mcp-upstream-loading="">
            <Skeleton className="h-56 w-full" />
            <Skeleton className="h-56 w-full" />
          </div>
        ) : !hasData ? (
          <Alert variant="danger" data-mcp-upstream-initial-error="">
            <AlertTitle>暂时无法读取 MCP 服务</AlertTitle>
            <AlertDescription className="space-y-2">
              <p>{messageOf(upstreamsQuery.error)}</p>
              <Button
                variant="secondary"
                size="sm"
                loading={upstreamsQuery.isFetching}
                loadingLabel="重新加载中…"
                onClick={() => void upstreamsQuery.refetch()}
              >
                重新加载
              </Button>
            </AlertDescription>
          </Alert>
        ) : upstreams.length === 0 ? (
          <Card>
            <CardContent className="p-2">
              <Empty
                title="还没有 MCP 服务"
                description="添加远程 HTTP MCP 或本地命令（stdio）服务，保存后测试连接，再启用给客户端使用。"
                action={
                  <Button variant="secondary" onClick={openCreate}>
                    添加第一个 MCP 服务
                  </Button>
                }
              />
            </CardContent>
          </Card>
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {upstreams.map((record) => (
              <UpstreamCard
                key={record.id}
                record={record}
                baseUrl={baseUrl}
                actionLocked={rowLocked}
                pendingKind={pendingRow?.record.id === record.id ? pendingRow.kind : null}
                testing={testingId === record.id}
                notice={rowNotices[record.id]}
                onCopy={(item) => void copyEndpoint(item)}
                onTest={startTest}
                onEnable={(item) => runRowAction({ kind: "enable", record: item })}
                onDisable={(item) => runRowAction({ kind: "disable", record: item })}
                onEdit={openEdit}
                onDelete={(item) => {
                  if (!item.enabled) setDeleteTarget(item);
                }}
              />
            ))}
          </div>
        )}
      </section>

      {deleteTarget ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          title={"删除 MCP 服务「" + deleteTarget.display_name + "」？"}
          description={
            "删除后，客户端将无法再通过 " +
            upstreamEndpoint(deleteTarget, baseUrl) +
            " 调用该服务；它的认证凭据与环境变量也会一并删除且无法恢复。" +
            (deleteTarget.enabled ? "请先停用服务再删除。" : "")
          }
          confirmLabel="删除"
          destructive
          onConfirm={() => {
            const target = deleteTarget;
            if (!target || target.enabled) return;
            setDeleteTarget(null);
            runRowAction({ kind: "delete", record: target });
          }}
        />
      ) : null}
    </div>
  );
}
