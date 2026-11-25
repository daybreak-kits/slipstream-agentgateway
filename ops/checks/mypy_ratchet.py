#!/usr/bin/env python3
"""mypy 棘轮：存量错误记成基线，只允许零新增。

每条错误规范化成「文件、错误码、错误消息的第一行」。行号不参与比对：同一文件里错误
上下移动（前面加了几行代码）不该算新增，只在打印新增条目时带上本次运行的行号。

与 ops/checks/mypy-baseline.txt 按多重集比对（同一条错误出现两次就是两行）：

- 出现基线里没有的条目 → 失败（退出码 1），打印新增条目及其文件:行号；
- 基线里有、现在消失的条目 → 只提示可以收紧基线，不失败；
- --update-baseline → 只在错误总数变少、且没有新增条目时重写基线（行数必须更少）；
  基线文件不存在时生成初始基线。

用法（仓库根目录）：

    python api/.venv/Scripts/python.exe ops/checks/mypy_ratchet.py
    python api/.venv/Scripts/python.exe ops/checks/mypy_ratchet.py --update-baseline
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

# Windows 管道默认按区域编码（cp936）输出，CI 与跨平台读日志都会乱码；统一 UTF-8。
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

REPO_ROOT = Path(__file__).resolve().parents[2]
API_DIR = REPO_ROOT / "api"
BASELINE = Path(__file__).resolve().parent / "mypy-baseline.txt"

# mypy 的错误行：src/a/b.py:12: error: message  [code]
_ERROR_LINE = re.compile(r"^(?P<file>.+?):(?P<line>\d+): error: (?P<message>.*)$")
_ERROR_CODE = re.compile(r"\s*\[(?P<code>[a-z0-9-]+)\]\s*$")
_FOUND = re.compile(r"^Found (?P<count>\d+) errors? in (?P<files>\d+) files?", re.MULTILINE)


@dataclass(frozen=True)
class Entry:
    """一条规范化后的 mypy 错误（行号只用于打印，不参与比对）。"""

    file: str
    line: int
    code: str
    message: str

    @property
    def key(self) -> tuple[str, str, str]:
        return (self.file, self.code, self.message)

    def baseline_line(self) -> str:
        return f"{self.file}\t{self.code}\t{self.message}"


def _normalize_file(raw: str) -> str:
    """Windows 与 Linux 的路径分隔符统一成 /，基线才能跨平台复用。"""
    return raw.replace("\\", "/").strip()


def parse_output(output: str) -> list[Entry]:
    """把 mypy 输出解析成规范化条目；note 行与汇总行不计。"""
    entries: list[Entry] = []
    for line in output.splitlines():
        match = _ERROR_LINE.match(line)
        if not match:
            continue
        message = match.group("message").strip()
        code = ""
        code_match = _ERROR_CODE.search(message)
        if code_match:
            code = code_match.group("code")
            message = message[: code_match.start()].strip()
        # 「错误消息的第一行」：mypy 偶有多行消息，只取首行参与比对。
        message = message.splitlines()[0] if message else ""
        entries.append(
            Entry(
                file=_normalize_file(match.group("file")),
                line=int(match.group("line")),
                code=code,
                message=message,
            )
        )
    return entries


def run_mypy() -> tuple[str, int]:
    """在 api/ 下用当前解释器跑 python -m mypy src，返回（合并输出，退出码）。"""
    try:
        process = subprocess.run(
            [sys.executable, "-m", "mypy", "src"],
            cwd=API_DIR,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError as error:
        raise SystemExit(f"无法启动 mypy（{sys.executable} -m mypy）：{error}") from error
    return process.stdout + process.stderr, process.returncode


def load_baseline(path: Path) -> Counter[tuple[str, str, str]]:
    counter: Counter[tuple[str, str, str]] = Counter()
    if not path.exists():
        return counter
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) != 3:
            raise SystemExit(f"基线文件格式不对（应为 文件<TAB>错误码<TAB>消息）：{line!r}")
        counter[(parts[0], parts[1], parts[2])] += 1
    return counter


def write_baseline(entries: list[Entry], path: Path) -> None:
    lines = sorted(entry.baseline_line() for entry in entries)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")


def print_entries(title: str, entries: list[Entry], mark: str) -> None:
    print(title)
    for entry in entries:
        code = f"[{entry.code}] " if entry.code else ""
        print(f"  {mark} {entry.file}:{entry.line}  {code}{entry.message}")


def split_new_entries(entries: list[Entry], new: Counter[tuple[str, str, str]]) -> list[Entry]:
    """按当前运行的行号列出新增条目（多重集：同一条错误出现几次就列几次）。"""
    remaining = Counter(new)
    picked: list[Entry] = []
    for entry in entries:
        if remaining[entry.key] <= 0:
            continue
        picked.append(entry)
        remaining[entry.key] -= 1
    return picked


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="mypy 零新增棘轮")
    parser.add_argument(
        "--update-baseline",
        action="store_true",
        help="错误数变少时把当前结果写回基线（不允许新增条目）",
    )
    args = parser.parse_args(argv)

    output, returncode = run_mypy()
    if returncode not in (0, 1):
        print(f"mypy 运行失败（退出码 {returncode}）：\n{output.strip()}", file=sys.stderr)
        return 2
    entries = parse_output(output)
    summary = _FOUND.search(output)
    if summary and int(summary.group("count")) != len(entries):
        print(
            "解析结果与 mypy 汇总不一致："
            f"汇总 {summary.group('count')} 条，解析 {len(entries)} 条。\n{output}",
            file=sys.stderr,
        )
        return 2

    current = Counter(entry.key for entry in entries)
    baseline = load_baseline(BASELINE)
    new = current - baseline
    gone = baseline - current

    if args.update_baseline:
        return _update_baseline(entries, new, baseline)

    total = sum(baseline.values())
    files = len({entry.file for entry in entries})
    print(
        f"mypy：当前 {len(entries)} 条错误（{files} 个文件）"
        f" · 基线 {total} 条 · 新增 {sum(new.values())} 条"
    )

    if new:
        print_entries("新增条目（基线里没有）：", split_new_entries(entries, new), "+")
        print("mypy 出现基线之外的新错误：修掉，或在错误数确定变少时才收紧基线。", file=sys.stderr)
        return 1

    if gone:
        print(f"基线里有 {sum(gone.values())} 条已消失（可以用 --update-baseline 收紧基线）：")
        for (file, code, message), count in sorted(gone.items()):
            code_part = f"[{code}] " if code else ""
            suffix = f"（×{count}）" if count > 1 else ""
            print(f"  - {file}  {code_part}{message}{suffix}")

    print("mypy 零新增通过")
    return 0


def _update_baseline(
    entries: list[Entry],
    new: Counter[tuple[str, str, str]],
    baseline: Counter[tuple[str, str, str]],
) -> int:
    """收紧基线：首次生成，或错误数确实变少且没有新增条目。"""
    if not BASELINE.exists():
        write_baseline(entries, BASELINE)
        print(f"已生成初始基线：{BASELINE}（{len(entries)} 条）")
        return 0

    if new:
        print_entries(
            "拒绝更新基线：出现基线里没有的新增条目：", split_new_entries(entries, new), "+"
        )
        return 1

    before = sum(baseline.values())
    if len(entries) >= before:
        print(
            f"拒绝更新基线：错误数没有变少（当前 {len(entries)} 条，基线 {before} 条）。",
            file=sys.stderr,
        )
        return 1

    write_baseline(entries, BASELINE)
    print(f"已收紧基线：{before} 条 -> {len(entries)} 条（{BASELINE}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
