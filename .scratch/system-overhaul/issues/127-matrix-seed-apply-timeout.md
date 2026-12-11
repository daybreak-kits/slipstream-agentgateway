# 127: 隔离站点的矩阵造数卡在 30s 超时（无数据面时保存接口等确认）

**What to build:** 响应式矩阵在隔离站点上跑全量时，96 条里有 25 条失败，根因一致：矩阵脚本播种数据时调 `POST /api/v1/upstream-models` 等保存类接口，隔离栈没有可用数据面网关，接口一路等到确认截止才返回 502，正好撞上 Playwright 的 30s 客户端超时。这是造数失败，不是布局断言失败——1920/2560 全 PASS。

## 已证实的证据（2026-12-10）

- 栈：隔离站点 `SLIPSTREAM_AG_BINARY=""`、`gateway:15000` 不可达。
- 复现脚本 `.scratch/probe_hang.py`（已删）：TestClient + `faulthandler.dump_traceback_later(15)`，栈为
  `routers_models.py:317 create_upstream_model` → `rollout.py:943/268 save_and_apply` → `rollout.py:371 wait_for_sync(deadline_s=CONFIRM_DEADLINE_S)` → `runtime_status.py:380 time.sleep(interval_s)`；
  实测 `POST /api/v1/upstream-models` 在 **30.2s 返回 502**（不是永久挂死，是确认截止 + 客户端 30s 超时先到）。
- 真实部署有网关时同一接口亚秒返回，所以只在「无数据面」的隔离栈暴露。

## 落地（2026-12-11）

选定的是修法 1 的变体：**不是缩短确认截止，而是让隔离栈如实声明「管理接口关闭」**（`SLIPSTREAM_AG_ADMIN_ADDR=off`）。原因：缩短截止只是让失败来得更快，造数仍然 502；而管理接口 off 时 `admin_base_url()` 返回空串，适配器不发探测、`wait_for_sync` 走 ADR-038 的「写成功即生效」立即成功——语义正确（隔离栈确实没有管理接口可确认），造数才能真正成功。

- `ops/checks/responsive_matrix.mjs`：隔离站点 env 增加 `SLIPSTREAM_AG_ADMIN_ADDR: "off"`（带注释说明根因）。
- 全量矩阵复跑：**PASS 96 / FAIL 0**（ops/checks/.logs/responsive/matrix-20261211-101322），25 条造数失败全部转绿；member-board.1536 一条 56.5s，其余正常。
- 矩阵进 --full 门禁：`ops/verify.sh` 新增 `checks-responsive-matrix`（条件：本机有 Edge/Chrome；矩阵新增 `--dist` 参数，门禁喂本轮 frontend-build 的产物目录，不覆盖仓库内 web/dist）。
- 票 125 的「全量矩阵」遗留框随本票勾掉。

## 可选修法（未实施，待拍板）

1. 环境变量缩短隔离栈的确认截止（如 `SLIPSTREAM_CONFIRM_DEADLINE_S=3`），改动最小，但故意让造数走一次失败保存。
2. 网关明确不可用时保存接口立即 503，不进入确认轮询（产品语义更准，影响面大，要评估「网关暂时离线时保存」的既有契约）。
3. 矩阵造数绕开 save_and_apply（直接写库或经测试专用端点），测试专用，不动产品语义。
4. 允许矩阵在隔离栈只跑不依赖保存的用例，把 25 条标记为环境受限（会让矩阵失去部分覆盖）。

倾向：先做 1（一行 env + 默认值不变），把 25 条跑绿；2 单独立项评估。

## 状态

- [x] 选定修法（隔离栈管理接口声明 off，见上）
- [x] 隔离栈矩阵全量跑绿（PASS 96 / FAIL 0）
- [x] 矩阵进门禁（ops/verify.sh --full 的 checks-responsive-matrix）

Status: resolved（2026-12-11）
