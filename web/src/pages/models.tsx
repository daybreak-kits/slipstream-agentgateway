import { useCallback, useEffect, useRef, useState } from "react";
import { useMatch, useNavigate, useSearchParams } from "react-router-dom";

import { PageHeader } from "@/components/layout/page-header";
import { PublicModelEditor } from "@/components/models/public-model-editor";
import { PublicModelsTab } from "@/components/models/public-models-tab";
import { PricingTab } from "@/components/pricing/pricing-tab";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { UpstreamModelsTab } from "@/components/models/upstream-models-tab";
import { ACTION_ICONS } from "@/lib/icons";
import { usePageTab } from "@/lib/use-page-tab";
import { usePermissions } from "@/lib/permissions";

export function ModelsPage() {
  // W4-C：/models/public/:id 也挂在本页面模块（PAGE_MODULES 按文件懒加载），按路径分流到整页编辑器。
  const editorMatch = useMatch("/models/public/:id");
  // W10 票62：三个页签写进地址，可直接跳到某一页签；
  // W11 票82：顺序改为 公开模型 → 上游模型 → 价目，默认（第一个可见页签）是公开模型，
  // 旧书签 ?tab=upstream / ?tab=pricing 照旧可用；页签按权限显隐，客户只有公开模型，越权深链回落。
  const { tabs, active, setTab } = usePageTab("/models");
  const { can, isPending: permissionsPending } = usePermissions();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // 票 93（规范 8.2）：唯一主操作在页头右侧，按当前页签显示对应的新建入口。
  // 新建公开模型要挑成员，必须能读上游模型清单（与页签内的 canCreate 同口径）。
  const canCreatePublic = can("public_models:write") && can("upstream_models:read");
  const canRegisterUpstream = can("upstream_models:write");
  // 上游模型的新建是抽屉、不是路由：页头按钮用递增信号让页签自己打开，动作与权限判定只留一处。
  const [newRequest, setNewRequest] = useState(0);

  const openNew = useCallback(() => {
    if (active === "public" && canCreatePublic) navigate("/models/public/new");
    else if (active === "upstream" && canRegisterUpstream) setNewRequest((count) => count + 1);
  }, [active, canCreatePublic, canRegisterUpstream, navigate]);

  // 票 93（规范 8.2 / 13）：页面认识 ?new=1，进页读一次后从地址去掉；刷新/返回不再弹，无权限忽略。
  const newRequestHandled = useRef(false);
  useEffect(() => {
    if (newRequestHandled.current) return;
    if (searchParams.get("new") !== "1") return;
    if (permissionsPending) return;
    newRequestHandled.current = true;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("new");
        return next;
      },
      { replace: true },
    );
    openNew();
  }, [openNew, permissionsPending, searchParams, setSearchParams]);

  if (editorMatch) return <PublicModelEditor id={editorMatch.params.id ?? ""} />;
  // W11 票86 一屏布局：页头与页签条固定，三个页签内容各自填满剩余高度并在内部滚动，
  // main 不再整页滚动（来回切页签时 main.clientHeight 恒定，不会出现滚动条忽有忽无）。
  // 编辑/详情页（/models/public/new、/models/public/:id）在下面提前分流，仍由 main 整页滚动。
  const headerActions =
    active === "public" && canCreatePublic ? (
      <Button size="sm" onClick={openNew}>
        <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新建公开模型
      </Button>
    ) : active === "upstream" && canRegisterUpstream ? (
      <Button size="sm" onClick={openNew}>
        <ACTION_ICONS.add className="h-3.5 w-3.5" /> 登记上游模型
      </Button>
    ) : undefined;
  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="模型管理"
        description="上游模型是技术记录；公开模型是对外别名，通过成员引用上游模型；价目挂在同一批上游模型行上。"
        actions={headerActions}
      />
      <Tabs
        fill
        value={active}
        onValueChange={setTab}
        items={tabs.map((tab) => ({
          key: tab.key,
          label: tab.label,
          content:
            tab.key === "pricing" ? (
              <PricingTab />
            ) : tab.key === "public" ? (
              <PublicModelsTab />
            ) : (
              <UpstreamModelsTab newRequest={newRequest} />
            ),
        }))}
      />
    </div>
  );
}
