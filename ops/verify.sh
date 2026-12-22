#!/usr/bin/env bash
# Slipstream 本地门禁：一条命令跑完全部质量门禁。
#
#   bash ops/verify.sh            # 默认：本机能跑的静态检查、测试、契约、构建与仓库审计
#   bash ops/verify.sh --fast     # 提交前用：只跑快的几项（目标 1 分钟以内）
#   bash ops/verify.sh --full     # 默认 + 有条件才跑的（PostgreSQL 测试库、钉住的基座网关二进制、响应式矩阵、UI 布局回归）
#   bash ops/verify.sh --perf     # 默认 + 性能基准（五个数各量十次；超标让命令失败）
#   bash ops/verify.sh --perf --report-only   # 同上，但超标也只打印、不失败
#
# 行为：默认（非 --fast）本地并行调度：后端测试串（默认那遍、PostgreSQL 那遍、二进制测试、
# 真实基座网关的联调）在同一个后台任务里按计划顺序串行；frontend-build 先在前台跑，
# 成功后立即启动后台响应式矩阵，其余门禁按计划顺序前台串行；任何一道失败立即停止、
# 不再启动新门禁并中止后台任务，指出每个失败门禁并打印日志末尾；结尾打印
# 「门禁 / 耗时 / 结果」表格。
# --fast 保持原样逐道串行。Windows 用 ops/verify.ps1，两者行为一致。
# 构建输出到仓库内 .scratch/tmp 的临时目录（红线：不覆盖 web/dist），成功跑完删除，失败时保留日志。
#
# 环境：
#   SLIPSTREAM_TEST_DATABASE_URL   --full 时若已设置，默认那遍 pytest 之后再用它跑一遍 PostgreSQL
#   AG_BINARY                      --full 时若已设置（或找到 ops/experiments/ag-lab/bin-e14/agentgateway.exe），
#                                  追加依赖基座网关二进制的测试；--perf 时用它量「保存到生效」的真实那次
#   BUNDLE_DASHBOARD_MAX_KB        数据看板这一页压缩后的预算（默认值见 web/scripts/bundle-budget.mjs；包体检查读它，超了失败）
#   SLIPSTREAM_PERF_DATABASE_URL   --perf 时若已设置，直接拿它当基准库（不设置就现造一个临时库，量完删）
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
API_DIR="$ROOT/api"
WEB_DIR="$ROOT/web"
PINNED_AG="$ROOT/ops/experiments/ag-lab/bin-e14/agentgateway.exe"

# This shell is MSYS: the pinned binary and python are Windows programs, so
# AG_BINARY must be handed over as C:/... instead of /c/... (ticket 115).
to_win_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi
}

usage() {
  cat <<'USAGE'
用法：ops/verify.sh [--fast | --full] [--perf] [--report-only]

  （无参数）  默认：后端规范/格式/类型零新增/分层检查/表结构三闸门/SQLite 全部测试、生成物检查、
              前端类型/规范/单测/三项契约检查/构建与包体检查（含数据看板体积预算）、
              路由审计、术语门禁严格模式
  --fast      只跑快的几项，给提交前钩子用（目标 1 分钟以内）：
              ruff check、ruff format --check、npm typecheck、npm lint、npm test、
              路由审计、术语门禁严格模式
  --full      默认之后追加有条件才跑的：设置了 SLIPSTREAM_TEST_DATABASE_URL 就跑
              PostgreSQL 后端一遍；设置了 AG_BINARY（或找得到钉住的二进制）就跑
              依赖基座网关二进制的测试；本机找得到 Edge/Chrome 就跑响应式矩阵与 UI 布局回归。
              条件不满足时在表里记 SKIP 并写明原因。
  --perf      在当前计划之后追加性能基准（ops/checks/perf_baseline.py）：五个数各量十次，
              超标就让命令失败。给了 AG_BINARY（或找得到钉住的二进制）时另量一次真实
              基座网关的「保存到生效」，以那次数为准；没有基准库就现造一个临时库（约三分钟）。
  --report-only  只配合 --perf：超标只打印，不改变退出码（CI 的只出报告口径）。

每道门禁的名字、大约耗时、管什么、红了怎么修，见 ops/README.md 的「门禁清单」。
USAGE
}

