#!/usr/bin/env node
/**
 * 永久浏览器几何回归验收：弹窗 / 文本域 / 表格吸顶 / 抽屉与移动导航 / 模型试验窄屏 / 短视口浮层。
 *
 * 覆盖条款（规范 docs/UI-DESIGN-SPEC.md）：
 *   - 6.2   滚动归属：浮层内部滚动、标题栏与底栏固定；列表页表体内部滚动、表头吸顶
 *   - 6.4   块边缘对齐（含列表操作列右固定、窄屏不冻结）
 *   - 7.4   输入类控件（文本域最小行数，不用固定高度把内容裁掉）
 *   - 7.7   表格（表头吸顶、操作列）
 *   - 12    表单（字段与输入框布局、弹窗表单可操作）
 *   - 14.2 / 14.3  响应式各档行为与底线：任何断点不得出现页面级横向滚动条
 *   - 15.2  焦点 / 浮层可关闭：关闭按钮不被吸顶标题栏遮挡，焦点与点击可达
 *   - 15.4  语义与名称：图标/关闭控件有可访问名称，定位祖先不产生意外滚动
 *   - 19.4  门禁断言强度：以渲染后的几何与命中（getBoundingClientRect /
 *           elementsFromPoint / scrollHeight）为准，不锁 class 名
 *
 * 覆盖规模：新构建全 PASS 时为 77 条断言（原有 61 条 + 本轮新增 16 条：余额流水短视口 4 条、
 * 审计详情抽屉 4 条、全局搜索 3 条、登录页矮视口错误提示 5 条；参数 Tooltip 检查项按实际触发的
 * 可见 Tooltip 数量展开）。
 *
 * 缺陷形态（修复前实测，2026-12-23 旧构建）：
 *   1. 弹窗标题距卡片顶部 49px（要求 20-28px）；吸顶标题栏覆盖首个内容块 24px；
 *      吸底底栏压住最后一个控件 19-24px；关闭按钮被标题栏盖住约一半，点击不生效；
 *      页面 body 不应出现额外横向溢出。
 *   2. 文本域被 h-9=36px 固定高度压扁，低于 rows（2/3 行）所需高度且内容溢出
 *      （scrollHeight > clientHeight）。
 *   3. /logs 表格滚动表体后表头应吸顶（th 顶边与滚动容器顶边差 <=2px）；
 *      横向滚到最右后最后一列与 sticky-right 操作列中心在容器可视区；页面无横向溢出。
 *   4. /logs 请求详情抽屉与 390 移动导航抽屉的关闭按钮被粘性标题栏/侧栏品牌区遮挡，
 *      中心命中不属于按钮本身，真实点击无法关闭。
 *   5. 390x844 /playground：发送按钮被 overflow:hidden 的对话区裁掉约 6.3px；
 *      参数区 Tooltip 越界 105-199px（应在 0..innerWidth / 0..innerHeight 内）。
 *   6. 667x375 短视口：选择公开模型弹窗 overflow:hidden 把底部控件（思考档位等）裁到
 *      可视区外；AlertDialog 高度不得超过视口、底部操作按钮必须可达。
 *   7. 余额流水抽屉短视口（640x500 打开后缩到 390x400，/users「内部平台」→「流水」）：
 *      分页条底边必须 <= 视口高，表体有内部纵向滚动且不压分页，分页按钮中心可命中并可切页。
 *      注：2026-12-23 旧构建在本环境实测分页条 bottom=376 <= 400，这组断言在旧构建也通过
 *      （未复现「分页被挤出视口」；旧构建筛选栏容器高 36px／新 48px，但 Select 触发器高 36px、
 *      刷新按钮高 32px，新构建同样是 36/32px，控件没有低于 32px 且中心命中，因此不另加
 *      controls-not-squashed 强造红灯）。继续下探到 390x360、390x300 乃至 390x240 旧新构建都还能
 *      容纳分页；390x230 时反而是新构建先裁切，不存在「旧红新绿」的高度临界点，故保留 390x400 作为永久门禁。
 *   8. /audits 详情抽屉：[data-layer=modal] 计算 padding 必须为 0（旧构建 p-6=24px 形成双 padding），
 *      header 右内边距 >=48px 给关闭按钮让位，关闭按钮中心可命中且点击可关闭。
 *   9. 全局搜索弹窗：不渲染默认关闭按钮（X），输入框右侧中心必须命中输入框本身而非 X，Esc 可关闭。
 *  10. 667x375 登录页（未登录独立 context）：提交错误口令后 danger 提示条可见，
 *      且与登录标题、用户名输入框、密码输入框、主题切换器矩形交集面积均 <=1px²。
 *
 * 用法：
 *   node ops/checks/acceptance/ui_layout_regression.mjs
 *   node ops/checks/acceptance/ui_layout_regression.mjs --web-root .scratch/tmp/ui-audit-geom
 *   node ops/checks/acceptance/ui_layout_regression.mjs --web-root <临时目录，内含 dist/> --channel msedge
 *   node ops/checks/acceptance/ui_layout_regression.mjs --channel chrome --headed --out <证据目录>
 *
 * 默认行为：自起隔离站点（临时 SQLite + seed_demo.py + uvicorn + 静态托管 + /api 反代），
 * 端口由 ops/checks/lib/isolated_site.mjs 的 freePort 选空闲端口；不回落任何固定端口或默认目标。
 * 只有显式传 --base-url 时才访问外部实例（无默认值）。
 * 复用 ops/checks/lib 的 cli / session / isolated-site / isolated_common。
 *
 * 退出码：0 全部 PASS；1 有 FAIL（或必测项无法覆盖被记 SKIP）；2 环境/依赖未就绪
 * （缺少 playwright、构建产物不存在、隔离站点起不来、登录失败等）。
 *
 * 证据：默认写入 ops/checks/.logs/acceptance/ui-layout-regression-<stamp>/
 * （report.md + report.json；失败用例保存截图；.logs/ 不入库）。
 * 临时文件：运行期临时目录与子进程 TEMP/TMP/TMPDIR 指到
 * .scratch/tmp/fix-regression/ 下的可写目录，不写系统临时目录、不覆盖 web/dist。
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { launchBrowser, loadPlaywright, parseCred, parseFlags, stamp } from "../lib/cli.mjs";
import { openSession, settle } from "../lib/session.mjs";
import { createIsolatedSite } from "../lib/isolated-site.mjs";
import { freePort } from "../lib/isolated_site.mjs";
import { isolatedChildEnv } from "../lib/isolated_common.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const API_ROOT = path.join(ROOT, "api");
const WEB_ROOT_DEFAULT = path.join(ROOT, "web");

const flags = parseFlags(process.argv.slice(2));
const HEADED = flags.has("headed");
const CHANNEL = flags.get("channel") || process.env.PLAYWRIGHT_CHANNEL || "";
const ADMIN_CRED = parseCred(flags.get("admin") || process.env.W6_ADMIN, {
  user: "admin",
  pass: "admin",
});
const BASE_URL_FLAG = (flags.get("base-url") || "").replace(/\/$/, "");
const WEB_ROOT_FLAG = flags.get("web-root") || "";
const OUT = path.resolve(
  flags.get("out") || path.join(ROOT, "ops", "checks", ".logs", "acceptance", "ui-layout-regression-" + stamp()),
);
const RUN_STAMP = stamp();

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
  short: { width: 667, height: 375 },
};

const results = [];
let activePage = null;

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
}

function slug(value) {
  return (
    String(value)
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "x"
  );
}

function rel(target) {
  return path.relative(ROOT, target).replace(/\\/g, "/");
}

function viewportLabel(viewport) {
  return viewport.width + "x" + viewport.height;
}

function pushResult(entry) {
  results.push(entry);
  const tag = entry.status === "pass" ? "PASS" : entry.status === "fail" ? "FAIL" : "SKIP";
  const where = [entry.viewport, entry.page].filter(Boolean).join(" ");
  console.log(tag + " " + entry.id + (where ? " [" + where + "]" : "") + " — " + entry.detail);
}

async function group(id, meta, fn) {
  const firstIndex = results.length;
  const viewport = meta.viewport ? viewportLabel(meta.viewport) : "";
  const page = meta.page || "";
  const api = {
    check(name, ok, detail, measured) {
      pushResult({
        id: id + "." + name,
        name,
        group: id,
        viewport,
        page,
        status: ok ? "pass" : "fail",
        detail: String(detail),
        measured: measured || {},
      });
      return Boolean(ok);
    },
    skip(name, detail, measured) {
      pushResult({
        id: id + "." + name,
        name,
        group: id,
        viewport,
        page,
        status: "skip",
        detail: String(detail),
        measured: measured || {},
      });
    },
  };
  try {
    await fn(api);
  } catch (error) {
    pushResult({
      id: id + ".error",
      name: "error",
      group: id,
      viewport,
      page,
      status: "fail",
      detail: "场景未能完成：" + String((error && error.message) || error),
      measured: { stack: String((error && error.stack) || error).slice(0, 1600) },
    });
  }
  const fresh = results.slice(firstIndex);
  if (fresh.some((item) => item.status !== "pass") && activePage) {
    try {
      const file = path.join(OUT, "fail-" + slug(id) + ".png");
      await activePage.screenshot({ path: file, fullPage: false });
      const shot = rel(file);
      for (const item of fresh) if (item.status !== "pass") item.evidence = shot;
    } catch {
      // 截图失败不改变验收结论
    }
  }
}

/* ------------------------------------------------------------------ *
 * 页面内测量函数（page.evaluate 会序列化函数体，必须自包含）
 * ------------------------------------------------------------------ */

/** 弹窗快照：标题距顶、header/首内容重叠、footer/最后控件重叠、关闭按钮命中、页面横向溢出。 */
function measureDialogInPage() {
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    if (el.closest(".sr-only")) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const rectInfo = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    };
  };
  const describe = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      slot: el.getAttribute("data-slot") || "",
      role: el.getAttribute("role") || "",
      aria: el.getAttribute("aria-label") || "",
      text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
      position: cs.position,
      overflowX: cs.overflowX,
      overflowY: cs.overflowY,
    };
  };

  const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(isVisible) || null;
  if (!dialog) return { found: false };

  const dialogRect = dialog.getBoundingClientRect();
  const header = dialog.querySelector('[data-slot="dialog-header"]');
  const footer = dialog.querySelector('[data-slot="dialog-footer"]');
  const title =
    (header &&
      header.querySelector('h2, [data-slot="dialog-title"], [role="heading"]')) ||
    dialog.querySelector('h2, [data-slot="dialog-title"]');

  const closeCandidates = Array.from(dialog.querySelectorAll("button")).filter((button) => {
    if (!isVisible(button)) return false;
    const text = (button.textContent || "").replace(/\s+/g, "").trim();
    const label =
      (button.getAttribute("aria-label") || "") + " " + (button.getAttribute("title") || "");
    if (button.hasAttribute("data-slot") && /close/i.test(button.getAttribute("data-slot") || "")) return true;
    if (text === "关闭" || /^close$/i.test(text)) return true;
    if (/关闭|close/i.test(label) && !/取消|cancel/i.test(label)) return true;
    if (button.querySelector(".sr-only") && /关闭/.test(button.textContent || "")) return true;
    return false;
  });
  const close =
    closeCandidates.find((button) => {
      const cs = getComputedStyle(button);
      return (
        cs.position === "absolute" ||
        cs.position === "fixed" ||
        Boolean(header && header.contains(button)) ||
        Boolean(button.querySelector(".sr-only"))
      );
    }) ||
    closeCandidates[0] ||
    null;

  // 首个内容块：优先 DialogContent 的直接子元素（排除 header/footer/关闭按钮），再退到后代第一个可见块。
  const excluded = (el) =>
    !el ||
    !isVisible(el) ||
    (header && (el === header || header.contains(el))) ||
    (footer && (el === footer || footer.contains(el))) ||
    (close && (el === close || close.contains(el)));
  let firstContent = Array.from(dialog.children).find((el) => !excluded(el)) || null;
  if (!firstContent) {
    for (const el of Array.from(dialog.querySelectorAll("*"))) {
      if (!excluded(el)) {
        firstContent = el;
        break;
      }
    }
  }

  const controlSelector =
    "input:not([type=hidden]), textarea, select, button, a[href], [role=button], [role=combobox], [role=checkbox], [role=switch], [role=radio], [role=tab]";
  const contentControls = Array.from(dialog.querySelectorAll(controlSelector)).filter((el) => {
    if (!isVisible(el)) return false;
    if (footer && footer.contains(el)) return false;
    if (header && header.contains(el)) return false;
    if (close && (el === close || close.contains(el))) return false;
    return true;
  });
  const sortedControls = contentControls
    .slice()
    .sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
  const lastControl = sortedControls[0] || null;

  const intersectArea = (a, b) => {
    const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return { w, h, area: w * h };
  };
  const footerRect = footer ? footer.getBoundingClientRect() : null;
  const footerIntersections = [];
  if (footerRect) {
    for (const control of contentControls) {
      const r = control.getBoundingClientRect();
      const hit = intersectArea(footerRect, r);
      if (hit.area > 0.01) {
        footerIntersections.push({
          tag: control.tagName.toLowerCase(),
          id: control.id || "",
          text: (control.textContent || control.getAttribute("aria-label") || "").trim().slice(0, 30),
          w: hit.w,
          h: hit.h,
          area: hit.area,
        });
      }
    }
  }

  // 可滚动余量：只算内容滚动区（排除 textarea/input/select 与过小的内嵌列表）
  const scrollers = [dialog, ...Array.from(dialog.querySelectorAll("*"))].filter((el) => {
    if (el.matches("textarea, input, select")) return false;
    const cs = getComputedStyle(el);
    if (!(cs.overflowY === "auto" || cs.overflowY === "scroll")) return false;
    if (el.scrollHeight <= el.clientHeight + 2) return false;
    if (el !== dialog && el.clientHeight < 80) return false;
    return true;
  });
  const scrollableSurplus = scrollers.reduce(
    (max, el) => Math.max(max, el.scrollHeight - el.clientHeight),
    0,
  );

  let closeInfo = null;
  if (close) {
    const r = close.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const inViewport = cx >= 0 && cx <= window.innerWidth && cy >= 0 && cy <= window.innerHeight;
    const rawStack = inViewport ? document.elementsFromPoint(cx, cy) : [];
    const clickableStack = rawStack.filter((node) => {
      const cs = getComputedStyle(node);
      return cs.pointerEvents !== "none" && cs.visibility !== "hidden" && cs.display !== "none";
    });
    const topEl = clickableStack[0] || rawStack[0] || null;
    const hit = Boolean(topEl && (topEl === close || close.contains(topEl)));
    closeInfo = {
      text: (close.textContent || "").replace(/\s+/g, ""),
      aria: close.getAttribute("aria-label") || "",
      rect: { x: r.left, y: r.top, w: r.width, h: r.height },
      cx,
      cy,
      inViewport,
      hit,
      topmost: describe(topEl),
      stack: rawStack.slice(0, 4).map((node) => ({
        tag: node.tagName.toLowerCase(),
        slot: node.getAttribute("data-slot") || "",
        insideClose: node === close || close.contains(node),
      })),
    };
  }

  const doc = document.documentElement;
  return {
    found: true,
    role: dialog.getAttribute("role") || "",
    dialog: {
      ...rectInfo(dialog),
      scrollHeight: dialog.scrollHeight,
      clientHeight: dialog.clientHeight,
      scrollTop: dialog.scrollTop,
      overflowY: getComputedStyle(dialog).overflowY,
    },
    title: title
      ? {
          text: (title.textContent || "").trim(),
          top: title.getBoundingClientRect().top,
          topRel: title.getBoundingClientRect().top - dialogRect.top,
          leftRel: title.getBoundingClientRect().left - dialogRect.left,
        }
      : null,
    header: header
      ? {
          ...rectInfo(header),
          topRel: header.getBoundingClientRect().top - dialogRect.top,
          bottomRel: header.getBoundingClientRect().bottom - dialogRect.top,
        }
      : null,
    firstContent: firstContent
      ? {
          ...describe(firstContent),
          ...rectInfo(firstContent),
          topRel: firstContent.getBoundingClientRect().top - dialogRect.top,
          headerOverlapPx: header
            ? Math.max(0, header.getBoundingClientRect().bottom - firstContent.getBoundingClientRect().top)
            : 0,
        }
      : null,
    footer: footer
      ? {
          ...rectInfo(footer),
          topRel: footer.getBoundingClientRect().top - dialogRect.top,
          bottomRel: footer.getBoundingClientRect().bottom - dialogRect.top,
        }
      : null,
    lastControl: lastControl
      ? {
          ...describe(lastControl),
          ...rectInfo(lastControl),
          footerOverlapPx: footerRect ? Math.max(0, lastControl.getBoundingClientRect().bottom - footerRect.top) : 0,
        }
      : null,
    footerIntersections,
    scrollableSurplus,
    scrollers: scrollers.map((el) => ({
      tag: el.tagName.toLowerCase(),
      slot: el.getAttribute("data-slot") || "",
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    })),
    close: closeInfo,
    horizontalOverflow: {
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
      innerWidth: window.innerWidth,
    },
  };
}

