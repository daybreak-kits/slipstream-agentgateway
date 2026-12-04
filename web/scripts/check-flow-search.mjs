#!/usr/bin/env node
/**
 * 分流图搜索闭包门禁：flow-search 是纯函数（高亮闭包/链计数），
 * 错了只有看板搜索会静默失效，所以在 node 里直接跑行为断言。
 *
 * 运行：node web/scripts/check-flow-search.mjs   退出码 0 全过 / 1 有失败。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import esbuild from "esbuild";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(HERE, "..");
const OUT_DIR = path.join(WEB_ROOT, ".scratch", "check-flow-search");

const asPosix = (target) => path.relative(WEB_ROOT, target).replace(/\\/g, "/");

const ENTRY = `
export { flowMatchNodes, flowChainOf, flowSearchView } from "${asPosix(
  path.join(WEB_ROOT, "src/lib/reports/flow-search"),
)}";
`;

let failures = 0;
function check(label, fn) {
  try {
    const detail = fn();
    console.log("PASS " + label + (detail ? " — " + detail : ""));
  } catch (error) {
    failures += 1;
    console.log("FAIL " + label + " — " + String((error && error.message) || error));
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function assertEqual(actual, expected, label) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) throw new Error(label + " 期望 " + right + " 实际 " + left);
}

const run = async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const bundled = await esbuild.build({
    stdin: { contents: ENTRY, loader: "ts", resolveDir: WEB_ROOT },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    logLevel: "silent",
  });
  const outfile = path.join(OUT_DIR, "bundle-" + process.pid + ".mjs");
  fs.writeFileSync(outfile, bundled.outputFiles[0].text);
  const { flowMatchNodes, flowChainOf, flowSearchView } = await import(
    pathToFileURL(outfile).href
  );

  check("flowSearchView：高亮闭包与计数（方向性）", () => {
    // 方向性判别：b 的另一个孩子 c2 不是 c 的祖先/后代（双向 BFS 会误收）。
    const graph = {
      nodes: ["a", "b", "sibling", "c", "c2", "d"],
      node_meta: {
        a: { label: "节点A", stage: "user" },
        b: { label: "节点B", stage: "key" },
        sibling: { label: "旁支", stage: "user" },
        c: { label: "目标C", stage: "model" },
        c2: { label: "旁支C2", stage: "model" },
        d: { label: "节点D", stage: "channel" },
      },
      links: [
        { source: "a", target: "b" },
        { source: "sibling", target: "b" },
        { source: "b", target: "c" },
        { source: "b", target: "c2" },
        { source: "c", target: "d" },
      ],
    };
    assertEqual(flowMatchNodes(graph, "目标"), ["c"], "命中");
    assertEqual(
      flowChainOf(graph, ["c"]),
      new Set(["a", "sibling", "b", "c", "d"]),
      "闭包不含祖先的其他下游 c2（方向性 BFS）",
    );
    const view = flowSearchView(graph, "目标");
    assert(view !== null, "view 不应为 null");
    assertEqual(view.matchedCount, 1, "matchedCount");
    assertEqual(view.chainNodeCount, 5, "chainNodeCount");
    assertEqual(view.chainLinkCount, 4, "chainLinkCount");
    assert(flowSearchView(graph, "  ") === null, "空搜索应返回 null");
    assertEqual(flowMatchNodes(graph, "节点"), ["a", "b", "d"], "多命中按 nodes 顺序");
    return "命中 1 / 链 5 节点 4 边（不含旁支 c2）";
  });

  fs.rmSync(outfile, { force: true });
  console.log("");
  if (failures > 0) {
    console.log("FAIL " + failures + " 项");
    process.exitCode = 1;
  } else {
    console.log("全部通过");
  }
};

run().catch((error) => {
  console.error("check-flow-search 环境错误：" + String((error && error.stack) || error));
  process.exitCode = 2;
});
