import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { roleLabel } from "@/components/governance/roles";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { controlPlane } from "@/lib/control-plane";
import { usePermissions } from "@/lib/permissions";
import { fetchRoles } from "@/lib/roles";

interface SearchHit {
  id: string;
  label: string;
  detail: string;
  path: string;
  keywords: string;
}

/** 本地过滤：任一字段包含关键词即命中；中文按子串匹配，不依赖模糊打分。 */
function filterHits(hits: SearchHit[], query: string): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return hits;
  return hits.filter((hit) => hit.keywords.toLowerCase().includes(needle));
}

function HitGroup({
  heading,
  hits,
  onPick,
}: {
  heading: string;
  hits: SearchHit[];
  onPick: (path: string) => void;
}) {
  if (hits.length === 0) return null;
  return (
    <CommandGroup heading={heading}>
      {hits.map((hit) => (
        <CommandItem key={hit.id} value={hit.id} onSelect={() => onPick(hit.path)}>
          <span className="truncate">{hit.label}</span>
          <span className="ml-auto truncate pl-3 text-2xs text-faint">{hit.detail}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const { can } = usePermissions();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const hotkey = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
      if (!hotkey) return;
      event.preventDefault();
      setOpen((prev) => !prev);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  // 只在打开时拉取；与页面共享同一组 queryKey，打开即命中缓存。
  // 用户/角色按权限键拉取（规范 7.10）：无对应权限不发请求、不出现分组。
  const upstreams = useQuery({
    queryKey: ["upstreams"],
    queryFn: async () => (await controlPlane.upstreams.list()).items,
    enabled: open,
  });
  const upstreamModels = useQuery({
    queryKey: ["upstream-models"],
    queryFn: async () => (await controlPlane.models.listUpstreamModels()).items,
    enabled: open,
  });
  const publicModels = useQuery({
    queryKey: ["public-models"],
    queryFn: async () => (await controlPlane.models.listPublicModels()).items,
    enabled: open,
  });
  const apiKeys = useQuery({
    queryKey: ["api-keys"],
    queryFn: async () => (await controlPlane.clientKeys.list()).items,
    enabled: open,
  });
  const canSearchUsers = open && can("users:read");
  const canSearchRoles = open && can("roles:read");
  const users = useQuery({
    queryKey: ["users"],
    queryFn: async () => (await controlPlane.users.list()).items,
    enabled: canSearchUsers,
  });
  const roles = useQuery({
    queryKey: ["roles"],
    queryFn: fetchRoles,
    enabled: canSearchRoles,
  });

  const queries = [upstreams, upstreamModels, publicModels, apiKeys, users, roles];
  const loading = queries.some((query) => query.isPending && query.isEnabled);
  const failed = queries.find((query) => query.isEnabled && query.isError);

  // TODO（票 96 第二段，等票 92/93/94 合入后做）：命令面板还要有「动作」一组——新建上游渠道、
  // 新建公开模型、新建用户、新建角色、新建连接密钥。权限判断与页面入口一致（usePermissions().can，
  // 规范 7.10：无权限整组不渲染）；回车直接执行，跳到列表页再打开新建框的用各页认识的 ?new=1。
  // 本段只整理结构与留位，不实现这一组；验收等 92 至 94 合入后再做。
  const groups = [
    {
      heading: "上游",
      items: (upstreams.data ?? []).map<SearchHit>((row) => ({
        id: "upstream-" + row.id,
        label: row.name,
        detail: row.base_url,
        path: "/upstreams/" + row.id,
        keywords: [row.name, row.alias, row.base_url, row.api_style].filter(Boolean).join(" "),
      })),
    },
    {
      heading: "上游模型",
      items: (upstreamModels.data ?? []).map<SearchHit>((row) => ({
        id: "upstream-model-" + row.id,
        label: row.name,
        detail: [row.upstream_name, row.model_type].filter(Boolean).join(" · "),
        path: "/models?tab=upstream",
        keywords: [row.name, row.upstream_name, row.model_type].filter(Boolean).join(" "),
      })),
    },
    {
      heading: "公开模型",
      items: (publicModels.data ?? []).map<SearchHit>((row) => ({
        id: "public-model-" + row.id,
        label: row.name,
        detail: row.routing_mode,
        path: "/models?tab=public",
        keywords: [row.name, row.routing_mode, row.note].filter(Boolean).join(" "),
      })),
    },
    {
      heading: "连接密钥",
      items: (apiKeys.data ?? []).map<SearchHit>((row) => ({
        id: "api-key-" + row.id,
        label: row.mask,
        detail: [row.key_suffix, row.status].filter(Boolean).join(" · "),
        path: "/client-keys",
        keywords: [row.mask, row.key_suffix, row.user_id, row.status].filter(Boolean).join(" "),
      })),
    },
    {
      heading: "用户",
      items: canSearchUsers
        ? (users.data ?? []).map<SearchHit>((row) => ({
            id: "user-" + row.id,
            label: row.name,
            detail: [row.username, roleLabel(row.role)].filter(Boolean).join(" · "),
            path: "/users",
            keywords: [row.name, row.username, row.role].filter(Boolean).join(" "),
          }))
        : [],
    },
    {
      heading: "角色",
      items: canSearchRoles
        ? (roles.data ?? []).map<SearchHit>((row) => ({
            id: "role-" + row.id,
            label: row.name,
            detail: [row.key, row.member_count + " 名成员"].filter(Boolean).join(" · "),
            // W10 票62：角色管理并进用户管理的角色页签，搜索结果直接落到那个页签。
            path: "/users?tab=roles",
            keywords: [row.name, row.key, row.description].filter(Boolean).join(" "),
          }))
        : [],
    },
  ].map((group) => ({ heading: group.heading, items: filterHits(group.items, query) }));
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);

  const pick = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className="gap-2 border-border-strong bg-surface font-normal text-faint hover:text-body"
        title="全局搜索（⌘K / Ctrl+K）"
        onClick={() => setOpen(true)}
      >
        <Search className="h-4 w-4" />
        <span className="hidden text-2sm sm:inline">搜索</span>
        <kbd className="hidden rounded border border-border-strong bg-surface-2 px-1 text-2xs text-muted-foreground sm:inline">
          ⌘K
        </kbd>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="overflow-hidden p-0">
          <DialogTitle className="sr-only">全局搜索</DialogTitle>
          <DialogDescription className="sr-only">
            搜索上游、模型、连接密钥、用户与角色；↑↓ 选择，回车跳转。
          </DialogDescription>
          <Command shouldFilter={false}>
            <CommandInput
              placeholder="搜索上游 / 模型 / 连接密钥 / 用户 / 角色…"
              value={query}
              onValueChange={setQuery}
            />
            <CommandList>
              {loading ? (
                <div className="py-6 text-center text-2sm text-faint">正在加载…</div>
              ) : null}
              {!loading && failed ? (
                <div className="space-y-1 py-6 text-center text-2sm text-danger-text">
                  <div>
                    加载失败：{failed.error instanceof Error ? failed.error.message : "未知错误"}
                  </div>
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto px-0 text-2xs underline underline-offset-2"
                    onClick={() => void Promise.all(queries.map((query) => query.refetch()))}
                  >
                    重试
                  </Button>
                </div>
              ) : null}
              {!loading && !failed ? (
                <>
                  <CommandEmpty>没有匹配的结果</CommandEmpty>
                  {groups.map((group, index) =>
                    group.items.length > 0 ? (
                      <div key={group.heading}>
                        {index > 0 ? <CommandSeparator /> : null}
                        <HitGroup heading={group.heading} hits={group.items} onPick={pick} />
                      </div>
                    ) : null,
                  )}
                </>
              ) : null}
            </CommandList>
            {!loading && !failed ? (
              <div className="border-t border-border px-3 py-2 text-2xs text-faint">
                共 {total} 条 · ↑↓ 选择 · 回车跳转 · Esc 关闭
              </div>
            ) : null}
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}
