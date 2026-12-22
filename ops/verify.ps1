# 本文件必须保存为 UTF-8 with BOM + CRLF：PowerShell 5.1 的 here-string 与中文输出都依赖它。
# 用编辑器改完请确认 BOM 还在，否则脚本会解析失败（「string is missing the terminator」）。
# Slipstream 本地门禁（Windows）：一条命令跑完全部质量门禁。
# 用法与 ops/verify.sh 一致：
#   powershell -File ops/verify.ps1            # 默认：本机能跑的静态检查、测试、契约、构建与仓库审计
#   powershell -File ops/verify.ps1 --fast     # 提交前用：只跑快的几项（目标 1 分钟以内）
#   powershell -File ops/verify.ps1 --full     # 默认 + 有条件才跑的（PostgreSQL 测试库、钉住的基座网关二进制、响应式矩阵、UI 布局回归）
#   powershell -File ops/verify.ps1 --perf     # 默认 + 性能基准（五个数各量十次；超标让命令失败）
#   powershell -File ops/verify.ps1 --perf --report-only   # 同上，但超标也只打印、不失败
#
# 行为：默认（非 --fast）本地并行调度：后端测试串（默认那遍、PostgreSQL 那遍、二进制测试、
# 真实基座网关的联调）在同一个后台任务里按计划顺序串行；frontend-build 先在前台跑，
# 成功后立即启动后台响应式矩阵，其余门禁按计划顺序前台串行；任何一道失败立即停止、
# 不再启动新门禁并中止后台任务，指出每个失败门禁并打印日志末尾；结尾打印
# 「门禁 / 耗时 / 结果」表格。
# --fast 保持原样逐道串行。类 Unix 用 ops/verify.sh，两者行为一致。
# 构建输出到仓库内 .scratch/tmp 的临时目录（红线：不覆盖 web/dist），成功跑完删除，失败时保留日志。
#
# 环境：
#   SLIPSTREAM_TEST_DATABASE_URL   --full 时若已设置，默认那遍 pytest 之后再用它跑一遍 PostgreSQL
#   AG_BINARY                      --full 时若已设置（或找到 ops/experiments/ag-lab/bin-e14/agentgateway.exe），
#                                  追加依赖基座网关二进制的测试；--perf 时用它量「保存到生效」的真实那次
#   BUNDLE_DASHBOARD_MAX_KB        数据看板这一页压缩后的预算（默认值见 web/scripts/bundle-budget.mjs；包体检查读它，超了失败）
#   SLIPSTREAM_PERF_DATABASE_URL   --perf 时若已设置，直接拿它当基准库（不设置就现造一个临时库，量完删）

$ErrorActionPreference = "Continue"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ApiDir = Join-Path $Root "api"
$WebDir = Join-Path $Root "web"
$PinnedAg = Join-Path $Root "ops/experiments/ag-lab/bin-e14/agentgateway.exe"

function Show-Usage {
  Write-Host @"
用法：ops/verify.ps1 [--fast | --full] [--perf] [--report-only]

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

默认（非 --fast）本地并行调度：后端测试串在后台按计划顺序串行；frontend-build 先在前台跑，
成功后立即在后台启动响应式矩阵；其余门禁前台按计划顺序串行，性能基准最后独占；任何一道
失败即停并中止后台。
"@
}

$Mode = "default"
$sawFast = $false
$sawFull = $false
$sawPerf = $false
$reportOnly = $false
foreach ($arg in $args) {
  switch -CaseSensitive ($arg) {
    "--fast" { $sawFast = $true }
    "--full" { $sawFull = $true }
    "--perf" { $sawPerf = $true }
    "--report-only" { $reportOnly = $true }
    { $_ -in @("-h", "--help") } { Show-Usage; exit 0 }
    default {
      Write-Host ("未知参数：{0}（可用：--fast、--full、--perf、--report-only、--help）" -f $arg) -ForegroundColor Red
      exit 2
    }
  }
}
if ($sawFast -and $sawFull) {
  Write-Host "--fast 与 --full 只能二选一" -ForegroundColor Red
  exit 2
}
if ($reportOnly -and -not $sawPerf) {
  Write-Host "--report-only 只能和 --perf 一起用" -ForegroundColor Red
  exit 2
}
if ($sawFast) { $Mode = "fast" }
if ($sawFull) { $Mode = "full" }

