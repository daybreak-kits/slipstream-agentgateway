"""单端口部署：构建产物托管与 SPA 回退。"""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from l06_api.spa import mount_web_console


def _build_dist(tmp_path: Path) -> Path:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "assets" / "index-abc123.js").write_text("console.log('ok');", encoding="utf-8")
    (dist / "index.html").write_text('<!doctype html><div id="root"></div>', encoding="utf-8")
    return dist


def test_mount_serves_shell_assets_and_deep_links(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    app = FastAPI()
    assert mount_web_console(app, dist_dir=dist) is True
    client = TestClient(app)

    root = client.get("/")
    assert root.status_code == 200
    assert 'id="root"' in root.text

    deep_link = client.get("/models")
    assert deep_link.status_code == 200
    assert 'id="root"' in deep_link.text
    assert deep_link.headers["cache-control"] == "no-store"

    # /assets 由专门的静态路由托管（W10 票 35：按 Accept-Encoding 发预压缩文件），
    # 命中后不再进入 SPA 回退；hashed 资产带 immutable 长缓存。
    asset = client.get("/assets/index-abc123.js")
    assert asset.status_code == 200
    assert "console.log" in asset.text


def test_unknown_admin_path_stays_json_404(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    app = FastAPI()

    @app.middleware("http")
    async def _request_id(request, call_next):  # noqa: ANN001 - test double
        request.state.request_id = "rid-spa-test"
        response = await call_next(request)
        response.headers["x-request-id"] = "rid-spa-test"
        return response

    assert mount_web_console(app, dist_dir=dist) is True
    client = TestClient(app)

    response = client.get("/api/v1/definitely-not-a-route")
    body = response.json()
    assert response.status_code == 404
    assert body["code"] == "NOT_FOUND"
    # 甲-4: the page-fallback 404 carries details and the request id too.
    assert body["details"] == {"path": "/api/v1/definitely-not-a-route"}
    assert body["request_id"] == "rid-spa-test"
    assert response.headers["x-request-id"] == "rid-spa-test"


def test_framework_owned_routes_win_over_spa_fallback(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    app = FastAPI()
    assert mount_web_console(app, dist_dir=dist) is True
    client = TestClient(app)

    assert client.get("/openapi.json").status_code == 200


def test_mount_skipped_without_bundle(tmp_path: Path) -> None:
    empty = tmp_path / "empty"
    empty.mkdir()
    app = FastAPI()
    assert mount_web_console(app, dist_dir=empty) is False
    assert TestClient(app).get("/").status_code == 404


# --------------------------------------------------------- precompressed assets
# W10 ticket 35: the console ships .br/.gz siblings made at build time and the
# control plane picks one from Accept-Encoding instead of compressing per request.


def _write_asset(dist: Path, name: str = "index-abc123.js") -> tuple[Path, bytes]:
    raw = (dist / "assets" / name).read_bytes()
    return dist / "assets" / name, raw


def _add_gzip(path: Path, raw: bytes) -> bytes:
    import gzip

    payload = gzip.compress(raw, mtime=0)
    path.with_name(path.name + ".gz").write_bytes(payload)
    return payload


def _add_brotli(path: Path, raw: bytes) -> bytes:
    payload = b"brotli:" + raw
    path.with_name(path.name + ".br").write_bytes(payload)
    return payload


def test_brotli_is_preferred_and_keeps_the_immutable_cache_header(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    path, raw = _write_asset(dist)
    _add_gzip(path, raw)
    brotli = _add_brotli(path, raw)
    app = FastAPI()
    mount_web_console(app, dist_dir=dist)
    client = TestClient(app)

    response = client.get("/assets/index-abc123.js", headers={"Accept-Encoding": "br, gzip"})

    assert response.status_code == 200
    assert response.headers["content-encoding"] == "br"
    assert "accept-encoding" in response.headers["vary"].lower()
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert response.headers["content-length"] == str(len(brotli))
    assert response.content == brotli


def test_gzip_is_used_when_brotli_is_not_accepted(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    path, raw = _write_asset(dist)
    gzipped = _add_gzip(path, raw)
    _add_brotli(path, raw)
    app = FastAPI()
    mount_web_console(app, dist_dir=dist)
    client = TestClient(app)

    response = client.get("/assets/index-abc123.js", headers={"Accept-Encoding": "gzip"})

    assert response.status_code == 200
    assert response.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in response.headers["vary"].lower()
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
    # httpx transparently decodes gzip; the header proves the precompressed
    # file (exact byte length) was the one on the wire.
    assert response.headers["content-length"] == str(len(gzipped))
    assert response.content == raw


def test_identity_is_served_when_no_compression_is_accepted(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    path, raw = _write_asset(dist)
    _add_gzip(path, raw)
    _add_brotli(path, raw)
    app = FastAPI()
    mount_web_console(app, dist_dir=dist)
    client = TestClient(app)

    response = client.get("/assets/index-abc123.js", headers={"Accept-Encoding": "identity"})

    assert response.status_code == 200
    assert "content-encoding" not in response.headers
    assert "accept-encoding" in response.headers["vary"].lower()
    assert response.content == raw


def test_zero_quality_codings_fall_back_to_identity(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    path, raw = _write_asset(dist)
    _add_gzip(path, raw)
    _add_brotli(path, raw)
    app = FastAPI()
    mount_web_console(app, dist_dir=dist)
    client = TestClient(app)

    response = client.get(
        "/assets/index-abc123.js", headers={"Accept-Encoding": "br;q=0, gzip;q=0"}
    )

    assert response.status_code == 200
    assert "content-encoding" not in response.headers
    assert response.content == raw


def test_missing_precompressed_variant_falls_back_to_identity(tmp_path: Path) -> None:
    """Only 38 bytes of brotli help if the .br file was not built; never invent one."""
    dist = _build_dist(tmp_path)
    path, raw = _write_asset(dist)
    app = FastAPI()
    mount_web_console(app, dist_dir=dist)
    client = TestClient(app)

    response = client.get("/assets/index-abc123.js", headers={"Accept-Encoding": "br"})

    assert response.status_code == 200
    assert "content-encoding" not in response.headers
    assert response.content == raw


def test_brotli_request_falls_through_to_gzip_when_br_is_missing(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    path, raw = _write_asset(dist)
    gzipped = _add_gzip(path, raw)
    app = FastAPI()
    mount_web_console(app, dist_dir=dist)
    client = TestClient(app)

    response = client.get("/assets/index-abc123.js", headers={"Accept-Encoding": "br, gzip"})

    assert response.status_code == 200
    assert response.headers["content-encoding"] == "gzip"
    assert response.headers["content-length"] == str(len(gzipped))


def test_unknown_asset_is_a_404_not_the_spa_shell(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    app = FastAPI()
    mount_web_console(app, dist_dir=dist)
    client = TestClient(app)

    response = client.get("/assets/does-not-exist.js")

    assert response.status_code == 404
    assert 'id="root"' not in response.text


def test_asset_path_traversal_is_refused(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    outside = tmp_path / "secret.txt"
    outside.write_text("TOP SECRET", encoding="utf-8")
    app = FastAPI()
    mount_web_console(app, dist_dir=dist)
    client = TestClient(app)

    for path in (
        "/assets/..%2F..%2Fsecret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "/..%2Fsecret.txt",
    ):
        response = client.get(path)
        assert response.status_code != 200 or "TOP SECRET" not in response.text, path
        assert "TOP SECRET" not in response.text, path


def test_index_html_is_never_cached(tmp_path: Path) -> None:
    dist = _build_dist(tmp_path)
    app = FastAPI()
    mount_web_console(app, dist_dir=dist)
    client = TestClient(app)

    for path in ("/", "/models", "/index.html"):
        response = client.get(path)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store", path
