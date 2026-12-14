"""Pre-trade compliance checks for route / modify-route operations.

Three rules are evaluated in USD-equivalent notional terms:

  1. NOTIONAL_TOO_SMALL — $Value < USD_NOTIONAL_MIN (default 10,000) — **soft warn**
  2. NOTIONAL_TOO_LARGE — $Value > USD_NOTIONAL_MAX (default 49,000,000) — **hard block**
  3. JP_ODD_LOT       — JP-listed instrument and qty not multiple of round-lot — **hard block**

A fourth conservative rule is applied when the notional cannot be estimated
(no limit/fallback price, unknown currency, or missing FX): NOTIONAL_UNKNOWN —
also a hard block, in keeping with the user-aligned "USD hard-block" stance.
Unknown currency is never guessed as USD.

All thresholds come from ``config.settings``.
"""

from __future__ import annotations

import logging
from typing import Any, List, Optional

from config import settings
from schemas import Violation
from services._bloomberg_parsing import MINOR_UNIT_FACTORS

logger = logging.getLogger(__name__)


# Order types treated as "needs limit price" for $Value computation.
_LIMIT_ORDER_TYPES: frozenset[str] = frozenset({"LMT", "LIMIT", "STP_LMT", "STOP_LIMIT"})

# 057 DL-17a/071：不再用固定 100 兜底——整手以 ticker 级 round lot 为准
# （彭博 PX_ROUND_LOT_SIZE，经投影注入 parent_order.roundLotSize 或调用方 lookup），
# 不可得时转人工（ROUND_LOT_UNKNOWN），符合交易员「不猜」口径。


def _normalize_order_type(order_type: Optional[str]) -> str:
    if not order_type:
        return ""
    return order_type.strip().upper()


def _resolve_effective_price(
    order_type: str,
    limit_price: Optional[float],
    stop_price: Optional[float],
    fallback_prices: "list[tuple[str, Optional[float]]]",
) -> "tuple[Optional[float], Optional[str]]":
    """Return ``(price, source_label)`` used to estimate $Value, or ``(None, None)``.

    Priority: limit_price (when order type uses limit) > stop_price (when stop
    type) > first positive value in ``fallback_prices`` (in declaration order).
    ``fallback_prices`` is a list of ``(label, value)`` tuples so the chosen
    fallback can be surfaced in logs / violation details.
    """
    ot = _normalize_order_type(order_type)
    if ot in _LIMIT_ORDER_TYPES and limit_price is not None and limit_price > 0:
        return float(limit_price), "limitPrice"
    if ot in {"STP", "STOP"} and stop_price is not None and stop_price > 0:
        return float(stop_price), "stopPrice"
    for label, value in fallback_prices:
        if value is not None and value > 0:
            return float(value), label
    return None, None


def _to_usd(price: float, qty: int, fx_rate: Optional[float], currency: Optional[str]) -> float:
    """Convert ``price * qty`` from local currency to USD.

    Convention used by upstream Bloomberg refdata in this codebase: ``fxRate``
    is the multiplier that converts a local-currency notional to USD. When
    currency is already USD the multiplier is 1.0.

    Minor-unit markets (LN/IT/SJ) quote prices in 1/100 of the major currency
    (GBp/ILs/ZAr), so the same ``MINOR_UNIT_FACTORS`` used by
    ``order_projections`` must be applied here too — otherwise those notionals
    are overstated by 100x.

    Unknown currency (empty) returns the NaN sentinel: do **not** guess USD.
    """
    notional_local = float(price) * int(qty)
    ccy = (currency or "").strip()
    if not ccy:
        return float("nan")
    if ccy.upper() == "USD":
        return notional_local
    if fx_rate is not None and fx_rate > 0:
        factor = MINOR_UNIT_FACTORS.get(ccy, 1.0)
        return notional_local * float(fx_rate) * factor
    # Currency is non-USD but fx unknown — treat as unknown by returning a
    # sentinel; callers handle this via the NOTIONAL_UNKNOWN rule.
    return float("nan")


