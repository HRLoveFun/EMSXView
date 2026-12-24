"""order_projections：$Value（``dollarValueUsd``）的小计价单位换算。

LN / IT / SJ 的行情以本国主流货币的 0.01 报价（Bloomberg 币种代码
GBp / ILs / ZAr），``$Value = 价格 × 数量 × FX(主流货币→USD) × 0.01``。
CRNCY refdata 在本仓库统一大写（GBP / ILS / ZAR）后丢失小计价单位标记，
因此换算必须由交易所补齐，否则 ICL IT 一类订单会放大 100 倍。
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from schemas import Order
from services.order_projections import enrich_orders


def make_order(
    *,
    symbol: str,
    exchange: str,
    currency: str,
    price: float,
    quantity: int = 1000,
) -> Order:
    """构造最小可富化订单（字段与订阅缓存一致）。"""
    return Order(
        id="1",
        symbol=symbol,
        side="BUY",
        status="NEW",
        orderType="LIMIT",
        quantity=quantity,
        remainingQuantity=quantity,
        price=price,
        timeInForce="DAY",
        account="ACC",
        portfolio="PF",
        trader="TR",
        createdAt="2026-12-09T00:00:00",
        updatedAt="2026-12-09T00:00:00",
        currency=currency,
        exchange=exchange,
    )


def enrich_one(order: Order, **overrides) -> Order:
    """按订阅缓存口径富化单订单；默认币种为未查 CRNCY 的 EMSX 值。"""
    params = {
        "price_changes": {},
        "adv5d": {},
        "mkt_vwap": {},
        "fx_rates": {"GBP": 1.30, "ILS": 0.27, "ZAR": 0.055},
        "ticker_currencies": {},
        "round_lot_sizes": {},
        "order_last_prices": {},
        "odd_lot_markets": set(),
        "derive_exchange": lambda _symbol: "",
    }
    params.update(overrides)
    return enrich_orders([order], **params)[0]


def test_icl_tel_aviv_minor_unit_value():
    """ICL IT：1700 agorot × 10000 股 × 0.27 × 0.01 = 45,900 USD。"""
    order = make_order(
        symbol="ICL IT Equity",
        exchange="IT",
        currency="ILS",
        price=1700.0,
        quantity=10_000,
    )
    enriched = enrich_one(order)
    assert enriched.currency == "ILs"
    assert enriched.dollarValueUsd == 45_900


def test_london_pence_minor_unit_value():
    """LN：250 pence × 1000 股 × 1.30 × 0.01 = 3,250 USD。"""
    order = make_order(
        symbol="HLMA LN Equity",
        exchange="LN",
        currency="GBP",
        price=250.0,
        quantity=1_000,
    )
    enriched = enrich_one(order)
    assert enriched.currency == "GBp"
    assert enriched.dollarValueUsd == 3_250


def test_johannesburg_cents_minor_unit_value():
    """SJ：15000 cents × 100 股 × 0.055 × 0.01 = 825 USD。"""
    order = make_order(
        symbol="NPN SJ Equity",
        exchange="SJ",
        currency="ZAR",
        price=15_000.0,
        quantity=100,
    )
    enriched = enrich_one(order)
    assert enriched.currency == "ZAr"
    assert enriched.dollarValueUsd == 825


def test_empty_currency_leaves_dollar_value_unknown():
    """币种未知时不猜 USD：$Value 置空，UI 显示 '—'。"""
    order = make_order(
        symbol="ZAB PW Equity",
        exchange="PW",
        currency="",
        price=50.0,
        quantity=100,
    )
    enriched = enrich_one(order)
    assert enriched.currency == ""
    assert enriched.dollarValueUsd is None


def test_usd_value_unchanged():
    """USD 订单不做小计价单位修正。"""
    order = make_order(
        symbol="AAPL US Equity",
        exchange="US",
        currency="USD",
        price=100.0,
        quantity=1_000,
    )
    enriched = enrich_one(order)
    assert enriched.currency == "USD"
    assert enriched.dollarValueUsd == 100_000


def test_minor_unit_currency_already_lowercase():
    """CRNCY 已返回 ILs 时同样按小计价单位换算（FX 仍按 ILS 查）。"""
    order = make_order(
        symbol="ICL IT Equity",
        exchange="IT",
        currency="ILs",
        price=1700.0,
        quantity=10_000,
    )
    enriched = enrich_one(order)
    assert enriched.currency == "ILs"
    assert enriched.dollarValueUsd == 45_900


def test_missing_fx_leaves_value_none():
    """非 USD 且缺汇率时不猜金额（不虚高）。"""
    order = make_order(
        symbol="ICL IT Equity",
        exchange="IT",
        currency="ILS",
        price=1700.0,
        quantity=10_000,
    )
    enriched = enrich_one(order, fx_rates={})
    assert enriched.currency == "ILs"
    assert enriched.dollarValueUsd is None


def test_market_last_price_fallback_for_unfilled_market_order():
    """KLK 场景：未成交 MARKET 单无 VWAP/成交价/限价，用市场 LAST_PRICE 估 $Value。"""
    order = make_order(
        symbol="KLK MK Equity",
        exchange="MK",
        currency="MYR",
        price=0.0,
        quantity=7_000,
    ).model_copy(update={"orderType": "MARKET", "status": "WORKING", "price": None})
    enriched = enrich_one(
        order,
        mkt_vwap={"KLK MK Equity": 0.0},
        market_last_prices={"KLK MK Equity": 21.14},
        fx_rates={"MYR": 0.240906},
        ticker_currencies={"KLK MK Equity": "MYR"},
    )
    assert enriched.mktVwap is None
    assert enriched.dollarValueUsd == round(21.14 * 7_000 * 0.240906)


def test_adv5d_and_pct_change_are_projected():
    """MonitorBoard 条件依赖的 adv5d / pctChange 写入订单投影。"""
    order = make_order(
        symbol="ZAB PW Equity",
        exchange="PW",
        currency="PLN",
        price=31.44,
        quantity=1_935_725,
    )
    enriched = enrich_one(
        order,
        adv5d={"ZAB PW Equity": 1_263_960.4},
        price_changes={"ZAB PW Equity": 0.32},
    )
    assert enriched.adv5d == 1_263_960.4
    assert enriched.pctChange == 0.32
