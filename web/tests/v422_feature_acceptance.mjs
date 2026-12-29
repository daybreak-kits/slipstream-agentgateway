#!/usr/bin/env node
/**
 * v4.2.2 本次功能与关键整改的真实浏览器验收（仅自起隔离站点，不指向共享 pre）。
 * 覆盖：成员槽位拖动（鼠标/键盘/触控）、手动保存才 PATCH、策略三卡铺满、
 * 看板零词元分流真实响应、费用图例位于维度同行，以及粗指针手柄热区。
 * 用法：node web/tests/v422_feature_acceptance.mjs [--channel msedge]
 */
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { startIsolatedSite } from "./lib/isolated_site.mjs";
import { loadPlaywright, launchBrowser, login, stamp } from "./lib/cli.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const ROOT = path.resolve(WEB, "..");
const OUT = path.join(HERE, ".logs", "v422-feature", stamp());
fs.mkdirSync(OUT, { recursive: true });
const channel = process.argv.includes("--channel") ? process.argv[process.argv.indexOf("--channel") + 1] : "msedge";
const results = [];
const evidence = {};
const assert = (value, message) => { if (!value) throw new Error(message); };
const round = (value) => Math.round(value * 100) / 100;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function test(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: "PASS", detail });
    console.log("PASS", name, typeof detail === "string" ? detail : JSON.stringify(detail));
  } catch (error) {
    const detail = String(error?.stack || error);
    results.push({ name, status: "FAIL", detail });
    console.log("FAIL", name, detail);
  }
}
const rowsOf = (page) => page.locator('[data-slot="member-row"]').evaluateAll((rows) => rows.map((row) => ({
  id: row.getAttribute("data-upstream-model-id"),
  priority: row.querySelector('input[aria-label="优先级"]')?.value,
  weight: row.querySelector('input[aria-label="权重"]')?.value,
  when: [...row.querySelectorAll('input')].find((input) => !["优先级", "权重"].includes(input.getAttribute("aria-label") ?? ""))?.value ?? "",
})));
async function api(page, url) {
  return await page.evaluate(async (target) => {
    const response = await fetch(target);
    if (!response.ok) throw new Error(target + " -> " + response.status);
    return await response.json();
  }, url);
}

