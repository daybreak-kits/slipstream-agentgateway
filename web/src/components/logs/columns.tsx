import { TriangleAlert } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";

import type { AllSamplesLatencyOut } from "@/generated/contract";

import {
  cacheHitFraction,
  cacheRatioText,
  channelModelLabel,
  marginFraction,
} from "@/components/logs/format";
import { LatencyLine } from "@/components/logs/latency-line";
import { LogStatusBadge } from "@/components/logs/log-status-badge";
import { logModelMismatch, MODEL_MISMATCH_HINT } from "@/components/logs/mismatch";
import { RequestAttemptChainPopover } from "@/components/logs/request-attempt-chain";
import { resultKindLabel, resultKindText } from "@/components/logs/result-kind";
import type { LogRow } from "@/components/logs/types";
import { ActionButton } from "@/components/ui/action-button";
import { Button } from "@/components/ui/button";
import { HoverInfo } from "@/components/ui/hover-info";
import { fmtInt, fmtMoneyExact, fmtPct, fmtThroughputRate } from "@/lib/format";
import { formatDateTime, type TimezoneMode } from "@/lib/time";

/**
 * 日志列表的列定义（W13 票 102 / 规范 6.7）：单独成文件，列表页只负责数据与筛选。
 * 抽出的原因：DESIGN.md 第 18 节登记「类型列短标签」等落点本就指向 components/logs/columns.tsx，
 * 且列定义与列测试同处 components/logs（与其他列表页一致）。
 */

/** DataTable 列设置菜单的展示名（表头是函数/自定义节点时需要显式给出）。 */
// 列注册表要能被列测试直接断言（DataTable 的列设置菜单按 id 取展示名）。
export const LOG_COLUMN_LABELS: Record<string, string> = {
  datetime: "日期时间",
  model: "模型",
  user: "用户",
  key: "密钥",
  money: "费用",
  tokens: "词元",
  throughput: "输出速度",
  duration: "耗时",
};

/** 默认收进列设置的次要列（W13 票 102 / 规范 6.7：默认露 6 列）。 */
export const LOG_DEFAULT_HIDDEN_COLUMNS = ["key", "tokens", "throughput"];

export interface LogColumnSpec {
  mode: TimezoneMode;
  onOpen: (row: LogRow) => void;
  canCost: boolean;
  canSpend: boolean;
  /** 延迟报表 all 块（W4-F）：耗时列语义色的分位锚；加载中/旧后端缺位时中性灰。 */
  latencyAll?: AllSamplesLatencyOut;
}

/**
 * 日志列表列定义（W13 票 102）：
 * - 排序交给 DataTable 的服务端排序（paging.sort/sortableColumns），列头只给文案；
 * - 日期时间列在最左（维护者 2026-12-15 裁定取消左冻结，用 identifier 标记），默认露 6 列；
 * - 状态列与尝试链显示结果分类（超时/客户端断开/上游错误，未命中样例显示未归类）。
 */
