"""S4 (034) — 订阅线程持久化/推送 dispatch 测试。

锁死行为：订阅线程调用 _schedule_persist_order/_route 时，DB 写与 WebSocket
广播经注入的主 loop 引用执行（修复前 asyncio.get_event_loop() 在回调线程
抛 RuntimeError 被静默吞掉，持久化与推送整体丢失且无日志）。
"""

from __future__ import annotations

import asyncio
import logging
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# import 链触发 config.settings 校验，须在首次 import 前备好环境变量
import os
os.environ.setdefault("JWT_SECRET", "testsecret")
os.environ.setdefault("BYPASS_AUTH", "true")

import services.bloomberg.subscriptions as subs_mod
from schemas import Order


def _real_order(order_id: str = "1001", **overrides) -> Order:
    data = dict(
        id=order_id,
        symbol="AAPL US Equity",
        side="BUY",
        status="WORKING",
        orderType="LIMIT",
        quantity=1000,
        filledQuantity=0,
        remainingQuantity=1000,
        price=150.0,
        timeInForce="DAY",
        account="ACC1",
        portfolio="PORT1",
        trader="TRADER1",
        createdAt="2026-12-23T09:30:00",
        updatedAt="2026-12-23T09:30:00",
        exchange="US",
        currency="USD",
    )
    data.update(overrides)
    return Order(**data)


def _fake_order(order_id: str = "1001") -> SimpleNamespace:
    """_schedule_persist_order 所需的最小 order 协议对象。"""
    return SimpleNamespace(
        id=order_id,
        status="WORKING",
        trader="TRADER1",
        model_dump=lambda: {"id": order_id, "status": "WORKING"},
    )


def _fake_route() -> SimpleNamespace:
    """_schedule_persist_route 所需的最小 route 协议对象。"""
    return SimpleNamespace(
        sequence=1001,
        routeId=9001,
        status="WORKING",
        broker="CSFB",
        model_dump=lambda: {"sequence": 1001, "routeId": 9001},
    )


def _engine() -> subs_mod.EMSXSubscriptionEngine:
    """构造引擎实例（连接管理器/仓库提供方均为 mock）。"""
    engine = subs_mod.EMSXSubscriptionEngine(MagicMock(), MagicMock())
    engine._repo_provider.persist_order = AsyncMock(return_value=None)
    engine._repo_provider.persist_route = AsyncMock(return_value=None)
    return engine


@pytest.mark.asyncio
async def test_persist_dispatched_to_injected_loop(monkeypatch):
    """注入主 loop 后：persist 与 broadcast 均被执行。"""
    broadcast_order = AsyncMock()
    monkeypatch.setattr(subs_mod.realtime_gw, "broadcast_order", broadcast_order)
    engine = _engine()
    engine.set_main_loop(asyncio.get_running_loop())

    engine._schedule_persist_order(_fake_order())
    await asyncio.sleep(0.1)

    engine._repo_provider.persist_order.assert_awaited_once()
    broadcast_order.assert_awaited_once()


@pytest.mark.asyncio
async def test_route_persist_dispatched_to_injected_loop(monkeypatch):
    """路由持久化/广播同口径。"""
    broadcast_route = AsyncMock()
    monkeypatch.setattr(subs_mod.realtime_gw, "broadcast_route", broadcast_route)
    engine = _engine()
    engine.set_main_loop(asyncio.get_running_loop())

    engine._schedule_persist_route(_fake_route())
    await asyncio.sleep(0.1)

    engine._repo_provider.persist_route.assert_awaited_once()
    broadcast_route.assert_awaited_once()


@pytest.mark.asyncio
async def test_dispatch_from_background_thread(monkeypatch):
    """真实后台线程调用（blpapi 回调线程场景）：协程仍能回到主 loop 执行。"""
    broadcast_order = AsyncMock()
    monkeypatch.setattr(subs_mod.realtime_gw, "broadcast_order", broadcast_order)
    engine = _engine()
    engine.set_main_loop(asyncio.get_running_loop())

    thread = threading.Thread(target=engine._schedule_persist_order, args=(_fake_order("2002"),))
    thread.start()
    thread.join(timeout=2)
    await asyncio.sleep(0.2)

    engine._repo_provider.persist_order.assert_awaited_once()
    broadcast_order.assert_awaited_once()


