import { CachePricesSection } from "@/components/pricing/cache-prices";
import { PriceIoActions } from "@/components/pricing/price-io";
import { PublicPricesSection } from "@/components/pricing/public-prices";
import { UpstreamPricesSection } from "@/components/pricing/upstream-prices";
import { usePermissions } from "@/lib/permissions";

/**
 * 价目页签（W10 票62）：原 /pricing 独立页并进模型管理的第三个页签
 * （/models?tab=pricing）。价目本来就是同一批上游模型行上的成本与倍率
 * （ADR-020），跟上游模型放一页才不必来回跳。
 *
 * 三段结构：① 上游进价（行内编辑 + 批量改价 + 未配价筛选）；
 * ② 缓存价（模型行上的 cache_read_per_1m / cache_write_per_1m，读/写两列，单行 PATCH，与上游模型抽屉「价格」区同源）；
 * ③ 公开模型售价（成员加权派生，只读）。页签头右侧提供价目 JSON 导入 / 导出。
 * 页级标题由模型管理页的 PageHeader 提供，这里不再重复 h1。
 */
export function PricingTab() {
  const { can, isPending } = usePermissions();
  const canReadPrices = can("prices:read");
  const canReadPublicModels = can("public_models:read");

  // W11 票86 一屏布局：页签条与说明行固定，三段价目（上游进价 / 缓存价 / 公开售价）
  // 在页签内部的滚动区里排布——三段表格不可能同时塞进一屏，所以把滚动收进页签，
  // main 不再整页滚动（来回切页签 main.clientHeight 恒定）。
  // 票 174（规范 6.2 判定第 5 步）：一页多表由内容区滚动，表体不再各自压高度自滚，
  // 竖向滚动容器只有下面这一个；表体各自保底 min-h-64，横向滚动仍留在表格内部。
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <p className="text-2sm text-faint">
          上游模型行上的输入、输出、缓存读取、缓存写入成本与倍率是计费的现行权威（ADR-020）；公开模型售价按成员加权派生，只读。
        </p>
        <PriceIoActions
          canExport={!isPending && can("upstream_models:read")}
          // W10 乙-7（ADR-016 修订注记）：导入接口要 billing:cost，按钮按同一口径显示。
          canImport={!isPending && can("upstream_models:write") && can("billing:cost")}
        />
      </div>

      <div
        data-slot="pricing-sections"
        className="min-h-0 flex-1 space-y-4 overflow-y-auto p-1.5"
      >
        <UpstreamPricesSection />
        {canReadPrices ? (
          <CachePricesSection />
        ) : (
          <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
            当前账号没有 <span className="font-medium text-body">prices:read</span>{" "}
            权限：缓存价由后端裁剪，不展示。
          </p>
        )}
        {canReadPublicModels ? (
          <PublicPricesSection />
        ) : (
          <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
            当前账号没有 <span className="font-medium text-body">public_models:read</span>{" "}
            权限：公开模型售价不展示。
          </p>
        )}
      </div>
    </div>
  );
}
