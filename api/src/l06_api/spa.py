"""Single-port deployment: serve the built admin console (web/dist) from the control plane.

The console is a Vite SPA. In production the control plane owns port 3700 and serves
both /api/v1 APIs and the static bundle, so operators open one URL (no separate 5173).
Deep links (/models, /settings, ...) must return index.html; unknown /api/ paths must
stay JSON 404s instead of accidentally rendering the SPA shell.

W10 ticket 35: the build also emits .br/.gz siblings (web/scripts/precompress.mjs).
The static routes below pick one from the request's Accept-Encoding instead of letting
Starlette's StaticFiles compress on every response: hashed assets stay immutable, and
a missing sibling always falls back to the next coding, then to the original file.

Resolution order for the bundle directory:
1. explicit dist_dir argument (tests / embedding);
2. SLIPSTREAM_WEB_DIST_DIR setting (deployment override);
3. <repo>/web/dist (local build: cd web && npm run build).
No bundle -> the app still boots (API-only mode, e.g. pytest or a fresh checkout).
"""

from __future__ import annotations

import mimetypes
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse

from l01_core.settings import get_settings

_REPO_ROOT = Path(__file__).resolve().parents[3]
_DEFAULT_DIST = _REPO_ROOT / "web" / "dist"

#: API/文档前缀：这些路径绝不回退到 index.html，否则前端 fetch 会拿到 HTML。
# `/v1/mcp` is the public API-key MCP surface; `/mcp` is its retired former
# prefix and deliberately returns a JSON 404 rather than the SPA shell.
_API_PREFIXES = ("api", "v1", "mcp", "openapi.json", "docs", "redoc")

#: 构建期预压缩的编码与对应后缀，按服务端偏好排序（brotli 通常最小）。
_PRECOMPRESSED_CODINGS = (("br", ".br"), ("gzip", ".gz"))

#: Vite 的 hashed assets 内容不变，可以永久缓存。
_IMMUTABLE_CACHE = "public, max-age=31536000, immutable"


def resolve_web_dist(dist_dir: str | Path | None = None) -> Path | None:
    """Return the console build directory, or None when it has not been built."""
    if dist_dir is not None:
        candidates = [Path(dist_dir)]
    else:
        configured = get_settings().web_dist_dir.strip()
        candidates = [Path(configured).expanduser()] if configured else []
        candidates.append(_DEFAULT_DIST)
    for candidate in candidates:
        resolved = candidate.resolve()
        if (resolved / "index.html").is_file():
            return resolved
    return None


def mount_web_console(app: FastAPI, dist_dir: str | Path | None = None) -> bool:
    """Mount the built console at / with an SPA fallback; returns True when mounted."""
    dist = resolve_web_dist(dist_dir)
    if dist is None:
        return False
    assets = (dist / "assets").resolve()

    @app.get("/assets/{asset_path:path}", include_in_schema=False)
    async def _web_asset(asset_path: str, request: Request):
        # StaticFiles cannot see Content-Encoding, so /assets is routed here: the
        # build-time .br/.gz sibling replaces per-request compression.
        target = _resolve_inside(assets, asset_path)
        if target is None or not target.is_file():
            return _not_found(request)
        return _static_response(target, request.headers.get("accept-encoding"), immutable=True)

    @app.get("/{full_path:path}", include_in_schema=False)
    async def _spa_fallback(full_path: str, request: Request):
        if _is_api_path(full_path):
            return _not_found(request)
        if full_path and not full_path.startswith("assets/"):
            target = _resolve_inside(dist, full_path)
            if target is not None and target.is_file():
                return _static_response(
                    target, request.headers.get("accept-encoding"), immutable=False
                )
        # Unknown path == client-side route: return the shell, never cache it.
        return _shell_response(dist)

    return True


def _is_api_path(full_path: str) -> bool:
    return any(
        full_path == prefix or full_path.startswith(prefix + "/") for prefix in _API_PREFIXES
    )


def _not_found(request: Request) -> JSONResponse:
    """Every 404 carries the request id, the shell fallback included (spec 101)."""
    request_id = getattr(request.state, "request_id", "") or ""
    return JSONResponse(
        {
            "code": "NOT_FOUND",
            "message": "请求的路径不存在",
            "details": {"path": request.url.path},
            "request_id": request_id,
        },
        status_code=404,
        headers={"X-Request-Id": request_id} if request_id else None,
    )


def _shell_response(dist: Path) -> FileResponse:
    return FileResponse(
        dist / "index.html",
        headers={"Cache-Control": "no-store", "Vary": "Accept-Encoding"},
    )


def _resolve_inside(root: Path, relative: str) -> Path | None:
    """Resolve a URL path below root, or None when it would escape (traversal)."""
    try:
        target = (root / relative).resolve()
    except (OSError, RuntimeError, ValueError):
        return None
    return target if target.is_relative_to(root) else None


def _accepted_encodings(header: str | None) -> dict[str, float]:
    """Parse Accept-Encoding into {coding: q}; a missing header means identity only."""
    accepted: dict[str, float] = {}
    if not header:
        return accepted
    for item in header.split(","):
        parts = [part.strip() for part in item.split(";")]
        coding = parts[0].lower()
        if not coding:
            continue
        quality = 1.0
        for parameter in parts[1:]:
            name, _, value = parameter.partition("=")
            if name.strip().lower() != "q":
                continue
            try:
                quality = float(value)
            except ValueError:
                quality = 0.0
        accepted[coding] = quality
    return accepted


def _choose_precompressed(target: Path, header: str | None) -> tuple[Path, str] | None:
    """Pick the best existing precompressed sibling of target, honouring q-values."""
    accepted = _accepted_encodings(header)
    if not accepted:
        return None
    wildcard = accepted.get("*")
    best: tuple[float, int, Path, str] | None = None
    for rank, (coding, suffix) in enumerate(_PRECOMPRESSED_CODINGS):
        quality = accepted.get(coding, wildcard if wildcard is not None else 0.0)
        if quality <= 0:
            continue
        sibling = target.with_name(target.name + suffix)
        if not sibling.is_file():
            # Missing build artifact: try the next coding, then identity.
            continue
        if best is None or quality > best[0]:
            best = (quality, rank, sibling, coding)
    if best is None:
        return None
    return best[2], best[3]


def _static_response(target: Path, header: str | None, *, immutable: bool) -> FileResponse:
    headers: dict[str, str] = {"Vary": "Accept-Encoding"}
    chosen = _choose_precompressed(target, header)
    served = target
    if chosen is not None:
        served, coding = chosen
        headers["Content-Encoding"] = coding
    if immutable:
        headers["Cache-Control"] = _IMMUTABLE_CACHE
    elif target.name == "index.html":
        headers["Cache-Control"] = "no-store"
    # The original name owns the media type; the .br/.gz suffix does not.
    media_type = mimetypes.guess_type(target.name)[0]
    return FileResponse(served, headers=headers, media_type=media_type)