// 列定义导出给列测试直接渲染（列表页只负责数据与筛选）。
export function buildLogColumns(spec: LogColumnSpec): ColumnDef<LogRow, unknown>[] {
  const { mode, onOpen, canCost, canSpend, latencyAll } = spec;
  const columns: ColumnDef<LogRow, unknown>[] = [
    {
      id: "datetime",
      header: "日期时间",
      enableSorting: false,
      // 日期时间保持左对齐，但数字列必须等宽（W10 票67 数值列口径）；标识列在最左，不冻结。
      meta: { className: "tnum", identifier: true, width: "11rem" },
      cell: ({ row }) => {
        const item = row.original;
        const status = item.http_status;
        const badge = <LogStatusBadge status={status} resultKind={item.result_kind} />;
        const openable = status >= 400 || resultKindLabel(item.result_kind) !== "";
        return (
          <div className="min-w-0 whitespace-nowrap">
            {/* 窄屏这一列会被上限截断（--col-narrow-min / --col-narrow-max），全文走 hover-info 看全。 */}
            <p className="tnum text-2sm text-body">
              <HoverInfo
                side="top"
                align="start"
                label={"请求时间 " + formatDateTime(item.started_at_ms, mode)}
                content={formatDateTime(item.started_at_ms, mode)}
              >
                {formatDateTime(item.started_at_ms, mode)}
              </HoverInfo>
            </p>
            <p>
              {openable ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-auto gap-0 rounded-sm p-0 font-normal hover:bg-transparent active:bg-transparent"
                  onClick={() => onOpen(item)}
                  title="查看这条请求的结果分类与路由链"
                  aria-label={"查看请求详情与结果分类：" + resultKindText(item.result_kind)}
                >
                  {badge}
                </Button>
              ) : (
                badge
              )}
            </p>
          </div>
        );
      },
    },
    {
      id: "model",
      // 两行式（D4）：第一行=客户端请求的公开模型，第二行=实际响应的上游模型，中间轻分割。
      // W7-D6：独立「尝试」列删除——attempts_count > 0 时在模型旁放分叉图标，点开路由链
      // popover（懒加载，与详情抽屉同一份数据）；无尝试的行不再渲染占位。
      // requested_model 缺失时只显示实际上游模型，不再渲染输入框样式的占位文案（W7 US 33）。
      header: "模型",
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        const attemptsCount = item.attempts_count ?? 0;
        const mismatch = logModelMismatch(item);
        return (
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <p
                className="min-w-0 truncate text-2sm font-medium text-title"
                title={item.requested_model || item.upstream_model || "-"}
              >
                {item.requested_model || item.upstream_model || "-"}
              </p>
              {/* W10 乙-3（w10-w3-api-contract 第 196 行）：点开显示两个名字和一句提示。
                  原生 title 只有鼠标能读，触屏与键盘读不到，改用统一 HoverInfo。 */}
              {mismatch ? (
                <HoverInfo
                  side="top"
                  align="start"
                  label="模型说明：请求与应答的模型不一致"
                  content={
                    <div className="max-w-60 space-y-1">
                      <div>{MODEL_MISMATCH_HINT}</div>
                      <div className="break-all">
                        请求：{channelModelLabel(item.provider, mismatch.requested)}
                      </div>
                      <div className="break-all">
                        应答：{channelModelLabel(item.provider, mismatch.responded)}
                      </div>
                    </div>
                  }
                >
                  <TriangleAlert
                    aria-label="模型不一致"
                    className="h-3.5 w-3.5 shrink-0 text-warning-text"
                  />
                </HoverInfo>
              ) : null}
              {/* 票 175 回归：门槛按「有尝试」判定，不按次数。单次失败（attempts_count=1）
                  的行同样要能看到上游响应内容——按 attemptsCount > 1 判定时单次失败永远打不开。 */}
              {item.has_attempts && attemptsCount >= 1 ? (
                <RequestAttemptChainPopover
                  eventId={item.event_id}
                  attemptsCount={attemptsCount}
                  totalDurationMs={item.duration_ms}
                  resultKind={item.result_kind}
                  upstreamErrorBody={item.upstream_error_body}
                />
              ) : null}
            </div>
            {item.requested_model ? (
              <p
                className="truncate border-t border-border/60 text-2xs text-faint"
                title={channelModelLabel(item.provider, item.upstream_model)}
              >
                {channelModelLabel(item.provider, item.upstream_model)}
              </p>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "user",
      header: "用户",
      enableSorting: false,
      // 票 176 复核：auto 布局下这一列会塌到 42px，16 字的用户 ID 按 break-all 逐字换行，
      // 375 与 768 的每行高 377px（50 行表 19030px）。原先靠「下限」顶住，维护者 2026-12-15
      // 裁定取消列宽声明下限（§3.3）：7rem 改作窄屏上限（identifier 的上限机制），列宽随内容
      // 自适应，超出上限的部分截断，全文走 hover-info 看全。
      meta: { width: "7rem", identifier: true },
      cell: ({ row }) => {
        const userName = row.original.user_name || "-";
        const userId = row.original.user_id;
        return (
          <HoverInfo
            side="top"
            align="start"
            label={"用户 " + userName + "（" + userId + "）"}
            content={
              <div className="max-w-60 space-y-1">
                {/* 票 161：标识符按内容自适应，只留足够宽的边界（max-w-60），不再用 truncate 裁掉值。
                    英文名字用 break-words（只有放不下时才断）。 */}
                <div className="break-words">{userName}</div>
                <div className="break-all font-mono">{userId}</div>
              </div>
            }
          >
            <div className="min-w-0">
              <p className="max-w-60 break-words text-2sm text-body">{userName}</p>
              <p className="max-w-60 break-all font-mono text-2xs text-faint">{userId}</p>
            </div>
          </HoverInfo>
        );
      },
    },
    {
      id: "key",
      header: "密钥",
      enableSorting: false,
      cell: ({ row }) => (
        <span
          className="block max-w-60 break-words font-mono text-2xs text-body"
          title={row.original.api_key_label || row.original.api_key_id}
        >
          {row.original.api_key_label || "-"}
        </span>
      ),
    },
  ];

  columns.push(
    {
      id: "tokens",
      header: "词元",
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => {
        const item = row.original;
        const cacheTotal = item.cache_read_tokens + item.cache_write_tokens;
        const cacheFraction = cacheHitFraction(
          item.input_tokens,
          item.cache_read_tokens,
          item.cache_write_tokens,
        );
        return (
          <div className="whitespace-nowrap tnum">
            <p className="text-2sm text-body">
              入{fmtInt(item.input_tokens)} / 出{fmtInt(item.output_tokens)}
            </p>
            <p className="mt-0.5 text-2xs text-faint">
              {cacheFraction === null
                ? "无缓存"
                : "缓 " + fmtInt(cacheTotal) + " · " + cacheRatioText(cacheFraction)}
            </p>
          </div>
        );
      },
    },
    {
      // W11 票 79：输出速度 = 输出词元 ÷（请求耗时 − 首字耗时），后端已算好 throughput_tps；
      // 非流式/缺首字耗时时为 null，显示「-」而不是 0。
      id: "throughput",
      header: "输出速度",
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => (
        <span
          className="whitespace-nowrap tnum text-2sm text-body"
          title="输出速度 = 输出词元 ÷（请求耗时 − 首字耗时）"
        >
          {fmtThroughputRate(row.original.throughput_tps)}
        </span>
      ),
    },
    {
      id: "duration",
      header: "耗时",
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => {
        const anchors = latencyAll;
        return (
          <div
            className="flex flex-col items-start gap-0.5 whitespace-nowrap tnum"
            title="色条按当前窗口分位动态着色：≤P75 绿、P75 至 P95 黄、>P95 红；灰色 = 样本不足或零值"
          >
            <LatencyLine
              label="首字"
              value={row.original.time_to_first_token_ms}
              p75={anchors?.ttft.p75_ms}
              p95={anchors?.ttft.p95_ms}
            />
            <LatencyLine
              label="耗时"
              value={row.original.duration_ms}
              p75={anchors?.total.p75_ms}
              p95={anchors?.total.p95_ms}
            />
          </div>
        );
      },
    },
  );

  if (canCost || canSpend) {
    columns.push({
      id: "money",
      header: "费用",
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => {
        const item = row.original;
        const marginPct = marginFraction(item.margin_micro, item.charge_micro);
        return (
          // W5-D2：费用列两行（金额 + 明细）；W11 票 79：单笔金额按 micro 的真实精度显示
          // （fmtMoneyExact，最多 6 位小数去尾零），与详情抽屉同一格式化出口；毛利百分比 1 位。
          <div className="whitespace-nowrap tnum">
            {canSpend ? (
              <p className="text-2sm text-body" title="花费（向用户计费）">
                {fmtMoneyExact(item.charge_micro, item.currency)}
              </p>
            ) : null}
            {canCost ? (
              <p className="mt-0.5 text-2xs text-faint" title="成本（付上游进价）">
                本 {fmtMoneyExact(item.cost_micro, item.currency)}
                {canSpend ? " · 利 " + (marginPct === null ? "-" : fmtPct(marginPct)) : null}
              </p>
            ) : null}
          </div>
        );
      },
    });
  }

  columns.push({
    id: "actions",
    header: "查看详情",
    enableSorting: false,
    meta: { sticky: "right" },
    cell: ({ row }) => (
      // 票 163：行内动作走 ui/action-button 的既有收纳规则（sm 档在 lg 以下只留图标），
      // 不再自拼「图标 + 文字」的普通按钮，否则 375 与 768 下这一列会把表宽吃掉一大块。
      <ActionButton
        action="view"
        aria-label={"查看 " + row.original.event_id + " 详情"}
        onClick={() => onOpen(row.original)}
      >
        详情
      </ActionButton>
    ),
  });

  return columns;
}
