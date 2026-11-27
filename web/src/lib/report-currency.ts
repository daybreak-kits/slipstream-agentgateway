/**
 * 报表币种（W10 票 68）：全站金额符号只认这一个值。
 *
 * 唯一来源是启动接口 GET /api/v1/bootstrap 的 report_currency（运营设置里可改，
 * 默认美元）。格式化函数（lib/format.ts）在调用时读这个模块级 store，于是页面
 * 不需要把币种一层层传下去；壳层挂一次 ReportCurrencyProvider 负责写入。
 *
 * 为什么是模块 store 而不是 context：金额格式化点有几十处（表格单元格、图表
 * tooltip、提示文案），逐个改成 hooks 会把展示函数变成组件。报表金额本身是服务端
 * 按报表币种算好的，所以切换币种时真正要变的不只是符号：保存设置的地方会
 * invalidateQueries() 让所有在看的页面重取一次，符号与数字一起换。
 */

import { useEffect, type ReactNode } from "react";

import { useBootstrap } from "./bootstrap";

/** 后端设置行的默认报表币种。 */
export const DEFAULT_REPORT_CURRENCY = "USD";

let current = DEFAULT_REPORT_CURRENCY;

function normalize(code: string | null | undefined): string {
  return (code ?? "").trim().toUpperCase() || DEFAULT_REPORT_CURRENCY;
}

/** 当前报表币种（大写代码）；格式化函数默认取它。 */
export function reportCurrency(): string {
  return current;
}

/**
 * 渲染期同步：只改模块变量。
 *
 * 壳层在 bootstrap 数据到达的那一次渲染里调用它，随后挂载的页面读到的就是
 * 正确币种，不会先按默认美元画一帧再跳成人民币。
 */
export function syncReportCurrency(code: string | null | undefined): void {
  current = normalize(code);
}

/** 保存设置之后立刻改值：下一次渲染（重取后的页面）就按新币种取符号。 */
export function setReportCurrency(code: string | null | undefined): void {
  current = normalize(code);
}

/**
 * 壳层挂一次：把启动接口里的报表币种写进 store。
 *
 * 渲染期先同步（新挂载的页面当帧就对），effect 再兜一次（数据变化后保证同步）。
 */
export function ReportCurrencyProvider({ children }: { children: ReactNode }) {
  const bootstrap = useBootstrap();
  const code = bootstrap.data?.report_currency;
  syncReportCurrency(code);
  useEffect(() => {
    syncReportCurrency(code);
  }, [code]);
  return children;
}