function scrollDialogToBottomInPage() {
  const isVisible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(isVisible);
  if (!dialog) return { found: false, scrolled: 0 };
  const candidates = [dialog, ...Array.from(dialog.querySelectorAll("*"))].filter((el) => {
    if (el.matches("textarea, input, select")) return false;
    const cs = getComputedStyle(el);
    if (!(cs.overflowY === "auto" || cs.overflowY === "scroll")) return false;
    if (el.scrollHeight <= el.clientHeight + 2) return false;
    if (el !== dialog && el.clientHeight < 80) return false;
    return true;
  });
  for (const el of candidates) el.scrollTop = el.scrollHeight;
  return {
    found: true,
    scrolled: candidates.length,
    surplus: candidates.reduce((max, el) => Math.max(max, el.scrollHeight - el.clientHeight), 0),
  };
}

function readTextareaInPage(selector) {
  const el = document.querySelector(selector);
  if (!el) return { found: false, selector };
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  let lineHeight = Number.parseFloat(cs.lineHeight);
  if (!Number.isFinite(lineHeight)) lineHeight = Number.parseFloat(cs.fontSize) * 1.2;
  const paddingBlock = Number.parseFloat(cs.paddingTop) + Number.parseFloat(cs.paddingBottom);
  const borderBlock = Number.parseFloat(cs.borderTopWidth) + Number.parseFloat(cs.borderBottomWidth);
  const rows = Number(el.getAttribute("rows") || el.rows || 3) || 3;
  const minLines = Math.max(2, rows);
  const minHeight = minLines * lineHeight + paddingBlock + borderBlock;
  return {
    found: true,
    selector,
    rows,
    minLines,
    lineHeight,
    paddingBlock,
    borderBlock,
    minHeight,
    height: r.height,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    fontSize: cs.fontSize,
    width: r.width,
  };
}

function measureSendButtonClipInPage() {
  const scope = document.querySelector('[data-slot="playground-chat"]') || document.body;
  const buttons = Array.from(scope.querySelectorAll("button"));
  const send =
    buttons.find((button) => {
      const text = (button.innerText || button.textContent || "").replace(/\s+/g, "").trim();
      if (text !== "发送") return false;
      const cs = getComputedStyle(button);
      const r = button.getBoundingClientRect();
      return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 2 && r.height > 2;
    }) || null;
  if (!send) return { found: false };

  const rect = send.getBoundingClientRect();
  const clips = [];
  let scrollXBetween = false;
  let scrollYBetween = false;
  let node = send.parentElement;
  while (node && node !== document.documentElement) {
    const cs = getComputedStyle(node);
    const clipX = !scrollXBetween && (cs.overflowX === "hidden" || cs.overflowX === "clip");
    const clipY = !scrollYBetween && (cs.overflowY === "hidden" || cs.overflowY === "clip");
    if (clipX || clipY) {
      const r = node.getBoundingClientRect();
      const leftClip = clipX ? Math.max(0, r.left - rect.left) : 0;
      const rightClip = clipX ? Math.max(0, rect.right - r.right) : 0;
      const topClip = clipY ? Math.max(0, r.top - rect.top) : 0;
      const bottomClip = clipY ? Math.max(0, rect.bottom - r.bottom) : 0;
      const maxClip = Math.max(leftClip, rightClip, topClip, bottomClip);
      if (maxClip > 0.5) {
        clips.push({
          tag: node.tagName.toLowerCase(),
          slot: node.getAttribute("data-slot") || "",
          overflowX: cs.overflowX,
          overflowY: cs.overflowY,
          ancestorRect: { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom },
          leftClip,
          rightClip,
          topClip,
          bottomClip,
          maxClip,
          totalClip: leftClip + rightClip + topClip + bottomClip,
        });
      }
    }
    if (cs.overflowX === "auto" || cs.overflowX === "scroll") scrollXBetween = true;
    if (cs.overflowY === "auto" || cs.overflowY === "scroll") scrollYBetween = true;
    if (scrollXBetween && scrollYBetween) break;
    node = node.parentElement;
  }
  const worstClip = clips.reduce((max, clip) => Math.max(max, clip.maxClip), 0);
  return {
    found: true,
    rect: { x: rect.left, y: rect.top, w: rect.width, h: rect.height, right: rect.right, bottom: rect.bottom },
    clips,
    worstClip,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
}

function readTooltipsInPage() {
  const tips = Array.from(document.querySelectorAll('[role="tooltip"]'))
    .filter((el) => {
      if (el.getAttribute("data-state") === "closed") return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    })
    .map((el) => {
      const r = el.getBoundingClientRect();
      return {
        x: r.left,
        y: r.top,
        w: r.width,
        h: r.height,
        right: r.right,
        bottom: r.bottom,
        text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 50),
      };
    });
  return { tips, vw: window.innerWidth, vh: window.innerHeight };
}

function listPlaygroundLabelsInPage() {
  const labels = Array.from(
    document.querySelectorAll('[data-slot="playground-params"] label[for], [data-slot="playground-params"] [data-hover-info="trigger"]'),
  );
  const seen = new Set();
  const out = [];
  for (const el of labels) {
    if (seen.has(el)) continue;
    seen.add(el);
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    if (r.top < 0 || r.bottom > window.innerHeight) continue;
    const key = el.getAttribute("for") || el.getAttribute("aria-label") || (el.textContent || "").trim();
    out.push({
      key,
      tag: el.tagName.toLowerCase(),
      text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30),
      x: r.left + Math.min(r.width / 2, 40),
      y: r.top + r.height / 2,
      rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    });
  }
  return out;
}

/** /logs 表格：返回外层纵向滚动容器、表头、表格与页面横向溢出信息。 */
function probeTableVerticalInPage() {
  const visible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 40 && r.height > 20;
  };
  const wraps = Array.from(document.querySelectorAll('[data-slot="table-wrap"]')).filter(visible);
  let chosen = null;
  for (const wrap of wraps) {
    const table = wrap.querySelector("table");
    if (!table || !table.querySelector("thead th")) continue;
    const rows = table.querySelectorAll("tbody tr").length;
    if (rows === 0) continue;
    chosen = { wrap, table, rows };
    if (rows >= 10) break;
  }
  if (!chosen) return { found: false };
  const { wrap, table, rows } = chosen;
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  const findVerticalScroller = () => {
    let node = wrap.parentElement;
    while (node && node !== document.documentElement) {
      const cs = getComputedStyle(node);
      if (
        (cs.overflowY === "auto" || cs.overflowY === "scroll") &&
        node.scrollHeight > node.clientHeight + 2
      ) {
        return node;
      }
      node = node.parentElement;
    }
    const cs = getComputedStyle(wrap);
    if ((cs.overflowY === "auto" || cs.overflowY === "scroll") && wrap.scrollHeight > wrap.clientHeight + 2) {
      return wrap;
    }
    return null;
  };
  const scroller = findVerticalScroller();
  const ths = Array.from(table.querySelectorAll("thead th")).filter(visible);
  const initial = {
    scrollTop: scroller ? scroller.scrollTop : 0,
    scrollerTop: scroller ? scroller.getBoundingClientRect().top : null,
    scrollerClientHeight: scroller ? scroller.clientHeight : null,
    scrollerScrollHeight: scroller ? scroller.scrollHeight : null,
    surplus: scroller ? scroller.scrollHeight - scroller.clientHeight : 0,
    thTops: ths.map((th) => th.getBoundingClientRect().top),
  };
  let scrolledTo = 0;
  if (scroller) {
    scrolledTo = Math.min(200, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTop = scrolledTo;
  }
  return {
    found: true,
    rows,
    wrap: rect(wrap),
    table: rect(table),
    ths: ths.map((th) => ({ ...rect(th), text: (th.textContent || "").trim().slice(0, 20) })),
    scroller: scroller
      ? {
          ...rect(scroller),
          className: String(scroller.className || "").slice(0, 100),
          overflowY: getComputedStyle(scroller).overflowY,
        }
      : null,
    initial,
    scrolledTo,
    columns: table.querySelectorAll("thead th").length,
  };
}

function measureTableAfterVerticalInPage() {
  const visible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 40 && r.height > 20;
  };
  const wraps = Array.from(document.querySelectorAll('[data-slot="table-wrap"]')).filter(visible);
  let chosen = null;
  for (const wrap of wraps) {
    const table = wrap.querySelector("table");
    if (!table || !table.querySelector("thead th")) continue;
    if (table.querySelectorAll("tbody tr").length === 0) continue;
    chosen = { wrap, table };
    break;
  }
  if (!chosen) return { found: false };
  const { wrap, table } = chosen;
  let node = wrap.parentElement;
  let scroller = null;
  while (node && node !== document.documentElement) {
    const cs = getComputedStyle(node);
    if (
      (cs.overflowY === "auto" || cs.overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight + 2
    ) {
      scroller = node;
      break;
    }
    node = node.parentElement;
  }
  if (!scroller) {
    const cs = getComputedStyle(wrap);
    if ((cs.overflowY === "auto" || cs.overflowY === "scroll") && wrap.scrollHeight > wrap.clientHeight + 2) {
      scroller = wrap;
    }
  }
  const scrollerTop = scroller ? scroller.getBoundingClientRect().top : null;
  const ths = Array.from(table.querySelectorAll("thead th")).filter(visible).map((th) => {
    const r = th.getBoundingClientRect();
    return {
      text: (th.textContent || "").trim().slice(0, 20),
      top: r.top,
      bottom: r.bottom,
      diff: scrollerTop === null ? null : r.top - scrollerTop,
    };
  });
  return {
    found: true,
    scrollTop: scroller ? scroller.scrollTop : 0,
    scrollerTop,
    ths,
    maxAbsDiff: ths.reduce((max, th) => Math.max(max, Math.abs(th.diff ?? 9999)), 0),
  };
}

