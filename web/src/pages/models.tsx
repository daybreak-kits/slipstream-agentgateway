import { useMatch } from "react-router-dom";

import { PageHeader } from "@/components/layout/page-header";
import { PublicModelEditor } from "@/components/models/public-model-editor";
import { PublicModelsTab } from "@/components/models/public-models-tab";
import { PricingTab } from "@/components/pricing/pricing-tab";
import { Tabs } from "@/components/ui/tabs";
import { UpstreamModelsTab } from "@/components/models/upstream-models-tab";
import { usePageTab } from "@/lib/use-page-tab";

export function ModelsPage() {
  // W4-C：/models/public/:id 也挂在本页面模块（PAGE_MODULES 按文件懒加载），按路径分流到整页编辑器。
  const editorMatch = useMatch("/models/public/:id");
  // W10 票62：三个页签写进地址，可直接跳到某一页签；
  // W11 票82：顺序改为 公开模型 → 上游模型 → 价目，默认（第一个可见页签）是公开模型，
  // 旧书签 ?tab=upstream / ?tab=pricing 照旧可用；页签按权限显隐，客户只有公开模型，越权深链回落。
  const { tabs, active, setTab } = usePageTab("/models");
  if (editorMatch) return <PublicModelEditor id={editorMatch.params.id ?? ""} />;
  // W11 票86 一屏布局：页头与页签条固定，三个页签内容各自填满剩余高度并在内部滚动，
  // main 不再整页滚动（来回切页签时 main.clientHeight 恒定，不会出现滚动条忽有忽无）。
  // 编辑/详情页（/models/public/new、/models/public/:id）在下面提前分流，仍由 main 整页滚动。
  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="模型管理"
        description="上游模型是技术记录；公开模型是对外别名，通过成员引用上游模型；价目挂在同一批上游模型行上。"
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
              <UpstreamModelsTab />
            ),
        }))}
      />
    </div>
  );
}