# ---- 解释器探测：Windows 布局 -> 类 Unix 布局 -> python3 --------------------
$Python = $null
foreach ($candidate in @((Join-Path $ApiDir ".venv/Scripts/python.exe"), (Join-Path $ApiDir ".venv/bin/python"))) {
  if (Test-Path -LiteralPath $candidate) { $Python = $candidate; break }
}
if (-not $Python) {
  if (Get-Command python3 -ErrorAction SilentlyContinue) {
    $Python = "python3"
  } else {
    Write-Host "找不到 Python 解释器：api/.venv/Scripts/python.exe、api/.venv/bin/python、python3 都没有" -ForegroundColor Red
    exit 2
  }
}

# 从仓库根目录跑的 Python 脚本要能 import api/src。
$srcPath = Join-Path $ApiDir "src"
if ($env:PYTHONPATH) {
  $env:PYTHONPATH = $srcPath + ";" + $env:PYTHONPATH
} else {
  $env:PYTHONPATH = $srcPath
}

# npm/npx 在 Windows 上是 .cmd 外壳；拿不到 .cmd 时退回裸名字。
$Npm = if (Get-Command npm.cmd -ErrorAction SilentlyContinue) { "npm.cmd" } else { "npm" }
$Npx = if (Get-Command npx.cmd -ErrorAction SilentlyContinue) { "npx.cmd" } else { "npx" }

