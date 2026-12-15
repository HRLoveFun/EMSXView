#!/usr/bin/env python
"""本地增量自检统一入口：默认按改动范围选测，全量以 CI 为准。

用法::

    python scripts/devtools/self_check.py                    # 相对 origin/main 的改动范围
    python scripts/devtools/self_check.py --base HEAD~1
    python scripts/devtools/self_check.py --scope full       # 跨模块/公共层变更（或 CI 不可用时）
    python scripts/devtools/self_check.py --list             # 只打印将执行的步骤
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.devtools import metrics  # noqa: E402

FE_SUFFIXES = {".ts", ".tsx", ".js", ".jsx", ".css"}
LINT_SUFFIXES = {".ts", ".tsx", ".js", ".jsx"}
DOC_SUFFIXES = {".md"}
FRONTEND_PREFIXES = (
    "frontend/",
    "ExecutionView/module/",
    "CostView/module/",
    "MarketView/module/",
    "ExecutionView/standalone/",
    "CostView/standalone/",
    "MarketView/standalone/",
)
TEST_SUITES = (
    ("backend", "backend/api/tests"),
    ("costview", "CostView/tests"),
    ("marketview", "MarketView/tests"),
    ("quality_gate", "scripts/quality_gate/tests"),
    ("cleanup", "scripts/cleanup/tests"),
    ("devtools", "scripts/devtools/tests"),
)
FULL_TRIGGER_FILES = {
    "conftest.py",
    "package.json",
    "package-lock.json",
    "ExecutionView/package.json",
    "frontend/package.json",
    "frontend/tsconfig.json",
    "frontend/tsconfig.app.json",
    "frontend/tsconfig.node.json",
    "frontend/vite.config.ts",
    "frontend/vite.base.ts",
    "frontend/eslint.config.js",
    "backend/api/requirements.txt",
    "backend/api/pytest.ini",
    "CostView/api/requirements.txt",
    "CostView/pyproject.toml",
    "MarketView/requirements.txt",
    "MarketView/requirements-dev.txt",
    "platform_data/pyproject.toml",
}
CONFIG_BASENAMES = {
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "pytest.ini",
    "pyproject.toml",
}


def _is_full_trigger(path: str) -> bool:
    """公共入口 / 依赖 / 测试与构建配置变更 → 需要全量自检。"""
    p = _posix(path)
    if p in FULL_TRIGGER_FILES or p.startswith("platform_data/contracts/"):
        return True
    name = Path(p).name
    if name in CONFIG_BASENAMES or name.startswith("requirements"):
        return True
    if p.startswith("frontend/") and (
        name.startswith(("tsconfig", "vite.")) or name == "eslint.config.js"
    ):
        return True
    return False


@dataclass
class Step:
    """一个自检步骤。"""

    name: str
    cmd: list[str]
    reason: str = ""
    cwd: str = "."


def _force_utf8_stdout() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001 - 非文本流或旧环境忽略
            pass


def _npm(name: str) -> str:
    return f"{name}.cmd" if os.name == "nt" else name


def _posix(path: str) -> str:
    return path.replace("\\", "/")


def _under(path: str, prefix: str) -> bool:
    prefix = _posix(prefix).rstrip("/")
    path = _posix(path)
    return path == prefix or path.startswith(prefix + "/")


def classify_file(path: str) -> set[str]:
    """把仓库相对路径归类（可多标签）。"""
    p = _posix(path)
    suffix = Path(p).suffix.lower()
    tags: set[str] = set()
    if suffix in DOC_SUFFIXES or p.startswith(("docs/", "specs/")):
        tags.add("docs")
    if p.startswith(FRONTEND_PREFIXES) and suffix in FE_SUFFIXES:
        tags.add("frontend")
    if suffix == ".py":
        tags |= _python_tag(p)
    if p.endswith(".ps1"):
        tags.add("powershell")
    if _is_full_trigger(p):
        tags.add("infra")
    return tags


def _python_tag(path: str) -> set[str]:
    if path.startswith("backend/"):
        return {"backend"}
    if path.startswith("CostView/"):
        return {"costview"}
    if path.startswith("MarketView/"):
        return {"marketview"}
    if path.startswith(("data_access/", "platform_data/")):
        return {"data"}
    if path.startswith("scripts/"):
        return {"scripts"}
    return set()


def risk_flags(paths: list[str]) -> list[str]:
    """标出高风险改动类别（仅提示，不改变复核档位）。"""
    flags: set[str] = set()
    for raw in paths:
        p = _posix(raw)
        low = p.lower()
        if p.startswith(("data_access/", "platform_data/")) and p.endswith(".py"):
            flags.add("data-access")
        if (
            p.startswith("platform_data/contracts/")
            or p.startswith("backend/api/schemas/")
            or p == "docs/schema-contract.md"
        ):
            flags.add("contract")
        if any(k in low for k in ("auth", "compliance", "permission", "security")):
            flags.add("auth-compliance")
        if any(k in low for k in ("/repositories/", "repo.py", "database", "db.py", "sql")):
            flags.add("sql-db")
        if "boundary" in low or "boundaries" in low:
            flags.add("boundary")
        if "golden" in low:
            flags.add("golden")
    return sorted(flags)


def full_escalation(paths: list[str]) -> str:
    """跨切面改动强制升级为全量自检，返回原因（空串=不升级）。"""
    for raw in paths:
        p = _posix(raw)
        if p.startswith("platform_data/contracts/"):
            return f"跨模块契约变更: {p}"
        if _is_full_trigger(p):
            return f"公共入口/依赖/测试配置变更: {p}"
    return ""


def _git(root: Path, *args: str) -> tuple[int, str]:
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        return proc.returncode, (proc.stdout or "").strip()
    except OSError:
        return 1, ""


def resolve_base(root: Path, explicit: str | None = None) -> str:
    """确定对比基线提交：显式参数 > origin/main merge-base > HEAD~1。"""
    if explicit:
        code, sha = _git(root, "rev-parse", "--verify", "--quiet", f"{explicit}^{{commit}}")
        if code != 0 or not sha:
            raise ValueError(f"无效的 --base 引用: {explicit}")
        return sha
    for ref in ("origin/main", "origin/master", "main", "master"):
        code, _ = _git(root, "rev-parse", "--verify", "--quiet", ref)
        if code != 0:
            continue
        code, base = _git(root, "merge-base", "HEAD", ref)
        if code == 0 and base:
            return base
    code, _ = _git(root, "rev-parse", "--verify", "--quiet", "HEAD~1")
    return "HEAD~1" if code == 0 else ""


def collect_changed_files(root: Path, base: str) -> list[str]:
    """收集已提交 + 暂存 + 未暂存 + 未跟踪的改动（仓库相对 posix 路径）。"""
    files: set[str] = set()
    if base:
        code, out = _git(root, "diff", "--name-only", base, "--")
        if code != 0:
            raise RuntimeError(f"git diff 失败（base={base}）")
        if out:
            files.update(_posix(line.strip()) for line in out.splitlines() if line.strip())
    else:
        for extra in (("diff", "--name-only", "HEAD", "--"), ("diff", "--cached", "--name-only")):
            code, out = _git(root, *extra)
            if code == 0 and out:
                files.update(_posix(line.strip()) for line in out.splitlines() if line.strip())
    code, out = _git(root, "ls-files", "--others", "--exclude-standard")
    if code != 0:
        raise RuntimeError("git ls-files 失败（当前目录不是 git 仓库？）")
    if out:
        files.update(_posix(line.strip()) for line in out.splitlines() if line.strip())
    return sorted(files)


def diff_line_count(root: Path, base: str) -> int:
    """统计相对基线的增删行数（不含未跟踪文件）。"""
    if not base:
        return 0
    code, out = _git(root, "diff", "--numstat", base, "--")
    if code != 0 or not out:
        return 0
    total = 0
    for line in out.splitlines():
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        for value in parts[:2]:
            if value.isdigit():
                total += int(value)
    return total


def _match_tests(
    root: Path, suite_root: str, source_path: str, cache: dict[Path, str]
) -> list[str]:
    """按模块名（文件名/内容）在测试套件内匹配专项用例。"""
    stem = Path(source_path).stem
    if stem in ("__init__", "conftest"):
        stem = Path(source_path).parent.name
    needle = stem.lower()
    if not needle:
        return []
    matched: list[str] = []
    for test_file in sorted((root / suite_root).rglob("test_*.py")):
        if needle in test_file.name.lower():
            matched.append(test_file.relative_to(root).as_posix())
            continue
        text = cache.get(test_file)
        if text is None:
            try:
                text = test_file.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                text = ""
            cache[test_file] = text
        if needle in text.lower():
            matched.append(test_file.relative_to(root).as_posix())
    return matched


def _suites_for_source(path: str) -> list[str]:
    """Python 源码路径 → 应运行的测试套件根。"""
    if path.startswith("backend/api/"):
        return ["backend/api/tests"]
    if path.startswith("CostView/"):
        return ["CostView/tests"]
    if path.startswith("MarketView/"):
        return ["MarketView/tests"]
    if path.startswith(("data_access/", "platform_data/")):
        return ["backend/api/tests", "CostView/tests", "MarketView/tests"]
    if path.startswith(("scripts/quality_gate/", "scripts/quality_gate.py")):
        return ["scripts/quality_gate/tests"]
    if path.startswith(("scripts/cleanup/", "scripts/cleanup.py")):
        return ["scripts/cleanup/tests"]
    if path.startswith("scripts/devtools/"):
        return ["scripts/devtools/tests"]
    if path.startswith("scripts/"):
        return ["backend/api/tests/boundaries"]
    return []


def _collect_test_targets(
    root: Path, paths: list[str], warnings: list[str]
) -> set[str]:
    """把改动 Python/PS1 文件映射为 pytest 目标集合。"""
    targets: set[str] = set()
    cache: dict[Path, str] = {}
    for raw in paths:
        p = _posix(raw)
        if p.endswith(".ps1"):
            targets.add("backend/api/tests/boundaries")
            continue
        if not p.endswith(".py"):
            continue
        if _collect_under_suite(p, targets):
            continue
        for suite_root in _suites_for_source(p):
            if suite_root.endswith("/boundaries"):
                targets.add(suite_root)
                continue
            if suite_root in targets:
                continue
            matches = _match_tests(root, suite_root, p, cache)
            if matches:
                targets.update(matches)
            else:
                targets.add(suite_root)
                warnings.append(f"未匹配到 {p} 的专项测试，回退整包 {suite_root}")
    return targets


def _collect_under_suite(path: str, targets: set[str]) -> bool:
    """处理本身位于测试目录内的改动；返回是否已归入测试目标。"""
    for _, suite_root in TEST_SUITES:
        if not _under(path, suite_root):
            continue
        name = Path(path).name
        if name.startswith("test_"):
            targets.add(path)
        elif _under(path, f"{suite_root}/boundaries"):
            targets.add(f"{suite_root}/boundaries")
        else:
            targets.add(suite_root)
        return True
    return False


def _prune_targets(targets: set[str]) -> list[str]:
    """若已含整个目录目标，去掉其下的子项。"""
    dir_roots = {t for t in targets if not t.endswith(".py")}
    kept = [
        t
        for t in sorted(targets)
        if not any(t != root and _under(t, root) for root in dir_roots)
    ]
    return kept


def _group_targets_by_suite(targets: set[str]) -> list[tuple[str, list[str]]]:
    """按测试套件分组，避免跨套件同名顶层模块在同一 pytest 进程冲突。"""
    grouped: dict[str, set[str]] = {}
    for target in targets:
        suite_name = "other"
        for name, suite_root in TEST_SUITES:
            if _under(target, suite_root):
                suite_name = name
                break
        grouped.setdefault(suite_name, set()).add(target)
    order = [name for name, _ in TEST_SUITES] + ["other"]
    return [
        (name, _prune_targets(grouped[name]))
        for name in order
        if name in grouped
    ]


def _audit_steps() -> list[Step]:
    exe = sys.executable
    return [
        Step("audit_cross_imports", [exe, "scripts/audit_cross_imports.py"], "边界审计"),
        Step("audit_underscore_access", [exe, "scripts/audit_underscore_access.py"], "边界审计"),
        Step("audit_db_paths", [exe, "scripts/audit_db_paths.py"], "边界审计"),
    ]


def _full_steps() -> list[Step]:
    exe = sys.executable
    npm = _npm("npm")
    return [
        Step("doc_check", [exe, "scripts/doc_check.py"], "全量文档对账"),
        Step("doc_drift", [exe, "scripts/audit_doc_drift.py"], "全量文档漂移"),
        *_audit_steps(),
        Step("pytest_full", [exe, "-m", "pytest", "-q"], "全仓测试"),
        Step("frontend_typecheck", [npm, "run", "typecheck"], "前端类型检查"),
        Step("frontend_lint", [npm, "run", "lint"], "前端壳层 lint"),
        Step("frontend_lint_modules", [npm, "run", "lint:modules"], "前端模块 lint"),
        Step("frontend_test", [npm, "test"], "前端 vitest 全量"),
    ]


def _frontend_steps(
    root: Path, paths: list[str], warnings: list[str]
) -> list[Step]:
    fe_files = [
        _posix(p)
        for p in paths
        if _posix(p).startswith(FRONTEND_PREFIXES)
        and Path(p).suffix.lower() in FE_SUFFIXES
    ]
    if not fe_files:
        return []
    existing = [p for p in fe_files if (root / p).exists()]
    lintable = [p for p in existing if Path(p).suffix.lower() in LINT_SUFFIXES]
    steps = [Step("frontend_typecheck", [_npm("npm"), "run", "typecheck"], "前端改动")]
    if lintable:
        steps.append(
            Step(
                "frontend_lint_changed",
                [_npm("npx"), "eslint", "--config", "frontend/eslint.config.js", *lintable],
                f"仅 lint 改动文件（{len(lintable)} 个）",
            )
        )
    else:
        warnings.append("前端改动均为已删除/非 lint 文件，跳过定向 eslint")
    if existing:
        rel = [
            Path(os.path.relpath(root / p, root / "frontend")).as_posix()
            for p in existing
            if Path(p).suffix.lower() in LINT_SUFFIXES
        ]
        if rel:
            steps.append(
                Step(
                    "frontend_test_related",
                    [_npm("npx"), "vitest", "related", "--run", *rel],
                    f"仅运行受影响 vitest 用例（{len(rel)} 个入口）",
                    cwd="frontend",
                )
            )
    else:
        warnings.append("前端改动均为删除项，回退运行 npm test")
        steps.append(Step("frontend_test", [_npm("npm"), "test"], "前端删除项回退"))
    return steps


def _changed_steps(root: Path, paths: list[str], warnings: list[str]) -> list[Step]:
    tags: set[str] = set()
    for p in paths:
        tags |= classify_file(p)
    steps: list[Step] = []
    if "docs" in tags:
        steps.append(Step("doc_check", [sys.executable, "scripts/doc_check.py"], "文档改动"))
        steps.append(
            Step("doc_drift", [sys.executable, "scripts/audit_doc_drift.py"], "文档改动")
        )
    if any(_posix(p).endswith(".py") for p in paths):
        steps.extend(_audit_steps())
    targets = _collect_test_targets(root, paths, warnings)
    groups = _group_targets_by_suite(targets) if targets else []
    for suite_name, suite_targets in groups:
        name = "pytest_affected" if len(groups) == 1 else f"pytest_affected_{suite_name}"
        steps.append(
            Step(
                name,
                [sys.executable, "-m", "pytest", *suite_targets, "-q"],
                f"受影响用例 [{suite_name}]（{len(suite_targets)} 个目标）",
            )
        )
    steps.extend(_frontend_steps(root, paths, warnings))
    return steps


def _run_steps(root: Path, steps: list[Step]) -> tuple[int, list[dict]]:
    results: list[dict] = []
    exit_code = 0
    for step in steps:
        print(f"\n[self-check] ▶ {step.name} — {step.reason}")
        print(f"$ {' '.join(step.cmd)}")
        start = time.monotonic()
        try:
            rc = subprocess.run(step.cmd, cwd=str(root / step.cwd)).returncode
        except OSError as exc:
            print(f"[self-check] 启动失败: {exc}")
            rc = 127
        duration = round(time.monotonic() - start, 2)
        results.append(
            {"name": step.name, "cmd": step.cmd, "duration_s": duration, "rc": rc}
        )
        print(f"[self-check] {'PASS' if rc == 0 else 'FAIL'} {step.name} ({duration}s)")
        if rc != 0:
            exit_code = rc
            break
    return exit_code, results


def _parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="self_check", description="本地增量自检（按改动范围选测；全量以 CI 为准）"
    )
    parser.add_argument("--scope", choices=("changed", "full"), default="changed")
    parser.add_argument("--base", default=None, help="对比基线（默认 origin/main merge-base）")
    parser.add_argument("--list", action="store_true", help="只打印将执行的步骤")
    parser.add_argument("--no-metrics", action="store_true", help="不写过程指标 JSONL")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    _force_utf8_stdout()
    args = _parse_args(argv)
    root = PROJECT_ROOT
    try:
        base = resolve_base(root, args.base)
        paths = collect_changed_files(root, base)
    except (ValueError, RuntimeError) as exc:
        print(f"[self-check] 错误: {exc}", file=sys.stderr)
        return 2
    warnings: list[str] = []
    escalation = full_escalation(paths) if args.scope == "changed" else ""
    effective = "full" if args.scope == "full" or escalation else "changed"
    if effective == "full":
        steps = _full_steps()
    else:
        steps = _changed_steps(root, paths, warnings)

    tags = sorted({tag for p in paths for tag in classify_file(p)})
    risks = risk_flags(paths)
    print(
        f"[self-check] scope={effective} base={base or '(none)'} "
        f"changed_files={len(paths)} categories={tags or ['(none)']}"
    )
    if escalation:
        print(f"[self-check] 升级全量原因：{escalation}")
    if risks:
        print(f"[self-check] 高风险标记（保留深档复核与全量门禁）：{', '.join(risks)}")
    for warning in warnings:
        print(f"[self-check] 提示：{warning}")
    if not steps:
        print("[self-check] 无可执行步骤（无相关改动）")
        return 0
    if args.list:
        print(json.dumps([asdict(step) for step in steps], ensure_ascii=False, indent=2))
        return 0

    exit_code, results = _run_steps(root, steps)
    total = round(sum(item["duration_s"] for item in results), 2)
    print(f"\n[self-check] 完成：exit={exit_code} 总耗时={total}s 步骤={len(results)}/{len(steps)}")
    if not args.no_metrics:
        event = metrics.make_event(
            "self_check",
            scope=effective,
            changed_files=len(paths),
            diff_lines=diff_line_count(root, base),
            risk_flags=risks,
            duration_s=total,
            exit_code=exit_code,
            steps=results,
        )
        metrics.append_event(root / "logs" / "process_metrics.jsonl", event)
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
