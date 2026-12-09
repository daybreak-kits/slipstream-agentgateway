/**
 * 原型（throwaway）：超宽屏（1536+）布局候选方案对比。
 * 用完即删 —— 整个 web/prototype/ 目录。
 *
 * 真组件 + 假数据：Input / Button / Card / SectionCard / SettingsTile 都是生产组件。
 *
 * 用法：cd web && npm run dev → 打开 /prototype/ultrawide/
 * 顶部切宽度（跟窗口 / 1440 / 1920 / 2560，固定档会夹到窗口宽，不出横向滚动条），
 * 中间切区域，底部浮条切方案。
 */
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import "../../src/index.css";

import { SectionCard } from "@/components/governance/panel";
import { SettingsGrid, SettingsTile } from "@/components/settings/tile";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type WidthMode = "fill" | 1440 | 1920 | 2560;
type Region = "toolbar" | "form" | "settings" | "dashboard";

const WIDTH_MODES: { key: WidthMode; label: string }[] = [
  { key: "fill", label: "跟随窗口" },
  { key: 1440, label: "1440" },
  { key: 1920, label: "1920" },
  { key: 2560, label: "2560" },
];

interface Variant {
  key: string;
  label: string;
  note: string;
  search?: string;
  fields?: string;
  main?: string;
  grid?: string;
  page?: string;
  cards?: string;
}

const VARIANTS: Record<Region, Variant[]> = {
  toolbar: [
    { key: "base", label: "现状", note: "flex-1 吃掉空位（2560 下 1700px）", search: "min-w-40 flex-1" },
    { key: "a", label: "A · 384", note: "搜索框封 384，右侧允许留白", search: "w-96" },
    { key: "b", label: "B · 640", note: "搜索框封 640", search: "w-[40rem]" },
    { key: "c", label: "C · 960", note: "搜索框封 960，仍有上限", search: "max-w-[60rem] flex-1" },
  ],
  form: [
    { key: "base", label: "现状", note: "字段列跟着列宽长（2560 下 759px）", fields: "grid gap-4 md:grid-cols-2" },
    { key: "a", label: "A · 字段封 600", note: "每个字段最大 600", fields: "grid gap-4 md:grid-cols-2 [&>*]:max-w-[37.5rem]" },
    {
      key: "b",
      label: "B · 主栏封 1120",
      note: "主栏限宽居中、右栏贴右（字段约 535）",
      fields: "grid gap-4 md:grid-cols-2",
      main: "mx-auto w-full max-w-[70rem]",
    },
    { key: "c", label: "C · 三列", note: "2xl 起字段三列（约 501）", fields: "grid gap-4 md:grid-cols-2 2xl:grid-cols-3" },
  ],
  settings: [
    { key: "base", label: "现状", note: "6 栏，4 张单栏卡 + 权限占 3 栏 → 右侧空 644", grid: "", page: "" },
    {
      key: "a",
      label: "A · 权限占 2 栏",
      note: "仍是 6 栏，4+2=6 正好填满，任何宽度都无空洞",
      grid: "",
      page: "",
    },
    {
      key: "b",
      label: "B · auto-fit + 权限独占一行",
      note: "列数按最小宽自动定，权限卡整行铺满",
      grid: "xl:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]",
      page: "",
    },
    {
      key: "c",
      label: "C · 8 栏 + 权限占 4 栏",
      note: "2xl 起 8 栏，4+4=8 填满",
      grid: "2xl:grid-cols-8",
      page: "",
    },
  ],
  dashboard: [
    { key: "base", label: "现状", note: "指标卡 4 列（卡宽约 400）", cards: "grid grid-cols-2 gap-3 lg:grid-cols-4" },
    { key: "a", label: "A · 6 列", note: "2xl 起 6 列（卡宽约 264）", cards: "grid grid-cols-2 gap-3 lg:grid-cols-4 2xl:grid-cols-6" },
    { key: "b", label: "B · 8 列", note: "2xl 起 8 列（卡宽约 195，偏窄）", cards: "grid grid-cols-2 gap-3 lg:grid-cols-4 2xl:grid-cols-8" },
  ],
};

const REGIONS: { key: Region; label: string }[] = [
  { key: "toolbar", label: "列表工具条" },
  { key: "form", label: "上游详情表单" },
  { key: "settings", label: "设置磁贴" },
  { key: "dashboard", label: "看板" },
];

function useWindowWidth() {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}

function Sidebar() {
  return (
    <div className="flex w-60 shrink-0 flex-col gap-1 border-r border-border bg-surface px-3 py-4">
      <div className="mb-2 px-2 text-2sm font-semibold text-title">Slipstream</div>
      {["看板", "上游渠道", "模型管理", "使用日志", "网关策略", "设置"].map((n, i) => (
        <div
          key={n}
          className={cn(
            "rounded-md px-2 py-1.5 text-2sm",
            i === 1 ? "bg-accent text-accent-foreground" : "text-muted-foreground",
          )}
        >
          {n}
        </div>
      ))}
    </div>
  );
}

