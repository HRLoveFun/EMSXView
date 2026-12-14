"""币种推导：交易所覆盖与 broker 市场一致性。

空币种会被合规/展示层视为「未知」，因此每个可路由市场都必须能从
ticker 交易所后缀解析出币种；无法解析的市场需显式登记，禁止静默按 USD。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from services._bloomberg_parsing import derive_currency  # noqa: E402

# 不在 26 市场会话表内、当前无权威币种来源的市场：显式登记，禁止静默按 USD。
KNOWN_UNMAPPED_EXCHANGES = {"RM", "VX"}


def test_warsaw_and_vienna_resolve_to_local_currency():
    assert derive_currency("", "ZAB PW Equity") == "PLN"
    assert derive_currency("", "EBS AV Equity") == "EUR"


def test_london_pence_uses_minor_unit():
    assert derive_currency("", "HLMA LN Equity") == "GBp"


def test_every_broker_market_has_currency_or_is_registered_unknown():
    config = json.loads(
        (API_ROOT / "config" / "market_broker_mapping.json").read_text(encoding="utf-8")
    )
    missing = {
        market
        for market in config["selection"]
        if derive_currency("", f"X {market} Equity") == ""
    }
    assert missing == KNOWN_UNMAPPED_EXCHANGES, (
        "新增市场需在 _EXCHANGE_CURRENCY_MAP 登记币种，或加入 "
        f"KNOWN_UNMAPPED_EXCHANGES：{sorted(missing)}"
    )
