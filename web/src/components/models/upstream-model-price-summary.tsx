import { fmtMarkup, fmtPricePerM } from "@/lib/format";
import { readCostFields } from "@/lib/pricing/cost-fields";
import type { UpstreamModel } from "@/types";

/**
 * 上游模型列表（模型管理 › 上游模型、上游详情 › 路由与模型）共用的价格摘要。
 * 两行槽位：入/出/倍率 + 缓存读取/缓存写入；完整口径挂 title，显式 0 显示 $0.00/M，
 * 缺少字段（无成本权限被裁剪或未定价）显示 -，不冒充免费。
 */
export function UpstreamModelPriceSummary({ model }: { model: UpstreamModel }) {
  const cost = readCostFields(model);
  const costValues = [
    cost.cost_input_per_1m,
    cost.cost_output_per_1m,
    cost.cache_read_per_1m,
    cost.cache_write_per_1m,
  ];
  const unpriced = costValues.every((value) => (value ?? "").trim() === "");
  const input = fmtPricePerM(cost.cost_input_per_1m);
  const output = fmtPricePerM(cost.cost_output_per_1m);
  const cacheRead = fmtPricePerM(cost.cache_read_per_1m);
  const cacheWrite = fmtPricePerM(cost.cache_write_per_1m);
  const markup = fmtMarkup(cost.markup);
  const title = `输入 ${input} · 输出 ${output} · 缓存读取 ${cacheRead} · 缓存写入 ${cacheWrite} · 倍率 ${markup}`;
  const main = unpriced ? "未设置" : `${input} / ${output} · ${markup}`;
  const cacheLine = `缓存读 ${cacheRead} · 缓存写 ${cacheWrite}`;
  return (
    <div className="space-y-0.5 text-2sm tnum" title={title} data-slot="upstream-model-price-summary">
      <div className="whitespace-nowrap">
        {unpriced ? <span className="text-faint">{main}</span> : main}
      </div>
      <div className="whitespace-nowrap text-2xs text-faint">{cacheLine}</div>
    </div>
  );
}
