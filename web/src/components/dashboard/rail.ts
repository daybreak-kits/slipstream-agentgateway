/**
 * 看板右栏轨道（W11 票 84）：图形类型页签、指标块、成员列三块共用同一条 260px 轨道，
 * 右缘贴齐卡片内容区、左缘与宽度完全一致，切图型时指标芯片不再左右跳。
 *
 * 常量住在共享模块：页面（trend-panel）与组件都从这里取，避免同一宽度在两处各写一份。
 */
export const RAIL_WIDTH = "lg:w-[260px]";

/** 右栏轨道所在的栅格：主图自适应，右栏固定 260px。 */
export const RAIL_SPLIT = "lg:grid-cols-[minmax(0,1fr)_260px]";
