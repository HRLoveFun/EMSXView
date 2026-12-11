"""J3 bar 量对账诊断脚本的判定逻辑（232/019）。"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

_SCRIPT = REPO_ROOT / "scripts" / "diagnose" / "reconcile_j3_bar_volume.py"
_spec = importlib.util.spec_from_file_location("reconcile_j3_bar_volume", _SCRIPT)
assert _spec and _spec.loader
module = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(module)


def test_classify_cases():
    assert module._classify(None, 10, 0.5) == "no_gateway"
    assert module._classify(0, 0, 0.5) == "ok_no_trades"
    assert module._classify(0, 100, 0.5) == "gateway_stale"
    assert module._classify(100, 50, 0.5) == "ok"
    assert module._classify(100, 200, 0.5) == "bar_gt_gateway"
    assert module._classify(100, 20, 0.5) == "bar_lt_gateway"


def test_exchange_code_from_ticker():
    assert module._exchange_code("ZAB PW Equity") == "PW"
    assert module._exchange_code("AAPL US Equity") == "US"
    assert module._exchange_code("not-a-ticker") == ""