MODE=default
SAW_FAST=0
SAW_FULL=0
SAW_PERF=0
PERF_REPORT_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --fast) SAW_FAST=1 ;;
    --full) SAW_FULL=1 ;;
    --perf) SAW_PERF=1 ;;
    --report-only) PERF_REPORT_ONLY=1 ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "未知参数：$arg（可用：--fast、--full、--perf、--report-only、--help）" >&2
      exit 2
      ;;
  esac
done
if [ "$SAW_FAST" -eq 1 ] && [ "$SAW_FULL" -eq 1 ]; then
  echo "--fast 与 --full 只能二选一" >&2
  exit 2
fi
if [ "$PERF_REPORT_ONLY" -eq 1 ] && [ "$SAW_PERF" -eq 0 ]; then
  echo "--report-only 只能和 --perf 一起用" >&2
  exit 2
fi
if [ "$SAW_FAST" -eq 1 ]; then MODE=fast; fi
if [ "$SAW_FULL" -eq 1 ]; then MODE=full; fi

# ---- 解释器探测：Windows 布局 -> 类 Unix 布局 -> python3 --------------------
if [ -f "$API_DIR/.venv/Scripts/python.exe" ]; then
  PY="$API_DIR/.venv/Scripts/python.exe"
elif [ -f "$API_DIR/.venv/bin/python" ]; then
  PY="$API_DIR/.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  PY=python3
else
  echo "找不到 Python 解释器：api/.venv/Scripts/python.exe、api/.venv/bin/python、python3 都没有" >&2
  exit 2
fi

# 从仓库根目录跑的 Python 脚本要能 import api/src。
export PYTHONPATH="$API_DIR/src${PYTHONPATH:+:$PYTHONPATH}"

# ---- 仓库内的临时目录（构建产物 + 每道门禁的日志） --------------------------
# 与 ops/verify.ps1 同一口径：放在仓库内 .scratch/tmp（.scratch 不入库）。
# 本机系统临时目录跑不动时也能跑：esbuild 删不掉自己的临时文件、SQLite 打不开库，
# 这两样都要求工作目录在仓库内。
tmp_root="$ROOT/.scratch/tmp"
mkdir -p "$tmp_root" || {
  echo "建不了临时目录（$tmp_root）" >&2
  exit 2
}
WORK_DIR="$(mktemp -d "$tmp_root/slipstream-verify.XXXXXX")" || {
  echo "建不了临时目录（$tmp_root）" >&2
  exit 2
}
if command -v cygpath >/dev/null 2>&1; then
  # Git Bash：Windows 程序（vite/esbuild）只吃 C:/... 形式的路径。
  WORK_DIR="$(cygpath -m "$WORK_DIR")"
fi
BUILD_DIR="$WORK_DIR/build"
LOG_DIR="$WORK_DIR/logs"
mkdir -p "$BUILD_DIR" "$LOG_DIR"