let site;
let browser;
try {
  site = await startIsolatedSite({ apiRoot: path.join(ROOT, "api"), distDir: path.join(WEB, "dist"), outDir: OUT, seedDemo: true, label: "v422-feature" });
  browser = (await launchBrowser(await loadPlaywright(), { channel })).browser;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await context.newPage();
  const signedIn = await login(page, { user: "admin", pass: "admin" }, { baseUrl: site.baseUrl });
  assert(signedIn.ok, "隔离站点登录失败：" + signedIn.message);
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(String(error?.message || error)));
  page.on("console", (message) => { if (message.type() === "error") browserErrors.push(message.text()); });
  const models = (await api(page, "/api/v1/public-models")).items;
  const qwen = models.find((item) => !item.auto_generated && item.name === "qwen-max");
  const glm = models.find((item) => !item.auto_generated && item.name === "glm-5.3");
  assert(qwen?.routing_mode === "weighted" && qwen.targets.length === 2, "种子缺少两成员加权模型 qwen-max");
  assert(glm?.routing_mode === "failover" && glm.targets.length === 3, "种子缺少三成员故障转移模型 glm-5.3");
  const t32 = qwen.targets.find((item) => item.upstream_model_name === "qwen2.5-32b");
  const t72 = qwen.targets.find((item) => item.upstream_model_name === "qwen2.5-72b");
  assert(t32 && t72, "qwen-max 种子成员名称变化");
  // 同优先级行的落库次序由 target.id 稳定排序；随机 id 次序不预设，以实际首屏为准。
  let baseline;
  let swapped;
  const only = (rows) => rows.map(({ id, priority, weight }) => ({ id, priority, weight }));
  const pageUrl = (id) => site.baseUrl + "/models/public/" + id;

  await test("鼠标真实拖动：进入目标槽继承对方整组策略，松手只改草稿", async () => {
    await page.goto(pageUrl(qwen.id), { waitUntil: "domcontentloaded" });
    const rows = page.locator('[data-slot="member-row"]');
    await rows.first().waitFor({ state: "visible" });
    const initial = only(await rowsOf(page));
    assert(initial.length === 2 && new Set(initial.map((x) => x.id)).size === 2 && new Set(initial.map((x) => x.id)).has(t32.upstream_model_id) && new Set(initial.map((x) => x.id)).has(t72.upstream_model_id), "初始成员与种子不符：" + JSON.stringify(initial));
    assert(new Set(initial.map((x) => x.weight)).size === 2, "初始两槽权重应有区分：" + JSON.stringify(initial));
    baseline = initial;
    swapped = [
      { ...initial[1], priority: initial[0].priority, weight: initial[0].weight },
      { ...initial[0], priority: initial[1].priority, weight: initial[1].weight },
    ];
    const writes = [];
    const listener = (request) => {
      if (request.method() !== "GET" && request.url().includes("/api/v1/public-models/" + qwen.id)) writes.push({ method: request.method(), body: request.postData() });
    };
    page.on("request", listener);
    const handles = page.locator('[data-slot="member-row-drag"]');
    await handles.nth(1).scrollIntoViewIfNeeded();
    const source = await handles.nth(1).boundingBox();
    const target = await rows.nth(0).boundingBox();
    assert(source && target, "找不到拖动手柄或目标行边界");
    const sx = source.x + source.width / 2, sy = source.y + source.height / 2;
    const tx = target.x + target.width / 2, ty = target.y + target.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx, sy - 12, { steps: 3 });
    await sleep(80);
    assert(await rows.nth(1).getAttribute("data-dragging") === "true", "移动超过阈值后源行没有拖动态");
    await page.mouse.move(tx, ty, { steps: 10 });
    await sleep(100);
    assert(await rows.nth(0).getAttribute("data-drop-target") === "true", "命中首行后没有投放目标描边态");
    await page.screenshot({ path: path.join(OUT, "mouse-drag-active.png") });
    await page.mouse.up();
    await sleep(180);
    const after = only(await rowsOf(page));
    assert(JSON.stringify(after) === JSON.stringify(swapped), "拖动后槽位/权重不符：" + JSON.stringify(after));
    assert(writes.length === 0, "松手不得写服务端，却看到：" + JSON.stringify(writes));
    assert((await page.locator('[data-slot="member-drag-status"]').innerText()).includes("已将"), "未播报对换结果");
    assert((await page.locator('[data-slot="dirty-summary"]').innerText()).includes("未保存"), "对换后整页未进入未保存草稿态");
    await page.locator('[data-slot="member-chip-flow"]').screenshot({ path: path.join(OUT, "mouse-drag-draft.png") });
    const save = page.getByRole("button", { name: "保存", exact: true });
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.request().method() === "PATCH" && res.url().includes("/api/v1/public-models/" + qwen.id)),
      save.click(),
    ]);
    assert(response.status() === 200, "保存返回 " + response.status());
    const savedRow = await response.json();
    assert(writes.length === 1 && writes[0].method === "PATCH", "点击保存应只发一次 PATCH：" + JSON.stringify(writes));
    const body = JSON.parse(writes[0].body);
    assert(body.targets[0].upstream_model_id === initial[1].id && body.targets[0].weight === Number(initial[0].weight), "PATCH 首位应承接拖入成员的优先级/权重：" + JSON.stringify({ initial, payload: body.targets }));
    assert(body.targets[1].upstream_model_id === initial[0].id && body.targets[1].weight === Number(initial[1].weight), "PATCH 次位应为移出成员接任原末位策略：" + JSON.stringify({ initial, payload: body.targets }));
    await page.reload({ waitUntil: "domcontentloaded" });
    await rows.first().waitFor({ state: "visible" });
    const reloaded = only(await rowsOf(page));
    assert(JSON.stringify(reloaded) === JSON.stringify(swapped), "刷新后持久化顺序不符：baseline=" + JSON.stringify({ baseline, t32: t32.upstream_model_id, t72: t72.upstream_model_id, swapped }) + " saved=" + JSON.stringify(savedRow.targets?.map((t) => ({ id: t.upstream_model_id, weight: t.weight, priority: t.priority, targetId: t.id }))) + " reloaded=" + JSON.stringify(reloaded));
    assert((await page.locator('[data-slot="dirty-summary"]').innerText()).includes("所有修改已保存"), "保存并刷新后仍有脏态");
    page.off("request", listener);
    evidence.mouse = { before: baseline, after: swapped, patch: body.targets, writes: writes.length };
    return "D→A 后 " + after[0].weight + "/" + after[1].weight + " 权重留槽；松手 PATCH=0，点击保存 PATCH=1，刷新保持";
  });

  await test("键盘拖动：ArrowUp/Down 对换相邻成员、焦点跟人、边界播报且不写服务端", async () => {
    await page.goto(pageUrl(glm.id), { waitUntil: "domcontentloaded" });
    const rows = page.locator('[data-slot="member-row"]');
    await rows.first().waitFor({ state: "visible" });
    const before = only(await rowsOf(page));
    const [A, B, C] = before.map((item) => item.id);
    assert(before.length === 3 && before.every((item, i) => item.priority === String(i + 1)), "glm-5.3 种子优先级变化：" + JSON.stringify(before));
    const writes = [];
    const listener = (request) => { if (request.method() !== "GET" && request.url().includes("/api/v1/public-models/" + glm.id)) writes.push(request.method()); };
    page.on("request", listener);
    const handles = page.locator('[data-slot="member-row-drag"]');
    await handles.first().focus();
    await page.keyboard.press("ArrowDown");
    await sleep(80);
    let now = only(await rowsOf(page));
    assert(JSON.stringify(now.map((x) => x.id)) === JSON.stringify([B, A, C]), "ArrowDown 后顺序不符：" + JSON.stringify(now));
    assert(now[0].priority === before[0].priority && now[1].priority === before[1].priority && now[2].priority === before[2].priority, "优先级配置没有留在槽位：" + JSON.stringify(now));
    let notice = await page.locator('[data-slot="member-drag-status"]').innerText();
    assert(notice.includes("已将") && notice.includes("第 2 位") && notice.includes("优先级 2"), "读屏播报缺少新位置/继承优先级：" + notice);
    let focused = await page.evaluate(() => ({ slot: document.activeElement?.getAttribute("data-slot"), row: document.activeElement?.closest('[data-slot="member-row"]')?.getAttribute("data-upstream-model-id") }));
    assert(focused.slot === "member-row-drag" && focused.row === A, "对换后焦点没有跟随原手柄：" + JSON.stringify(focused));
    await page.locator('[data-slot="member-chip-flow"]').screenshot({ path: path.join(OUT, "keyboard-swapped.png") });
    await page.keyboard.press("ArrowDown");
    await sleep(80);
    now = only(await rowsOf(page));
    assert(JSON.stringify(now.map((x) => x.id)) === JSON.stringify([B, C, A]), "连续 ArrowDown 后顺序不符：" + JSON.stringify(now));
    await page.keyboard.press("ArrowDown");
    await sleep(60);
    notice = await page.locator('[data-slot="member-drag-status"]').innerText();
    assert(notice.includes("已在最后一位") && JSON.stringify(only(await rowsOf(page))) === JSON.stringify(now), "末位边界没有播报或仍改顺序");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await sleep(100);
    assert(JSON.stringify(only(await rowsOf(page))) === JSON.stringify(before), "反向回推两次未恢复原始槽位/优先级");
    assert(writes.length === 0, "键盘操作在未点保存前发出了写请求：" + JSON.stringify(writes));
    page.off("request", listener);
    evidence.keyboard = { before: before.map((x) => x.priority), afterEach: [[B, A, C], [B, C, A]], restored: before.map((x) => x.priority), writes: writes.length };
    return "三次相邻对换+边界稳定+两次回推复原；焦点跟随 A；PATCH=0";
  });

  await test("策略三卡：375/375?/767 单列，768/1024/1280/1920 三列等分并铺满可用行", async () => {
    await page.goto(pageUrl(qwen.id), { waitUntil: "domcontentloaded" });
    const grid = page.locator('[data-slot="strategy-cards"]');
    await grid.waitFor({ state: "visible" });
    const measured = [];
    for (const width of [375, 767, 768, 1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 1100 });
      await sleep(180);
      const box = await grid.evaluate((element) => {
        const rect = (node) => { const b = node.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right }; };
        return { viewport: window.innerWidth, grid: rect(element), section: rect(element.closest('[data-slot="section-card"]')), cards: [...element.querySelectorAll('[data-slot="strategy-card"]')].map(rect) };
      });
      measured.push(box);
      const cards = box.cards;
      assert(cards.length === 3, width + " 应有三张策略卡");
      assert(cards.every((c) => c.x >= box.grid.x - 1 && c.right <= box.grid.right + 1), width + " 策略卡越出网格：" + JSON.stringify(box));
      assert(box.section.width - box.grid.width <= 64 && box.grid.width > box.section.width * 0.89, width + " 策略网格未铺满分区可用行：" + JSON.stringify(box.section) + " grid=" + JSON.stringify(box.grid));
      if (width < 768) {
        assert(Math.abs(cards[0].x - cards[1].x) < 1 && Math.abs(cards[1].x - cards[2].x) < 1, width + " 应单列");
        assert(cards[1].y >= cards[0].y + cards[0].height && cards[2].y >= cards[1].y + cards[1].height, width + " 应纵向顺序堆叠");
        assert(Math.abs(cards[0].width - cards[1].width) < 1 && Math.abs(cards[1].width - cards[2].width) < 1, width + " 单列应等宽");
      } else {
        assert(Math.abs(cards[0].y - cards[1].y) < 1 && Math.abs(cards[1].y - cards[2].y) < 1, width + " 应三列同行：" + JSON.stringify(cards));
        assert(Math.abs(cards[0].height - cards[1].height) < 1 && Math.abs(cards[1].height - cards[2].height) < 1, width + " 应三卡等高");
        assert(Math.abs(cards[0].width - cards[1].width) < 1 && Math.abs(cards[1].width - cards[2].width) < 1, width + " 应三等分");
        const fill = cards[2].right - cards[0].x;
        assert(Math.abs(fill - box.grid.width) <= 1.5, width + " 三卡加两处 gap 未铺满网格：" + fill + " vs " + box.grid.width);
      }
      if (width === 768 || width === 1920) await grid.screenshot({ path: path.join(OUT, "strategy-cards-" + width + ".png") });
    }
    await page.setViewportSize({ width: 1440, height: 1100 });
    evidence.strategy = measured.map((m) => ({ viewport: m.viewport, gridWidth: round(m.grid.width), sectionWidth: round(m.section.width), cardWidths: m.cards.map((c) => round(c.width)), cardsY: m.cards.map((c) => round(c.y)), cardHeight: round(m.cards[0].height) }));
    return evidence.strategy.map((x) => x.viewport + ":" + x.cardWidths.join("/")).join(" · ");
  });

  await test("真实分流响应：词元指标只渲染正词元链路；切费用后成本/花费图例在维度同一行", async () => {
    const flowPromise = page.waitForResponse((res) => res.url().includes("/api/v1/reports/flow") && res.url().includes("metric=tokens"));
    await page.goto(site.baseUrl + "/dashboard?tab=flow", { waitUntil: "domcontentloaded" });
    const flowResponse = await flowPromise;
    assert(flowResponse.status() === 200, "flow 响应 " + flowResponse.status());
    const flow = await flowResponse.json();
    assert(flow.metric === "tokens" && flow.links.length > 0, "24h 分流响应无真实链路");
    assert(flow.links.every((link) => link.tokens > 0 && link.value === link.tokens), "词元分流仍含 0 词元幽灵边");
    assert(Object.values(flow.node_meta).every((node) => node.value > 0), "词元分流仍含 0 值节点");
    const used = new Set(flow.links.flatMap((link) => [link.source, link.target]));
    assert([...used].every((id) => flow.node_meta[id]?.value > 0), "被绘制节点中存在无正词元元数据的幽灵节点");
    await page.locator('[role="img"][aria-label^="调用流向桑基图"]').waitFor({ state: "visible" });
    await sleep(450);
    await page.locator("#trend-panel").scrollIntoViewIfNeeded();
    await page.locator("#trend-panel").screenshot({ path: path.join(OUT, "flow-tokens.png") });
    evidence.flow = { links: flow.links.length, positiveNodes: Object.keys(flow.node_meta).length, minTokens: Math.min(...flow.links.map((l) => l.tokens)), anonymousVisible: Boolean(flow.node_meta["user:anonymous"]), anonymousValue: flow.node_meta["user:anonymous"]?.value ?? 0 };
    const seriesUrls = [];
    page.on("request", (request) => { if (request.url().includes("/api/v1/reports/timeseries")) seriesUrls.push(request.url()); });
    await page.goto(site.baseUrl + "/dashboard", { waitUntil: "domcontentloaded" });
    const dim = page.locator('[aria-label="维度"]');
    await dim.waitFor({ state: "visible" });
    await page.locator('[aria-label="指标"]').getByText("费用", { exact: true }).click();
    await page.waitForFunction(() => {
      const dimGroup = document.querySelector('[aria-label="维度"]');
      return Boolean(dimGroup?.parentElement && [...dimGroup.parentElement.children].some((node) => node.tagName === "DIV" && node.children.length === 2 && node.textContent.replace(/\s+/g, "") === "成本花费"));
    }, null, { timeout: 12000 }).catch((error) => { throw new Error(error.message + " requests=" + JSON.stringify(seriesUrls)); });
    await sleep(250);
    const legend = await page.evaluate(() => {
      const dimGroup = document.querySelector('[data-label="维度"], [aria-label="维度"]');
      const row = dimGroup?.parentElement;
      if (!row) return { count: 0 };
      const matches = [...row.children].filter((node) => node.tagName === "DIV" && node.children.length === 2 && node.textContent.replace(/\s+/g, "") === "成本花费");
      if (matches.length !== 1) return { count: matches.length, rowText: row.textContent };
      const el = matches[0];
      const d = dimGroup.getBoundingClientRect(), r = el.getBoundingClientRect();
      return { count: 1, sameRow: el.parentElement === dimGroup.parentElement, display: getComputedStyle(el).display, dimCenterY: d.top + d.height / 2, legendCenterY: r.top + r.height / 2, legendHeight: r.height, rowHeight: row.getBoundingClientRect().height, rowClass: row.className, legendBeforeMetricLabel: el.nextElementSibling?.textContent?.trim() === "指标" };
    });
    assert(legend.count === 1 && legend.sameRow, "成本/花费图例不是唯一且不在维度父行：" + JSON.stringify(legend));
    assert(legend.display === "flex" && Math.abs(legend.dimCenterY - legend.legendCenterY) < 3, "图例与维度 tabs 未同行居中对齐：" + JSON.stringify(legend));
    assert(legend.rowHeight < 50 && legend.legendHeight < 30, "图例疑似又独占一行：" + JSON.stringify(legend));
    assert(seriesUrls.some((url) => url.includes("charge_micro")), "切换费用后未请求成本/花费双系列：" + JSON.stringify(seriesUrls));
    await page.locator("#trend-panel").scrollIntoViewIfNeeded();
    await page.locator("#trend-panel").screenshot({ path: path.join(OUT, "dashboard-money-legend.png") });
    evidence.legend = legend;
    return "links=" + flow.links.length + " 全为正词元；图例与维度同父行，垂直中心差 " + round(Math.abs(legend.dimCenterY - legend.legendCenterY)) + "px，行高 " + round(legend.rowHeight) + "px";
  });

  await test("触控模拟：粗指针手柄 44×44、触控拖动对换且仍只改草稿", async () => {
    const state = await context.storageState();
    await context.close();
    const touchContext = await browser.newContext({ viewport: { width: 1280, height: 1400 }, hasTouch: true, storageState: state });
    const touchPage = await touchContext.newPage();
    await touchPage.goto(pageUrl(qwen.id), { waitUntil: "domcontentloaded" });
    const rows = touchPage.locator('[data-slot="member-row"]');
    await rows.first().waitFor({ state: "visible" });
    if (!touchPage.url().includes(qwen.id)) throw new Error("触控上下文会话未复用：" + touchPage.url());
    const beforeTouch = only(await rowsOf(touchPage));
    assert(JSON.stringify(beforeTouch) === JSON.stringify(swapped), "触控前应处于鼠标保存后的对换态：baseline=" + JSON.stringify({ baseline, t32: t32.upstream_model_id, t72: t72.upstream_model_id, swapped }) + " actual=" + JSON.stringify(beforeTouch));
    const coarse = await touchPage.evaluate(() => ({ coarse: matchMedia("(pointer: coarse)").matches, template: getComputedStyle(document.querySelector('[data-slot="member-row"]')).gridTemplateColumns }));
    const firstHandle = touchPage.locator('[data-slot="member-row-drag"]').first();
    await firstHandle.scrollIntoViewIfNeeded();
    const src = await firstHandle.boundingBox();
    const dst = await rows.nth(1).boundingBox();
    assert(src && dst, "触控拖动边界缺失");
    assert(coarse.coarse && src.width >= 44 && src.height >= 44, "粗指针拖动热区不足 44×44：" + JSON.stringify({ coarse, width: src?.width, height: src?.height }));
    const writes = [];
    touchPage.on("request", (request) => { if (request.method() !== "GET" && request.url().includes("/api/v1/public-models/" + qwen.id)) writes.push(request.method()); });
    const cdp = await touchContext.newCDPSession(touchPage);
    const sx = src.x + src.width / 2, sy = src.y + src.height / 2;
    const tx = dst.x + Math.min(220, dst.width / 2), ty = dst.y + dst.height / 2;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: sx, y: sy, id: 1, radiusX: 5, radiusY: 5, force: 1 }] });
    for (const ratio of [0.15, 0.35, 0.6, 0.85, 1]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: sx + (tx - sx) * ratio, y: sy + (ty - sy) * ratio, id: 1, radiusX: 5, radiusY: 5, force: 1 }] });
      await sleep(35);
    }
    const dragging = await rows.nth(0).getAttribute("data-dragging");
    const dropTouch = await rows.nth(1).getAttribute("data-drop-target");
    const noticeDuring = await touchPage.locator('[data-slot="member-drag-status"]').innerText();
    await touchPage.screenshot({ path: path.join(OUT, "touch-drag-active.png") });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(220);
    const afterTouch = only(await rowsOf(touchPage));
    const noticeAfter = await touchPage.locator('[data-slot="member-drag-status"]').innerText();
    assert(dragging === "true" && dropTouch === "true", "真实 touch 事件未激活拖动或未命中目标：" + JSON.stringify({ dragging, dropTouch, noticeDuring, src, dst, sx, sy, tx, ty }));
    assert(JSON.stringify(afterTouch) === JSON.stringify(baseline), "触控拖动结果不符：" + JSON.stringify({ baseline, beforeTouch, afterTouch, dragging, dropTouch, noticeDuring, noticeAfter }));
    assert(writes.length === 0, "触控松手不应写服务端：" + JSON.stringify(writes));
    await touchPage.screenshot({ path: path.join(OUT, "touch-draft.png") });
    await touchContext.close();
    evidence.touch = { pointer: coarse, handle: { width: src.width, height: src.height }, before: beforeTouch, after: afterTouch, writes: writes.length };
    return "pointer coarse；手柄 " + src.width + "×" + src.height + "；touchStart/Move/End 后回到原策略槽，PATCH=0";
  });

  await test("浏览器运行期无未捕获异常或 console.error", async () => {
    assert(browserErrors.length === 0, JSON.stringify(browserErrors));
    return "0 error";
  });
} catch (error) {
  results.push({ name: "harness", status: "FAIL", detail: String(error?.stack || error) });
  console.error("HARNESS FAIL", error);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (site) site.stop();
}
const summary = { stamp: stamp(), passed: results.filter((r) => r.status === "PASS").length, failed: results.filter((r) => r.status === "FAIL").length, results, evidence };
fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(OUT, "report.md"), "# v4.2.2 本次功能真实浏览器验收\n\n" + results.map((r) => "- **" + r.status + "** " + r.name + (r.status === "FAIL" ? "\n  " + r.detail.split("\n")[0] : "")).join("\n") + "\n\n证据：" + OUT + "\n");
console.log("SUMMARY", summary.passed, "passed,", summary.failed, "failed;", OUT);
process.exitCode = summary.failed === 0 ? 0 : 1;
