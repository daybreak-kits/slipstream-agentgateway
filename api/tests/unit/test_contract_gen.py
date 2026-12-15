"""The generated web contract and the contract doc block must stay reproducible."""

from __future__ import annotations

import inspect
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
GENERATOR = REPO_ROOT / "ops" / "contract" / "gen_ts.py"
DOC = REPO_ROOT / "docs" / "api-contract.md"


def _run(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(GENERATOR), *args],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
        env=env,
    )


def _load_generator() -> Any:
    sys.path.insert(0, str(GENERATOR.parent))
    import gen_ts

    return gen_ts


def _copy_doc(tmp_path: Path) -> Path:
    doc = tmp_path / "api-contract.md"
    doc.write_text(DOC.read_text(encoding="utf-8"), encoding="utf-8")
    return doc


def test_generated_contract_is_current() -> None:
    result = _run("--check")
    assert result.returncode == 0, result.stderr or result.stdout


def test_generator_keeps_its_throwaway_database_out_of_the_repo_root(
    tmp_path: Path,
) -> None:
    """TEMP/TMP/TMPDIR 都不可用时 tempfile 退回 cwd；生成器的临时库不能因此落在仓库根。"""
    gen_ts = _load_generator()
    scratch = gen_ts.SCRATCH_DIR
    # 落点必须在仓库内被忽略的目录里，不能是 cwd，也不能是系统临时目录
    assert (REPO_ROOT / "api") in scratch.parents
    assert scratch.name.startswith(".tmp-")
    assert "dir=SCRATCH_DIR" in inspect.getsource(gen_ts._build_app)

    missing = str(tmp_path / "no-such-temp")
    env = {**os.environ, "TMPDIR": missing, "TEMP": missing, "TMP": missing}
    residue_before = set(REPO_ROOT.glob("slipstream-contract-*"))

    result = _run(
        "--output",
        str(tmp_path / "contract.ts"),
        "--doc-output",
        str(_copy_doc(tmp_path)),
        env=env,
    )

    assert result.returncode == 0, result.stderr
    assert set(REPO_ROOT.glob("slipstream-contract-*")) - residue_before == set()


def test_generator_is_deterministic_and_has_the_revision_enum() -> None:
    gen_ts = _load_generator()

    first = gen_ts.render()
    second = gen_ts.render()
    assert first == second
    assert first.startswith(gen_ts.HEADER)
    assert "export const RevisionStatus = {" in first
    assert '"superseded"' in first
    assert "export const PAGE_SIZE_TIERS = [25, 50, 100, 200] as const;" in first


def test_contract_doc_has_exactly_one_generated_block() -> None:
    text = DOC.read_text(encoding="utf-8")
    assert text.count("<!-- generated:start -->") == 1
    assert text.count("<!-- generated:end -->") == 1
    assert text.index("<!-- generated:start -->") < text.index("<!-- generated:end -->")


def test_doc_block_lists_counts_and_every_operation() -> None:
    gen_ts = _load_generator()
    spec = {
        "paths": {
            "/api/v1/zeta": {"get": {"summary": "Zeta", "description": "ignored"}},
            "/api/v1/alpha": {
                "post": {"summary": None, "description": "第一行说明\n第二行不出现"},
                "delete": {"summary": "带|竖线 — 破折号"},
            },
        }
    }
    permissions = {
        ("/api/v1/zeta", "get"): ("zeta:read",),
        ("/api/v1/alpha", "post"): ("alpha:write", "billing:cost"),
        ("/api/v1/alpha", "delete"): (),
    }

    block = gen_ts.render_doc(spec, permissions)
    assert block == gen_ts.render_doc(spec, permissions)
    assert "2 条路径 / 3 个操作" in block
    assert "| GET | `/api/v1/zeta` | Zeta | `zeta:read` |" in block
    assert "| POST | `/api/v1/alpha` | 第一行说明 | `alpha:write`、`billing:cost` |" in block
    # Pipes are escaped (markdown tables) and dashes follow the docs punctuation rule.
    assert "| DELETE | `/api/v1/alpha` | 带\\|竖线 - 破折号 | 无 |" in block
    # Methods keep the declared order inside a path, not insertion order.
    assert block.index("| POST | `/api/v1/alpha`") < block.index("| DELETE | `/api/v1/alpha`")


def test_doc_block_requires_a_permission_for_every_operation() -> None:
    gen_ts = _load_generator()
    with pytest.raises(RuntimeError, match="权限采集缺少 GET /api/v1/zeta"):
        gen_ts.render_doc({"paths": {"/api/v1/zeta": {"get": {}}}}, {})


def test_replace_generated_block_keeps_handwritten_sections() -> None:
    gen_ts = _load_generator()
    doc = (
        "# 标题\n\n手写上文\n\n"
        "<!-- generated:start -->\n旧内容\n<!-- generated:end -->\n\n手写下文\n"
    )

    replaced = gen_ts.replace_generated_block(doc, "新内容", Path("x.md"))

    assert replaced == (
        "# 标题\n\n手写上文\n\n"
        "<!-- generated:start -->\n新内容\n<!-- generated:end -->\n\n手写下文\n"
    )
    assert replaced.count(gen_ts.DOC_START) == 1


def test_replace_generated_block_requires_both_markers() -> None:
    gen_ts = _load_generator()
    with pytest.raises(SystemExit):
        gen_ts.replace_generated_block("# 没有标记\n", "新内容", Path("x.md"))


def test_check_detects_a_stale_contract_file(tmp_path: Path) -> None:
    output = tmp_path / "contract.ts"
    doc = _copy_doc(tmp_path)

    generated = _run("--output", str(output), "--doc-output", str(doc), "--check")
    assert generated.returncode == 1
    assert "web contract 过期" in generated.stderr

    write = _run("--output", str(output), "--doc-output", str(doc))
    assert write.returncode == 0, write.stderr
    checked = _run("--output", str(output), "--doc-output", str(doc), "--check")
    assert checked.returncode == 0, checked.stderr

    output.write_text(output.read_text(encoding="utf-8") + "// 手改\n", encoding="utf-8")
    stale = _run("--output", str(output), "--doc-output", str(doc), "--check")
    assert stale.returncode == 1
    assert "web contract 过期" in stale.stderr


def test_check_detects_a_stale_doc_block(tmp_path: Path) -> None:
    output = tmp_path / "contract.ts"
    doc = _copy_doc(tmp_path)
    assert _run("--output", str(output), "--doc-output", str(doc)).returncode == 0

    text = doc.read_text(encoding="utf-8")
    doc.write_text(text.replace("**接口面基线：", "**接口面基线（手改）：", 1), encoding="utf-8")

    stale = _run("--output", str(output), "--doc-output", str(doc), "--check")
    assert stale.returncode == 1
    assert "接口契约文档过期" in stale.stderr