# ---- 门禁实现：函数名 = gate_<名字里的 - 换成 _> ----------------------------
gate_backend_ruff_check() { "$PY" -m ruff check src tests scripts; }
gate_backend_ruff_format() { "$PY" -m ruff format --check src tests scripts; }
# 这两个脚本在仓库根，门禁工作目录是 api/，所以给绝对路径。
gate_backend_mypy_ratchet() { "$PY" "$ROOT/ops/checks/mypy_ratchet.py"; }
gate_backend_import_lint() { "$PY" "$ROOT/ops/checks/import_lint.py"; }
gate_backend_schema_gates() { "$PY" "$ROOT/ops/checks/schema_gates.py"; }
# 票 195：pytest 参数只有一处（ops/checks/pytest-plan.json），由 ops/checks/pytest_plan.py
# 解析并执行：并行档（-n，PYTEST_WORKERS 可调）+ deselect 三条，再串行补跑同一份清单。
# 默认那遍必须是 SQLite（档位里 unset SLIPSTREAM_TEST_DATABASE_URL），--full 再加跑
# PostgreSQL 那遍；两遍参数完全相同，此前 sh 的 postgres 门是串行全量、ps1 是并行不补跑。
gate_backend_pytest() { "$PY" "$ROOT/ops/checks/pytest_plan.py" run sqlite; }
gate_backend_pytest_postgres() { "$PY" "$ROOT/ops/checks/pytest_plan.py" run postgres; }
gate_backend_binary_tests() {
  AG_BINARY="$AG_BINARY_PATH" "$PY" -m pytest \
    tests/integration/test_ag_validate.py \
    tests/integration/test_apply_binary_gate_real.py \
    tests/unit/test_ag_binary_validate.py
}
# Ticket 43: real-gateway contract gate (starts the pinned binary itself).
gate_backend_real_gateway_contract() {
  AG_BINARY="$AG_BINARY_PATH" "$PY" -m pytest tests/real_gateway
}
# 生成物检查只看退出码：脚本启动时的告警走 stderr，不算失败。
gate_generated_contract() { "$PY" ops/contract/gen_ts.py --check; }
gate_repo_authz_gate() { "$PY" ops/checks/authz_gate.py; }
gate_repo_endpoint_inventory() { "$PY" ops/checks/endpoint_inventory.py; }
gate_frontend_typecheck() { npm run typecheck; }
gate_frontend_lint() { npm run lint; }
gate_frontend_test() { npm test; }
gate_frontend_contract_ui_foundation() { node scripts/check-ui-foundation.mjs; }
gate_frontend_contract_semantic_dirty() { node scripts/check-semantic-dirty.mjs; }
gate_frontend_contract_flow_search() { node scripts/check-flow-search.mjs; }
gate_frontend_contract_dependency_direction() { node scripts/check-dependency-direction.mjs; }
# 看板 366 天上限的静态门禁（契约值 → 选择器前置校验）；浏览器网络证据另见
# ops/checks/dashboard_date_guard.mjs（验收证据，不进默认门禁）。
gate_frontend_contract_dashboard_date() { node scripts/check-dashboard-date-guard.mjs; }
# 红线：不覆盖 web/dist。产物写仓库内 .scratch/tmp 临时目录，包体检查读同一个目录。
gate_frontend_build() { npx vite build --outDir "$BUILD_DIR" --emptyOutDir; }
# 响应式矩阵（票 127）：隔离站点 + 真浏览器，吃本轮 frontend-build 的产物目录。
gate_checks_responsive_matrix() { node ops/checks/responsive_matrix.mjs --dist "$BUILD_DIR"; }
# 永久浏览器几何回归（规范 6.2/6.4/7.4/12/14.2/14.3/15.2/15.4/19.4）：吃本轮构建产物，约 1 分钟。
gate_checks_ui_layout() { node ops/checks/acceptance/ui_layout_regression.mjs --web-root "$BUILD_DIR"; }
gate_frontend_bundle_check() { node scripts/check-bundle.mjs "$BUILD_DIR"; }
# 性能基准（工作包 B）：五个数各量十次取中位数，超标退出码非 0；--report-only 只打印。
# 构建产物用本轮 frontend-build 的目录（BUILD_DIR），没跑构建时包体那项记跳过。
gate_backend_perf_baseline() {
  local args=(--json "$LOG_DIR/perf-baseline.json" --bundle-dir "$BUILD_DIR" --real-gateway auto)
  if [ -n "${SLIPSTREAM_PERF_DATABASE_URL:-}" ]; then
    args+=(--database-url "$SLIPSTREAM_PERF_DATABASE_URL")
  fi
  if [ "$PERF_REPORT_ONLY" -eq 1 ]; then
    args+=(--report-only)
  fi
  if [ -n "${AG_BINARY_PATH:-}" ]; then
    AG_BINARY="$AG_BINARY_PATH" "$PY" "$ROOT/ops/checks/perf_baseline.py" "${args[@]}"
  else
    "$PY" "$ROOT/ops/checks/perf_baseline.py" "${args[@]}"
  fi
}
gate_repo_route_audit() { node web/scripts/route-audit.mjs; }
gate_repo_terminology() { node ops/checks/terminology_audit.mjs --strict; }
gate_repo_gate_list_consistency() { node ops/checks/gate_list_consistency.mjs; }
gate_repo_spec_consistency() { node ops/checks/spec_consistency.mjs; }
gate_repo_list_contract() { node web/scripts/list_contract_gate.mjs; }
gate_repo_reference_integrity() { node ops/checks/reference_integrity.mjs; }
# 隔离目标守卫：探针不许把固定端口写成默认目标（必须自起隔离站点或显式 --base-url）。
gate_repo_isolated_target_guard() { node ops/checks/isolated_target_guard.mjs; }

