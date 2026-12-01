"""broker_algorithms.json 读写路径一致性（回归）。

历史缺陷：`BrokerAlgorithmStorageService` 默认 `./data`（相对后端进程 cwd，
即 `backend/api/data/`），而 `order_compliance_service.load_volume_cap_mapping`
按文件锚定读 `backend/api/data/broker_algorithms.json`。两者一旦分叉，
`/api/broker-algorithms/refresh` 写入的数据永远读不到，volume cap 回落手工映射。

本测试锁定：默认存储目录 == 合规检查读取目录，且与 cwd 无关。
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

os.environ.setdefault("JWT_SECRET", "testsecret")
os.environ.setdefault("BYPASS_AUTH", "true")

from services.broker_storage_service import (  # noqa: E402
    BrokerAlgorithmStorageService,
    default_storage_dir,
)
from services import order_compliance_service  # noqa: E402


def test_default_storage_dir_is_backend_api_data():
    assert default_storage_dir() == API_ROOT / "data"


def test_storage_file_matches_compliance_read_path():
    service = BrokerAlgorithmStorageService()
    assert service.storage_file == API_ROOT / "data" / "broker_algorithms.json"


def test_default_dir_independent_of_cwd(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    service = BrokerAlgorithmStorageService()
    assert service.storage_file == API_ROOT / "data" / "broker_algorithms.json"
    assert not (tmp_path / "data").exists()


def test_explicit_storage_dir_still_honored(tmp_path):
    service = BrokerAlgorithmStorageService(storage_dir=str(tmp_path))
    assert service.storage_file == tmp_path / "broker_algorithms.json"


def test_refresh_output_is_visible_to_volume_cap_mapping(tmp_path, monkeypatch):
    """写→读闭环：存储服务落盘的策略参数能被 load_volume_cap_mapping 读到。"""
    import asyncio

    from schemas.broker import BrokerAlgorithmConfig, StrategyConfig, StrategyParameter

    target = tmp_path / "broker_algorithms.json"
    service = BrokerAlgorithmStorageService(storage_dir=tmp_path)
    assert service.storage_file == target
    configs = [
        BrokerAlgorithmConfig(
            broker="EQ-TEST",
            strategies=[
                StrategyConfig(
                    name="POV",
                    parameters=[StrategyParameter(fieldName="PctVol", stringValue="", disable="0")],
                )
            ],
        )
    ]
    assert asyncio.run(service.save(configs))

    monkeypatch.setattr(order_compliance_service, "_broker_algorithms_path", lambda: target)
    mapping = order_compliance_service.load_volume_cap_mapping(
        path=str(tmp_path / "missing.json")
    )
    assert mapping.get("EQ-TEST") == "PctVol"