def _check_notional(
    *,
    order_type: str,
    qty: int,
    limit_price: Optional[float],
    stop_price: Optional[float],
    fallback_prices: "list[tuple[str, Optional[float]]]",
    fx_rate: Optional[float],
    currency: Optional[str],
) -> List[Violation]:
    if qty <= 0:
        return []
    eff_price, eff_source = _resolve_effective_price(
        order_type, limit_price, stop_price, fallback_prices
    )
    if eff_price is None:
        tried = [label for label, _ in fallback_prices]
        return [
            Violation(
                code="NOTIONAL_UNKNOWN",
                message=(
                    "Cannot estimate USD notional: order has no limit price and "
                    f"no fallback price available (tried: {', '.join(tried) or 'none'}). "
                    "Add a limit price or restore market data, then validate again."
                ),
                details={
                    "orderType": order_type,
                    "qty": qty,
                    "currency": currency,
                    "triedFallbacks": tried,
                },
            )
        ]
    ccy = (currency or "").strip()
    if not ccy:
        # 币种未知（CRNCY/ticker/pair 都没给出）——不猜成 USD，转人工。
        return [
            Violation(
                code="NOTIONAL_UNKNOWN",
                message=(
                    "Cannot estimate USD notional: order currency is unavailable "
                    "(no CRNCY or ticker currency). Restore CRNCY refdata, then "
                    "validate again."
                ),
                details={
                    "orderType": order_type,
                    "qty": qty,
                    "price": eff_price,
                    "priceSource": eff_source,
                    "currency": currency,
                },
            )
        ]

    notional_usd = _to_usd(eff_price, qty, fx_rate, ccy)
    if notional_usd != notional_usd:  # NaN sentinel from missing fx
        return [
            Violation(
                code="NOTIONAL_UNKNOWN",
                message=(
                    f"Cannot estimate USD notional: currency '{currency}' "
                    "has no FX rate available. Restore FX refdata, then validate again."
                ),
                details={
                    "orderType": order_type,
                    "qty": qty,
                    "price": eff_price,
                    "priceSource": eff_source,
                    "currency": currency,
                },
            )
        ]

    violations: List[Violation] = []
    min_thr = settings.USD_NOTIONAL_MIN
    max_thr = settings.USD_NOTIONAL_MAX
    if notional_usd < min_thr:
        violations.append(
            Violation(
                code="NOTIONAL_TOO_SMALL",
                severity="WARN",
                message=(
                    f"USD notional {notional_usd:,.2f} is below the recommended minimum "
                    f"{min_thr:,.0f}."
                ),
                details={
                    "notionalUsd": round(notional_usd, 2),
                    "thresholdUsd": min_thr,
                    "price": eff_price,
                    "priceSource": eff_source,
                    "qty": qty,
                    "currency": currency,
                    "fxRate": fx_rate,
                },
            )
        )
    elif notional_usd > max_thr:
        violations.append(
            Violation(
                code="NOTIONAL_TOO_LARGE",
                message=(
                    f"USD notional {notional_usd:,.2f} exceeds the maximum "
                    f"{max_thr:,.0f}."
                ),
                details={
                    "notionalUsd": round(notional_usd, 2),
                    "thresholdUsd": max_thr,
                    "price": eff_price,
                    "priceSource": eff_source,
                    "qty": qty,
                    "currency": currency,
                    "fxRate": fx_rate,
                },
            )
        )
    return violations


def _market_in_scope(
    exchange: Optional[str],
    currency: Optional[str],
    markets: frozenset[str] | set[str],
) -> str | None:
    """exchange/currency → 命中的市场码（未命中返回 None）。

    通用形式：exchange 码/首 token 直接命中，或货币推断（JPY→JP）。
    """
    tokens: list[str] = []
    if exchange:
        text = exchange.strip().upper()
        tokens.append(text)
        tokens.append(text.split()[0])
    if currency and currency.strip().upper() == "JPY":
        tokens.append("JP")
    for token in tokens:
        if token and token in markets:
            return token
    return None


def _check_odd_lot(
    *,
    qty: int,
    exchange: Optional[str],
    currency: Optional[str],
    round_lot_size: Optional[int],
    odd_lot_markets: frozenset[str] | set[str] | None = None,
    fractional_markets: frozenset[str] | None = None,
) -> List[Violation]:
    """整手与碎股检查（057 DL-17a/071，交易员口径：ticker 级 round lot）。

    - 市场不在 ODD_LOT_MARKETS → 不检查（无整手概念）；
    - round lot 不可得 → ROUND_LOT_UNKNOWN（转人工，不猜 100）；
    - qty 非整手倍数 → 碎股白名单内市场放行；JP 发 JP_ODD_LOT（兼容既有 code），
      其他市场发 ODD_LOT_MANUAL_REVIEW（转人工）。
    """
    if qty <= 0:
        return []
    markets = odd_lot_markets if odd_lot_markets is not None else frozenset(settings.ODD_LOT_MARKETS)
    market = _market_in_scope(exchange, currency, markets)
    if market is None:
        return []
    if round_lot_size is None or round_lot_size <= 0:
        return [
            Violation(
                code="ROUND_LOT_UNKNOWN",
                message=(
                    f"Round lot unavailable for {market}: manual review required "
                    f"(no fallback to a guessed lot size)."
                ),
                severity="WARN",  # 转人工可见，不静默放行
                details={"qty": qty, "exchange": exchange, "market": market},
            )
        ]
    lot = int(round_lot_size)
    if qty % lot == 0:
        return []
    if fractional_markets and market in {m.upper() for m in fractional_markets}:
        return []  # 碎股白名单内市场：允许常规路由
    if market == "JP":
        return [
            Violation(
                code="JP_ODD_LOT",
                message=f"Quantity {qty} is not a multiple of the JP round-lot size {lot}.",
                details={"qty": qty, "lotSize": lot, "exchange": exchange},
            )
        ]
    return [
        Violation(
            code="ODD_LOT_MANUAL_REVIEW",
            # 碎股白名单外：不可自动路由到券商（交易员意见）——BLOCK，转人工处理
            message=(
                f"Quantity {qty} is not a multiple of round lot {lot} in {market} "
                f"and market is not in fractional routing whitelist: manual review required."
            ),
            severity="BLOCK",
            details={"qty": qty, "lotSize": lot, "exchange": exchange, "market": market},
        )
    ]