gate_dir() {
  case "$1" in
    backend-*) echo "$API_DIR" ;;
    frontend-*) echo "$WEB_DIR" ;;
    *) echo "$ROOT" ;;
  esac
}

# ---- 计划 -------------------------------------------------------------------
PLAN=(
  backend-ruff-check
  backend-ruff-format
  backend-mypy-ratchet
  backend-import-lint
  backend-schema-gates
  generated-contract
  repo-authz-gate
  repo-endpoint-inventory
  frontend-typecheck
  frontend-lint
  frontend-test
  frontend-contract-ui-foundation
  frontend-contract-semantic-dirty
  frontend-contract-flow-search
  frontend-contract-dependency-direction
  frontend-contract-dashboard-date
  frontend-build
  frontend-bundle-check
  repo-route-audit
  repo-terminology
  repo-gate-list-consistency
  repo-spec-consistency
  repo-list-contract
  repo-reference-integrity
  repo-isolated-target-guard
  backend-pytest
)
FAST_PLAN=(
  backend-ruff-check
  backend-ruff-format
  frontend-typecheck
  frontend-lint
  frontend-test
  repo-route-audit
  repo-terminology
  repo-list-contract
  repo-isolated-target-guard
)

if [ "$MODE" = fast ]; then
  RUN_PLAN=("${FAST_PLAN[@]}")
else
  RUN_PLAN=("${PLAN[@]}")
fi

# --full 的两个条件在启动时判定，跳过也进表格并写明原因。
SKIP_ROWS=()
AG_BINARY_PATH=""
if [ "$MODE" = full ]; then
  if [ -n "${SLIPSTREAM_TEST_DATABASE_URL:-}" ]; then
    RUN_PLAN+=(backend-pytest-postgres)
  else
    SKIP_ROWS+=("backend-pytest-postgres|SLIPSTREAM_TEST_DATABASE_URL 未设置")
  fi
  AG_BINARY_PATH="${AG_BINARY:-}"
  if [ -z "$AG_BINARY_PATH" ] && [ -f "$PINNED_AG" ]; then
    AG_BINARY_PATH="$PINNED_AG"
  fi
  if [ -n "$AG_BINARY_PATH" ]; then
    AG_BINARY_PATH="$(to_win_path "$AG_BINARY_PATH")"
  fi
  if [ -n "$AG_BINARY_PATH" ]; then
    RUN_PLAN+=(backend-binary-tests backend-real-gateway-contract)
  else
    SKIP_ROWS+=("backend-binary-tests|AG_BINARY 未设置，且找不到 ops/experiments/ag-lab/bin-e14/agentgateway.exe")
    SKIP_ROWS+=("backend-real-gateway-contract|AG_BINARY 未设置，且找不到 ops/experiments/ag-lab/bin-e14/agentgateway.exe")
  fi
  # 票 127：响应式矩阵进 --full 门禁。它要一个 Chromium 内核浏览器（msedge/chrome）。
  # 2026-12-23：UI 布局几何回归（约 45-60 秒）同条件进 --full，跟随同一浏览器判定。
  if command -v node >/dev/null 2>&1 && { [ -f "/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" ] || [ -f "/c/Program Files/Google/Chrome/Application/chrome.exe" ] || [ -f "/c/Program Files/Microsoft/Edge/Application/msedge.exe" ]; }; then
    RUN_PLAN+=(checks-responsive-matrix)
    RUN_PLAN+=(checks-ui-layout)
  else
    SKIP_ROWS+=("checks-responsive-matrix|找不到 Edge/Chrome 浏览器，矩阵跑不了")
    SKIP_ROWS+=("checks-ui-layout|找不到 Edge/Chrome 浏览器，布局回归跑不了")
  fi
fi

