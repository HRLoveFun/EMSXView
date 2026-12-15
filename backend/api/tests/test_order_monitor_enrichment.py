"""MonitorBoard 订单条件数据源：ADV5D 日度兜底与涨跌幅回落。"""

from __future__ import annotations

import sys
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))


def test_daily_adv5d_lookup_and_cache(monkeypatch):
    """日度 ADV5D 按标的缓存：TTL 内不重复查库，新标的即时补查。"""
    import platform_data.adapters as adapters
    from services.bloomberg_adapter import BloombergEMSXService

    calls = []

    class FakeBaseline:
        def get_adv5d(self, tickers):
            calls.append(list(tickers))
            return {"ZAB PW Equity": 1_263_960.4}

    monkeypatch.setattr(adapters, "DailyBaselineAdapter", FakeBaseline)
    service = BloombergEMSXService()

    assert service._daily_adv5d_for({"ZAB PW Equity"}) == {
        "ZAB PW Equity": 1_263_960.4
    }
    service._daily_adv5d_for({"ZAB PW Equity"})
    assert len(calls) == 1

    service._daily_adv5d_for({"ZAB PW Equity", "NEW US Equity"})
    assert calls[-1] == ["NEW US Equity"]


def test_daily_adv5d_retries_after_failure(monkeypatch):
    """查库失败不标记为已查询，下一次调用立即重试。"""
    import platform_data.adapters as adapters
    from services.bloomberg_adapter import BloombergEMSXService

    calls = []

    class FlakyBaseline:
        def get_adv5d(self, tickers):
            calls.append(list(tickers))
            if len(calls) == 1:
                raise RuntimeError("db locked")
            return {"ZAB PW Equity": 1_263_960.4}

    monkeypatch.setattr(adapters, "DailyBaselineAdapter", FlakyBaseline)
    service = BloombergEMSXService()

    assert service._daily_adv5d_for({"ZAB PW Equity"}) == {}
    assert service._daily_adv5d_for({"ZAB PW Equity"}) == {
        "ZAB PW Equity": 1_263_960.4
    }
    assert len(calls) == 2


def test_effective_price_changes_falls_back_to_last_over_prev_close():
    """CHG_PCT_1D 缺失或非有限值时用 LAST_PRICE ÷ PREV_CLOSE_VALUE_REALTIME 回落。"""
    from services.bloomberg_adapter import BloombergEMSXService

    service = BloombergEMSXService()
    service._enrich._price_changes["PUSH US Equity"] = 1.23
    service._enrich._price_changes["NAN US Equity"] = float("nan")
    service._enrich._intraday_quotes["ZAB PW Equity"] = {
        "LAST_PRICE": 31.40,
        "PREV_CLOSE_VALUE_REALTIME": 31.30,
    }
    service._enrich._intraday_quotes["NAN US Equity"] = {
        "LAST_PRICE": 102.0,
        "PREV_CLOSE_VALUE_REALTIME": 100.0,
    }
    service._enrich._intraday_quotes["BAD US Equity"] = {
        "LAST_PRICE": 1.0,
        "PREV_CLOSE_VALUE_REALTIME": 0.0,
    }

    assert service._effective_price_changes() == {
        "PUSH US Equity": 1.23,
        "ZAB PW Equity": 0.32,
        "NAN US Equity": 2.0,
    }