# ---- 仓库内的临时目录（构建产物 + 每道门禁的日志） --------------------------
$WorkDir = Join-Path ((Join-Path $Root ".scratch\tmp")) ("slipstream-verify-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$BuildDir = Join-Path $WorkDir "build"
$LogDir = Join-Path $WorkDir "logs"
New-Item -ItemType Directory -Force -Path $BuildDir, $LogDir | Out-Null

# ---- 门禁定义 ---------------------------------------------------------------
$script:GateMap = @{}
function Add-Gate {
  param(
    [string]$Name,
    [string]$Dir,
    [string]$Exe,
    [string[]]$GateArgs,
    [string[]]$EnvRemove = @(),
    [hashtable]$EnvSet = @{}
  )
  $script:GateMap[$Name] = @{
    Name = $Name
    Dir = $Dir
    Exe = $Exe
    Args = $GateArgs
    EnvRemove = $EnvRemove
    EnvSet = $EnvSet
  }
}

Add-Gate "backend-ruff-check" "api" $Python @("-m", "ruff", "check", "src", "tests", "scripts")
Add-Gate "backend-ruff-format" "api" $Python @("-m", "ruff", "format", "--check", "src", "tests", "scripts")
Add-Gate "backend-mypy-ratchet" "" $Python @("ops/checks/mypy_ratchet.py")
Add-Gate "backend-import-lint" "" $Python @("ops/checks/import_lint.py")
Add-Gate "backend-schema-gates" "" $Python @("ops/checks/schema_gates.py")
# 票 195：pytest 参数只有一处（ops/checks/pytest-plan.json），由 ops/checks/pytest_plan.py
# 解析并执行：并行档（-n，PYTEST_WORKERS 可调）+ deselect 三条，再串行补跑同一份清单。
# 默认那遍必须是 SQLite（档位里 unset SLIPSTREAM_TEST_DATABASE_URL），--full 再加跑
# PostgreSQL 那遍；两遍参数与 ops/verify.sh 完全相同。
Add-Gate "backend-pytest" "api" $Python @("$Root/ops/checks/pytest_plan.py", "run", "sqlite") @("SLIPSTREAM_TEST_DATABASE_URL")
Add-Gate "backend-pytest-postgres" "api" $Python @("$Root/ops/checks/pytest_plan.py", "run", "postgres")
# 生成物检查只看退出码：脚本启动时的告警走 stderr，不算失败。
Add-Gate "generated-contract" "" $Python @("ops/contract/gen_ts.py", "--check")
Add-Gate "repo-authz-gate" "" $Python @("ops/checks/authz_gate.py")
Add-Gate "repo-endpoint-inventory" "" $Python @("ops/checks/endpoint_inventory.py")
Add-Gate "frontend-typecheck" "web" $Npm @("run", "typecheck")
Add-Gate "frontend-lint" "web" $Npm @("run", "lint")
Add-Gate "frontend-test" "web" $Npm @("test")
Add-Gate "frontend-contract-ui-foundation" "web" "node" @("scripts/check-ui-foundation.mjs")
Add-Gate "frontend-contract-semantic-dirty" "web" "node" @("scripts/check-semantic-dirty.mjs")
Add-Gate "frontend-contract-flow-search" "web" "node" @("scripts/check-flow-search.mjs")
Add-Gate "frontend-contract-dependency-direction" "web" "node" @("scripts/check-dependency-direction.mjs")
Add-Gate "frontend-contract-dashboard-date" "web" "node" @("scripts/check-dashboard-date-guard.mjs")
# 红线：不覆盖 web/dist。产物写仓库内 .scratch/tmp 下的临时目录，包体检查读同一个目录。
Add-Gate "frontend-build" "web" $Npx @("vite", "build", "--outDir", $BuildDir, "--emptyOutDir")
Add-Gate "frontend-bundle-check" "web" "node" @("scripts/check-bundle.mjs", $BuildDir)
# 响应式矩阵：8 档视口逐个断言布局（本机要有 Edge 或 Chrome；没有就在门禁里跳过）。
Add-Gate "checks-responsive-matrix" "" "node" @("ops/checks/responsive_matrix.mjs", "--dist", $BuildDir)
# 永久浏览器几何回归（规范 6.2/6.4/7.4/12/14.2/14.3/15.2/15.4/19.4）：吃本轮构建产物，约 1 分钟。
Add-Gate "checks-ui-layout" "" "node" @("ops/checks/acceptance/ui_layout_regression.mjs", "--web-root", $BuildDir)
Add-Gate "repo-route-audit" "" "node" @("web/scripts/route-audit.mjs")
Add-Gate "repo-terminology" "" "node" @("ops/checks/terminology_audit.mjs", "--strict")
Add-Gate "repo-gate-list-consistency" "" "node" @("ops/checks/gate_list_consistency.mjs")
Add-Gate "repo-spec-consistency" "" "node" @("ops/checks/spec_consistency.mjs")
Add-Gate "repo-list-contract" "" "node" @("web/scripts/list_contract_gate.mjs")
Add-Gate "repo-reference-integrity" "" "node" @("ops/checks/reference_integrity.mjs")
Add-Gate "repo-isolated-target-guard" "" "node" @("ops/checks/isolated_target_guard.mjs")

# ---- 计划 -------------------------------------------------------------------
$Plan = @(
  "backend-ruff-check",
  "backend-ruff-format",
  "backend-mypy-ratchet",
  "backend-import-lint",
  "backend-schema-gates",
  "generated-contract",
  "repo-authz-gate",
  "repo-endpoint-inventory",
  "frontend-typecheck",
  "frontend-lint",
  "frontend-test",
  "frontend-contract-ui-foundation",
  "frontend-contract-semantic-dirty",
  "frontend-contract-flow-search",
  "frontend-contract-dependency-direction",
  "frontend-contract-dashboard-date",
  "frontend-build",
  "frontend-bundle-check",
  "repo-route-audit",
  "repo-terminology",
  "repo-gate-list-consistency",
  "repo-spec-consistency",
  "repo-list-contract",
  "repo-reference-integrity",
  "repo-isolated-target-guard",
  "backend-pytest"
)
$FastPlan = @(
  "backend-ruff-check",
  "backend-ruff-format",
  "frontend-typecheck",
  "frontend-lint",
  "frontend-test",
  "repo-route-audit",
  "repo-terminology",
  "repo-list-contract",
  "repo-isolated-target-guard"
)

if ($Mode -eq "fast") {
  $script:RunPlan = [System.Collections.Generic.List[string]]::new()
  $FastPlan | ForEach-Object { $script:RunPlan.Add($_) }
} else {
  $script:RunPlan = [System.Collections.Generic.List[string]]::new()
  $Plan | ForEach-Object { $script:RunPlan.Add($_) }
}

# --full 的两个条件在启动时判定，跳过也进表格并写明原因。
$script:SkipRows = [System.Collections.Generic.List[hashtable]]::new()
$AgBinaryPath = ""
if ($Mode -eq "full") {
  if ($env:SLIPSTREAM_TEST_DATABASE_URL) {
    $script:RunPlan.Add("backend-pytest-postgres")
  } else {
    $script:SkipRows.Add(@{ Name = "backend-pytest-postgres"; Reason = "SLIPSTREAM_TEST_DATABASE_URL 未设置" })
  }
  if ($env:AG_BINARY) {
    $AgBinaryPath = $env:AG_BINARY
  } elseif (Test-Path -LiteralPath $PinnedAg) {
    $AgBinaryPath = $PinnedAg
  }
  if ($AgBinaryPath) {
    $script:GateMap["backend-binary-tests"] = @{
      Name = "backend-binary-tests"
      Dir = "api"
      Exe = $Python
      Args = @(
        "-m", "pytest",
        "tests/integration/test_ag_validate.py",
        "tests/integration/test_apply_binary_gate_real.py",
        "tests/unit/test_ag_binary_validate.py"
      )
      EnvRemove = @()
      EnvSet = @{ AG_BINARY = $AgBinaryPath }
    }
    $script:RunPlan.Add("backend-binary-tests")
    # Ticket 43: the real-gateway contract gate starts the pinned binary itself
    # (loopback ports 3800-3999) and drives one whole product flow.
    $script:GateMap["backend-real-gateway-contract"] = @{
      Name = "backend-real-gateway-contract"
      Dir = "api"
      Exe = $Python
      Args = @("-m", "pytest", "tests/real_gateway")
      EnvRemove = @()
      EnvSet = @{ AG_BINARY = $AgBinaryPath }
    }
    $script:RunPlan.Add("backend-real-gateway-contract")
  } else {
    $script:SkipRows.Add(@{ Name = "backend-binary-tests"; Reason = "AG_BINARY 未设置，且找不到 ops/experiments/ag-lab/bin-e14/agentgateway.exe" })
    $script:SkipRows.Add(@{ Name = "backend-real-gateway-contract"; Reason = "AG_BINARY 未设置，且找不到 ops/experiments/ag-lab/bin-e14/agentgateway.exe" })
  }
  # 票 127：响应式矩阵进 --full 门禁。它要一个 Chromium 内核浏览器（Edge 或 Chrome）。
  # 2026-12-23：UI 布局几何回归（约 45-60 秒）同条件进 --full，跟随同一浏览器判定。
  $browserCandidates = @(
    (Join-Path $env:ProgramFiles "Google/Chrome/Application/chrome.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Microsoft/Edge/Application/msedge.exe"),
    (Join-Path $env:ProgramFiles "Microsoft/Edge/Application/msedge.exe")
  )
  if (($browserCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) }).Count -gt 0) {
    $script:RunPlan.Add("checks-responsive-matrix")
    $script:RunPlan.Add("checks-ui-layout")
  } else {
    $script:SkipRows.Add(@{ Name = "checks-responsive-matrix"; Reason = "找不到 Edge/Chrome 浏览器，矩阵跑不了" })
    $script:SkipRows.Add(@{ Name = "checks-ui-layout"; Reason = "找不到 Edge/Chrome 浏览器，布局回归跑不了" })
  }
}

