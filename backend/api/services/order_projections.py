"""
Order projection service — enrichment and filtering logic for orders.

Extracted from BloombergEMSXService.get_orders() to enable testable,
standalone order processing without Bloomberg session dependency.
"""

from __future__ import annotations

import logging
from typing import List, Optional, Dict, Callable

from schemas import Order, OrderFilters
from services._bloomberg_parsing import MINOR_UNIT_FACTORS, quoted_currency

logger = logging.getLogger("main")


def _apply_derived_fields(
    o: Order, updates: dict, ctx: dict,
) -> tuple[Optional[int], Optional[float], Optional[float]]:
    """交易所 / 行情 / 最新价 / 整手数：写入 updates 并返回后续步骤所需值。"""
    if not o.exchange and o.symbol:
        updates["exchange"] = ctx["derive_exchange"](o.symbol)

    pct = ctx["price_changes"].get(o.symbol)
    if pct is not None:
        updates["pctChange"] = pct
    adv = ctx["adv5d"].get(o.symbol)
    if adv is not None and adv > 0:
        updates["adv5d"] = adv
    vwap = ctx["mkt_vwap"].get(o.symbol)
    if vwap is not None and vwap > 0:
        updates["mktVwap"] = vwap

    last_price = ctx["order_last_prices"].get(o.id)
    if last_price is not None:
        updates["lastPrice"] = last_price
    effective_last = last_price if last_price is not None else o.lastPrice

    # 缓存整手数供前端按行校验拆分取整，避免额外往返。
    round_lot = ctx["round_lot_sizes"].get(o.symbol)
    if round_lot is not None and round_lot > 0:
        updates["roundLotSize"] = round_lot
    return round_lot, vwap, effective_last


def _apply_odd_lot(
    o: Order,
    updates: dict,
    *,
    round_lot: Optional[int],
    effective_exchange: str,
    odd_lot_markets: set,
) -> None:
    if effective_exchange.upper() not in odd_lot_markets:
        updates["isOddLot"] = False
        return
    if round_lot is not None and round_lot > 0:
        updates["isOddLot"] = (o.quantity % round_lot) != 0
    else:
        updates["isOddLot"] = None


def _apply_currency(
    o: Order, updates: dict, ctx: dict, exchange: str,
) -> tuple[str, Optional[float]]:
    """权威报价币种与 USD 汇率：写入 updates 并返回 (quoted_ccy, fx_rate)。

    报价币种按交易所还原小计价单位（LN→GBp、IT→ILs、SJ→ZAr）；FX 汇率缓存
    以主流货币代码（GBP/ILS/ZAR）为键，故查表时统一大写。
    """
    ccy = ctx["ticker_currencies"].get(o.symbol) or o.currency or ""
    auth_ccy = quoted_currency(exchange, ccy)
    if auth_ccy and auth_ccy != o.currency:
        updates["currency"] = auth_ccy

    fx_rate: Optional[float] = None
    if auth_ccy:
        if auth_ccy.upper() == "USD":
            fx_rate = 1.0
        else:
            fx_rate = ctx["fx_rates"].get(auth_ccy.upper())
        if fx_rate is not None:
            updates["fxRate"] = round(fx_rate, 6) if fx_rate != 1.0 else 1.0
    return auth_ccy, fx_rate


def _best_price(
    o: Order,
    vwap: Optional[float],
    effective_last: Optional[float],
    market_last: Optional[float] = None,
) -> Optional[float]:
    """按 vwap → 成交 last → 均价 → 限价 → 市场最新价 的顺序取首个正值。"""
    for price in (vwap, effective_last, o.avgPrice, o.price, market_last):
        if price and price > 0:
            return price
    return None


def _apply_dollar_value(
    o: Order,
    updates: dict,
    *,
    best_price: Optional[float],
    auth_ccy: str,
    fx_rate: Optional[float],
) -> None:
    """USD 金额 = 价格 × 数量 × FX × 小计价单位系数（GBp/ILs/ZAr 为 0.01）。"""
    if not (best_price and o.quantity > 0):
        return
    if not auth_ccy:
        # 币种未知：$Value 不可信，显式置空（UI 显示 "—"），不猜 USD。
        updates["dollarValueUsd"] = None
    elif auth_ccy.upper() == "USD":
        updates["dollarValueUsd"] = round(best_price * o.quantity, 0)
    elif fx_rate is not None and fx_rate > 0:
        factor = MINOR_UNIT_FACTORS.get(auth_ccy, 1.0)
        updates["dollarValueUsd"] = round(best_price * o.quantity * fx_rate * factor, 0)


def _enrich_order(o: Order, ctx: dict) -> tuple[dict, bool, str]:
    """单订单增强；返回 (updates, 是否缺汇率, 权威币种)。"""
    updates: dict = {}
    round_lot, vwap, effective_last = _apply_derived_fields(o, updates, ctx)
    effective_exchange = updates.get("exchange", o.exchange) or ""
    _apply_odd_lot(
        o,
        updates,
        round_lot=round_lot,
        effective_exchange=effective_exchange,
        odd_lot_markets=ctx["odd_lot_markets"],
    )
    auth_ccy, fx_rate = _apply_currency(o, updates, ctx, effective_exchange)
    fx_miss = bool(auth_ccy) and auth_ccy.upper() != "USD" and fx_rate is None
    best_price = _best_price(
        o, vwap, effective_last, ctx["market_last_prices"].get(o.symbol),
    )
    _apply_dollar_value(
        o,
        updates,
        best_price=best_price,
        auth_ccy=auth_ccy,
        fx_rate=fx_rate,
    )
    return updates, fx_miss, auth_ccy