# --perf 追加在最后：它要读本轮 frontend-build 的产物，也最慢。
if [ "$SAW_PERF" -eq 1 ]; then
  RUN_PLAN+=(backend-perf-baseline)
  if [ -z "$AG_BINARY_PATH" ]; then
    AG_BINARY_PATH="${AG_BINARY:-}"
    if [ -n "$AG_BINARY_PATH" ]; then
      AG_BINARY_PATH="$(to_win_path "$AG_BINARY_PATH")"
    fi
  fi
fi

# ---- 结果表 -----------------------------------------------------------------
RESULTS_DIR="$WORK_DIR/results"
mkdir -p "$RESULTS_DIR"
RESULT_NAMES=()
RESULT_SECS=()
RESULT_STATES=()
FAILED_GATES=()
BG_PIDS=()
BG_DONE_FILES=()
BG_GATE_NAMES=()

record_result() {
  RESULT_NAMES+=("$1")
  RESULT_SECS+=("$2")
  RESULT_STATES+=("$3")
}

fmt_secs() {
  if [ "$1" -le 0 ]; then echo "<1s"; else echo "$1s"; fi
}

print_table() {
  local i name state secs row
  echo
  echo "门禁结果"
  printf '%-34s %9s  %s\n' "GATE" "耗时" "结果"
  printf '%s\n' "------------------------------------------------------------------"
  for name in "${RUN_PLAN[@]}"; do
    state=""
    secs=""
    for i in "${!RESULT_NAMES[@]}"; do
      if [ "${RESULT_NAMES[$i]}" = "$name" ]; then
        state="${RESULT_STATES[$i]}"
        secs="$(fmt_secs "${RESULT_SECS[$i]}")"
      fi
    done
    if [ -z "$state" ]; then
      state="未运行（前面已失败）"
      secs="-"
    fi
    printf '%-34s %9s  %s\n' "$name" "$secs" "$state"
  done
  for row in "${SKIP_ROWS[@]+"${SKIP_ROWS[@]}"}"; do
    printf '%-34s %9s  %s\n' "${row%%|*}" "-" "SKIP（${row#*|}）"
  done
}

cleanup() {
  # 成功跑完就把临时目录（构建产物 + 日志）删掉；失败时留着，路径在上面打印过。
  local code=$?
  if [ "$code" -eq 0 ]; then
    rm -rf "$WORK_DIR"
  fi
}
trap cleanup EXIT

show_failures() {
  local entry name code dir log
  for entry in "${FAILED_GATES[@]+"${FAILED_GATES[@]}"}"; do
    name="${entry%%|*}"
    code="${entry#*|}"
    dir="$(gate_dir "$name")"
    log="$LOG_DIR/$name.log"
    echo
    echo "门禁失败：$name（退出码 $code）"
    echo "目录：$dir"
    echo "日志：$log"
    echo "日志末尾："
    tail -n 25 "$log"
    echo
    echo "失败日志目录：$LOG_DIR（成功跑完会删掉）"
    echo "修好之后再跑一次 ops/verify.sh。"
  done
}

write_result() {
  local name="$1" code="$2" secs="$3" tmp
  tmp="$RESULTS_DIR/$name.tmp"
  printf '%s %s\n' "$code" "$secs" > "$tmp"
  mv -f "$tmp" "$RESULTS_DIR/$name.result"
}

run_gate() {
  local name="$1"
  local dir fn log start code secs
  dir="$(gate_dir "$name")"
  fn="gate_${name//-/_}"
  log="$LOG_DIR/$name.log"
  start=$SECONDS
  printf '==> %-34s' "$name"
  ( cd "$dir" && "$fn" ) >"$log" 2>&1
  code=$?
  secs=$((SECONDS - start))
  if [ "$code" -eq 0 ]; then
    record_result "$name" "$secs" "PASS"
    printf 'PASS  %s\n' "$(fmt_secs "$secs")"
    # 性能基准的正文（项目/实测/目标/结果表）要看得见，不能只在日志里。
    if [ "$name" = backend-perf-baseline ]; then
      echo
      cat "$log"
      echo "性能基准日志：$log"
    fi
    return 0
  fi
  record_result "$name" "$secs" "FAIL（退出码 $code）"
  printf 'FAIL  %s\n' "$(fmt_secs "$secs")"
  FAILED_GATES+=("$name|$code")
  return "$code"
}