function scrollTableHorizontalAndMeasureInPage() {
  const visible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 40 && r.height > 20;
  };
  const wraps = Array.from(document.querySelectorAll('[data-slot="table-wrap"]')).filter(visible);
  let chosen = null;
  for (const wrap of wraps) {
    const table = wrap.querySelector("table");
    if (!table || !table.querySelector("thead th")) continue;
    if (table.querySelectorAll("tbody tr").length === 0) continue;
    chosen = { wrap, table };
    break;
  }
  if (!chosen) return { found: false };
  const { wrap, table } = chosen;
  const horizontal = [wrap, ...Array.from(wrap.querySelectorAll("*"))].find((el) => {
    const cs = getComputedStyle(el);
    return (
      (cs.overflowX === "auto" || cs.overflowX === "scroll") &&
      el.scrollWidth > el.clientWidth + 2
    );
  });
  const hScroller = horizontal || wrap;
  const before = { scrollWidth: hScroller.scrollWidth, clientWidth: hScroller.clientWidth, scrollLeft: hScroller.scrollLeft };
  hScroller.scrollLeft = hScroller.scrollWidth;
  const hr = hScroller.getBoundingClientRect();
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height, centerX: r.left + r.width / 2 };
  };
  const headerCells = Array.from(table.querySelectorAll("thead th")).filter(visible);
  const lastHeader = headerCells[headerCells.length - 1] || null;
  const firstRow = table.querySelector("tbody tr");
  const bodyCells = firstRow ? Array.from(firstRow.querySelectorAll("td")).filter(visible) : [];
  const lastBody = bodyCells[bodyCells.length - 1] || null;
  const stickyRight = [];
  for (const row of [table.querySelector("thead tr"), firstRow].filter(Boolean)) {
    for (const cell of Array.from(row.children)) {
      if (!visible(cell)) continue;
      const cs = getComputedStyle(cell);
      if (cs.position === "sticky" && cs.right !== "auto") {
        stickyRight.push({
          tag: cell.tagName.toLowerCase(),
          text: (cell.textContent || "").replace(/\s+/g, " ").trim().slice(0, 20),
          centerX: rectOf(cell).centerX,
          rect: rectOf(cell),
        });
      }
    }
  }
  const inContainer = (rect) =>
    Boolean(rect) &&
    rect.centerX >= hr.left - 1 &&
    rect.centerX <= hr.right + 1 &&
    rect.left >= hr.left - 2 &&
    rect.right <= hr.right + 2;
  return {
    found: true,
    hScroller: {
      ...rectOf(hScroller),
      scrollWidth: hScroller.scrollWidth,
      clientWidth: hScroller.clientWidth,
      scrollLeft: hScroller.scrollLeft,
      overflowX: getComputedStyle(hScroller).overflowX,
    },
    before,
    lastHeader: lastHeader ? { text: (lastHeader.textContent || "").trim(), rect: rectOf(lastHeader), centerInContainer: inContainer(rectOf(lastHeader)) } : null,
    lastBody: lastBody ? { rect: rectOf(lastBody), centerInContainer: inContainer(rectOf(lastBody)) } : null,
    stickyRight: stickyRight.map((item) => ({ ...item, centerInContainer: inContainer(item.rect) })),
    pageOverflow: {
      docScrollWidth: document.documentElement.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
      innerWidth: window.innerWidth,
    },
  };
}

function measureDrawerCloseInPage() {
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const dialog =
    [...document.querySelectorAll('[data-layer="modal"][role="dialog"], [data-layer="modal"][role="alertdialog"]')].find(isVisible) ||
    [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(isVisible) ||
    null;
  if (!dialog) return { found: false };
  const r = dialog.getBoundingClientRect();
  const closeCandidates = Array.from(dialog.querySelectorAll("button")).filter((button) => {
    if (!isVisible(button)) return false;
    const text = (button.textContent || "").replace(/\s+/g, "").trim();
    const label =
      (button.getAttribute("aria-label") || "") + " " + (button.getAttribute("title") || "");
    if (text === "关闭" || /^close$/i.test(text)) return true;
    if (/关闭|close/i.test(label) && !/取消|cancel/i.test(label)) return true;
    if (button.querySelector(".sr-only") && /关闭/.test(button.textContent || "")) return true;
    return false;
  });
  const close =
    closeCandidates.find((button) => {
      const cs = getComputedStyle(button);
      return cs.position === "absolute" || cs.position === "fixed" || Boolean(button.querySelector(".sr-only"));
    }) ||
    closeCandidates[0] ||
    null;
  if (!close) return { found: true, dialog: { x: r.left, y: r.top, w: r.width, h: r.height }, close: null };
  const cr = close.getBoundingClientRect();
  const cx = cr.left + cr.width / 2;
  const cy = cr.top + cr.height / 2;
  const inViewport = cx >= 0 && cx <= window.innerWidth && cy >= 0 && cy <= window.innerHeight;
  const rawStack = inViewport ? document.elementsFromPoint(cx, cy) : [];
  const clickable = rawStack.filter((node) => {
    const cs = getComputedStyle(node);
    return cs.pointerEvents !== "none" && cs.visibility !== "hidden" && cs.display !== "none";
  });
  const topEl = clickable[0] || rawStack[0] || null;
  const hit = Boolean(topEl && (topEl === close || close.contains(topEl)));
  const describe = (el) =>
    el
      ? {
          tag: el.tagName.toLowerCase(),
          slot: el.getAttribute("data-slot") || "",
          text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40),
          cls: String(el.className || "").slice(0, 80),
          position: getComputedStyle(el).position,
        }
      : null;
  return {
    found: true,
    dialog: { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom },
    close: {
      rect: { x: cr.left, y: cr.top, w: cr.width, h: cr.height },
      cx,
      cy,
      inViewport,
      hit,
      text: (close.textContent || "").replace(/\s+/g, ""),
      aria: close.getAttribute("aria-label") || "",
      topmost: describe(topEl),
      stack: rawStack.slice(0, 4).map((node) => ({
        tag: node.tagName.toLowerCase(),
        slot: node.getAttribute("data-slot") || "",
        insideClose: node === close || close.contains(node),
      })),
    },
  };
}

function measureModelDialogInPage() {
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const dialog =
    [...document.querySelectorAll('[data-layer="modal"][role="dialog"], [data-layer="modal"][role="alertdialog"]')].find(isVisible) ||
    [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find(isVisible) ||
    null;
  if (!dialog) return { found: false };
  const doc = document.documentElement;
  const scrollerCandidates = [dialog, ...Array.from(dialog.querySelectorAll("*"))].filter((el) => {
    if (el.matches("textarea, input, select")) return false;
    const cs = getComputedStyle(el);
    if (!(cs.overflowY === "auto" || cs.overflowY === "scroll")) return false;
    return el.scrollHeight > el.clientHeight + 2;
  });
  for (const el of scrollerCandidates) el.scrollTop = el.scrollHeight;

  const visibleRectOf = (el) => {
    const er = el.getBoundingClientRect();
    let left = er.left;
    let top = er.top;
    let right = er.right;
    let bottom = er.bottom;
    let node = el.parentElement;
    while (node && node !== document.documentElement) {
      const cs = getComputedStyle(node);
      if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
        const r = node.getBoundingClientRect();
        if (cs.overflowX !== "visible") {
          left = Math.max(left, r.left);
          right = Math.min(right, r.right);
        }
        if (cs.overflowY !== "visible") {
          top = Math.max(top, r.top);
          bottom = Math.min(bottom, r.bottom);
        }
      }
      node = node.parentElement;
    }
    left = Math.max(left, 0);
    top = Math.max(top, 0);
    right = Math.min(right, window.innerWidth);
    bottom = Math.min(bottom, window.innerHeight);
    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    };
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    };
  };
  const controlSelector =
    "input:not([type=hidden]), textarea, select, button, a[href], [role=button], [role=combobox], [role=checkbox], [role=switch], [role=radio], [role=tab]";
  const rawControls = Array.from(dialog.querySelectorAll(controlSelector)).filter((el) => {
    if (!isVisible(el)) return false;
    if (el.closest(".sr-only")) return false;
    return true;
  });
  const ordered = rawControls.map((el, index) => ({ el, index, rect: el.getBoundingClientRect() }));
  ordered.sort((a, b) => b.rect.bottom - a.rect.bottom || b.index - a.index);
  const lastEntry = ordered[0] || null;
  let last = null;
  if (lastEntry) {
    const el = lastEntry.el;
    const r = lastEntry.rect;
    const vr = visibleRectOf(el);
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const inViewportCenter = cx >= 0 && cx <= window.innerWidth && cy >= 0 && cy <= window.innerHeight;
    const stack = inViewportCenter ? document.elementsFromPoint(cx, cy) : [];
    const topEl = stack.find((node) => {
      const cs = getComputedStyle(node);
      return cs.pointerEvents !== "none" && cs.visibility !== "hidden" && cs.display !== "none";
    }) || stack[0] || null;
    const hit = Boolean(topEl && (topEl === el || el.contains(topEl)));
    last = {
      tag: el.tagName.toLowerCase(),
      text: (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40),
      aria: el.getAttribute("aria-label") || "",
      rect: rectOf(el),
      visibleRect: {
        left: vr.left,
        top: vr.top,
        right: vr.right,
        bottom: vr.bottom,
        width: vr.width,
        height: vr.height,
      },
      clippedWidth: Math.max(0, r.width - vr.width),
      clippedHeight: Math.max(0, r.height - vr.height),
      hit,
      topmost: topEl
        ? {
            tag: topEl.tagName.toLowerCase(),
            slot: topEl.getAttribute("data-slot") || "",
            insideControl: topEl === el || el.contains(topEl),
          }
        : null,
      centerInViewport: inViewportCenter,
    };
  }
  const dr = dialog.getBoundingClientRect();
  const cs = getComputedStyle(dialog);
  return {
    found: true,
    dialog: {
      ...rectOf(dialog),
      top: dr.top,
      bottom: dr.bottom,
      height: dr.height,
      vw: window.innerWidth,
      vh: window.innerHeight,
      scrollHeight: dialog.scrollHeight,
      clientHeight: dialog.clientHeight,
      overflowY: cs.overflowY,
    },
    controlCount: rawControls.length,
    scrolledCount: scrollerCandidates.length,
    last,
    pageOverflow: { docScrollWidth: doc.scrollWidth, docClientWidth: doc.clientWidth },
  };
}

function measureAlertDialogInPage() {
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const dialog = [...document.querySelectorAll('[role="alertdialog"]')].find(isVisible) || null;
  if (!dialog) return { found: false };
  const scrollables = [dialog, ...Array.from(dialog.querySelectorAll("*"))].filter((el) => {
    if (el.matches("textarea, input, select")) return false;
    const cs = getComputedStyle(el);
    if (!(cs.overflowY === "auto" || cs.overflowY === "scroll")) return false;
    return el.scrollHeight > el.clientHeight + 2;
  });
  for (const el of scrollables) el.scrollTop = el.scrollHeight;

  const visibleRectOf = (el) => {
    const er = el.getBoundingClientRect();
    let left = er.left;
    let top = er.top;
    let right = er.right;
    let bottom = er.bottom;
    let node = el.parentElement;
    while (node && node !== document.documentElement) {
      const cs = getComputedStyle(node);
      if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
        const r = node.getBoundingClientRect();
        if (cs.overflowX !== "visible") {
          left = Math.max(left, r.left);
          right = Math.min(right, r.right);
        }
        if (cs.overflowY !== "visible") {
          top = Math.max(top, r.top);
          bottom = Math.min(bottom, r.bottom);
        }
      }
      node = node.parentElement;
    }
    left = Math.max(left, 0);
    top = Math.max(top, 0);
    right = Math.min(right, window.innerWidth);
    bottom = Math.min(bottom, window.innerHeight);
    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    };
  };
  let buttons = Array.from(
    dialog.querySelectorAll('button[data-slot="alert-dialog-action"], button[data-slot="alert-dialog-cancel"]'),
  ).filter(isVisible);
  if (buttons.length === 0) {
    buttons = Array.from(dialog.querySelectorAll("button")).filter((el) => {
      if (!isVisible(el)) return false;
      const text = (el.textContent || "").replace(/\s+/g, " ").trim();
      return /取消|删除|重置|确定|回滚/.test(text);
    });
  }
  const buttonInfo = buttons.map((button) => {
    const r = button.getBoundingClientRect();
    const vr = visibleRectOf(button);
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const inViewportCenter = cx >= 0 && cx <= window.innerWidth && cy >= 0 && cy <= window.innerHeight;
    const stack = inViewportCenter ? document.elementsFromPoint(cx, cy) : [];
    const topEl = stack.find((node) => {
      const cs = getComputedStyle(node);
      return cs.pointerEvents !== "none" && cs.visibility !== "hidden" && cs.display !== "none";
    }) || stack[0] || null;
    const hit = Boolean(topEl && (topEl === button || button.contains(topEl)));
    return {
      text: (button.textContent || "").replace(/\s+/g, " ").trim(),
      slot: button.getAttribute("data-slot") || "",
      rect: { x: r.left, y: r.top, left: r.left, top: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom },
      visibleRect: {
        left: vr.left,
        top: vr.top,
        right: vr.right,
        bottom: vr.bottom,
        width: vr.width,
        height: vr.height,
      },
      clippedWidth: Math.max(0, r.width - vr.width),
      clippedHeight: Math.max(0, r.height - vr.height),
      inViewportCenter,
      hit,
      topmost: topEl
        ? {
            tag: topEl.tagName.toLowerCase(),
            slot: topEl.getAttribute("data-slot") || "",
            insideButton: topEl === button || button.contains(topEl),
          }
        : null,
    };
  });
  const dr = dialog.getBoundingClientRect();
  return {
    found: true,
    dialog: {
      x: dr.left,
      y: dr.top,
      w: dr.width,
      h: dr.height,
      top: dr.top,
      bottom: dr.bottom,
      height: dr.height,
      vw: window.innerWidth,
      vh: window.innerHeight,
      scrollHeight: dialog.scrollHeight,
      clientHeight: dialog.clientHeight,
      overflowY: getComputedStyle(dialog).overflowY,
    },
    scrollableCount: scrollables.length,
    buttons: buttonInfo,
  };
}