def enrich_orders(
    orders: List[Order],
    *,
    price_changes: Dict[str, float],
    adv5d: Dict[str, float],
    mkt_vwap: Dict[str, float],
    fx_rates: Dict[str, float],
    ticker_currencies: Dict[str, str],
    round_lot_sizes: Dict[str, int],
    order_last_prices: Dict[str, float],
    odd_lot_markets: set,
    derive_exchange: Callable[[str], str],
    market_last_prices: Optional[Dict[str, float]] = None,
) -> List[Order]:
    """Enrich a list of orders with market data, FX rates, and computed fields.

    Pure function — does not touch any external state.  Returns a new list of
    enriched Order instances.  The caller is responsible for writing enriched
    data back to the cache if desired.

    Parameters
    ----------
    orders : list[Order]
        Raw orders from the subscription cache.
    price_changes, adv5d, mkt_vwap : dict
        Ticker → value caches from mktdata subscriptions.
    fx_rates : dict
        Currency → USD rate.
    ticker_currencies : dict
        Ticker → authoritative trading currency (from //blp/refdata CRNCY).
    round_lot_sizes : dict
        Ticker → PX_ROUND_LOT_SIZE.
    order_last_prices : dict
        Order id → last price (derived from route data).
    odd_lot_markets : set
        Exchange codes where odd-lot detection is enabled.
    derive_exchange : callable
        Function ``(ticker) -> exchange_code``.
    """
    ctx = {
        "price_changes": price_changes,
        "adv5d": adv5d,
        "mkt_vwap": mkt_vwap,
        "fx_rates": fx_rates,
        "ticker_currencies": ticker_currencies,
        "round_lot_sizes": round_lot_sizes,
        "order_last_prices": order_last_prices,
        "market_last_prices": market_last_prices or {},
        "odd_lot_markets": odd_lot_markets,
        "derive_exchange": derive_exchange,
    }
    enriched: List[Order] = []
    fx_miss_count = 0

    for o in orders:
        updates, fx_miss, auth_ccy = _enrich_order(o, ctx)
        if fx_miss:
            fx_miss_count += 1
            if fx_miss_count <= 3:
                logger.warning(
                    f"FX MISS: order {o.id} symbol={o.symbol} "
                    f"auth_ccy='{auth_ccy}' stored_ccy='{o.currency}'"
                )
        enriched.append(o.model_copy(update=updates) if updates else o)

    if fx_miss_count > 0:
        logger.warning(f"FX rate missing for {fx_miss_count} non-USD orders out of {len(orders)} total")

    return enriched


def _match_symbol(o: Order, value: str) -> bool:
    return value.upper() in o.symbol.upper()


def _match_side(o: Order, value: str) -> bool:
    return o.side == value


def _match_status(o: Order, value: str) -> bool:
    return o.status == value


def _match_order_type(o: Order, value: str) -> bool:
    return o.orderType == value


def _match_portfolio(o: Order, value: str) -> bool:
    return value.upper() in o.portfolio.upper()


def _match_trader(o: Order, value: str) -> bool:
    return value.upper() in o.trader.upper()


def _match_exchange(o: Order, value: str) -> bool:
    return bool(o.exchange and value.upper() in o.exchange.upper())


def _match_currency(o: Order, value: str) -> bool:
    return value.upper() in o.currency.upper()


_ORDER_FILTERS = (
    ("symbol", _match_symbol),
    ("side", _match_side),
    ("status", _match_status),
    ("orderType", _match_order_type),
    ("portfolio", _match_portfolio),
    ("trader", _match_trader),
    ("exchange", _match_exchange),
    ("currency", _match_currency),
)


def _is_odd_lot(order: Order, round_lot_sizes: Dict[str, int], odd_lot_markets: set) -> bool:
    if not order.exchange or order.exchange.upper() not in odd_lot_markets:
        return False
    round_lot = round_lot_sizes.get(order.symbol)
    if round_lot is None or round_lot <= 0:
        return False
    return (order.quantity % round_lot) != 0


def filter_orders(
    orders: List[Order],
    filters: OrderFilters,
    *,
    round_lot_sizes: Dict[str, int],
    odd_lot_markets: set,
) -> List[Order]:
    """Apply client-side filters to an enriched order list.

    Pure function — no side effects.

    Parameters
    ----------
    orders : list[Order]
        Pre-enriched orders.
    filters : OrderFilters
        Filter criteria from the API request.
    round_lot_sizes : dict
        Ticker → PX_ROUND_LOT_SIZE (needed for oddLot filter).
    odd_lot_markets : set
        Exchange codes where odd-lot detection is enabled.
    """
    result = list(orders)

    for attr, predicate in _ORDER_FILTERS:
        value = getattr(filters, attr)
        if value:
            result = [o for o in result if predicate(o, value)]

    if filters.oddLot is not None:
        result = [
            o for o in result
            if _is_odd_lot(o, round_lot_sizes, odd_lot_markets) == filters.oddLot
        ]

    return result