@pytest.mark.asyncio
async def test_missing_loop_logs_error_and_drops(monkeypatch, caplog):
    """未注入主 loop：记 ERROR（不静默），persist/broadcast 不执行。"""
    broadcast_order = AsyncMock()
    monkeypatch.setattr(subs_mod.realtime_gw, "broadcast_order", broadcast_order)
    engine = _engine()
    # 不调用 set_main_loop —— 保持 None

    with caplog.at_level(logging.ERROR, logger="main"):
        engine._schedule_persist_order(_fake_order())
        await asyncio.sleep(0.1)

    assert any("Main event loop unavailable" in r.message for r in caplog.records)
    engine._repo_provider.persist_order.assert_not_awaited()
    broadcast_order.assert_not_awaited()


@pytest.mark.asyncio
async def test_dispatch_failure_is_visible(monkeypatch, caplog):
    """协程执行失败可见化：此前 persist 异常完全静默。"""
    broadcast_order = AsyncMock()
    monkeypatch.setattr(subs_mod.realtime_gw, "broadcast_order", broadcast_order)
    engine = _engine()
    engine._repo_provider.persist_order = AsyncMock(side_effect=RuntimeError("db down"))
    engine.set_main_loop(asyncio.get_running_loop())

    with caplog.at_level(logging.ERROR, logger="main"):
        engine._schedule_persist_order(_fake_order())
        await asyncio.sleep(0.2)

    assert any("Async dispatch failed" in r.message for r in caplog.records)


def test_build_merged_order_preserves_market_fields():
    engine = _engine()
    cached = _real_order(
        fxRate=1.3,
        isOddLot=True,
        roundLotSize=100,
        dollarValueUsd=12345.0,
        adv5d=500000.0,
        mktVwap=151.5,
        pctChange=1.23,
    )
    raw = _real_order()

    merged = engine._build_merged_order(SimpleNamespace(), raw, cached)

    assert merged.fxRate == 1.3
    assert merged.isOddLot is True
    assert merged.roundLotSize == 100
    assert merged.dollarValueUsd == 12345.0
    assert merged.adv5d == 500000.0
    assert merged.mktVwap == 151.5
    assert merged.pctChange == 1.23


@pytest.mark.asyncio
async def test_finalize_order_enriches_before_persist_and_broadcast(monkeypatch):
    broadcast_order = AsyncMock()
    monkeypatch.setattr(subs_mod.realtime_gw, "broadcast_order", broadcast_order)
    engine = _engine()
    engine.set_main_loop(asyncio.get_running_loop())
    raw = _real_order("3003", fxRate=None, dollarValueUsd=None)
    with engine._data_lock:
        engine._orders["3003"] = raw

    engine.set_order_enricher(
        lambda order: order.model_copy(update={"fxRate": 1.25, "dollarValueUsd": 1000.0})
    )
    engine._finalize_order("3003")
    await asyncio.sleep(0.1)

    engine._repo_provider.persist_order.assert_awaited_once()
    persisted = engine._repo_provider.persist_order.await_args.kwargs["payload"]
    assert persisted["fxRate"] == 1.25
    assert persisted["dollarValueUsd"] == 1000.0
    broadcast_order.assert_awaited_once()
    broadcast_payload = broadcast_order.await_args.args[0]
    assert broadcast_payload["fxRate"] == 1.25
    assert broadcast_payload["dollarValueUsd"] == 1000.0
    assert engine._orders["3003"].fxRate == 1.25


@pytest.mark.asyncio
async def test_finalize_order_skips_missing_cached_order(monkeypatch):
    broadcast_order = AsyncMock()
    monkeypatch.setattr(subs_mod.realtime_gw, "broadcast_order", broadcast_order)
    engine = _engine()
    engine.set_main_loop(asyncio.get_running_loop())
    enricher_calls = []
    engine.set_order_enricher(lambda order: enricher_calls.append(order.id) or order)

    engine._finalize_order("404")

    await asyncio.sleep(0.05)
    assert enricher_calls == []
    engine._repo_provider.persist_order.assert_not_awaited()
    broadcast_order.assert_not_awaited()


def _broadcast_service(monkeypatch, *, routes=None, permfail=None):
    import services.bloomberg.adapter as adapter_mod

    monkeypatch.setattr(
        adapter_mod,
        "settings",
        SimpleNamespace(ODD_LOT_MARKETS=["JP", "US"]),
    )
    svc = object.__new__(adapter_mod.BloombergEMSXService)
    svc._daily_adv5d = {"AAPL US Equity": 500000.0}
    svc._daily_adv5d_lock = threading.Lock()
    svc._sub = SimpleNamespace(data_lock=threading.RLock(), routes=routes or {})
    svc._enrich = SimpleNamespace(
        adv5d={},
        price_changes={"AAPL US Equity": 1.23},
        intraday_quotes={},
        mkt_vwap={"AAPL US Equity": 151.5},
        fx_rates={"USD": 1.0},
        ticker_currencies={"AAPL US Equity": "USD"},
        round_lot_sizes={"AAPL US Equity": 100},
        permfail_last_prices=permfail or {},
    )
    return svc