function measureLedgerDrawerInPage() {
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    };
  };
  const dialogs = [...new Set([...document.querySelectorAll('[role="dialog"], [data-layer="modal"]')])];
  const dialog = dialogs.find((el) => isVisible(el) && el.getAttribute("role") === "dialog") ||
    dialogs.find((el) => isVisible(el) && el.getBoundingClientRect().width > 100) || null;
  if (!dialog) return { found: false };
  const pagination = dialog.querySelector('[data-slot="pagination"]') || dialog.querySelector('nav[aria-label="分页"]');
  const table = dialog.querySelector("table");
  const scrollers = [dialog, ...dialog.querySelectorAll("*")].filter((el) => {
    if (el.matches("textarea, input, select")) return false;
    const cs = getComputedStyle(el);
    if (!(cs.overflowY === "auto" || cs.overflowY === "scroll")) return false;
    if (!(el.scrollHeight > el.clientHeight + 2)) return false;
    if (table && !el.contains(table)) return false;
    return true;
  });
  const scroller = scrollers.sort((a, b) => {
    const depth = (el) => {
      let n = 0;
      let p = el;
      while (p && p !== dialog) {
        n += 1;
        p = p.parentElement;
      }
      return n;
    };
    return depth(b) - depth(a);
  })[0] || null;
  let next = pagination ? pagination.querySelector('button[aria-label="下一页"]') : null;
  if (!next && pagination) {
    next = Array.from(pagination.querySelectorAll("button")).find((b) => isVisible(b) && /下一页/.test(b.textContent || "")) || null;
  }
  let nextInfo = null;
  if (next && isVisible(next)) {
    const nr = next.getBoundingClientRect();
    const cx = nr.left + nr.width / 2;
    const cy = nr.top + nr.height / 2;
    const inViewportCenter = cx >= 0 && cx <= window.innerWidth && cy >= 0 && cy <= window.innerHeight;
    const stack = inViewportCenter ? document.elementsFromPoint(cx, cy) : [];
    const topEl = stack.find((node) => {
      const cs = getComputedStyle(node);
      return cs.pointerEvents !== "none" && cs.visibility !== "hidden" && cs.display !== "none";
    }) || stack[0] || null;
    nextInfo = {
      rect: rectOf(next),
      cx,
      cy,
      inViewportCenter,
      disabled: Boolean(next.disabled),
      hit: Boolean(topEl && (topEl === next || next.contains(topEl))),
      topmost: topEl
        ? {
            tag: topEl.tagName.toLowerCase(),
            slot: topEl.getAttribute("data-slot") || "",
            aria: topEl.getAttribute("aria-label") || "",
          }
        : null,
    };
  }
  const dr = dialog.getBoundingClientRect();
  const pr = pagination ? pagination.getBoundingClientRect() : null;
  return {
    found: true,
    vw: window.innerWidth,
    vh: window.innerHeight,
    dialog: {
      rect: rectOf(dialog),
      top: dr.top,
      bottom: dr.bottom,
      height: dr.height,
      scrollHeight: dialog.scrollHeight,
      clientHeight: dialog.clientHeight,
      overflowY: getComputedStyle(dialog).overflowY,
    },
    pagination: pagination && pr
      ? {
          rect: rectOf(pagination),
          top: pr.top,
          bottom: pr.bottom,
          text: (pagination.innerText || "").replace(/\s+/g, " ").trim(),
        }
      : null,
    scroll: scroller
      ? {
          rect: rectOf(scroller),
          top: scroller.getBoundingClientRect().top,
          bottom: scroller.getBoundingClientRect().bottom,
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight,
          surplus: scroller.scrollHeight - scroller.clientHeight,
          overflowY: getComputedStyle(scroller).overflowY,
          containsTable: Boolean(table && scroller.contains(table)),
        }
      : null,
    tableFound: Boolean(table),
    rows: dialog.querySelectorAll("table tbody tr").length,
    next: nextInfo,
  };
}

function readLedgerPageStateInPage() {
  const dialogs = [...new Set([...document.querySelectorAll('[role="dialog"], [data-layer="modal"]')])];
  const dialog = dialogs.find((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 100 && r.height > 100;
  });
  if (!dialog) return null;
  const pagination = dialog.querySelector('[data-slot="pagination"]') || dialog.querySelector('nav[aria-label="分页"]');
  return {
    pageText: pagination ? (pagination.innerText || "").replace(/\s+/g, " ").trim() : "",
    rows: dialog.querySelectorAll("table tbody tr").length,
  };
}

function measureAuditDetailDrawerInPage() {
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    };
  };
  const modal = [...document.querySelectorAll('[data-layer="modal"][role="dialog"], [data-layer="modal"], [role="dialog"]')].find(isVisible);
  if (!modal) return { found: false };
  const cs = getComputedStyle(modal);
  const padding = {
    top: parseFloat(cs.paddingTop) || 0,
    right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
    left: parseFloat(cs.paddingLeft) || 0,
  };
  const title = Array.from(modal.querySelectorAll("h2, [data-slot='dialog-title'], [role='heading']")).find(isVisible) || null;
  const header = title ? title.parentElement : null;
  const headerPaddingRight = header ? parseFloat(getComputedStyle(header).paddingRight) || 0 : null;
  const closeButton = Array.from(modal.querySelectorAll("button")).find((button) => {
    if (!isVisible(button)) return false;
    const text = (button.textContent || "").replace(/\s+/g, "");
    const aria = button.getAttribute("aria-label") || "";
    return (
      button.getAttribute("data-slot") === "dialog-close" ||
      text === "关闭" ||
      /关闭|close/i.test(aria)
    );
  }) || null;
  let closeInfo = null;
  if (closeButton) {
    const cr = closeButton.getBoundingClientRect();
    const cx = cr.left + cr.width / 2;
    const cy = cr.top + cr.height / 2;
    const inViewport = cx >= 0 && cx <= window.innerWidth && cy >= 0 && cy <= window.innerHeight;
    const stack = inViewport ? document.elementsFromPoint(cx, cy) : [];
    const topEl = stack.find((node) => {
      const s = getComputedStyle(node);
      return s.pointerEvents !== "none" && s.visibility !== "hidden" && s.display !== "none";
    }) || stack[0] || null;
    closeInfo = {
      rect: rectOf(closeButton),
      cx,
      cy,
      inViewport,
      hit: Boolean(topEl && (topEl === closeButton || closeButton.contains(topEl))),
      topmost: topEl
        ? {
            tag: topEl.tagName.toLowerCase(),
            slot: topEl.getAttribute("data-slot") || "",
            insideClose: topEl === closeButton || closeButton.contains(topEl),
          }
        : null,
    };
  }
  return {
    found: true,
    dialog: {
      rect: rectOf(modal),
      role: modal.getAttribute("role") || "",
      padding,
      overflowY: cs.overflowY,
      scrollHeight: modal.scrollHeight,
      clientHeight: modal.clientHeight,
    },
    title: title
      ? { rect: rectOf(title), text: (title.innerText || title.textContent || "").trim().slice(0, 60) }
      : null,
    header: header
      ? {
          rect: rectOf(header),
          paddingRight: headerPaddingRight,
          padding: getComputedStyle(header).padding,
        }
      : null,
    close: closeInfo,
  };
}

function measureGlobalSearchInPage() {
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    };
  };
  const modal = [...document.querySelectorAll('[role="dialog"]')].find(isVisible);
  if (!modal) return { found: false };
  const closeButtons = Array.from(modal.querySelectorAll("button")).filter((button) => {
    if (!isVisible(button)) return false;
    const text = (button.textContent || "").replace(/\s+/g, "");
    const aria = button.getAttribute("aria-label") || "";
    return (
      button.getAttribute("data-slot") === "dialog-close" ||
      text === "关闭" ||
      /关闭|close/i.test(aria)
    );
  });
  const input = modal.querySelector("input");
  let point = null;
  if (input && isVisible(input)) {
    const ir = input.getBoundingClientRect();
    const x = ir.right - 12;
    const y = ir.top + ir.height / 2;
    const inViewport = x >= 0 && x <= window.innerWidth && y >= 0 && y <= window.innerHeight;
    const stack = inViewport ? document.elementsFromPoint(x, y) : [];
    const topEl = stack.find((node) => {
      const s = getComputedStyle(node);
      return s.pointerEvents !== "none" && s.visibility !== "hidden" && s.display !== "none";
    }) || stack[0] || null;
    point = {
      x,
      y,
      inViewport,
      insideInput: Boolean(topEl && (topEl === input || input.contains(topEl))),
      topmost: topEl
        ? {
            tag: topEl.tagName.toLowerCase(),
            slot: topEl.getAttribute("data-slot") || "",
            insideInput: topEl === input || input.contains(topEl),
          }
        : null,
    };
  }
  return {
    found: true,
    dialog: { rect: rectOf(modal), padding: getComputedStyle(modal).padding },
    input: input && isVisible(input) ? { rect: rectOf(input) } : null,
    closeCount: closeButtons.length,
    closes: closeButtons.map((button) => ({
      rect: rectOf(button),
      text: (button.textContent || "").replace(/\s+/g, " ").trim(),
      aria: button.getAttribute("aria-label") || "",
    })),
    point,
  };
}

function measureLoginShortInPage() {
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
    };
  };
  const noticeWrapper = Array.from(document.querySelectorAll('[data-slot="login-notice"]')).find(isVisible) || null;
  const banner = noticeWrapper
    ? (noticeWrapper.firstElementChild && isVisible(noticeWrapper.firstElementChild) ? noticeWrapper.firstElementChild : noticeWrapper)
    : null;
  const title =
    document.querySelector('[data-slot="login-card"] h1, [data-slot="login-card"] [role="heading"]') ||
    document.querySelector("h1");
  const username = document.querySelector("#login-username");
  const password = document.querySelector("#login-password");
  const theme = document.querySelector('[data-slot="login-theme"]');
  const overlap = (a, b) => {
    if (!a || !b) return null;
    const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return { w, h, area: w * h };
  };
  const bannerRect = banner ? rectOf(banner) : null;
  const targetRects = {
    title: title && isVisible(title) ? rectOf(title) : null,
    username: username && isVisible(username) ? rectOf(username) : null,
    password: password && isVisible(password) ? rectOf(password) : null,
    theme: theme && isVisible(theme) ? rectOf(theme) : null,
  };
  return {
    found: Boolean(noticeWrapper),
    vw: window.innerWidth,
    vh: window.innerHeight,
    notice: noticeWrapper
      ? {
          wrapper: rectOf(noticeWrapper),
          banner: bannerRect,
          tone: noticeWrapper.getAttribute("data-tone") || "",
          text: (banner ? banner.innerText || banner.textContent || "" : "").replace(/\s+/g, " ").trim(),
        }
      : null,
    targets: targetRects,
    overlaps: {
      title: overlap(bannerRect, targetRects.title),
      username: overlap(bannerRect, targetRects.username),
      password: overlap(bannerRect, targetRects.password),
      theme: overlap(bannerRect, targetRects.theme),
    },
  };
}

/* ------------------------------------------------------------------ *
 * 验收断言编排
 * ------------------------------------------------------------------ */

async function gotoPath(session, target, viewport) {
  await session.page.setViewportSize(viewport);
  await session.page.goto(session.base + target, { waitUntil: "domcontentloaded", timeout: 30000 });
  await settle(session.page, { quietMs: 400 });
}

async function closeAnyModal(page) {
  for (let i = 0; i < 3; i += 1) {
    const open = await page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-layer="modal"]'));
      return nodes.some((el) => {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") return false;
        const r = el.getBoundingClientRect();
        return r.width > 2 && r.height > 2;
      });
    });
    if (!open) return;
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(350);
  }
}

async function waitModalGone(page, timeoutMs = 3000) {
  try {
    await page.waitForFunction(
      () => {
        const nodes = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-layer="modal"]'));
        return !nodes.some((el) => {
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") return false;
          const r = el.getBoundingClientRect();
          return r.width > 2 && r.height > 2;
        });
      },
      null,
      { timeout: timeoutMs },
    );
    return true;
  } catch {
    return false;
  }
}

function describeFooterState(state) {
  const footerTop = state.footer ? round(state.footer.top, 1) : null;
  const lastBottom = state.lastControl ? round(state.lastControl.bottom, 1) : null;
  const maxOverlap = state.footerIntersections.reduce((max, item) => Math.max(max, item.area), 0);
  const delta = footerTop !== null && lastBottom !== null ? round(lastBottom - footerTop, 1) : null;
  return {
    footerTop,
    lastControlBottom: lastBottom,
    belowDeltaPx: delta,
    maxIntersectionArea: round(maxOverlap, 2),
    intersections: state.footerIntersections,
    scrollableSurplus: round(state.scrollableSurplus, 1),
  };
}

function footerStateOk(state) {
  if (!state.found) return false;
  if (!state.footer) return false;
  if (!state.lastControl) return false;
  const footerOk = state.footer.top >= state.lastControl.bottom - 1;
  const maxArea = state.footerIntersections.reduce((max, item) => Math.max(max, item.area), 0);
  return footerOk && maxArea <= 0.5;
}