# --perf 追加在最后：它要读本轮 frontend-build 的产物，也最慢。
if ($sawPerf) {
  if (-not $AgBinaryPath) { $AgBinaryPath = $env:AG_BINARY }
  $perfArgs = @(
    "ops/checks/perf_baseline.py",
    "--json", (Join-Path $LogDir "perf-baseline.json"),
    "--bundle-dir", $BuildDir,
    "--real-gateway", "auto"
  )
  if ($env:SLIPSTREAM_PERF_DATABASE_URL) {
    $perfArgs += @("--database-url", $env:SLIPSTREAM_PERF_DATABASE_URL)
  }
  if ($reportOnly) { $perfArgs += "--report-only" }
  $perfEnv = @{}
  if ($AgBinaryPath) { $perfEnv["AG_BINARY"] = $AgBinaryPath }
  $script:GateMap["backend-perf-baseline"] = @{
    Name = "backend-perf-baseline"
    Dir = ""
    Exe = $Python
    Args = $perfArgs
    EnvRemove = @()
    EnvSet = $perfEnv
  }
  $script:RunPlan.Add("backend-perf-baseline")
}

# ---- 结果表 -----------------------------------------------------------------
$script:Results = @{}
$script:Failures = [System.Collections.Generic.List[hashtable]]::new()
$script:Jobs = [System.Collections.Generic.List[hashtable]]::new()

function Format-Secs {
  param([double]$Seconds)
  if ($Seconds -lt 1) { return "<1s" }
  return ([string][math]::Round($Seconds) + "s")
}

