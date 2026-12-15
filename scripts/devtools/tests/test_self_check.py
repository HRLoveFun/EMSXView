"""self_check 纯函数与改动范围推导测试。"""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from scripts.devtools import self_check


def _git(root: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True)


def test_classify_file_tags():
    assert self_check.classify_file("docs/spec/quality-gate.md") == {"docs"}
    assert self_check.classify_file("ExecutionView/module/a.tsx") == {"frontend"}
    assert self_check.classify_file("CostView/module/a.tsx") == {"frontend"}
    assert self_check.classify_file("backend/api/services/x.py") == {"backend"}
    assert self_check.classify_file("CostView/src/x.py") == {"costview"}
    assert self_check.classify_file("MarketView/routers/x.py") == {"marketview"}
    assert self_check.classify_file("platform_data/x.py") == {"data"}
    assert self_check.classify_file("scripts/devtools/metrics.py") == {"scripts"}
    assert self_check.classify_file("ExecutionView/standalone/main.tsx") == {"frontend"}
    assert self_check.classify_file("CostView/standalone/main.tsx") == {"frontend"}
    assert self_check.classify_file("MarketView/standalone/main.tsx") == {"frontend"}
    assert self_check.classify_file("frontend/package.json") == {"infra"}
    assert "infra" in self_check.classify_file("platform_data/contracts/x.py")


def test_dependency_and_test_configs_escalate_full():
    for path in (
        "frontend/package.json",
        "frontend/tsconfig.app.json",
        "ExecutionView/package.json",
        "MarketView/requirements.txt",
        "backend/api/pytest.ini",
    ):
        assert self_check.full_escalation([path]) != ""


def test_risk_flags_and_escalation():
    paths = [
        "data_access/config.py",
        "backend/api/routers/auth.py",
        "backend/api/repositories/order_repo.py",
        "backend/api/tests/boundaries/test_x.py",
        "CostView/tests/golden/snapshot/a.json",
        "docs/schema-contract.md",
    ]
    flags = self_check.risk_flags(paths)
    assert "data-access" in flags
    assert "auth-compliance" in flags
    assert "sql-db" in flags
    assert "boundary" in flags
    assert "golden" in flags
    assert self_check.full_escalation(["conftest.py"]).startswith("公共入口")
    assert self_check.full_escalation(["platform_data/contracts/x.py"]).startswith("跨模块契约")
    assert self_check.full_escalation(["docs/spec/quality-gate.md"]) == ""


def test_collect_test_targets_matches_and_fallback(tmp_path):
    tests = tmp_path / "backend/api/tests"
    tests.mkdir(parents=True)
    (tests / "test_route_service.py").write_text(
        "from route_service import run\n", encoding="utf-8"
    )
    (tests / "test_other.py").write_text("def test_x(): pass\n", encoding="utf-8")
    src = tmp_path / "backend/api/services/route_service.py"
    src.parent.mkdir(parents=True)
    src.write_text("def run(): pass\n", encoding="utf-8")

    warnings: list[str] = []
    targets = self_check._collect_test_targets(
        tmp_path, ["backend/api/services/route_service.py"], warnings
    )
    assert targets == {"backend/api/tests/test_route_service.py"}
    assert warnings == []

    warnings = []
    targets = self_check._collect_test_targets(
        tmp_path, ["backend/api/services/new_service.py"], warnings
    )
    assert targets == {"backend/api/tests"}
    assert any("回退整包" in item for item in warnings)


def test_collect_test_targets_direct_and_boundaries(tmp_path):
    boundary = tmp_path / "backend/api/tests/boundaries"
    boundary.mkdir(parents=True)
    warnings: list[str] = []
    targets = self_check._collect_test_targets(
        tmp_path,
        [
            "backend/api/tests/test_alpha.py",
            "backend/api/tests/boundaries/conftest.py",
            "backend/api/tests/boundaries/fixtures.py",
            "scripts/ops/a.ps1",
            "scripts/audit_cross_imports.py",
        ],
        warnings,
    )
    assert "backend/api/tests/test_alpha.py" in targets
    assert "backend/api/tests/boundaries" in targets
    assert "backend/api/tests/boundaries/fixtures.py" not in targets
    assert warnings == []


def test_changed_steps_groups_pytest_by_suite(tmp_path):
    for suite in ("backend/api/tests", "CostView/tests", "MarketView/tests"):
        suite_dir = tmp_path / suite
        suite_dir.mkdir(parents=True)
        (suite_dir / "test_config.py").write_text(
            "from config import x\n", encoding="utf-8"
        )
    src = tmp_path / "data_access/config.py"
    src.parent.mkdir(parents=True)
    src.write_text("x = 1\n", encoding="utf-8")
    warnings: list[str] = []
    steps = self_check._changed_steps(tmp_path, ["data_access/config.py"], warnings)
    pytest_steps = [step for step in steps if step.name.startswith("pytest_affected")]
    assert len(pytest_steps) == 3
    assert {step.name for step in pytest_steps} == {
        "pytest_affected_backend",
        "pytest_affected_costview",
        "pytest_affected_marketview",
    }
    for step in pytest_steps:
        paths = [arg for arg in step.cmd if arg.startswith(("backend/", "CostView/", "MarketView/"))]
        assert len(paths) == 1


def test_changed_steps_docs_only(tmp_path):
    steps = self_check._changed_steps(
        tmp_path, ["docs/spec/quality-gate.md"], []
    )
    assert [step.name for step in steps] == ["doc_check", "doc_drift"]


def test_frontend_steps_target_related(tmp_path):
    (tmp_path / "frontend").mkdir()
    (tmp_path / "frontend/src").mkdir()
    component = tmp_path / "ExecutionView/module/a.tsx"
    component.parent.mkdir(parents=True)
    component.write_text("export const A = () => null;\n", encoding="utf-8")
    shell = tmp_path / "frontend/src/b.tsx"
    shell.write_text("export const B = () => null;\n", encoding="utf-8")
    warnings: list[str] = []
    steps = self_check._frontend_steps(
        tmp_path, ["ExecutionView/module/a.tsx", "frontend/src/b.tsx"], warnings
    )
    assert [step.name for step in steps] == [
        "frontend_typecheck",
        "frontend_lint_changed",
        "frontend_test_related",
    ]
    test_step = steps[-1]
    assert test_step.cwd == "frontend"
    assert "../ExecutionView/module/a.tsx" in test_step.cmd
    assert "src/b.tsx" in test_step.cmd
    assert warnings == []


def test_collect_changed_files_with_git(tmp_path):
    _git(tmp_path, "init", "-q")
    _git(tmp_path, "config", "user.email", "test@example.com")
    _git(tmp_path, "config", "user.name", "Test")
    (tmp_path / "a.md").write_text("v1\n", encoding="utf-8")
    _git(tmp_path, "add", "a.md")
    _git(tmp_path, "commit", "-qm", "init")
    _git(tmp_path, "branch", "-M", "main")

    (tmp_path / "a.md").write_text("v2\n", encoding="utf-8")
    (tmp_path / "new.md").write_text("new\n", encoding="utf-8")
    base = self_check.resolve_base(tmp_path)
    changed = self_check.collect_changed_files(tmp_path, base)
    assert "a.md" in changed
    assert "new.md" in changed
    assert self_check.diff_line_count(tmp_path, base) == 2
    with pytest.raises(ValueError):
        self_check.resolve_base(tmp_path, "bogus-ref")