function Rows({ n = 5 }: { n?: number }) {
  return (
    <div className="divide-y divide-border">
      {Array.from({ length: n }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-2.5 text-2sm">
          <span className="w-40 truncate text-title">qianxin / model-{i + 1}</span>
          <span className="flex-1 truncate text-faint">http://192.168.108.168:3691/v1</span>
          <span className="text-faint">启用</span>
          <span className="text-faint">12 分钟前</span>
        </div>
      ))}
    </div>
  );
}

function ToolbarRegion({ v }: { v: Variant }) {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold text-title">上游渠道</h1>
      <div className="flex flex-wrap items-center gap-2">
        <div className={cn(v.search)}>
          <Input placeholder="搜索名称或地址" />
        </div>
        <Button variant="outline" size="sm">
          全部
        </Button>
        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="outline" size="sm">
            列设置
          </Button>
          <Button size="sm">登记上游</Button>
        </div>
      </div>
      <Card size="compact" className="overflow-hidden">
        <Rows />
      </Card>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-2xs text-faint">{label}</span>
      <Input defaultValue={value} />
    </label>
  );
}

function FormRegion({ v }: { v: Variant }) {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold text-title">上游详情 · 连接</h1>
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className={cn(v.main)}>
          <SectionCard title="连接" description="上游地址与协议">
            <div className={cn(v.fields)}>
              <Field label="名称" value="qianxin" />
              <Field label="基地址" value="http://192.168.108.168:3691/v1" />
              <Field label="协议" value="openai_responses" />
              <Field label="超时" value="60s" />
              <Field label="并发上限" value="8" />
              <Field label="备注" value="部门测试上游" />
            </div>
          </SectionCard>
        </div>
        <SectionCard title="探测状态" description="最近一次探测">
          <div className="flex flex-col gap-2 text-2sm">
            <div className="flex justify-between">
              <span className="text-faint">状态</span>
              <span className="text-title">正常</span>
            </div>
            <div className="flex justify-between">
              <span className="text-faint">延迟</span>
              <span className="text-title">182ms</span>
            </div>
            <div className="flex justify-between">
              <span className="text-faint">模型数</span>
              <span className="text-title">12</span>
            </div>
          </div>
        </SectionCard>
      </div>
    </div>
  );
}

const PERMISSIONS = [
  "gateway:read",
  "gateway:write",
  "models:read",
  "models:write",
  "users:read",
  "users:write",
  "billing:cost",
  "logs:read",
  "policies:write",
  "roles:manage",
];

function PermissionChips() {
  return (
    <div className="flex flex-wrap gap-1">
      {PERMISSIONS.map((p) => (
        <span key={p} className="rounded-badge border border-border px-1.5 py-0.5 text-2xs text-muted-foreground">
          {p}
        </span>
      ))}
    </div>
  );
}

function SettingsRegion({ v }: { v: Variant }) {
  const permClass = v.key === "base" ? "xl:col-span-3" : v.key === "a" ? "xl:col-span-2" : v.key === "c" ? "2xl:col-span-4" : "col-span-full";
  return (
    <div className={cn("flex flex-col gap-4", v.page)}>
      <h1 className="text-xl font-semibold text-title">设置 · 个人资料</h1>
      <SettingsGrid className={v.grid}>
        <SettingsTile title="显示名" hint="出现在审计与成员列表">
          <Input defaultValue="admin" />
        </SettingsTile>
        <SettingsTile title="邮箱" hint="通知发送地址">
          <Input defaultValue="admin@example.com" />
        </SettingsTile>
        <SettingsTile title="语言" hint="界面语言">
          <Input defaultValue="简体中文" />
        </SettingsTile>
        <SettingsTile title="时区" hint="时间显示口径">
          <Input defaultValue="Asia/Shanghai" />
        </SettingsTile>
        <SettingsTile title="权限" hint="当前账号的全部权限" className={permClass}>
          <PermissionChips />
        </SettingsTile>
      </SettingsGrid>
    </div>
  );
}

function Metric({ label, value, delta }: { label: string; value: string; delta: string }) {
  return (
    <Card className="p-3">
      <div className="text-2xs text-faint">{label}</div>
      <div className="mt-1 text-lg font-semibold text-title">{value}</div>
      <div className="mt-0.5 text-2xs text-faint">{delta}</div>
    </Card>
  );
}