function Show-Table {
  Write-Host ""
  Write-Host "门禁结果"
  Write-Host ("{0,-34} {1,9}  {2}" -f "GATE", "耗时", "结果")
  Write-Host ("-" * 66)
  foreach ($name in $script:RunPlan) {
    $row = $script:Results[$name]
    if ($null -eq $row) {
      Write-Host ("{0,-34} {1,9}  {2}" -f $name, "-", "未运行（前面已失败）")
    } else {
      Write-Host ("{0,-34} {1,9}  {2}" -f $name, (Format-Secs $row.Seconds), $row.State)
    }
  }
  foreach ($skip in $script:SkipRows) {
    Write-Host ("{0,-34} {1,9}  {2}" -f $skip.Name, "-", ("SKIP（" + $skip.Reason + "）"))
  }
}

function Remove-WorkDir {
  if (Test-Path -LiteralPath $WorkDir) {
    Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Add-Failure {
  param([string]$Name, [int]$Code, [string]$Dir, [string]$Command, [string]$Log)
  $script:Failures.Add(@{
    Name = $Name
    Code = $Code
    Dir = $Dir
    Command = $Command
    Log = $Log
  })
}

function Show-Failure {
  param([hashtable]$Fail)
  Write-Host ""
  Write-Host ("门禁失败：" + $Fail.Name + "（退出码 " + $Fail.Code + "）")
  Write-Host ("目录：" + $Fail.Dir)
  Write-Host ("命令：" + $Fail.Command)
  Write-Host ("日志：" + $Fail.Log)
  Write-Host "日志末尾："
  if (Test-Path -LiteralPath $Fail.Log) {
    Get-Content -LiteralPath $Fail.Log -Tail 25 | ForEach-Object { Write-Host $_ }
  }
  Write-Host ""
  Write-Host "失败日志目录：$LogDir（成功跑完会删掉）"
  Write-Host "修好之后再跑一次 ops/verify.ps1。"
}

function Invoke-Gate {
  param([hashtable]$Gate)
  $name = $Gate.Name
  $log = Join-Path $LogDir ($name + ".log")
  $dir = if ($Gate.Dir) { Join-Path $Root $Gate.Dir } else { $Root }
  $command = (@($Gate.Exe) + $Gate.Args) -join " "
  Write-Host ("==> {0,-34}" -f $name) -NoNewline

  $savedRemove = @{}
  foreach ($key in $Gate.EnvRemove) {
    $savedRemove[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
    Remove-Item -Path ("Env:" + $key) -ErrorAction SilentlyContinue
  }
  $savedSet = @{}
  foreach ($key in $Gate.EnvSet.Keys) {
    $savedSet[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
    Set-Item -Path ("Env:" + $key) -Value $Gate.EnvSet[$key]
  }

  $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
  $code = 1
  Push-Location -LiteralPath $dir
  try {
    $global:LASTEXITCODE = $null
    & $Gate.Exe @($Gate.Args) *> $log
    if ($null -eq $LASTEXITCODE) { $code = 1 } else { $code = [int]$LASTEXITCODE }
  } catch {
    $_ | Out-String | Out-File -FilePath $log -Append -Encoding utf8
    $code = 1
  } finally {
    Pop-Location
    $stopwatch.Stop()
    foreach ($key in $savedRemove.Keys) {
      if ($null -eq $savedRemove[$key]) {
        Remove-Item -Path ("Env:" + $key) -ErrorAction SilentlyContinue
      } else {
        Set-Item -Path ("Env:" + $key) -Value $savedRemove[$key]
      }
    }
    foreach ($key in $savedSet.Keys) {
      if ($null -eq $savedSet[$key]) {
        Remove-Item -Path ("Env:" + $key) -ErrorAction SilentlyContinue
      } else {
        Set-Item -Path ("Env:" + $key) -Value $savedSet[$key]
      }
    }
  }

  $seconds = $stopwatch.Elapsed.TotalSeconds
  if ($code -eq 0) {
    $script:Results[$name] = @{ State = "PASS"; Seconds = $seconds }
    Write-Host ("PASS  " + (Format-Secs $seconds))
    # 性能基准的正文（项目/实测/目标/结果表）要看得见，不能只在日志里。
    if ($name -eq "backend-perf-baseline" -and (Test-Path -LiteralPath $log)) {
      Write-Host ""
      Get-Content -LiteralPath $log | ForEach-Object { Write-Host $_ }
      Write-Host ("性能基准日志：" + $log)
    }
    return 0
  }

  $script:Results[$name] = @{ State = ("FAIL（退出码 " + $code + "）"); Seconds = $seconds }
  Write-Host ("FAIL  " + (Format-Secs $seconds))
  Add-Failure -Name $name -Code $code -Dir $dir -Command $command -Log $log
  return $code
}

function Register-BackgroundResult {
  param($Item)
  if ($null -eq $Item -or $null -eq $Item.Name) { return }
  $name = [string]$Item.Name
  $code = [int]$Item.Code
  $seconds = [double]$Item.Seconds
  if ($code -eq 0) {
    $script:Results[$name] = @{ State = "PASS"; Seconds = $seconds }
    Write-Host ("==> {0,-34}PASS  {1}" -f $name, (Format-Secs $seconds))
    return
  }
  $script:Results[$name] = @{ State = ("FAIL（退出码 " + $code + "）"); Seconds = $seconds }
  Write-Host ("==> {0,-34}FAIL  {1}" -f $name, (Format-Secs $seconds))
  $gate = $script:GateMap[$name]
  $dir = if ($gate.Dir) { Join-Path $Root $gate.Dir } else { $Root }
  $command = (@($gate.Exe) + $gate.Args) -join " "
  Add-Failure -Name $name -Code $code -Dir $dir -Command $command -Log (Join-Path $LogDir ($name + ".log"))
}

$script:GateJobScript = {
  param([string]$Payload)
  $data = $Payload | ConvertFrom-Json
  $root = [string]$data.Root
  $logDir = [string]$data.LogDir
  $pidFile = [string]$data.PidFile
  [System.IO.File]::WriteAllText($pidFile, [string]$PID)
  foreach ($gate in @($data.Gates)) {
    $name = [string]$gate.Name
    $log = Join-Path $logDir ($name + ".log")
    $dir = if ($gate.Dir) { Join-Path $root ([string]$gate.Dir) } else { $root }
    $envSet = @{}
    if ($null -ne $gate.EnvSet) {
      foreach ($prop in $gate.EnvSet.PSObject.Properties) {
        $envSet[[string]$prop.Name] = [string]$prop.Value
      }
    }
    $savedRemove = @{}
    foreach ($key in @($gate.EnvRemove)) {
      if (-not $key) { continue }
      $savedRemove[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
      Remove-Item -Path ("Env:" + $key) -ErrorAction SilentlyContinue
    }
    $savedSet = @{}
    foreach ($key in $envSet.Keys) {
      $savedSet[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
      Set-Item -Path ("Env:" + $key) -Value $envSet[$key]
    }

    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    $code = 1
    Push-Location -LiteralPath $dir
    try {
      $global:LASTEXITCODE = $null
      $exe = [string]$gate.Exe
      $gateArgs = @($gate.Args)
      & $exe @gateArgs *> $log
      if ($null -eq $LASTEXITCODE) { $code = 1 } else { $code = [int]$LASTEXITCODE }
    } catch {
      $_ | Out-String | Out-File -FilePath $log -Append -Encoding utf8
      $code = 1
    } finally {
      Pop-Location
      $stopwatch.Stop()
      foreach ($key in $savedRemove.Keys) {
        if ($null -eq $savedRemove[$key]) {
          Remove-Item -Path ("Env:" + $key) -ErrorAction SilentlyContinue
        } else {
          Set-Item -Path ("Env:" + $key) -Value $savedRemove[$key]
        }
      }
      foreach ($key in $savedSet.Keys) {
        if ($null -eq $savedSet[$key]) {
          Remove-Item -Path ("Env:" + $key) -ErrorAction SilentlyContinue
        } else {
          Set-Item -Path ("Env:" + $key) -Value $savedSet[$key]
        }
      }
    }

    $seconds = $stopwatch.Elapsed.TotalSeconds
    Write-Output ([pscustomobject]@{ Name = $name; Code = $code; Seconds = $seconds })
    if ($code -ne 0) { break }
  }
}

function Start-GateJob {
  param([string[]]$GateNames, [string]$PidFile)
  $defs = @()
  foreach ($n in $GateNames) {
    $g = $script:GateMap[$n]
    $defs += [pscustomobject]@{
      Name = [string]$g.Name
      Dir = [string]$g.Dir
      Exe = [string]$g.Exe
      Args = @($g.Args)
      EnvRemove = @($g.EnvRemove)
      EnvSet = $g.EnvSet
    }
  }
  $payload = @{
    Root = $Root
    LogDir = $LogDir
    PidFile = $PidFile
    Gates = $defs
  } | ConvertTo-Json -Depth 8 -Compress
  $job = Start-Job -ScriptBlock $script:GateJobScript -ArgumentList $payload
  $script:Jobs.Add(@{ Job = $job; PidFile = $PidFile })
  # 等 job 写出自己的进程号：失败时要按它结束整棵进程树。
  $waited = 0
  while (-not (Test-Path -LiteralPath $PidFile) -and $waited -lt 100) {
    Start-Sleep -Milliseconds 50
    $waited++
  }
}

function Receive-BackgroundResults {
  foreach ($entry in $script:Jobs) {
    $items = @(Receive-Job -Job $entry.Job -ErrorAction SilentlyContinue)
    foreach ($item in $items) { Register-BackgroundResult $item }
  }
}

function Get-ActiveJobs {
  $active = @()
  foreach ($entry in $script:Jobs) {
    $state = [string]$entry.Job.State
    if ($state -eq "Running" -or $state -eq "NotStarted" -or $state -eq "Blocked") {
      $active += $entry.Job
    }
  }
  return $active
}

function Stop-ProcessTree {
  param([int]$ProcessId)
  if ($ProcessId -le 0) { return }
  if ($env:OS -eq "Windows_NT") {
    & taskkill.exe "/PID" $ProcessId "/T" "/F" *> $null
    return
  }
  # POSIX：先收集全部后代（ps 的父子关系），从叶子往根结束整棵树。
  $children = @{}
  foreach ($line in @(& ps -eo pid=,ppid= 2>$null)) {
    $parts = @(([string]$line).Trim() -split "\s+")
    if ($parts.Count -lt 2) { continue }
    $procId = 0
    $parentId = 0
    if ([int]::TryParse($parts[0], [ref]$procId) -and [int]::TryParse($parts[1], [ref]$parentId)) {
      if (-not $children.ContainsKey($parentId)) { $children[$parentId] = @() }
      $children[$parentId] += $procId
    }
  }
  $stack = New-Object System.Collections.Stack
  $order = [System.Collections.Generic.List[int]]::new()
  $stack.Push($ProcessId)
  while ($stack.Count -gt 0) {
    $current = [int]$stack.Pop()
    $order.Add($current)
    if ($children.ContainsKey($current)) {
      foreach ($child in $children[$current]) { $stack.Push($child) }
    }
  }
  for ($i = $order.Count - 1; $i -ge 0; $i--) {
    Stop-Process -Id $order[$i] -Force -ErrorAction SilentlyContinue
  }
}

function Stop-BackgroundJobs {
  foreach ($entry in $script:Jobs) {
    $job = $entry.Job
    $items = @(Receive-Job -Job $job -ErrorAction SilentlyContinue)
    foreach ($item in $items) { Register-BackgroundResult $item }
    $state = [string]$job.State
    if ($state -eq "Running" -or $state -eq "NotStarted" -or $state -eq "Blocked") {
      $procId = 0
      if (Test-Path -LiteralPath $entry.PidFile) {
        $raw = $null
        try { $raw = Get-Content -LiteralPath $entry.PidFile -ErrorAction SilentlyContinue | Select-Object -First 1 } catch { $raw = $null }
        if ($null -ne $raw) { [void][int]::TryParse(([string]$raw).Trim(), [ref]$procId) }
      }
      if ($procId -gt 0) { Stop-ProcessTree -ProcessId $procId }
      Wait-Job -Job $job -Timeout 10 -ErrorAction SilentlyContinue | Out-Null
      $state = [string]$job.State
      if ($state -eq "Running" -or $state -eq "NotStarted" -or $state -eq "Blocked") {
        Stop-Job -Job $job -ErrorAction SilentlyContinue
      }
    }
  }
  foreach ($entry in $script:Jobs) {
    $items = @(Receive-Job -Job $entry.Job -ErrorAction SilentlyContinue)
    foreach ($item in $items) { Register-BackgroundResult $item }
    Remove-Job -Job $entry.Job -Force -ErrorAction SilentlyContinue
  }
  $script:Jobs.Clear()
}

function Remove-FinishedJobs {
  foreach ($entry in $script:Jobs) {
    $items = @(Receive-Job -Job $entry.Job -ErrorAction SilentlyContinue)
    foreach ($item in $items) { Register-BackgroundResult $item }
    Remove-Job -Job $entry.Job -Force -ErrorAction SilentlyContinue
  }
  $script:Jobs.Clear()
}

function Finish-WithFailure {
  Stop-BackgroundJobs
  Show-Table
  foreach ($fail in $script:Failures) { Show-Failure $fail }
  exit 1
}

Write-Host "Slipstream 门禁检查"
switch ($Mode) {
  "fast" { Write-Host "模式：--fast（提交前快速档）" }
  "full" { Write-Host "模式：--full（默认 + 有条件才跑项）" }
  default { Write-Host "模式：默认" }
}
Write-Host ("仓库：" + $Root)
Write-Host ("解释器：" + $Python)
if ($Mode -ne "fast") {
  Write-Host ("构建目录：" + $BuildDir + "（仓库内 .scratch/tmp，成功后删除）")
}
if ($sawPerf) {
  Write-Host "追加：性能基准（--perf）"
}
foreach ($skip in $script:SkipRows) {
  Write-Host ("跳过：" + $skip.Name + "（" + $skip.Reason + "）")
}
Write-Host ""

if ($Mode -eq "fast") {
  foreach ($name in $script:RunPlan) {
    $code = Invoke-Gate $script:GateMap[$name]
    if ($code -ne 0) { Finish-WithFailure }
  }
} else {
  $laneNames = @("backend-pytest", "backend-pytest-postgres", "backend-binary-tests", "backend-real-gateway-contract")
  $matrixName = "checks-responsive-matrix"
  $perfName = "backend-perf-baseline"
  $laneGates = @()
  $foregroundGates = @()
  $hasMatrix = $false
  $hasPerf = $false
  foreach ($name in $script:RunPlan) {
    if ($laneNames -contains $name) {
      if ($script:GateMap.ContainsKey($name)) { $laneGates += $name }
    } elseif ($name -eq $matrixName) {
      if ($script:GateMap.ContainsKey($name)) { $hasMatrix = $true }
    } elseif ($name -eq $perfName) {
      if ($script:GateMap.ContainsKey($name)) { $hasPerf = $true }
    } else {
      $foregroundGates += $name
    }
  }
  # frontend-build 先跑：成功后尽早放行后台响应式矩阵，其余门禁仍按 RunPlan 顺序。
  if ($foregroundGates -contains "frontend-build") {
    $buildFirst = @("frontend-build")
    foreach ($name in $foregroundGates) {
      if ($name -ne "frontend-build") { $buildFirst += $name }
    }
    $foregroundGates = $buildFirst
  }
  if ($laneGates.Count -gt 0) {
    Start-GateJob -GateNames $laneGates -PidFile (Join-Path $WorkDir "lane.pid")
  }
  foreach ($name in $foregroundGates) {
    $code = Invoke-Gate $script:GateMap[$name]
    Receive-BackgroundResults
    if ($code -ne 0 -or $script:Failures.Count -gt 0) { break }
    if ($name -eq "frontend-build" -and $hasMatrix) {
      Start-GateJob -GateNames @($matrixName) -PidFile (Join-Path $WorkDir "matrix.pid")
    }
  }
  if ($script:Failures.Count -eq 0) {
    while ($true) {
      Receive-BackgroundResults
      if ($script:Failures.Count -gt 0) { break }
      $active = @(Get-ActiveJobs)
      if ($active.Count -eq 0) {
        Receive-BackgroundResults
        break
      }
      Start-Sleep -Milliseconds 200
    }
  }
  if ($script:Failures.Count -gt 0) {
    Finish-WithFailure
  }
  Remove-FinishedJobs
  if ($script:Failures.Count -gt 0) {
    Finish-WithFailure
  }
  if ($hasPerf) {
    $code = Invoke-Gate $script:GateMap[$perfName]
    if ($code -ne 0 -or $script:Failures.Count -gt 0) {
      Finish-WithFailure
    }
  }
}

Show-Table
Write-Host ""
$skipNote = ""
if ($script:SkipRows.Count -gt 0) {
  $skipNote = "；跳过 " + $script:SkipRows.Count + " 项，条件不满足"
}
Write-Host ("全部通过（" + $script:RunPlan.Count + " 项，模式：" + $Mode + $skipNote + "）。")
Remove-WorkDir
exit 0
