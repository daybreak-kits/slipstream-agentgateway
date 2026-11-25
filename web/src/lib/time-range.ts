export type IntervalTimezone = "local" | "utc";

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 秒级完整时刻，形如 2026/11/11 13:30:34；默认按浏览器本地时区展示。 */
export function formatIntervalDateTime(ms: number, timezone: IntervalTimezone = "local"): string {
  const date = new Date(ms);
  const utc = timezone === "utc";
  const year = utc ? date.getUTCFullYear() : date.getFullYear();
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1;
  const day = utc ? date.getUTCDate() : date.getDate();
  const hours = utc ? date.getUTCHours() : date.getHours();
  const minutes = utc ? date.getUTCMinutes() : date.getMinutes();
  const seconds = utc ? date.getUTCSeconds() : date.getSeconds();
  return `${year}/${pad2(month)}/${pad2(day)} ${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}
