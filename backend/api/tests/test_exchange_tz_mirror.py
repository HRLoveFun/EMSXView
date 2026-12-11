"""交易所时区映射镜像一致性（跨仓）。

上游 ``EMSXDataPipeline/DataPipeline/common/exchange_tz.py`` 是静态映射的
真相源；本仓 ``data_access/common/exchange_tz.py`` 是只读镜像。两边漂移会
表现为某些市场「有值但时区错/被当未知交易所隔离」，且错误静默。

本测试锁住：镜像与上游静态表逐项一致；上游仓库缺席时 skip（外部 CI）。
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = API_ROOT.parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from data_access.common.exchange_tz import EXCHANGE_TIMEZONE, get_exchange_timezone  # noqa: E402

_UPSTREAM = (
    REPO_ROOT.parent / "EMSXDataPipeline" / "DataPipeline" / "common" / "exchange_tz.py"
)


def _load_upstream():
    spec = importlib.util.spec_from_file_location("upstream_exchange_tz", _UPSTREAM)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_static_map_matches_upstream():
    if not _UPSTREAM.exists():
        pytest.skip(f"upstream repo unavailable: {_UPSTREAM}")
    upstream = _load_upstream()
    assert EXCHANGE_TIMEZONE == upstream.EXCHANGE_TIMEZONE


def test_pw_and_ab_are_mapped():
    assert get_exchange_timezone("PW") == "Europe/Warsaw"
    assert get_exchange_timezone("AB") == "Asia/Riyadh"