def check_route(
    parent_order: Any,
    *,
    route_qty: int,
    limit_price: Optional[float],
    stop_price: Optional[float],
    order_type: Optional[str],
    fractional_markets: frozenset[str] | None = None,
) -> List[Violation]:
    """Run pre-trade compliance for a new RouteEx request.

    ``parent_order`` may be a Pydantic ``Order`` model or a plain object that
    exposes the relevant attributes (``currency``, ``exchange``, ``fxRate``,
    ``lastPrice``, ``roundLotSize``).
    """
    if parent_order is None:
        return []
    currency = getattr(parent_order, "currency", None)
    exchange = getattr(parent_order, "exchange", None)
    fx_rate = getattr(parent_order, "fxRate", None)
    round_lot_size = getattr(parent_order, "roundLotSize", None)

    # Broadened fallback chain — any positive value is an acceptable proxy for
    # USD notional sanity checks. Order matters: prefer the freshest tape
    # signal, then intraday VWAP, then arrival, then parent's own avg fill,
    # finally the parent's own working price (typical for resting LIMITs).
    fallback_prices: list[tuple[str, Optional[float]]] = [
        ("lastPrice", getattr(parent_order, "lastPrice", None)),
        ("mktVwap", getattr(parent_order, "mktVwap", None)),
        ("dayAvgPrice", getattr(parent_order, "dayAvgPrice", None)),
        ("arrivalPrice", getattr(parent_order, "arrivalPrice", None)),
        ("avgPrice", getattr(parent_order, "avgPrice", None)),
        ("price", getattr(parent_order, "price", None)),
    ]

    violations: List[Violation] = []
    violations.extend(
        _check_notional(
            order_type=order_type or "",
            qty=route_qty,
            limit_price=limit_price,
            stop_price=stop_price,
            fallback_prices=fallback_prices,
            fx_rate=fx_rate,
            currency=currency,
        )
    )
    violations.extend(
        _check_odd_lot(
            qty=route_qty,
            exchange=exchange,
            currency=currency,
            round_lot_size=round_lot_size,
            fractional_markets=fractional_markets,
        )
    )
    return violations


def check_modify(
    cached_route: Any,
    parent_order: Any,
    *,
    new_qty: Optional[int],
    new_limit_price: Optional[float],
    new_stop_price: Optional[float],
    new_order_type: Optional[str],
    fractional_markets: frozenset[str] | None = None,
) -> List[Violation]:
    """Run pre-trade compliance for a ModifyRouteEx request.

    Effective values fall back to the cached route / parent order when the
    request does not explicitly override them.
    """
    if cached_route is None and parent_order is None:
        return []

    qty = new_qty if new_qty is not None else int(getattr(cached_route, "amount", 0) or 0)
    if qty <= 0:
        return []

    order_type = new_order_type or getattr(cached_route, "orderType", "") or ""

    if new_limit_price is not None:
        limit_price: Optional[float] = new_limit_price
    else:
        limit_price = getattr(cached_route, "limitPrice", None)
    if new_stop_price is not None:
        stop_price: Optional[float] = new_stop_price
    else:
        stop_price = getattr(cached_route, "stopPrice", None)

    currency = (
        getattr(parent_order, "currency", None)
        if parent_order is not None
        else getattr(cached_route, "currency", None)
    )
    exchange = (
        getattr(parent_order, "exchange", None)
        if parent_order is not None
        else getattr(cached_route, "exchange", None)
    )
    fx_rate = getattr(parent_order, "fxRate", None) if parent_order is not None else None
    round_lot_size = (
        getattr(parent_order, "roundLotSize", None) if parent_order is not None else None
    )

    def _attr(name: str) -> Optional[float]:
        if parent_order is not None:
            v = getattr(parent_order, name, None)
            if v is not None:
                return v
        return getattr(cached_route, name, None) if cached_route is not None else None

    fallback_prices: list[tuple[str, Optional[float]]] = [
        ("lastPrice", _attr("lastPrice")),
        ("mktVwap", _attr("mktVwap")),
        ("dayAvgPrice", _attr("dayAvgPrice")),
        ("arrivalPrice", _attr("arrivalPrice")),
        ("avgPrice", _attr("avgPrice")),
        ("price", _attr("price")),
    ]

    violations: List[Violation] = []
    violations.extend(
        _check_notional(
            order_type=order_type,
            qty=qty,
            limit_price=limit_price,
            stop_price=stop_price,
            fallback_prices=fallback_prices,
            fx_rate=fx_rate,
            currency=currency,
        )
    )
    violations.extend(
        _check_odd_lot(
            qty=qty,
            exchange=exchange,
            currency=currency,
            round_lot_size=round_lot_size,
            fractional_markets=fractional_markets,
        )
    )
    return violations
