"""启动入口一致性：桌面快捷方式启动器必须拉起 MarketView 微服务。

对应实测缺陷（2026-12-07）：桌面快捷方式走 `scripts/deploy/launch-emsxview.ps1`，
该脚本只启动 backend/frontend，从未启动 MarketView（:8001）；前端 Market View
标签页全部数据面板因此返回 500 并提示 "MarketView service unavailable"，
而 `emsxview.bat start` 走 `service-manager.ps1` 时正常——两条启动路径能力分叉
（与 AP-16「跨宿主语义错位」同型）。

约束：MarketView 的启动逻辑只在 `service-manager.ps1` 实现一次，桌面启动器通过
`start-marketview` 动作复用它；两者任一缺失即视为回退。

执行: pytest backend/api/tests/boundaries/test_launch_entrypoint_services.py -v
"""
import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
LAUNCH_SCRIPT = REPO_ROOT / "scripts" / "deploy" / "launch-emsxview.ps1"
SERVICE_MANAGER = REPO_ROOT / "scripts" / "ops" / "service-manager.ps1"


@pytest.mark.boundary_violation
def test_launch_script_starts_marketview(violations_recorder):
    """桌面启动器必须调用 service-manager 的 start-marketview 动作。"""
    assert LAUNCH_SCRIPT.exists(), f"缺少桌面启动器: {LAUNCH_SCRIPT}"

    text = LAUNCH_SCRIPT.read_text(encoding="utf-8")
    calls_manager = re.search(r"service-manager\.ps1", text) is not None
    passes_action = re.search(r"start-marketview", text) is not None

    if not (calls_manager and passes_action):
        violations_recorder(
            "LAUNCH-SVC",
            LAUNCH_SCRIPT.relative_to(REPO_ROOT).as_posix(),
            "桌面启动器未拉起 MarketView（前端 Market View 标签页将全部 500）",
            fix_hint=(
                "在 launch-emsxview.ps1 中调用 "
                "service-manager.ps1 的 start-marketview 动作，勿另写一份启动逻辑"
            ),
        )
        pytest.fail("LAUNCH-SVC: launch-emsxview.ps1 缺少 MarketView 启动调用")


@pytest.mark.boundary_violation
def test_service_manager_exposes_marketview_action(violations_recorder):
    """service-manager 必须保留 start-marketview 动作（桌面启动器复用点）。"""
    assert SERVICE_MANAGER.exists(), f"缺少服务管理器: {SERVICE_MANAGER}"

    text = SERVICE_MANAGER.read_text(encoding="utf-8")
    in_validate_set = (
        re.search(r'ValidateSet\([^)]*"start-marketview"[^)]*\)', text) is not None
    )
    has_branch = re.search(r'"start-marketview"\s*\{', text) is not None

    if not (in_validate_set and has_branch):
        violations_recorder(
            "LAUNCH-SVC",
            SERVICE_MANAGER.relative_to(REPO_ROOT).as_posix(),
            "service-manager 缺少 start-marketview 动作，桌面启动器无法复用",
            fix_hint="在 ValidateSet 与 switch 中恢复 start-marketview（内部调用 Start-MarketViewService）",
        )
        pytest.fail("LAUNCH-SVC: service-manager.ps1 缺少 start-marketview 动作")
