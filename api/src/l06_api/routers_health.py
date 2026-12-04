"""用户平台健康检查（存活探针）。

W7 乙-1（票 74）：这是唯一免登录的接口，所以它只回一个状态。适配器名、IR 版本与
基座网关端口都是部署细节，原本随这个免登录响应出去，现在挪到有会话门的
GET /api/v1/gateway/runtime（字段名不变）。请求编号仍由全局中间件写在
X-Request-Id 响应头里，统一信封要素不受影响。
"""

from __future__ import annotations

from fastapi import APIRouter

from l06_api.responses.meta import HealthOut

router = APIRouter(tags=["health"])


@router.get("/api/v1/health", response_model=HealthOut)
def health() -> dict:
    return {"status": "ok"}