async function runDialogGroup(session, { id, pagePath, openDialog, viewport, label }) {
  const meta = { viewport, page: pagePath + " · " + label };
  await gotoPath(session, pagePath, viewport);
  await openDialog(session.page);
  await session.page.waitForTimeout(450);

  await group(id, meta, async (t) => {
    const topState = await session.page.evaluate(measureDialogInPage);
    if (!topState.found) {
      t.check("found", false, "未找到可见 dialog（[role=dialog]）", { page: pagePath, label });
      return;
    }

    if (topState.title) {
      const topRel = topState.title.topRel;
      const ok = topRel >= 20 && topRel <= 28;
      t.check(
        "title-top",
        ok,
        "标题「" + topState.title.text + "」距弹窗顶部 " + round(topRel, 1) + "px（要求 20–28px）",
        { titleTopRel: round(topRel, 1), dialogTop: round(topState.dialog.top, 1), titleTop: round(topState.title.top, 1), title: topState.title.text },
      );
    } else {
      t.check("title-top", false, "弹窗中找不到标题元素（h2 / [data-slot=dialog-title]）", {});
    }

    if (topState.header && topState.firstContent) {
      const overlap = topState.firstContent.headerOverlapPx;
      const ok = overlap <= 1;
      t.check(
        "header-no-overlap",
        ok,
        "标题栏底边与首个内容块重叠 " + round(overlap, 1) + "px（容忍 1px）",
        {
          headerBottomRel: round(topState.header.bottomRel, 1),
          firstContentTopRel: round(topState.firstContent.topRel, 1),
          overlapPx: round(overlap, 1),
          firstContent: {
            tag: topState.firstContent.tag,
            slot: topState.firstContent.slot,
            text: topState.firstContent.text,
          },
        },
      );
    } else {
      t.check(
        "header-no-overlap",
        false,
        "找不到 [data-slot=dialog-header] 或首个内容块，无法验证标题栏不压内容",
        { header: Boolean(topState.header), firstContent: Boolean(topState.firstContent) },
      );
    }

    const topFooterOk = footerStateOk(topState);
    const topFooterDetail = describeFooterState(topState);
    let topFooterMessage =
      "初始：footer top=" +
      topFooterDetail.footerTop +
      "，最后控件 bottom=" +
      topFooterDetail.lastControlBottom +
      "，压住 " +
      topFooterDetail.belowDeltaPx +
      "px，控件交集面积 " +
      topFooterDetail.maxIntersectionArea +
      "px²，可滚余量 " +
      topFooterDetail.scrollableSurplus +
      "px";
    if (!topFooterOk && topFooterDetail.scrollableSurplus <= 1) {
      topFooterMessage += "（内容没有可滚余量，底栏冲突无法通过滚动消除）";
    }
    t.check("footer-initial", topFooterOk, topFooterMessage, topFooterDetail);

    const overflow = topState.horizontalOverflow;
    const noOverflow = overflow.docScrollWidth <= overflow.docClientWidth + 1;
    t.check(
      "body-no-horizontal-overflow",
      noOverflow,
      "documentElement.scrollWidth=" + overflow.docScrollWidth + "，clientWidth=" + overflow.docClientWidth + "（要求差 <=1px）",
      overflow,
    );

    if (!topState.close) {
      t.check("close-hit-top", false, "弹窗中找不到关闭按钮（关闭语义/sr-only）", {});
    } else {
      const close = topState.close;
      t.check(
        "close-hit-top",
        close.hit && close.inViewport,
        "关闭按钮中心 (" +
          round(close.cx, 1) +
          "," +
          round(close.cy, 1) +
          ") " +
          (close.inViewport ? "在视口内" : "不在视口内") +
          "，最上层为 " +
          (close.topmost ? close.topmost.tag + (close.topmost.slot ? "[" + close.topmost.slot + "]" : "") : "无") +
          (close.hit ? "（命中按钮）" : "（未命中按钮）"),
        close,
      );
    }

    // 滚到底：滚动弹窗自身与其内部内容滚动区（排除 textarea/input/select）
    const scrollResult = await session.page.evaluate(scrollDialogToBottomInPage);
    await session.page.waitForTimeout(180);
    const bottomState = await session.page.evaluate(measureDialogInPage);
    const bottomFooterOk = footerStateOk(bottomState);
    const bottomFooterDetail = { ...describeFooterState(bottomState), scroll: scrollResult };
    let bottomFooterMessage =
      "滚到底：footer top=" +
      bottomFooterDetail.footerTop +
      "，最后控件 bottom=" +
      bottomFooterDetail.lastControlBottom +
      "，压住 " +
      bottomFooterDetail.belowDeltaPx +
      "px，控件交集面积 " +
      bottomFooterDetail.maxIntersectionArea +
      "px²，可滚余量 " +
      bottomFooterDetail.scrollableSurplus +
      "px";
    if (!bottomFooterOk && bottomFooterDetail.scrollableSurplus <= 1) {
      bottomFooterMessage += "（内容没有可滚余量，最后控件仍被底栏压住）";
    }
    t.check("footer-bottom", bottomFooterOk, bottomFooterMessage, bottomFooterDetail);

    if (!bottomState.close) {
      t.check("close-hit-bottom", false, "滚到底后找不到关闭按钮", { scroll: scrollResult });
      t.check("close-click-closes", false, "未找到关闭按钮，无法验证点击关闭", {});
    } else {
      const closeBottom = bottomState.close;
      t.check(
        "close-hit-bottom",
        closeBottom.hit && closeBottom.inViewport,
        "滚到底后关闭按钮中心 (" +
          round(closeBottom.cx, 1) +
          "," +
          round(closeBottom.cy, 1) +
          ") " +
          (closeBottom.inViewport ? "在视口内" : "不在视口内") +
          "，最上层为 " +
          (closeBottom.topmost ? closeBottom.topmost.tag + (closeBottom.topmost.slot ? "[" + closeBottom.topmost.slot + "]" : "") : "无") +
          (closeBottom.hit ? "（命中按钮）" : "（未命中按钮）"),
        closeBottom,
      );

      let clickError = "";
      if (closeBottom.inViewport) {
        try {
          await session.page.mouse.click(closeBottom.cx, closeBottom.cy);
        } catch (error) {
          clickError = String((error && error.message) || error);
        }
      } else {
        clickError = "关闭按钮中心不在视口内，无法真实点击";
      }
      const closed = clickError ? false : await waitModalGone(session.page, 2800);
      const remaining = await session.page.evaluate(() => {
        return Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).filter((el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 2 && r.height > 2;
        }).length;
      });
      t.check(
        "close-click-closes",
        closed && remaining === 0,
        clickError ||
          (closed
            ? "真实点击关闭按钮中心后 dialog 消失"
            : "真实点击后 dialog 仍可见（剩余 " + remaining + " 个）"),
        {
          clickPoint: { x: round(closeBottom.cx, 1), y: round(closeBottom.cy, 1) },
          hitBeforeClick: closeBottom.hit,
          closed,
          remainingDialogs: remaining,
          clickError,
        },
      );
    }
    await closeAnyModal(session.page);
  });
}

async function openClientKeysDialog(page) {
  const button = page.getByRole("button", { name: /新建密钥/ }).filter({ visible: true }).first();
  await button.waitFor({ state: "visible", timeout: 12000 });
  await button.click();
  await page.locator('[role="dialog"]').filter({ visible: true }).first().waitFor({ state: "visible", timeout: 6000 });
}

async function openTopupDialog(page) {
  const button = page.getByRole("button", { name: /充值/ }).filter({ visible: true }).first();
  await button.waitFor({ state: "visible", timeout: 12000 });
  await button.click();
  await page.locator('[role="dialog"]').filter({ visible: true }).first().waitFor({ state: "visible", timeout: 6000 });
}

async function runTextareaGroup(session, { id, pagePath, selector, openDialog, viewport, label }) {
  const meta = { viewport, page: pagePath + " · " + label };
  await gotoPath(session, pagePath, viewport);
  if (openDialog) {
    await openDialog(session.page);
    await session.page.waitForTimeout(350);
  } else {
    await session.page.locator(selector).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 12000 });
  }
  await group(id, meta, async (t) => {
    const info = await session.page.evaluate(readTextareaInPage, selector);
    if (!info.found) {
      t.check("found", false, "找不到文本域 " + selector, { selector });
      return;
    }
    const heightOk = info.height + 1 >= info.minHeight;
    t.check(
      "min-height",
      heightOk,
      "textarea rows=" +
        info.rows +
        "（最低 " +
        info.minLines +
        " 行），实测高 " +
        round(info.height, 1) +
        "px，按 line-height " +
        round(info.lineHeight, 2) +
        " + padding " +
        round(info.paddingBlock, 1) +
        " + border " +
        round(info.borderBlock, 1) +
        " 计算最低 " +
        round(info.minHeight, 1) +
        "px",
      info,
    );
    const noOverflow = info.scrollHeight <= info.clientHeight + 1;
    t.check(
      "no-content-overflow",
      noOverflow,
      "scrollHeight=" +
        info.scrollHeight +
        "，clientHeight=" +
        info.clientHeight +
        "（要求 scrollHeight <= clientHeight + 1）",
      {
        selector: info.selector,
        scrollHeight: info.scrollHeight,
        clientHeight: info.clientHeight,
        height: round(info.height, 1),
        rows: info.rows,
        lineHeight: round(info.lineHeight, 2),
      },
    );
    await closeAnyModal(session.page);
  });
}

async function runLogsTableGroup(session) {
  const viewport = VIEWPORTS.desktop;
  const pagePath = "/logs?window=7d";
  await gotoPath(session, pagePath, viewport);
  await session.page
    .waitForFunction(
      () => {
        const wrap = document.querySelector('[data-slot="table-wrap"]');
        return Boolean(wrap && wrap.querySelector("tbody tr"));
      },
      null,
      { timeout: 15000 },
    )
    .catch(() => {});
  await session.page.waitForTimeout(300);
  const meta = { viewport, page: pagePath + " · 使用日志表格" };
  await group("table.logs-sticky", meta, async (t) => {
    const initial = await session.page.evaluate(probeTableVerticalInPage);
    if (!initial.found) {
      t.check("found", false, "找不到可滚动的日志表格（[data-slot=table-wrap] + thead th + tbody tr）", {});
      return;
    }
    if (!initial.scroller) {
      t.check("sticky-header", false, "表格没有可纵向滚动的外层容器（seed 数据不足或滚动归属缺失）", initial);
      return;
    }
    const verticalOk = initial.scrolledTo > 0;
    await session.page.waitForTimeout(160);
    const afterV = await session.page.evaluate(measureTableAfterVerticalInPage);
    if (!afterV.found || afterV.scrollerTop === null) {
      t.check("sticky-header", false, "滚动后找不到表格或其纵向滚动容器", { initial, afterV });
    } else {
      const diffOk = verticalOk && afterV.maxAbsDiff <= 2;
      t.check(
        "sticky-header",
        diffOk,
        "纵向滚动 " +
          round(afterV.scrollTop, 1) +
          "px 后表头 th 顶边与滚动容器顶边最大差 " +
          round(afterV.maxAbsDiff, 1) +
          "px（要求 <=2px；表格 " +
          initial.rows +
          " 行，可滚余量 " +
          initial.initial.surplus +
          "px）",
        {
          rows: initial.rows,
          cols: initial.columns,
          scroller: initial.scroller,
          initial: initial.initial,
          scrolledTo: initial.scrolledTo,
          afterVertical: afterV,
        },
      );
    }

    const horizontal = await session.page.evaluate(scrollTableHorizontalAndMeasureInPage);
    if (!horizontal.found) {
      t.check("horizontal-reachable", false, "找不到表格横向滚动容器", {});
    } else {
      const lastHeaderOk = Boolean(horizontal.lastHeader && horizontal.lastHeader.centerInContainer);
      const lastBodyOk = !horizontal.lastBody || horizontal.lastBody.centerInContainer;
      const stickyOk = horizontal.stickyRight.every((item) => item.centerInContainer);
      const ok = lastHeaderOk && lastBodyOk && stickyOk;
      t.check(
        "horizontal-reachable",
        ok,
        "横向滚到最右（scrollLeft=" +
          round(horizontal.hScroller.scrollLeft, 1) +
          " / max " +
          (horizontal.hScroller.scrollWidth - horizontal.hScroller.clientWidth) +
          "）：最后一列表头中心 " +
          (horizontal.lastHeader ? round(horizontal.lastHeader.rect.centerX, 1) : "无") +
          "、最后一列单元格中心 " +
          (horizontal.lastBody ? round(horizontal.lastBody.rect.centerX, 1) : "无") +
          "，容器可视区 [" +
          round(horizontal.hScroller.left, 1) +
          "," +
          round(horizontal.hScroller.right, 1) +
          "]；sticky-right 实例 " +
          horizontal.stickyRight.length +
          " 个",
        horizontal,
      );
      const po = horizontal.pageOverflow;
      t.check(
        "page-no-horizontal-overflow",
        po.docScrollWidth <= po.docClientWidth + 1,
        "documentElement.scrollWidth=" + po.docScrollWidth + "，clientWidth=" + po.docClientWidth + "（要求差 <=1px）",
        po,
      );
    }
  });
}