kill_tree() {
  local pid="$1" winpid child children
  [ -n "$pid" ] || return 0
  case "$(uname -s 2>/dev/null || echo unknown)" in
    MINGW*|MSYS*|CYGWIN*)
      winpid="$pid"
      if [ -r "/proc/$pid/winpid" ]; then
        winpid="$(cat "/proc/$pid/winpid" 2>/dev/null || printf '%s' "$pid")"
      fi
      if command -v taskkill >/dev/null 2>&1; then
        taskkill //PID "$winpid" //T //F >/dev/null 2>&1 || true
      else
        kill -9 "$pid" 2>/dev/null || true
      fi
      ;;
    *)
      children="$(pgrep -P "$pid" 2>/dev/null || true)"
      for child in $children; do
        kill_tree "$child"
      done
      kill -TERM "$pid" 2>/dev/null || true
      kill -KILL "$pid" 2>/dev/null || true
      ;;
  esac
}

run_background_gate() {
  local name="$1"
  local dir fn log start code secs
  dir="$(gate_dir "$name")"
  fn="gate_${name//-/_}"
  log="$LOG_DIR/$name.log"
  start=$SECONDS
  ( cd "$dir" && "$fn" ) >"$log" 2>&1
  code=$?
  secs=$((SECONDS - start))
  write_result "$name" "$code" "$secs"
  return "$code"
}

run_lane_job() {
  local name
  for name in "${LANE_GATES[@]}"; do
    if ! run_background_gate "$name"; then
      break
    fi
  done
  : > "$RESULTS_DIR/lane.done"
}

run_matrix_job() {
  run_background_gate "checks-responsive-matrix" || true
  : > "$RESULTS_DIR/matrix.done"
}

poll_background() {
  local name file code secs
  for name in "${BG_GATE_NAMES[@]+"${BG_GATE_NAMES[@]}"}"; do
    file="$RESULTS_DIR/$name.result"
    [ -f "$file" ] || continue
    if ! read -r code secs < "$file"; then
      rm -f "$file"
      continue
    fi
    rm -f "$file"
    if [ "$code" -eq 0 ]; then
      record_result "$name" "$secs" "PASS"
      printf '==> %-34sPASS  %s\n' "$name" "$(fmt_secs "$secs")"
    else
      record_result "$name" "$secs" "FAIL（退出码 $code）"
      printf '==> %-34sFAIL  %s\n' "$name" "$(fmt_secs "$secs")"
      FAILED_GATES+=("$name|$code")
    fi
  done
}

all_bg_done() {
  local f i=0
  while [ "$i" -lt "${#BG_DONE_FILES[@]}" ]; do
    f="${BG_DONE_FILES[$i]}"
    if [ ! -f "$f" ]; then
      return 1
    fi
    i=$((i + 1))
  done
  return 0
}

stop_background_jobs() {
  local i pid marker
  i=0
  while [ "$i" -lt "${#BG_PIDS[@]}" ]; do
    pid="${BG_PIDS[$i]}"
    marker="${BG_DONE_FILES[$i]}"
    if [ -n "$pid" ] && [ ! -f "$marker" ]; then
      kill_tree "$pid"
    fi
    i=$((i + 1))
  done
  i=0
  while [ "$i" -lt "${#BG_PIDS[@]}" ]; do
    pid="${BG_PIDS[$i]}"
    if [ -n "$pid" ]; then
      wait "$pid" 2>/dev/null || true
    fi
    i=$((i + 1))
  done
}

wait_finished_background_jobs() {
  local i pid
  i=0
  while [ "$i" -lt "${#BG_PIDS[@]}" ]; do
    pid="${BG_PIDS[$i]}"
    if [ -n "$pid" ]; then
      wait "$pid" 2>/dev/null || true
    fi
    i=$((i + 1))
  done
}

echo "Slipstream 门禁检查"
case "$MODE" in
  fast) echo "模式：--fast（提交前快速档）" ;;
  full) echo "模式：--full（默认 + 有条件才跑项）" ;;
  *) echo "模式：默认" ;;
