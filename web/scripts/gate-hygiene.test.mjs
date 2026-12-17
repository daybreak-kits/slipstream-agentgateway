/**
 * 票 195：门禁自身的单一口径（术语、色板、过时理由、手抄清单）。
 *
 * 这几条都是「同一件事有两处判定」：改一处、另一处还绿着，或者一处断值、另一处只断名字，
 * 谁都不知道哪边说了算。这里把口径钉成断言，防止再分叉。
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const readWeb = (path) => readFileSync(join(webRoot, path), "utf8");
const readRepo = (path) => readFileSync(join(repoRoot, path), "utf8");

const UI_FOUNDATION = "scripts/check-ui-foundation.mjs";
const SEMANTIC_DIRTY = "scripts/check-semantic-dirty.mjs";

const gateScripts = () =>
  [
    ...readdirSync(join(webRoot, "scripts"))
      .filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"))
      .map((name) => ({ path: "web/scripts/" + name, text: readWeb("scripts/" + name) })),
    ...readdirSync(join(repoRoot, "ops", "checks"))
      .filter((name) => name.endsWith(".mjs"))
      .map((name) => ({ path: "ops/checks/" + name, text: readRepo("ops/checks/" + name) })),
  ];

/** 门禁脚本里断死的令牌取值（``--info: #1d4ed8;`` 这种形态）。 */
function pinnedValues(text) {
  const pinned = new Map();
  for (const match of text.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8}|[0-9.]+(?:rem|px|ms))/g)) {
    pinned.set(match[1], match[2]);
  }
  return pinned;
}

/** 门禁脚本里按名字断言的令牌（``--info:`` 后面不带值）。 */
function assertedNames(text) {
  const names = new Set();
  for (const match of text.matchAll(/"--([a-z0-9-]+):"/g)) names.add(match[1]);
  return names;
}

describe("术语判定只有一处", () => {
  it("check-ui-foundation 不再自己判 Tokens/收费（已由 terminology_audit 负责）", () => {
    const text = readWeb(UI_FOUNDATION);
    expect(text).not.toContain("[^A-Za-z_]") ;
    expect(text).not.toContain('text.includes("收费")');
  });

  it("check-ui-foundation 不再自己判「裸渠道」", () => {
    expect(readWeb(UI_FOUNDATION)).not.toContain("术语不单用「渠道」");
  });

  it("terminology_audit 仍然覆盖这三条（删掉的重复判定有替代）", () => {
    const text = readRepo("ops/checks/terminology_audit.mjs");
    expect(text).toContain('id: "fee-term"');
    expect(text).toContain('id: "token-plural"');
    expect(text).toContain('id: "bare-channel"');
  });
});

describe("index.css 色板：值只有一处断言", () => {
  it("没有哪个令牌的取值在两个门禁脚本里各断一次", () => {
    const owners = new Map();
    for (const script of gateScripts()) {
      for (const token of pinnedValues(script.text).keys()) {
        owners.set(token, [...(owners.get(token) ?? []), script.path]);
      }
    }
    const duplicated = [...owners].filter(([, paths]) => paths.length > 1);
    expect(duplicated).toEqual([]);
  });

  it("断值的令牌在 check-ui-foundation 里都有名字断言（另一处只断名字）", () => {
    const names = assertedNames(readWeb(UI_FOUNDATION));
    const missing = [...pinnedValues(readWeb(SEMANTIC_DIRTY)).keys()].filter((token) => !names.has(token));
    expect(missing).toEqual([]);
  });
});

describe("过时理由不再留在脚本里", () => {
  it("「本仓前端没有测试运行器」已经不成立（web/package.json 有 vitest）", () => {
    const packageJson = JSON.parse(readWeb("package.json"));
    expect(packageJson.devDependencies.vitest).toBeTruthy();
    for (const path of ["scripts/check-dashboard-date-guard.mjs", UI_FOUNDATION]) {
      expect(readWeb(path)).not.toContain("没有测试运行器");
    }
  });
});

describe("行操作表清单一处派生", () => {
  it("check-ui-foundation 不再手抄清单，也不再用数量阈值冒充覆盖", () => {
    const text = readWeb(UI_FOUNDATION);
    expect(text).not.toContain("ACTION_COLUMN_FILES = [");
    expect(text).not.toContain("RAW_ACTION_TABLE_FILES = [");
    expect(text).not.toMatch(/identifiers\.length\s*>=/);
  });
});