async function runDrawerGroup(session) {
  for (const [viewportKey, viewport] of Object.entries({ desktop: VIEWPORTS.desktop, mobile: VIEWPORTS.mobile })) {
    const pagePath = "/logs?window=7d";
    await gotoPath(session, pagePath, viewport);
    const meta = { viewport, page: pagePath + " · 请求详情抽屉" };
    await group("drawer.logs-detail@" + viewportKey, meta, async (t) => {
      const openButton = session.page
        .locator('main button[aria-label^="查看 "][aria-label$="详情"]')
        .filter({ visible: true })
        .first();
      await openButton.waitFor({ state: "visible", timeout: 15000 });
      await openButton.click();
      await session.page.waitForTimeout(500);
      const state = await session.page.evaluate(measureDrawerCloseInPage);
      if (!state.found) {
        t.check("drawer-found", false, "打开请求详情后未找到 [role=dialog] 抽屉", {});
        return;
      }
      if (!state.close) {
        t.check("close-hit", false, "抽屉中找不到关闭按钮（关闭语义/sr-only）", state);
        return;
      }
      t.check(
        "close-hit",
        state.close.hit && state.close.inViewport,
        "关闭按钮中心 (" +
          round(state.close.cx, 1) +
          "," +
          round(state.close.cy, 1) +
          ") " +
          (state.close.inViewport ? "在视口内" : "不在视口内") +
          "，最上层为 " +
          (state.close.topmost
            ? state.close.topmost.tag + (state.close.topmost.slot ? "[" + state.close.topmost.slot + "]" : "")
            : "无") +
          (state.close.hit ? "（命中按钮）" : "（未命中按钮）"),
        state,
      );
      await session.page.mouse.click(state.close.cx, state.close.cy).catch(() => {});
      const closed = await waitModalGone(session.page, 2800);
      const remaining = await session.page.evaluate(() => {
        return Array.from(document.querySelectorAll('[role="dialog"]')).filter((el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 2 && r.height > 2;
        }).length;
      });
      t.check(
        "close-click-closes",
        closed && remaining === 0,
        closed ? "真实点击关闭按钮中心后抽屉关闭" : "真实点击后抽屉仍可见（剩余 " + remaining + " 个）",
        { clickPoint: { x: round(state.close.cx, 1), y: round(state.close.cy, 1) }, hitBeforeClick: state.close.hit, closed, remaining },
      );
      await closeAnyModal(session.page);
    });
  }

  const viewport = VIEWPORTS.mobile;
  const pagePath = "/";
  await gotoPath(session, pagePath, viewport);
  const meta = { viewport, page: pagePath + " · 移动导航抽屉" };
  await group("drawer.mobile-nav@mobile", meta, async (t) => {
    const trigger = session.page.locator('button[aria-label="打开导航"]').filter({ visible: true }).first();
    await trigger.waitFor({ state: "visible", timeout: 10000 });
    await trigger.click();
    await session.page.waitForTimeout(500);
    const state = await session.page.evaluate(measureDrawerCloseInPage);
    if (!state.found) {
      t.check("drawer-found", false, "点击「打开导航」后未找到 [role=dialog] 抽屉", {});
      return;
    }
    if (!state.close) {
      t.check("close-hit", false, "移动导航抽屉中找不到关闭按钮（关闭语义/sr-only）", state);
      return;
    }
    t.check(
      "close-hit",
      state.close.hit && state.close.inViewport,
      "关闭按钮中心 (" +
        round(state.close.cx, 1) +
        "," +
        round(state.close.cy, 1) +
        ") " +
        (state.close.inViewport ? "在视口内" : "不在视口内") +
        "，最上层为 " +
        (state.close.topmost
          ? state.close.topmost.tag + (state.close.topmost.slot ? "[" + state.close.topmost.slot + "]" : "")
          : "无") +
        (state.close.hit ? "（命中按钮）" : "（未命中按钮）"),
      state,
    );
    await session.page.mouse.click(state.close.cx, state.close.cy).catch(() => {});
    const closed = await waitModalGone(session.page, 2800);
    const remaining = await session.page.evaluate(() => {
      return Array.from(document.querySelectorAll('[role="dialog"]')).filter((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 2 && r.height > 2;
      }).length;
    });
    t.check(
      "close-click-closes",
      closed && remaining === 0,
      closed ? "真实点击关闭按钮中心后移动导航抽屉关闭" : "真实点击后移动导航抽屉仍可见（剩余 " + remaining + " 个）",
      { clickPoint: { x: round(state.close.cx, 1), y: round(state.close.cy, 1) }, hitBeforeClick: state.close.hit, closed, remaining },
    );
    await closeAnyModal(session.page);
  });
}

async function runPlaygroundMobileGroup(session) {
  const viewport = VIEWPORTS.mobile;
  const pagePath = "/playground";
  await gotoPath(session, pagePath, viewport);
  await session.page.waitForTimeout(400);
  const meta = { viewport, page: pagePath + " · 模型试验" };

  await group("playground.send-button@mobile", meta, async (t) => {
    const info = await session.page.evaluate(measureSendButtonClipInPage);
    if (!info.found) {
      t.check("found", false, "找不到文案为「发送」的按钮", {});
      return;
    }
    const ok = info.worstClip <= 1;
    const offenders = info.clips
      .filter((clip) => clip.maxClip > 1)
      .map(
        (clip) =>
          clip.tag +
          (clip.slot ? "[" + clip.slot + "]" : "") +
          " 裁掉 " +
          round(clip.maxClip, 1) +
          "px（L=" +
          round(clip.leftClip, 1) +
          " R=" +
          round(clip.rightClip, 1) +
          " T=" +
          round(clip.topClip, 1) +
          " B=" +
          round(clip.bottomClip, 1) +
          "）",
      );
    t.check(
      "not-clipped",
      ok,
      ok
        ? "发送按钮矩形 " + round(info.rect.w, 1) + "×" + round(info.rect.h, 1) + "px 未被 overflow hidden/clip 祖先裁剪"
        : "发送按钮被裁剪 " + round(info.worstClip, 1) + "px：" + offenders.join("；"),
      info,
    );
  });

  await group("playground.tooltips@mobile", meta, async (t) => {
    const labels = await session.page.evaluate(listPlaygroundLabelsInPage);
    if (labels.length === 0) {
      t.check("trigger", false, "参数区找不到可悬停的提示标签（label[for] / data-hover-info）", {});
      return;
    }
    let opened = 0;
    for (const label of labels.slice(0, 10)) {
      await session.page.mouse.move(label.x, label.y);
      await session.page.waitForTimeout(140);
      await session.page.waitForSelector('[role="tooltip"]', { state: "visible", timeout: 700 }).catch(() => {});
      const data = await session.page.evaluate(readTooltipsInPage);
      await session.page.mouse.move(2, 2);
      await session.page.waitForTimeout(260);
      if (data.tips.length === 0) continue;
      opened += 1;
      let worstOut = 0;
      const measuredTips = data.tips.map((tip) => {
        const outLeft = Math.max(0, -tip.x);
        const outRight = Math.max(0, tip.right - data.vw);
        const outTop = Math.max(0, -tip.y);
        const outBottom = Math.max(0, tip.bottom - data.vh);
        const maxOut = Math.max(outLeft, outRight, outTop, outBottom);
        worstOut = Math.max(worstOut, maxOut);
        return {
          ...tip,
          x: round(tip.x, 1),
          y: round(tip.y, 1),
          w: round(tip.w, 1),
          h: round(tip.h, 1),
          right: round(tip.right, 1),
          bottom: round(tip.bottom, 1),
          outLeft: round(outLeft, 1),
          outRight: round(outRight, 1),
          outTop: round(outTop, 1),
          outBottom: round(outBottom, 1),
          maxOut: round(maxOut, 1),
        };
      });
      const ok = worstOut <= 1;
      const tipSummary = measuredTips
        .map(
          (tip) =>
            "[" +
            tip.x +
            "," +
            tip.y +
            " → " +
            tip.right +
            "," +
            tip.bottom +
            "] 越界 " +
            tip.maxOut +
            "px（L=" +
            tip.outLeft +
            " R=" +
            tip.outRight +
            " T=" +
            tip.outTop +
            " B=" +
            tip.outBottom +
            "）",
        )
        .join("；");
      t.check(
        "tooltip." + slug(label.key),
        ok,
        "悬停「" +
          (label.text || label.key) +
          "」触发 " +
          measuredTips.length +
          " 个可见 Tooltip，视口 " +
          data.vw +
          "×" +
          data.vh +
          "：" +
          tipSummary,
        { label, viewport: { width: data.vw, height: data.vh }, tips: measuredTips },
      );
    }
    t.check(
      "at-least-one-tooltip",
      opened > 0,
      opened > 0 ? "已触发 " + opened + " 个参数提示 Tooltip" : "悬停参数标签后未出现任何可见 [role=tooltip]",
      { labelsTried: Math.min(labels.length, 10), opened },
    );
    await session.page.mouse.move(2, 2);
  });
}

