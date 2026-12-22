/**
 * 票 195：门禁清单一致性要比对「参数」而不只脚本名。
 *
 * 原来的比对只认脚本文件名：verify.sh 里 `terminology_audit.mjs --strict`、verify.ps1 里
 * 少个 `--strict`、CI 里换了个档位，三处都「一致」，但跑的其实不是一回事。这里给参数比对
 * 与 pytest 档位的判定写用例。
 */
import { describe, expect, it } from "vitest";

import { analyzeGateSources, planProblems } from "../../ops/checks/gate_list_consistency.mjs";

const SH = [
  "gate_repo_terminology() { node ops/checks/terminology_audit.mjs --strict; }",
  "gate_repo_route_audit() { node web/scripts/route-audit.mjs; }",
  'gate_backend_pytest() { "$PY" "$ROOT/ops/checks/pytest_plan.py" run sqlite; }',
].join("\n");

const PS1 = [
  'Add-Gate "repo-terminology" "" "node" @("ops/checks/terminology_audit.mjs", "--strict")',
  'Add-Gate "repo-route-audit" "" "node" @("web/scripts/route-audit.mjs")',
  'Add-Gate "backend-pytest" "api" $Python @("$Root/ops/checks/pytest_plan.py", "run", "sqlite")',
].join("\n");

const CI = [
  "      - run: node ops/checks/terminology_audit.mjs --strict",
  "      - run: node web/scripts/route-audit.mjs",
  "      - run: python ops/checks/pytest_plan.py run sqlite",
].join("\n");

const PLAN = {
  cwd: "api",
  workers: { default: 8, env: "PYTEST_WORKERS" },
  deselect: ["tests/unit/a.py", "tests/unit/b.py", "tests/integration/c.py::test_d"],
  profiles: {
    sqlite: {
      unset: ["SLIPSTREAM_TEST_DATABASE_URL"],
      phases: [
        { name: "parallel", args: ["-n", "{workers}"], deselect: true },
        { name: "serial", tests: "deselect" },
      ],
    },
    postgres: {
      phases: [
        { name: "parallel", args: ["-n", "{workers}"], deselect: true },
        { name: "serial", tests: "deselect" },
      ],
    },
  },
};

const analyze = (overrides = {}) =>
  analyzeGateSources({ sh: SH, ps1: PS1, ci: CI, ...overrides });

describe("门禁清单一致性：参数", () => {
  it("同一脚本的参数不同就是差异（不只是文件名）", () => {
    const analysis = analyze({
      ci: CI.replace("terminology_audit.mjs --strict", "terminology_audit.mjs"),
    });
    const names = analysis.argDifferences.map((difference) => difference.name);
    expect(names).toContain("terminology_audit.mjs");
  });

  it("参数一致时没有差异", () => {
    expect(analyze().argDifferences).toEqual([]);
  });

  it("构建目录这类变量路径按「同一变量」归一，不误报", () => {
    const sh = 'gate_checks_responsive_matrix() { node ops/checks/responsive_matrix.mjs --dist "$BUILD_DIR"; }';
    const ps1 = 'Add-Gate "checks-responsive-matrix" "" "node" @("ops/checks/responsive_matrix.mjs", "--dist", $BuildDir)';
    const ci = '      - run: node ops/checks/responsive_matrix.mjs --dist "$BUILD_DIR"' ;
    const analysis = analyzeGateSources({ sh, ps1, ci });
    const diff = analysis.argDifferences.find((item) => item.name === "responsive_matrix.mjs");
    expect(diff).toBeUndefined();
  });
});

describe("门禁清单一致性：pytest 参数必须走数据文件", () => {
  it("suite 级 pytest 直写在入口脚本里就是问题", () => {
    const analysis = analyze({ sh: SH + '\ngate_backend_pytest() { "$PY" -m pytest -n 8; }' });
    expect(analysis.pytestSuites.map((suite) => suite.label)).toEqual(["ops/verify.sh"]);
    expect(planProblems(PLAN, analysis).join("\n")).toContain("pytest_plan.py");
  });

  it("指定测试文件的定向调用不算 suite（二进制测试与 real_gateway 另跑）", () => {
    const sh = SH + '\ngate_backend_binary_tests() { "$PY" -m pytest tests/integration/test_ag_validate.py; }';
    const analysis = analyze({ sh });
    expect(analysis.pytestSuites).toEqual([]);
  });

  it("引用数据文件里没有的档名会被报出来", () => {
    const analysis = analyze({ ci: CI.replace("run sqlite", "run mysql") });
    expect(planProblems(PLAN, analysis).join("\n")).toContain("mysql");
  });

  it("三处入口引用的档位集合必须一致", () => {
    const analysis = analyze({ ps1: PS1.replace('"sqlite"', '"postgres"') });
    expect(planProblems(PLAN, analysis).join("\n")).toContain("档位");
  });

  it("数据文件自身的不变量：并行档 deselect 与串行档补跑同一份清单", () => {
    const broken = JSON.parse(JSON.stringify(PLAN));
    broken.deselect = broken.deselect.slice(0, 2);
    broken.profiles.sqlite.phases[1].tests = "custom";
    const problems = planProblems(broken, analyze()).join("\n");
    expect(problems).toContain("deselect");
  });
});