/** 右栏：指标块 / 成员列（照 trend-panel：两块共用 260px 轨道；图型页签在卡片标题行）。 */
function TrendRail() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <span className="text-2xs text-faint">指标</span>
        <div className="flex items-center gap-1">
          {["词元", "请求", "费用"].map((t, i) => (
            <Button key={t} size="sm" variant={i === 0 ? "secondary" : "ghost"} className="h-7 flex-1 px-2 text-2xs">
              {t}
            </Button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border">
        <div className="divide-y divide-border text-2xs">
          {["qianxin / glm-5.3-flash", "qianxin / qwen-flash", "qianxin / glm-5.3-flashx", "其他 (3)"].map((m, i) => (
            <div key={m} className="flex items-center justify-between px-2 py-1.5">
              <span className="truncate text-muted-foreground">{m}</span>
              <span className="text-faint">{[42, 31, 18, 9][i]}%</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DashboardRegion({ v }: { v: Variant }) {
  const metrics = [
    ["请求数", "12,480", "较上期 +8.2%"],
    ["词元", "3.42M", "较上期 +5.1%"],
    ["费用", "￥182.40", "较上期 -1.4%"],
    ["失败率", "0.42%", "较上期 -0.1pt"],
    ["P95 延迟", "1.8s", "较上期 +0.2s"],
    ["上游数", "3", "无变化"],
    ["模型数", "12", "无变化"],
    ["活跃密钥", "5", "无变化"],
  ];
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold text-title">看板</h1>
      <div className={cn(v.cards)}>
        {metrics.map(([l, val, d]) => (
          <Metric key={l} label={l} value={val} delta={d} />
        ))}
      </div>
      <Card>
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-title">用量趋势</h3>
            <div className="mt-0.5 text-2xs text-faint">按成员堆叠 · 词元</div>
          </div>
          {/* 形状切换是面板级控件 → 卡片标题行右侧；lg 起与下方 260px 轨道同宽同左缘（照 trend-panel 实现） */}
          <div className="ml-auto flex shrink-0 items-center gap-1 lg:w-[260px]">
            {["柱形", "面积", "分流"].map((t, i) => (
              <Button key={t} size="sm" variant={i === 0 ? "secondary" : "ghost"} className="h-7 flex-1 px-2 text-2xs">
                {t}
              </Button>
            ))}
          </div>
        </div>
        <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_260px]">
          <div className="h-72 rounded-md bg-muted" />
          <TrendRail />
        </div>
      </Card>
    </div>
  );
}

function App() {
  const [mode, setMode] = useState<WidthMode>("fill");
  const [region, setRegion] = useState<Region>("settings");
  const [picked, setPicked] = useState<Record<Region, string>>({
    toolbar: "base",
    form: "base",
    settings: "base",
    dashboard: "base",
  });
  const winW = useWindowWidth();

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const w = q.get("w");
    const r = q.get("r") as Region | null;
    const vv = q.get("v");
    if (w === "fill") setMode("fill");
    else if (w && [1440, 1920, 2560].includes(Number(w))) setMode(Number(w) as WidthMode);
    if (r && r in VARIANTS) setRegion(r);
    if (r && vv) setPicked((p) => ({ ...p, [r]: vv }));
  }, []);

  const variant = useMemo(
    () => VARIANTS[region].find((x) => x.key === picked[region]) ?? VARIANTS[region][0],
    [region, picked],
  );

  const Body =
    region === "toolbar" ? ToolbarRegion : region === "form" ? FormRegion : region === "settings" ? SettingsRegion : DashboardRegion;

  // 固定档夹到「窗口宽 − 32」：浏览器的滚动条与边框会吃掉十几个像素，
  // 死锁 2560 会在 2560 屏上出横向滚动条（用户实测）。
  const frameWidth = mode === "fill" ? "100%" : Math.min(mode, winW - 32);

  return (
    <div className="min-h-dvh bg-background pb-24">
      <header className="sticky top-0 z-40 border-b border-border bg-surface/95 px-4 py-3 backdrop-blur">
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded-badge bg-warning/15 px-2 py-0.5 text-2xs font-medium text-warning">原型 · 用完即删</span>
          <span className="text-2sm text-faint">
            窗口 {winW}px · 画布 {frameWidth === "100%" ? "跟窗口" : frameWidth + "px"} ·{" "}
            {REGIONS.find((r) => r.key === region)?.label} · 方案 {variant.label}
          </span>
          <div className="ml-auto flex items-center gap-1">
            {WIDTH_MODES.map((w) => (
              <Button key={String(w.key)} size="sm" variant={w.key === mode ? "default" : "outline"} onClick={() => setMode(w.key)}>
                {w.label}
              </Button>
            ))}
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {REGIONS.map((r) => (
            <Button key={r.key} size="sm" variant={r.key === region ? "secondary" : "ghost"} onClick={() => setRegion(r.key)}>
              {r.label}
            </Button>
          ))}
        </div>
      </header>

      <div className="p-4">
        <div className="mx-auto flex overflow-hidden rounded-card border border-border bg-background shadow-sm" style={{ width: frameWidth }}>
          <Sidebar />
          <main className="min-w-0 flex-1 px-8 py-6">
            <div className="mx-auto w-full max-w-480">
              <Body v={variant} />
            </div>
          </main>
        </div>
        <div className="mx-auto mt-2 text-center text-2xs text-faint" style={{ width: frameWidth }}>
          内容列上限 1920（现状，未登记进 DESIGN.md）
        </div>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-50 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-2xs text-faint">方案</span>
          {VARIANTS[region].map((x) => (
            <Button key={x.key} size="sm" variant={x.key === variant.key ? "default" : "outline"} onClick={() => setPicked((p) => ({ ...p, [region]: x.key }))}>
              {x.label}
            </Button>
          ))}
          <span className="text-2xs text-faint">{variant.note}</span>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