async function runShortViewportGroups(session) {
  const viewport = VIEWPORTS.short;
  const pagePath = "/playground";
  await gotoPath(session, pagePath, viewport);
  await session.page.waitForTimeout(400);
  const meta = { viewport, page: pagePath + " · 选择公开模型弹窗" };

  await group("short.model-dialog", meta, async (t) => {
    let trigger = session.page.locator('button[title="选择公开模型与思考等级"]').filter({ visible: true }).first();
    if ((await trigger.count()) === 0) {
      trigger = session.page
        .locator('[data-slot="playground-chat"] button')
        .filter({ hasText: /选择模型|选择公开模型/ })
        .filter({ visible: true })
        .first();
    }
    if ((await trigger.count()) === 0) {
      t.check("open", false, "找不到打开模型选择弹窗的入口按钮", {});
      return;
    }
    await trigger.click();
    const dialogLocator = session.page.locator('[role="dialog"]').filter({ visible: true }).first();
    await dialogLocator.waitFor({ state: "visible", timeout: 8000 });
    await session.page
      .waitForFunction(
        () => {
          const dialog = document.querySelector('[data-layer="modal"][role="dialog"], [role="dialog"]');
          if (!dialog) return false;
          const list = dialog.querySelector('[data-slot="model-dialog-list"]');
          if (!list) return true;
          return !list.querySelector('[data-slot="model-dialog-loading"]');
        },
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
    await session.page.waitForTimeout(250);

    const state = await session.page.evaluate(measureModelDialogInPage);
    if (!state.found) {
      t.check("found", false, "找不到可见的模型选择弹窗", {});
      return;
    }
    const fits =
      state.dialog.height <= state.dialog.vh + 1 &&
      state.dialog.top >= -1 &&
      state.dialog.bottom <= state.dialog.vh + 1;
    t.check(
      "fits-viewport",
      fits,
      "弹窗高 " +
        round(state.dialog.height, 1) +
        "px，top=" +
        round(state.dialog.top, 1) +
        "，bottom=" +
        round(state.dialog.bottom, 1) +
        "，视口高 " +
        state.dialog.vh +
        "px",
      { dialog: state.dialog },
    );

    const contentClipped =
      (state.dialog.overflowY === "hidden" || state.dialog.overflowY === "clip") &&
      state.dialog.scrollHeight > state.dialog.clientHeight + 1;
    t.check(
      "content-not-permanently-clipped",
      !contentClipped,
      contentClipped
        ? "弹窗 overflowY=" +
          state.dialog.overflowY +
          " 且 scrollHeight=" +
          state.dialog.scrollHeight +
          " > clientHeight=" +
          state.dialog.clientHeight +
          "，底部内容被永久裁掉"
        : "弹窗内容未被 overflow hidden/clip 永久裁掉（scrollHeight=" +
          state.dialog.scrollHeight +
          "，clientHeight=" +
          state.dialog.clientHeight +
          "，overflowY=" +
          state.dialog.overflowY +
          "）",
      { dialog: state.dialog, scrolledCount: state.scrolledCount },
    );

    if (!state.last) {
      t.check("last-control-reachable", false, "弹窗中没有可操作控件", { controlCount: state.controlCount });
    } else {
      const last = state.last;
      const reachable =
        last.rect.left >= -1 &&
        last.rect.top >= -1 &&
        last.rect.right <= state.dialog.vw + 1 &&
        last.rect.bottom <= state.dialog.vh + 1 &&
        last.clippedWidth <= 1 &&
        last.clippedHeight <= 1 &&
        last.centerInViewport &&
        last.hit;
      t.check(
        "last-control-reachable",
        reachable,
        "滚到底后最后可操作控件「" +
          (last.text || last.aria || last.tag) +
          "」rect=[" +
          round(last.rect.x, 1) +
          "," +
          round(last.rect.y, 1) +
          " → " +
          round(last.rect.right, 1) +
          "," +
          round(last.rect.bottom, 1) +
          "]，可见区高 " +
          round(last.visibleRect.height, 1) +
          "/" +
          round(last.rect.h, 1) +
          "（被裁 " +
          round(last.clippedHeight, 1) +
          "px），视口 " +
          state.dialog.vw +
          "×" +
          state.dialog.vh +
          (last.centerInViewport ? "" : "，中心不在视口内") +
          (last.hit ? "，中心命中自身" : "，中心未命中自身（最上层 " + (last.topmost ? last.topmost.tag + (last.topmost.slot ? "[" + last.topmost.slot + "]" : "") : "无") + "）"),
        {
          dialog: state.dialog,
          controlCount: state.controlCount,
          scrolledCount: state.scrolledCount,
          last,
        },
      );
    }
    await closeAnyModal(session.page);
  });

  await group("short.confirm-dialog", { viewport, page: "AlertDialog" }, async (t) => {
    let opened = false;
    let source = "";
    let openError = "";
    try {
      await gotoPath(session, "/users", viewport);
      const selectAll = session.page
        .locator('main [role="checkbox"][aria-label="全选当前列表"]')
        .filter({ visible: true })
        .first();
      await selectAll.waitFor({ state: "visible", timeout: 10000 });
      await selectAll.click();
      const batchDelete = session.page.getByRole("button", { name: /批量删除/ }).filter({ visible: true }).first();
      await batchDelete.waitFor({ state: "visible", timeout: 6000 });
      await batchDelete.click();
      await session.page.locator('[role="alertdialog"]').filter({ visible: true }).first().waitFor({ state: "visible", timeout: 5000 });
      opened = true;
      source = "users.batch-delete (强确认)";
    } catch (error) {
      openError = String((error && error.message) || error).slice(0, 300);
      await closeAnyModal(session.page);
    }
    if (!opened) {
      try {
        await gotoPath(session, "/client-keys", viewport);
        const reset = session.page.getByRole("button", { name: /重置/ }).filter({ visible: true }).first();
        await reset.waitFor({ state: "visible", timeout: 10000 });
        await reset.click();
        await session.page.locator('[role="alertdialog"]').filter({ visible: true }).first().waitFor({ state: "visible", timeout: 5000 });
        opened = true;
        source = "client-keys.reset (普通确认)";
        openError = "";
      } catch (error) {
        openError =
          (openError ? openError + "；" : "") + String((error && error.message) || error).slice(0, 300);
      }
    }
    if (!opened) {
      t.skip("open", "找不到可打开的 ConfirmDialog 入口：" + openError, { openError });
      await closeAnyModal(session.page);
      return;
    }
    await session.page.waitForTimeout(250);
    // 强确认（输入短语后才启用确认按钮）：先填确认词，让底部主操作按钮可操作，
    // 再量高度与「底部操作按钮可达」。
    const requireInput = session.page.locator('[data-slot="confirm-dialog-require-input"]').filter({ visible: true }).first();
    if ((await requireInput.count()) > 0) {
      const labelText = await session.page
        .locator('[data-slot="confirm-dialog-require-label"]')
        .first()
        .innerText()
        .catch(() => "");
      const match = /输入「(.+?)」以确认/.exec(labelText);
      if (match) {
        await requireInput.fill(match[1]);
        await session.page.waitForTimeout(150);
      }
    }
    const state = await session.page.evaluate(measureAlertDialogInPage);
    if (!state.found) {
      t.check("found", false, "已点击确认入口但找不到 [role=alertdialog]", { source });
      return;
    }
    const fits =
      state.dialog.height <= state.dialog.vh + 1 &&
      state.dialog.top >= -1 &&
      state.dialog.bottom <= state.dialog.vh + 1;
    t.check(
      "fits-viewport",
      fits,
      "ConfirmDialog（" +
        source +
        "）高 " +
        round(state.dialog.height, 1) +
        "px，top=" +
        round(state.dialog.top, 1) +
        "，bottom=" +
        round(state.dialog.bottom, 1) +
        "，视口高 " +
        state.dialog.vh +
        "px",
      { source, dialog: state.dialog },
    );
    const actions = state.buttons;
    if (actions.length === 0) {
      t.check("actions-reachable", false, "ConfirmDialog 中找不到底部操作按钮", { source, state });
    } else {
      const ok = actions.every(
        (button) =>
          button.rect.left >= -1 &&
          button.rect.top >= -1 &&
          button.rect.right <= state.dialog.vw + 1 &&
          button.rect.bottom <= state.dialog.vh + 1 &&
          button.clippedWidth <= 1 &&
          button.clippedHeight <= 1 &&
          button.inViewportCenter &&
          button.hit,
      );
      t.check(
        "actions-reachable",
        ok,
        "底部操作按钮 " +
          actions
            .map(
              (button) =>
                "「" +
                button.text +
                "」rect=[" +
                round(button.rect.x, 1) +
                "," +
                round(button.rect.y, 1) +
                " → " +
                round(button.rect.right, 1) +
                "," +
                round(button.rect.bottom, 1) +
                "] 裁切 " +
                round(button.clippedWidth, 1) +
                "/" +
                round(button.clippedHeight, 1) +
                "px，" +
                (button.hit ? "命中自身" : "未命中（最上层 " + (button.topmost ? button.topmost.tag + (button.topmost.slot ? "[" + button.topmost.slot + "]" : "") : "无") + "）"),
            )
            .join("；"),
        { source, dialog: state.dialog, buttons: actions },
      );
    }
    await session.page.keyboard.press("Escape").catch(() => {});
    await waitModalGone(session.page, 1500);
  });
}

async function runLedgerShortGroup(session) {
  const viewport = { width: 390, height: 400 };
  const meta = { viewport, page: "/users · 余额流水抽屉（内部平台）" };
  // 390 宽度下「流水」入口按设计收起（sm 起显示），所以先在 640×500 打开，再缩到 390×400 验收。
  await gotoPath(session, "/users", { width: 640, height: 500 });
  await group("short.ledger-drawer@390x400", meta, async (t) => {
    const row = session.page
      .locator("main table tbody tr")
      .filter({ hasText: "内部平台" })
      .filter({ hasNotText: "财务对账" })
      .filter({ has: session.page.locator('button[aria-label="流水"]') })
      .first();
    if ((await row.count()) === 0) {
      t.check("open", false, "用户列表找不到「内部平台」行的「流水」按钮（640×500 入口）", {});
      return;
    }
    const trigger = row.locator('button[aria-label="流水"]').first();
    await trigger.waitFor({ state: "visible", timeout: 10000 });
    await trigger.click();
    await session.page
      .locator('[role="dialog"]')
      .filter({ visible: true })
      .first()
      .waitFor({ state: "visible", timeout: 8000 });
    await session.page
      .waitForFunction(
        () => {
          const dialogs = [...document.querySelectorAll('[role="dialog"]')];
          const dialog = dialogs.find((el) => {
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 100 && r.height > 100;
          });
          if (!dialog) return false;
          const pagination =
            dialog.querySelector('[data-slot="pagination"]') || dialog.querySelector('nav[aria-label="分页"]');
          return Boolean(pagination && dialog.querySelectorAll("table tbody tr").length > 0);
        },
        null,
        { timeout: 10000 },
      )
      .catch(() => {});
    await session.page.setViewportSize(viewport);
    await session.page.waitForTimeout(450);

    const state = await session.page.evaluate(measureLedgerDrawerInPage);
    if (!state.found || !state.pagination) {
      t.check("pagination-in-viewport", false, "余额流水抽屉中找不到分页条，无法验证短视口布局", state);
      return;
    }
    const pag = state.pagination;
    const paginationInViewport =
      pag.rect.left >= -1 &&
      pag.rect.top >= -1 &&
      pag.rect.right <= state.vw + 1 &&
      pag.rect.bottom <= state.vh + 1;
    t.check(
      "pagination-in-viewport",
      paginationInViewport,
      "余额流水抽屉分页条 rect=[" +
        round(pag.rect.left, 1) +
        "," +
        round(pag.rect.top, 1) +
        " → " +
        round(pag.rect.right, 1) +
        "," +
        round(pag.bottom, 1) +
        "]，视口高 " +
        state.vh +
        "px（要求分页条底边 <= 视口高）",
      { pagination: pag, dialog: state.dialog, viewport: { width: state.vw, height: state.vh } },
    );

    const scroll = state.scroll;
    const scrollOk = Boolean(
      scroll &&
        scroll.containsTable &&
        scroll.surplus > 2 &&
        scroll.rect.bottom <= pag.rect.top + 1,
    );
    t.check(
      "table-internal-scroll",
      scrollOk,
      scroll
        ? "表体内部滚动区 rect=[" +
          round(scroll.rect.left, 1) +
          "," +
          round(scroll.top, 1) +
          " → " +
          round(scroll.rect.right, 1) +
          "," +
          round(scroll.bottom, 1) +
          "] scrollHeight=" +
          scroll.scrollHeight +
          " / clientHeight=" +
          scroll.clientHeight +
          "（可滚余量 " +
          round(scroll.surplus, 1) +
          "px），分页条顶边=" +
          round(pag.rect.top, 1) +
          "（要求表体有内部纵向滚动且不压分页）"
        : "余额流水抽屉中找不到包含表格的内部纵向滚动容器",
      { scroll, pagination: pag, rows: state.rows },
    );

    const next = state.next;
    const buttonHit = Boolean(next && next.inViewportCenter && next.hit);
    t.check(
      "pagination-button-hit",
      buttonHit,
      next
        ? "「下一页」按钮中心 (" +
          round(next.cx, 1) +
          "," +
          round(next.cy, 1) +
          ") " +
          (next.inViewportCenter ? "在视口内" : "不在视口内") +
          "，最上层为 " +
          (next.topmost
            ? next.topmost.tag +
              (next.topmost.slot ? "[" + next.topmost.slot + "]" : "") +
              (next.topmost.aria ? "(" + next.topmost.aria + ")" : "")
            : "无") +
          (next.hit ? "（命中按钮）" : "（未命中按钮）")
        : "分页条中找不到「下一页」按钮",
      { next, pagination: pag },
    );

    let after = null;
    if (next && !next.disabled && next.inViewportCenter) {
      await session.page.mouse.click(next.cx, next.cy).catch(() => {});
      await session.page.waitForTimeout(650);
      after = await session.page.evaluate(readLedgerPageStateInPage);
    }
    const changed = Boolean(after && (after.pageText !== pag.text || after.rows !== state.rows));
    const operable = Boolean(next && buttonHit && (next.disabled ? true : changed));
    t.check(
      "pagination-click",
      operable,
      next
        ? next.disabled
          ? "分页只有一页（「下一页」禁用），按钮中心命中自身，视为可点"
          : "点击「下一页」后页面状态" +
            (changed ? "已变化" : "未变化") +
            "：分页文案「" +
            (after ? after.pageText : pag.text) +
            "」，表格行数 " +
            state.rows +
            " → " +
            (after ? after.rows : "未读取")
        : "分页条中找不到「下一页」按钮，无法验证翻页",
      { before: { pageText: pag.text, rows: state.rows }, after, next },
    );
  });
  await closeAnyModal(session.page);
}

async function runAuditDetailDrawerGroup(session) {
  const viewport = VIEWPORTS.desktop;
  const meta = { viewport, page: "/audits · 审计详情抽屉" };
  await gotoPath(session, "/audits", viewport);
  await group("audit.detail-drawer", meta, async (t) => {
    let trigger = session.page.locator('main button[aria-label="详情"]').filter({ visible: true }).first();
    if ((await trigger.count()) === 0) {
      trigger = session.page
        .locator("main button")
        .filter({ hasText: /^详情$/ })
        .filter({ visible: true })
        .first();
    }
    if ((await trigger.count()) === 0) {
      t.check("open", false, "审计日志列表找不到「详情」按钮", {});
      return;
    }
    await trigger.click();
    await session.page
      .locator('[role="dialog"]')
      .filter({ visible: true })
      .first()
      .waitFor({ state: "visible", timeout: 8000 });
    await session.page.waitForTimeout(500);
    const state = await session.page.evaluate(measureAuditDetailDrawerInPage);
    if (!state.found) {
      t.check("padding-zero", false, "点击「详情」后找不到 [data-layer=modal] 审计详情抽屉", state);
      return;
    }
    const paddingValues = Object.values(state.dialog.padding);
    const paddingZero = paddingValues.every((value) => value <= 0.5);
    t.check(
      "padding-zero",
      paddingZero,
      "[data-layer=modal] 计算 padding=[" +
        ["top", "right", "bottom", "left"]
          .map((side) => side + ":" + round(state.dialog.padding[side], 1) + "px")
          .join(" ") +
        "]（要求全为 0，消除双 padding）",
      { dialog: state.dialog },
    );
    const headerPaddingRight = state.header ? state.header.paddingRight : null;
    const headerRightOk = headerPaddingRight !== null && headerPaddingRight >= 48;
    t.check(
      "header-right-padding",
      headerRightOk,
      state.header
        ? "header 计算 paddingRight=" +
          round(headerPaddingRight, 1) +
          "px（要求 >=48px，给关闭按钮留出空间；header padding=" +
          state.header.padding +
          "）"
        : "审计详情抽屉中找不到 header（标题元素的容器）",
      { header: state.header, title: state.title },
    );
    if (!state.close) {
      t.check("close-hit", false, "审计详情抽屉中找不到关闭按钮（关闭语义/sr-only）", state);
      await closeAnyModal(session.page);
      return;
    }
    const hitOk = state.close.hit && state.close.inViewport;
    t.check(
      "close-hit",
      hitOk,
      "关闭按钮中心 (" +
        round(state.close.cx, 1) +
        "," +
        round(state.close.cy, 1) +
        ") " +
        (state.close.inViewport ? "在视口内" : "不在视口内") +
        "，最上层为 " +
        (state.close.topmost
          ? state.close.topmost.tag + (state.close.topmost.slot ? "[" + state.close.topmost.slot + "]" : "")
          : "无") +
        (state.close.hit ? "（命中按钮）" : "（未命中按钮）"),
      { close: state.close },
    );
    await session.page.mouse.click(state.close.cx, state.close.cy).catch(() => {});
    const closed = await waitModalGone(session.page, 2800);
    const remaining = await session.page.evaluate(() => {
      return Array.from(document.querySelectorAll('[role="dialog"]')).filter((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 2 && r.height > 2;
      }).length;
    });
    t.check(
      "close-click-closes",
      closed && remaining === 0,
      closed ? "真实点击关闭按钮中心后审计详情抽屉关闭" : "真实点击后审计详情抽屉仍可见（剩余 " + remaining + " 个）",
      {
        clickPoint: { x: round(state.close.cx, 1), y: round(state.close.cy, 1) },
        hitBeforeClick: state.close.hit,
        closed,
        remaining,
      },
    );
  });
  await closeAnyModal(session.page);
}

async function runGlobalSearchGroup(session) {
  const viewport = VIEWPORTS.desktop;
  const meta = { viewport, page: "/ · 全局搜索" };
  await gotoPath(session, "/", viewport);
  await group("global-search.dialog", meta, async (t) => {
    let trigger = session.page.locator('button[title^="全局搜索"]').filter({ visible: true }).first();
    if ((await trigger.count()) === 0) {
      trigger = session.page
        .locator("button")
        .filter({ hasText: /搜索/ })
        .filter({ visible: true })
        .first();
    }
    if ((await trigger.count()) === 0) {
      t.check("open", false, "顶栏找不到「搜索」/全局搜索按钮", {});
      return;
    }
    await trigger.click();
    await session.page
      .locator('[role="dialog"]')
      .filter({ visible: true })
      .first()
      .waitFor({ state: "visible", timeout: 8000 });
    await session.page.waitForTimeout(450);
    const state = await session.page.evaluate(measureGlobalSearchInPage);
    if (!state.found) {
      t.check("no-default-close", false, "点击顶栏搜索按钮后找不到 [role=dialog] 全局搜索弹窗", state);
      return;
    }
    const noClose = state.closeCount === 0;
    t.check(
      "no-default-close",
      noClose,
      noClose
        ? "全局搜索弹窗内没有默认关闭按钮（X）"
        : "全局搜索弹窗内仍有 " +
          state.closeCount +
          " 个关闭按钮（X）：" +
          state.closes
            .map(
              (button) =>
                "rect=[" +
                round(button.rect.x, 1) +
                "," +
                round(button.rect.y, 1) +
                " → " +
                round(button.rect.right, 1) +
                "," +
                round(button.rect.bottom, 1) +
                "]「" +
                (button.text || button.aria) +
                "」",
            )
            .join("；"),
      { dialog: state.dialog, closes: state.closes },
    );
    const point = state.point;
    const hitOk = Boolean(state.input && point && point.inViewport && point.insideInput);
    t.check(
      "input-right-center-hit",
      hitOk,
      state.input
        ? "输入框右侧中心点 (" +
          round(point.x, 1) +
          "," +
          round(point.y, 1) +
          ") " +
          (point.inViewport ? "在视口内" : "不在视口内") +
          "，最上层为 " +
          (point.topmost
            ? point.topmost.tag + (point.topmost.slot ? "[" + point.topmost.slot + "]" : "")
            : "无") +
          (point.insideInput ? "（命中输入框自身）" : "（被遮挡，未命中输入框）") +
          "；输入框 rect=[" +
          round(state.input.rect.left, 1) +
          "," +
          round(state.input.rect.top, 1) +
          " → " +
          round(state.input.rect.right, 1) +
          "," +
          round(state.input.rect.bottom, 1) +
          "]"
        : "全局搜索弹窗中找不到输入框",
      { input: state.input, point },
    );
    await session.page.keyboard.press("Escape").catch(() => {});
    const closed = await waitModalGone(session.page, 2500);
    const remaining = await session.page.evaluate(() => {
      return Array.from(document.querySelectorAll('[role="dialog"]')).filter((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 2 && r.height > 2;
      }).length;
    });
    t.check(
      "esc-closes",
      closed && remaining === 0,
      closed ? "按 Esc 后全局搜索弹窗关闭" : "按 Esc 后全局搜索弹窗仍可见（剩余 " + remaining + " 个）",
      { closed, remaining },
    );
  });
  await closeAnyModal(session.page);
}

async function runLoginShortGroup(page) {
  const meta = { viewport: VIEWPORTS.short, page: "/login · 未登录错误提示" };
  await group("login.notice-short@667x375", meta, async (t) => {
    const username = page.locator("#login-username").filter({ visible: true }).first();
    const password = page.locator("#login-password").filter({ visible: true }).first();
    const submit = page.locator('button[type="submit"]').filter({ visible: true }).first();
    if ((await username.count()) === 0 || (await password.count()) === 0 || (await submit.count()) === 0) {
      t.check("notice-visible", false, "登录页找不到用户名/密码输入框或提交按钮", {});
      return;
    }
    await username.fill(ADMIN_CRED.user);
    await password.fill(ADMIN_CRED.pass + "-wrong");
    await submit.click();
    await page.waitForSelector('[data-slot="login-notice"]', { state: "visible", timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(400);
    const state = await page.evaluate(measureLoginShortInPage);
    if (!state.found || !state.notice || !state.notice.banner) {
      t.check("notice-visible", false, "提交错误口令后未出现可见的 [data-slot=login-notice] 提示条", state);
      return;
    }
    const noticeVisible = Boolean(
      state.notice.banner.w > 1 &&
        state.notice.banner.h > 1 &&
        state.notice.text.length > 0 &&
        state.notice.tone === "danger",
    );
    t.check(
      "notice-visible",
      noticeVisible,
      noticeVisible
        ? "错误口令提交后 danger 提示可见：「" +
          state.notice.text +
          "」rect=[" +
          round(state.notice.banner.left, 1) +
          "," +
          round(state.notice.banner.top, 1) +
          " → " +
          round(state.notice.banner.right, 1) +
          "," +
          round(state.notice.banner.bottom, 1) +
          "]"
        : "错误口令提交后提示条不可见或不是 danger 提示（tone=" +
          state.notice.tone +
          "，text=" +
          JSON.stringify(state.notice.text) +
          "）",
      { notice: state.notice, viewport: { width: state.vw, height: state.vh } },
    );
    const targets = [
      ["title", "登录标题"],
      ["username", "用户名输入框"],
      ["password", "密码输入框"],
      ["theme", "主题切换器"],
    ];
    for (const [key, label] of targets) {
      if (!state.targets[key]) {
        t.check("no-overlap-" + key, false, "登录页找不到" + label + "，无法验证与提示条无重叠", state);
        continue;
      }
      const overlap = state.overlaps[key] || { w: 0, h: 0, area: 0 };
      const ok = overlap.area <= 1;
      t.check(
        "no-overlap-" + key,
        ok,
        ok
          ? label + "与提示条无重叠（交集 " + round(overlap.area, 1) + "px²）"
          : label +
            "与提示条重叠 " +
            round(overlap.area, 1) +
            "px²（交集 " +
            round(overlap.w, 1) +
            "×" +
            round(overlap.h, 1) +
            "px，要求交集面积 <=1px²）",
        { notice: state.notice.banner, target: state.targets[key], overlap },
      );
    }
  });
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

function resolveWebRoot() {
  const webRoot = path.resolve(WEB_ROOT_FLAG || WEB_ROOT_DEFAULT);
  const nested = path.join(webRoot, "dist");
  if (fs.existsSync(path.join(nested, "index.html"))) return { webRoot, distDir: nested };
  if (fs.existsSync(path.join(webRoot, "index.html"))) return { webRoot, distDir: webRoot };
  return { webRoot, distDir: nested };
}

function writeReport(meta) {
  const failed = results.filter((item) => item.status === "fail");
  const skipped = results.filter((item) => item.status === "skip");
  const passed = results.filter((item) => item.status === "pass");
  const lines = [
    "# UI 布局几何回归验收",
    "",
    "- 时间：" + meta.startedAt + "（耗时 " + meta.elapsedMs + "ms）",
    "- 站点：" + (meta.base || "（未启动）"),
    "- 构建产物：" + meta.distDir,
    "- 浏览器 channel：" + (meta.channel || "默认（playwright chromium / 本机 Edge / Chrome）"),
    "- 结果：" + passed.length + " PASS / " + failed.length + " FAIL / " + skipped.length + " SKIP（共 " + results.length + " 条断言）",
    "",
    "| 断言 | 状态 | 视口 | 页面 | 说明 | 证据 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...results.map(
      (item) =>
        "| " +
        item.id +
        " | " +
        item.status +
        " | " +
        (item.viewport || "") +
        " | " +
        String(item.page || "").replace(/\|/g, "\\|") +
        " | " +
        String(item.detail || "").replace(/\|/g, "\\|").replace(/\n/g, " ") +
        " | " +
        (item.evidence || "") +
        " |",
    ),
    "",
  ];
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "report.md"), lines.join("\n"), "utf8");
  fs.writeFileSync(
    path.join(OUT, "report.json"),
    JSON.stringify(
      {
        ...meta,
        summary: { pass: passed.length, fail: failed.length, skip: skipped.length, total: results.length },
        results,
      },
      null,
      2,
    ),
    "utf8",
  );
}

async function main() {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  fs.mkdirSync(OUT, { recursive: true });

  const runtimeTemp = path.join(ROOT, ".scratch", "tmp", "fix-regression", "run-" + RUN_STAMP + "-" + process.pid);
  fs.mkdirSync(runtimeTemp, { recursive: true });
  const childEnv = isolatedChildEnv(runtimeTemp);
  for (const key of ["TEMP", "TMP", "TMPDIR"]) process.env[key] = childEnv[key];

  let base = BASE_URL_FLAG;
  let isolatedSite = null;
  let browser = null;
  let session = null;
  let meta = {
    startedAt,
    elapsedMs: 0,
    base: base || "",
    distDir: "",
    channel: CHANNEL,
    webRoot: "",
  };

  try {
    const { webRoot, distDir } = resolveWebRoot();
    meta.webRoot = webRoot;
    meta.distDir = distDir;

    const playwright = await loadPlaywright();
    if (!playwright) {
      throw Object.assign(new Error("未找到 playwright / playwright-core（先在 web 目录 npm install）"), { env: true });
    }

    if (!base) {
      if (!fs.existsSync(path.join(distDir, "index.html"))) {
        throw Object.assign(
          new Error(
            "构建产物不存在：" +
              distDir +
              "/index.html（请先 cd web && npx vite build，或用 --web-root 指向包含 dist/ 的目录）",
          ),
          { env: true },
        );
      }
      const apiPort = await freePort();
      const webPort = await freePort(apiPort + 1, apiPort + 200);
      isolatedSite = createIsolatedSite({
        apiRoot: API_ROOT,
        webRoot,
        distDir,
        apiPort,
        webPort,
        outDir: path.join(runtimeTemp, "site"),
        dbName: "ui-layout-regression.db",
        secretKey: randomBytes(24).toString("hex"),
        adminCred: ADMIN_CRED,
      });
      try {
        base = await isolatedSite.start();
      } catch (error) {
        throw Object.assign(new Error("隔离站点启动失败：" + String((error && error.message) || error)), { env: true });
      }
      meta.base = base;
      console.log("隔离站点已起：" + base + "（构建产物 " + distDir + "）");
    } else {
      console.log("复用显式目标站点：" + base);
    }

    let launched;
    try {
      launched = await launchBrowser(playwright, { channel: CHANNEL, headed: HEADED });
      browser = launched.browser;
    } catch (error) {
      throw Object.assign(new Error("浏览器启动失败：" + String((error && error.message) || error)), { env: true });
    }

    // 登录页矮视口错误提示必须在未登录的独立 context 里先跑，避免共享已登录 cookie。
    const loginShortContext = await browser.newContext({
      viewport: VIEWPORTS.short,
      locale: "zh-CN",
      baseURL: base,
    });
    try {
      const loginShortPage = await loginShortContext.newPage();
      loginShortPage.setDefaultTimeout(15000);
      await loginShortPage.goto(base + "/login", { waitUntil: "domcontentloaded", timeout: 30000 });
      await settle(loginShortPage, { quietMs: 400 });
      await runLoginShortGroup(loginShortPage);
    } finally {
      await loginShortContext.close().catch(() => {});
    }

    session = await openSession(browser, { base, apiBase: base, role: "admin", outDir: OUT });
    activePage = session.page;
    const outcome = await session.login(ADMIN_CRED);
    if (!outcome.ok) {
      throw Object.assign(new Error("登录失败：" + outcome.message), { env: true });
    }

    // 1. 弹窗几何：/client-keys 新建密钥 + /users 充值（含 textarea），1440 与 390 两档。
    for (const [viewportKey, viewport] of Object.entries({ desktop: VIEWPORTS.desktop, mobile: VIEWPORTS.mobile })) {
      await runDialogGroup(session, {
        id: "dialog.client-keys@" + viewportKey,
        pagePath: "/client-keys",
        openDialog: openClientKeysDialog,
        viewport,
        label: "新建连接密钥弹窗",
      });
      await runDialogGroup(session, {
        id: "dialog.users-topup@" + viewportKey,
        pagePath: "/users",
        openDialog: openTopupDialog,
        viewport,
        label: "充值弹窗（含 Textarea rows=2）",
      });
    }

    // 2. 文本域：充值备注 rows=2；/playground 系统提示词 rows=3。
    for (const [viewportKey, viewport] of Object.entries({ desktop: VIEWPORTS.desktop, mobile: VIEWPORTS.mobile })) {
      await runTextareaGroup(session, {
        id: "textarea.topup-note@" + viewportKey,
        pagePath: "/users",
        selector: "#topup-note",
        openDialog: openTopupDialog,
        viewport,
        label: "充值弹窗 · Textarea rows=2",
      });
      await runTextareaGroup(session, {
        id: "textarea.playground-system@" + viewportKey,
        pagePath: "/playground",
        selector: "#playground-system",
        openDialog: null,
        viewport,
        label: "参数面板 · 系统提示词 rows=3",
      });
    }

    // 3. 表格吸顶表头 + 横向可达 + 页面无横向溢出（用 window=7d 保证种子有足够行数）。
    await runLogsTableGroup(session);

    // 4. 抽屉 / 移动导航关闭可操作。
    await runDrawerGroup(session);

    // 5. 390x844 模型试验：发送按钮不被裁剪 + 参数 Tooltip 不出视口。
    await runPlaygroundMobileGroup(session);

    // 6. 667x375 短视口：模型选择弹窗与 AlertDialog。
    await runShortViewportGroups(session);

    // 7. 余额流水抽屉短视口（640x500 打开，缩到 390x400 验收分页与表体内部滚动）。
    await runLedgerShortGroup(session);

    // 8. 审计详情抽屉：消除双 padding、header 右内边距给关闭按钮让位。
    await runAuditDetailDrawerGroup(session);

    // 9. 全局搜索：无默认关闭按钮（X），输入框右侧不被遮挡，Esc 可关闭。
    await runGlobalSearchGroup(session);
  } catch (error) {
    const envError = Boolean(error && error.env);
    if (envError) {
      console.error("环境未就绪：" + String((error && error.message) || error));
      meta.elapsedMs = Date.now() - startedMs;
      try {
        writeReport(meta);
      } catch {
        // 证据写入失败不掩盖环境错误
      }
      process.exitCode = 2;
      return;
    }
    console.error("脚本执行失败：" + String((error && error.stack) || error));
    pushResult({
      id: "run.error",
      name: "run",
      group: "run",
      viewport: "",
      page: "",
      status: "fail",
      detail: String((error && error.message) || error),
      measured: { stack: String((error && error.stack) || error).slice(0, 1600) },
    });
  } finally {
    if (session) await session.close().catch(() => {});
    activePage = null;
    if (browser) await browser.close().catch(() => {});
    if (isolatedSite) isolatedSite.stop();
    try {
      fs.rmSync(runtimeTemp, { recursive: true, force: true });
    } catch {
      // 临时目录清理失败不影响验收结果
    }
  }

  meta.elapsedMs = Date.now() - startedMs;
  meta.channel = CHANNEL;
  writeReport(meta);
  const failed = results.filter((item) => item.status === "fail");
  const skipped = results.filter((item) => item.status === "skip");
  const passed = results.filter((item) => item.status === "pass");
  console.log("");
  console.log(passed.length + " PASS / " + failed.length + " FAIL / " + skipped.length + " SKIP（共 " + results.length + " 条断言，耗时 " + meta.elapsedMs + "ms）");
  console.log("证据：" + rel(path.join(OUT, "report.md")));
  if (failed.length > 0) {
    console.error("未通过的断言：");
    for (const item of failed) console.error("- " + item.id + " [" + item.viewport + " " + item.page + "]：" + item.detail);
  }
  if (skipped.length > 0) {
    console.error("未覆盖（SKIP，不计入 PASS）：");
    for (const item of skipped) console.error("- " + item.id + " [" + item.viewport + " " + item.page + "]：" + item.detail);
  }
  process.exitCode = failed.length > 0 || skipped.length > 0 ? 1 : 0;
}

await main();
