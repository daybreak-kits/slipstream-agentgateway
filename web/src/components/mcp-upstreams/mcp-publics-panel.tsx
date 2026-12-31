import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Empty } from "@/components/ui/empty";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { copyText } from "@/lib/clipboard";
import { controlPlane } from "@/lib/control-plane";
import type {
  McpPublic,
  McpPublicInput,
  McpPublicToolInput,
  McpUpstream,
} from "@/lib/control-plane/operations/mcp-upstreams";
import { toast } from "@/lib/notify";
import { queryOptions } from "@/lib/query-options";
import { effectiveBaseUrl, isDataPlaneEnabled } from "@/lib/url";
import { useConnection } from "@/lib/settings-ia";

import { MCP_PUBLICS_KEY } from "./query-keys";

type Editor =
  { mode: "create"; key: number } | { mode: "edit"; key: number; record: McpPublic } | null;

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "请稍后重试。";
}

function publicUrl(record: McpPublic, base: string): string {
  return base ? base + record.endpoint_path : record.endpoint_path;
}

export function McpPublicsPanel({ upstreams }: { upstreams: readonly McpUpstream[] }) {
  const queryClient = useQueryClient();
  const connection = useConnection();
  const base = isDataPlaneEnabled(connection.data) ? effectiveBaseUrl(connection.data) : "";
  const publics = useQuery({
    queryKey: MCP_PUBLICS_KEY,
    queryFn: ({ signal }) => controlPlane.mcpUpstreams.listPublics({ signal }),
    ...queryOptions.detail(),
  });
  const [editor, setEditor] = useState<Editor>(null);
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<unknown>(null);
  const [deleteTarget, setDeleteTarget] = useState<McpPublic | null>(null);

  function openCreate() {
    setEditor({ mode: "create", key: Date.now() });
    setName("");
    setDisplayName("");
    setDescription("");
    setEnabled(false);
    setSelected(new Set());
    setError(null);
  }
  function openEdit(record: McpPublic) {
    setEditor({ mode: "edit", key: Date.now(), record });
    setName(record.name);
    setDisplayName(record.display_name);
    setDescription(record.description);
    setEnabled(record.enabled);
    setSelected(new Set(record.tools.map((item) => item.upstream_id + "::" + item.tool_name)));
    setError(null);
  }
  function close() {
    setEditor(null);
    setError(null);
  }
  function toggle(upstreamId: string, toolName: string) {
    const key = upstreamId + "::" + toolName;
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function inputPayload(): McpPublicInput {
    const tools: McpPublicToolInput[] = [];
    for (const upstream of upstreams) {
      for (const tool of upstream.tools) {
        if (selected.has(upstream.id + "::" + tool.name)) {
          tools.push({ upstream_id: upstream.id, tool_name: tool.name });
        }
      }
    }
    return {
      name: name.trim(),
      display_name: displayName.trim() || name.trim(),
      description: description.trim(),
      enabled,
      tools,
    };
  }
  const save = useMutation({
    mutationFn: async () => {
      if (!editor) throw new Error("编辑器未就绪");
      const input = inputPayload();
      if (editor.mode === "create") return controlPlane.mcpUpstreams.createPublic(input);
      return controlPlane.mcpUpstreams.updatePublic(editor.record.id, {
        ...input,
        version: editor.record.version,
      });
    },
    onSuccess: async (saved) => {
      setEditor(null);
      setError(null);
      await queryClient.invalidateQueries({ queryKey: MCP_PUBLICS_KEY });
      toast.success(saved.enabled ? "公开 MCP 已保存并启用" : "公开 MCP 已保存，当前停用");
    },
    onError: (caught) => setError(caught),
  });
  const toggleEnabled = useMutation({
    mutationFn: (record: McpPublic) =>
      controlPlane.mcpUpstreams.updatePublic(record.id, {
        name: record.name,
        display_name: record.display_name,
        description: record.description,
        enabled: !record.enabled,
        tools: record.tools.map((item) => ({
          upstream_id: item.upstream_id,
          tool_name: item.tool_name,
        })),
        version: record.version,
      }),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: MCP_PUBLICS_KEY });
      toast.success(saved.enabled ? "公开 MCP 已启用" : "公开 MCP 已停用");
    },
    onError: (caught) => toast.error("操作失败", { description: messageOf(caught) }),
  });
  const remove = useMutation({
    mutationFn: (record: McpPublic) =>
      controlPlane.mcpUpstreams.removePublic(record.id, record.version),
    onSuccess: async () => {
      setDeleteTarget(null);
      await queryClient.invalidateQueries({ queryKey: MCP_PUBLICS_KEY });
      toast.success("公开 MCP 已删除");
    },
    onError: (caught) => toast.error("删除失败", { description: messageOf(caught) }),
  });

  async function copy(record: McpPublic) {
    const value = publicUrl(record, base);
    if (await copyText(value)) toast.success("已复制公开 MCP 地址");
    else toast.error("复制失败", { description: "请手动选择地址复制。" });
  }

  const items = publics.data?.items ?? [];
  const choices = upstreams.filter((upstream) => upstream.tools.length > 0);
  const pending = save.isPending || toggleEnabled.isPending;

  if (editor) {
    return (
      <Card data-mcp-public-editor="">
        <CardHeader>
          <CardTitle>{editor.mode === "create" ? "新建公开 MCP" : "编辑公开 MCP"}</CardTitle>
          <p className="text-sm text-body">
            选择要开放的上游工具。工具名、参数和结果保持上游原样；多个上游时 agentgateway
            自动加上「上游名_」前缀。
          </p>
        </CardHeader>
        <CardContent>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              setError(null);
              if (name.trim() === "" || inputPayload().tools.length === 0) {
                setError(new Error("请填写名称并至少选择一个工具。"));
                return;
              }
              save.mutate();
            }}
          >
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="mcp-public-name">公开 MCP 名称</Label>
                <Input
                  id="mcp-public-name"
                  value={name}
                  disabled={editor.mode === "edit" || pending}
                  placeholder="例如 search-tools"
                  onChange={(event) => setName(event.target.value)}
                />
                <p className="text-2xs text-faint">小写字母、数字或连字符；创建后不可更改。</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mcp-public-display">显示名称</Label>
                <Input
                  id="mcp-public-display"
                  value={displayName}
                  disabled={pending}
                  placeholder="例如 搜索工具集"
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mcp-public-description">说明</Label>
              <Textarea
                id="mcp-public-description"
                value={description}
                disabled={pending}
                rows={2}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <label className="flex w-fit items-center gap-2 text-sm text-title">
              <input
                type="checkbox"
                checked={enabled}
                disabled={pending}
                onChange={(event) => setEnabled(event.target.checked)}
              />
              保存后立即启用
            </label>
            <fieldset className="space-y-3 rounded-md border border-border p-3">
              <legend className="px-1 text-sm font-medium text-title">开放哪些工具</legend>
              {upstreams.length === 0 ? (
                <p className="text-sm text-faint">请先添加并测试上游 MCP，才能选择工具。</p>
              ) : choices.length === 0 ? (
                <p className="text-sm text-faint">
                  已有上游尚未发现工具，请先在上游卡片点击“测试连接”。
                </p>
              ) : (
                choices.map((upstream) => (
                  <div key={upstream.id} className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-title">
                      <span>{upstream.display_name}</span>
                      <code className="font-mono text-2xs text-faint">{upstream.service_name}</code>
                      {!upstream.enabled ? (
                        <Badge tone="warning">上游未启用，暂不会下发</Badge>
                      ) : null}
                    </div>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {upstream.tools.map((tool) => {
                        const key = upstream.id + "::" + tool.name;
                        return (
                          <label
                            key={key}
                            className="flex min-w-0 items-start gap-2 rounded border border-border px-2 py-1.5 text-sm"
                          >
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={selected.has(key)}
                              disabled={pending}
                              onChange={() => toggle(upstream.id, tool.name)}
                            />
                            <span className="min-w-0 break-all font-mono text-xs text-title">
                              {tool.name}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </fieldset>
            {error ? (
              <Alert variant="danger" role="alert">
                <AlertTitle>保存失败</AlertTitle>
                <AlertDescription>{messageOf(error)}</AlertDescription>
              </Alert>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" onClick={close} disabled={pending}>
                取消
              </Button>
              <Button type="submit" disabled={pending || choices.length === 0}>
                {pending ? "保存中…" : "保存公开 MCP"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    );
  }

  return (
    <section className="space-y-3" aria-labelledby="mcp-public-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h2 id="mcp-public-heading" className="text-lg font-semibold text-title">
            公开 MCP
          </h2>
          <p className="max-w-[40em] text-sm text-body">
            客户端只连接 agentgateway 的模型同一端口。公开哪些原工具由你选择； agentgateway
            负责协议与会话，平台不自动切换上游，调用失败由调用方重试。
          </p>
        </div>
        <Button onClick={openCreate} data-mcp-public-add="">
          新建公开 MCP
        </Button>
      </div>
      {publics.isPending ? (
        <Skeleton className="h-28 w-full" />
      ) : publics.isError ? (
        <Alert variant="danger">
          <AlertTitle>暂时无法读取公开 MCP</AlertTitle>
          <AlertDescription>{messageOf(publics.error)}</AlertDescription>
        </Alert>
      ) : items.length === 0 ? (
        <Empty
          title="还没有公开 MCP"
          description="添加至少一个带工具的上游后，在这里选择要开放的工具组合。"
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {items.map((record) => {
            const endpoint = publicUrl(record, base);
            return (
              <Card key={record.id} size="compact" data-mcp-public-card={record.name}>
                <CardHeader className="gap-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="break-words text-md">{record.display_name}</CardTitle>
                      <p className="break-all font-mono text-2xs text-faint">{record.name}</p>
                    </div>
                    <StatusBadge tone={record.enabled ? "success" : "neutral"}>
                      {record.enabled ? "已启用" : "已停用"}
                    </StatusBadge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  {record.description ? (
                    <p className="text-sm text-body">{record.description}</p>
                  ) : null}
                  <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-muted px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-2xs text-faint">客户端接入地址</div>
                      <code className="break-all font-mono text-xs text-title">{endpoint}</code>
                    </div>
                    <IconButton
                      variant="secondary"
                      size="sm"
                      aria-label={"复制 " + record.display_name + " 的接入地址"}
                      onClick={() => void copy(record)}
                    >
                      <Copy aria-hidden="true" />
                    </IconButton>
                  </div>
                  <p className="text-xs text-faint">开放 {record.tools.length} 个工具</p>
                  <div className="flex flex-wrap gap-1.5">
                    {record.tools.map((tool) => (
                      <Badge key={tool.upstream_id + tool.tool_name} tone="neutral">
                        <span className="font-mono">{tool.exposed_name}</span>
                        <span className="ml-1 opacity-70">← {tool.upstream_name}</span>
                      </Badge>
                    ))}
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pending}
                      onClick={() => toggleEnabled.mutate(record)}
                    >
                      {record.enabled ? "停用" : "启用"}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pending}
                      onClick={() => openEdit(record)}
                    >
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pending}
                      onClick={() => setDeleteTarget(record)}
                    >
                      删除
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      {deleteTarget ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          title={"删除公开 MCP「" + deleteTarget.display_name + "」？"}
          description="删除后客户端将无法再通过该地址调用。上游 MCP 和共用密钥不会被删除。"
          confirmLabel="删除"
          destructive
          onConfirm={() => {
            const target = deleteTarget;
            if (target) remove.mutate(target);
          }}
        />
      ) : null}
    </section>
  );
}