def test_broadcast_enricher_fills_market_fields_from_single_symbol_caches(monkeypatch):
    routes = {"1001.1": SimpleNamespace(sequence=1001, lastPrice=149.0)}
    svc = _broadcast_service(monkeypatch, routes=routes)
    order = _real_order(
        fxRate=None,
        isOddLot=None,
        roundLotSize=None,
        dollarValueUsd=None,
        pctChange=None,
        adv5d=None,
        mktVwap=None,
    )

    enriched = svc._enrich_order_for_broadcast(order)

    assert enriched.pctChange == 1.23
    assert enriched.adv5d == 500000.0
    assert enriched.mktVwap == 151.5
    assert enriched.lastPrice == 149.0
    assert enriched.fxRate == 1.0
    assert enriched.isOddLot is False
    assert enriched.roundLotSize == 100
    assert enriched.dollarValueUsd == 151500.0


def test_broadcast_enricher_matches_get_orders_route_and_permfail_last_price(monkeypatch):
    routes = {
        "1001.1": SimpleNamespace(sequence=1001, lastPrice=149.0),
        "1001.2": SimpleNamespace(sequence=1001, lastPrice=None),
        "1002.1": SimpleNamespace(sequence=1002, lastPrice=999.0),
    }
    svc = _broadcast_service(
        monkeypatch,
        routes=routes,
        permfail={"AAPL US Equity": 148.5},
    )
    svc._enrich.mkt_vwap = {}
    svc._enrich.price_changes = {}

    enriched = svc._enrich_order_for_broadcast(_real_order(price=100.0, quantity=1000))

    # dollarValueUsd 与 get_orders 一样先按 route lastPrice 计算，随后注入 permfail lastPrice
    assert enriched.dollarValueUsd == 149000.0
    assert enriched.lastPrice == 148.5


def test_broadcast_enricher_uses_permfail_last_price_as_market_last_fallback(monkeypatch):
    svc = _broadcast_service(
        monkeypatch,
        permfail={"KLK MK Equity": 21.14},
    )
    svc._enrich.mkt_vwap = {}
    svc._enrich.price_changes = {}
    svc._enrich.intraday_quotes = {}
    svc._enrich.ticker_currencies = {"KLK MK Equity": "MYR"}
    svc._enrich.fx_rates = {"MYR": 0.240906}
    svc._enrich.round_lot_sizes = {}
    order = _real_order(
        "1001",
        symbol="KLK MK Equity",
        exchange="MK",
        currency="MYR",
        orderType="MARKET",
        status="WORKING",
        price=None,
        quantity=7000,
    )

    assert svc._market_last_price_for("KLK MK Equity") == 21.14
    enriched = svc._enrich_order_for_broadcast(order)

    assert enriched.lastPrice == 21.14
    assert enriched.dollarValueUsd == round(21.14 * 7000 * 0.240906)


@pytest.mark.asyncio
async def test_get_orders_does_not_overwrite_concurrent_order_update(monkeypatch):
    import services.bloomberg.adapter as adapter_mod

    monkeypatch.setattr(
        adapter_mod,
        "settings",
        SimpleNamespace(ODD_LOT_MARKETS=["JP", "US"]),
    )
    svc = object.__new__(adapter_mod.BloombergEMSXService)
    old = _real_order("1001", status="WORKING", filledQuantity=0, remainingQuantity=1000)
    updated = _real_order("1001", status="PARTIAL", filledQuantity=500, remainingQuantity=500)
    svc._sub = SimpleNamespace(
        data_lock=threading.RLock(),
        orders={"1001": old},
        routes={},
        init_paint_done=True,
        subscription_failed=False,
    )
    svc._enrich = SimpleNamespace(
        adv5d={},
        price_changes={},
        intraday_quotes={},
        mkt_vwap={},
        fx_rates={"USD": 1.0},
        ticker_currencies={},
        round_lot_sizes={},
        permfail_last_prices={},
    )

    def concurrent_update(_symbols):
        with svc._sub.data_lock:
            svc._sub.orders["1001"] = updated
        return {}

    svc._daily_adv5d_for = concurrent_update
    monkeypatch.setattr(svc, "connect", AsyncMock(return_value=True))

    await svc.get_orders()

    assert svc._sub.orders["1001"] is updated
    assert svc._sub.orders["1001"].status == "PARTIAL"
    assert svc._sub.orders["1001"].filledQuantity == 500