esac
echo "仓库：$ROOT"
echo "解释器：$PY"
if [ "$MODE" != fast ]; then
  echo "构建目录：$BUILD_DIR（仓库内 .scratch/tmp，成功后删除）"
fi
if [ "${#SKIP_ROWS[@]}" -gt 0 ]; then
  for row in "${SKIP_ROWS[@]}"; do
    echo "跳过：${row%%|*}（${row#*|}）"
  done
fi
echo

if [ "$MODE" = fast ]; then
  for name in "${RUN_PLAN[@]}"; do
    if ! run_gate "$name"; then
      print_table
      show_failures
      exit 1
    fi
  done
else
  LANE_GATES=()
  FOREGROUND_GATES=()
  HAS_MATRIX=0
  HAS_PERF=0
  for name in "${RUN_PLAN[@]}"; do
    case "$name" in
      backend-pytest|backend-pytest-postgres|backend-binary-tests|backend-real-gateway-contract)
        LANE_GATES+=("$name")
        ;;
      checks-responsive-matrix)
        HAS_MATRIX=1
        ;;
      backend-perf-baseline)
        HAS_PERF=1
        ;;
      *)
        FOREGROUND_GATES+=("$name")
        ;;
    esac
  done
  # frontend-build 先跑：成功后尽早放行后台响应式矩阵，其余门禁仍按 RUN_PLAN 顺序。
  if [ "${#FOREGROUND_GATES[@]}" -gt 0 ]; then
    REORDERED_GATES=()
    for name in "${FOREGROUND_GATES[@]}"; do
      if [ "$name" = frontend-build ]; then
        REORDERED_GATES+=("$name")
      fi
    done
    for name in "${FOREGROUND_GATES[@]}"; do
      if [ "$name" != frontend-build ]; then
        REORDERED_GATES+=("$name")
      fi
    done
    FOREGROUND_GATES=("${REORDERED_GATES[@]}")
  fi
  if [ "${#LANE_GATES[@]}" -gt 0 ]; then
    LANE_INDEX=0
    while [ "$LANE_INDEX" -lt "${#LANE_GATES[@]}" ]; do
      BG_GATE_NAMES+=("${LANE_GATES[$LANE_INDEX]}")
      LANE_INDEX=$((LANE_INDEX + 1))
    done
    run_lane_job &
    BG_PIDS+=("$!")
    BG_DONE_FILES+=("$RESULTS_DIR/lane.done")
  fi
  for name in "${FOREGROUND_GATES[@]}"; do
    if ! run_gate "$name"; then
      break
    fi
    poll_background
    if [ "${#FAILED_GATES[@]}" -gt 0 ]; then
      break
    fi
    if [ "$name" = frontend-build ] && [ "$HAS_MATRIX" -eq 1 ]; then
      BG_GATE_NAMES+=("checks-responsive-matrix")
      run_matrix_job &
      BG_PIDS+=("$!")
      BG_DONE_FILES+=("$RESULTS_DIR/matrix.done")
    fi
  done
  if [ "${#FAILED_GATES[@]}" -eq 0 ]; then
    while :; do
      poll_background
      if [ "${#FAILED_GATES[@]}" -gt 0 ]; then
        break
      fi
      if all_bg_done; then
        poll_background
        break
      fi
      sleep 0.2
    done
  fi
  if [ "${#FAILED_GATES[@]}" -gt 0 ]; then
    stop_background_jobs
    poll_background
    print_table
    show_failures
    exit 1
  fi
  wait_finished_background_jobs
  poll_background
  if [ "${#FAILED_GATES[@]}" -gt 0 ]; then
    print_table
    show_failures
    exit 1
  fi
  if [ "$HAS_PERF" -eq 1 ]; then
    if ! run_gate backend-perf-baseline; then
      print_table
      show_failures
      exit 1
    fi
  fi
fi

print_table
echo
if [ "${#SKIP_ROWS[@]}" -gt 0 ]; then
  echo "全部通过（${#RUN_PLAN[@]} 项，模式：$MODE；跳过 ${#SKIP_ROWS[@]} 项，条件不满足）。"
else
  echo "全部通过（${#RUN_PLAN[@]} 项，模式：$MODE）。"
fi
exit 0
