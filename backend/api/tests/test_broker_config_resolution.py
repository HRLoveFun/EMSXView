"""手工配置解析：`backend/api/config/`（入库真相源）与 `data/`（运维覆盖层）。

规则见 docs/spec/config-vs-generated-data.md：
- 手工配置默认从 `config/` 读（新 clone 即有默认值，不再静默降级）；
- `data/` 下同名文件存在即覆盖；
- `market_broker_mapping` 运行时状态 `data/` 优先，缺失回落 `config/` 种子。
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

os.environ.setdefault("JWT_SECRET", "testsecret")
os.environ.setdefault("BYPASS_AUTH", "true")

from services import order_compliance_service, route_service  # noqa: E402


def _write(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_hand_instruction_prefers_data_override(tmp_path, monkeypatch):
    data_dir, config_dir = tmp_path / "data", tmp_path / "config"
    _write(data_dir / "broker_hand_instruction.json", {"EQ-X": "OVERRIDE"})
    _write(config_dir / "broker_hand_instruction.json", {"EQ-X": "DEFAULT"})
    monkeypatch.setattr(route_service, "_HI_CONFIG_DIRS", (data_dir, config_dir))
    assert route_service._hand_instruction_config_path() == data_dir / "broker_hand_instruction.json"


def test_hand_instruction_falls_back_to_config(tmp_path, monkeypatch):
    data_dir, config_dir = tmp_path / "data", tmp_path / "config"
    _write(config_dir / "broker_hand_instruction.json", {"EQ-X": "DEFAULT"})
    monkeypatch.setattr(route_service, "_HI_CONFIG_DIRS", (data_dir, config_dir))
    monkeypatch.setattr(route_service, "_hand_instruction_map", {})
    assert route_service._resolve_hand_instruction("EQ-X") == "DEFAULT"


def test_hand_instruction_missing_everywhere_defaults_any(tmp_path, monkeypatch):
    monkeypatch.setattr(route_service, "_HI_CONFIG_DIRS", (tmp_path / "data", tmp_path / "config"))
    monkeypatch.setattr(route_service, "_hand_instruction_map", {})
    assert route_service._resolve_hand_instruction("EQ-UNKNOWN") == "ANY"


def test_volume_cap_prefers_data_override(tmp_path, monkeypatch):
    data_dir, config_dir = tmp_path / "data", tmp_path / "config"
    _write(data_dir / "broker_volume_cap_params.json", {"EQ-X": "MaxVolPct"})
    _write(config_dir / "broker_volume_cap_params.json", {"EQ-X": "PctVol"})
    monkeypatch.setattr(order_compliance_service, "_manual_config_path",
                        lambda name: data_dir / name if (data_dir / name).exists() else config_dir / name)
    mapping = order_compliance_service.load_volume_cap_mapping(path=None)
    assert mapping.get("EQ-X") == "MaxVolPct"


def test_volume_cap_falls_back_to_config(tmp_path, monkeypatch):
    data_dir, config_dir = tmp_path / "data", tmp_path / "config"
    _write(config_dir / "broker_volume_cap_params.json", {"EQ-Y": "PctVol"})
    monkeypatch.setattr(order_compliance_service, "_manual_config_path",
                        lambda name: data_dir / name if (data_dir / name).exists() else config_dir / name)
    mapping = order_compliance_service.load_volume_cap_mapping(path=None)
    assert mapping.get("EQ-Y") == "PctVol"


def test_repo_ships_hand_instruction_config():
    """入库真相源必须存在：新 clone 不应静默回落 ANY。"""
    assert (API_ROOT / "config" / "broker_hand_instruction.json").exists()


def test_repo_ships_market_broker_mapping_seed():
    assert (API_ROOT / "config" / "market_broker_mapping.json").exists()


def test_market_broker_mapping_uses_seed_when_runtime_missing(tmp_path, monkeypatch):
    from routers import market_broker_mapping as mbm

    _write(tmp_path / "config" / "market_broker_mapping.json",
           {"updatedAt": "seed", "rosters": {"AU": ["EQ-A"]}, "selection": {"AU": {"EQ-A": True}}})
    monkeypatch.setattr(mbm, "_DATA_PATH", tmp_path / "data" / "market_broker_mapping.json")
    monkeypatch.setattr(mbm, "_SEED_PATH", tmp_path / "config" / "market_broker_mapping.json")
    state = mbm._load()
    assert state["selection"] == {"AU": {"EQ-A": True}}


def test_market_broker_mapping_runtime_wins_over_seed(tmp_path, monkeypatch):
    from routers import market_broker_mapping as mbm

    _write(tmp_path / "config" / "market_broker_mapping.json",
           {"updatedAt": "seed", "rosters": {}, "selection": {"AU": {"EQ-A": True}}})
    _write(tmp_path / "data" / "market_broker_mapping.json",
           {"updatedAt": "runtime", "rosters": {}, "selection": {"AU": {"EQ-A": False}}})
    monkeypatch.setattr(mbm, "_DATA_PATH", tmp_path / "data" / "market_broker_mapping.json")
    monkeypatch.setattr(mbm, "_SEED_PATH", tmp_path / "config" / "market_broker_mapping.json")
    assert mbm._load()["updatedAt"] == "runtime"
