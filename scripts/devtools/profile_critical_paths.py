"""关键链路轻量性能基线：MarketView 快照 / TCA 报告 / 订单富化过滤。

用途：给「性能静态候选」提供实测锚点。静态扫描（PF-xx）只说明可能存在
热点，改不改由这里的 p50/p95 决定。

用法：
    python scripts/devtools/profile_critical_paths.py            # 全部
    python scripts/devtools/profile_critical_paths.py --case market --iterations 10
    python scripts/devtools/profile_critical_paths.py --case report --json

注意：结果为当前机器 + 当前 DB 的参考值，不进入 CI 断言；换环境后重新跑。
"""
from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parents[2]
for extra in (ROOT, ROOT / "backend" / "api"):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))


def _timed(fn: Callable[[], object], iterations: int) -> dict[str, float]:
    fn()  # warmup
    samples: list[float] = []
    for _ in range(max(1, iterations)):
        started = time.perf_counter()
        fn()
        samples.append((time.perf_counter() - started) * 1000.0)
    ordered = sorted(samples)
    return {
        "p50_ms": round(statistics.median(ordered), 2),
        "p95_ms": round(ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))], 2),
        "max_ms": round(ordered[-1], 2),
    }


def _market_case(iterations: int) -> dict:
    from data_access import ConnectionManager
    from platform_data.adapters.market import MarketReferenceDataAdapter

    adapter = MarketReferenceDataAdapter(connection_manager=ConnectionManager())
    return {"case": "market_snapshot(limit=25)", **_timed(lambda: adapter.get_market_snapshot(limit=25), iterations)}


def _report_case(iterations: int) -> dict:
    from platform_data.contracts import TcaFilters

    from CostView.src.tca_query_service import TcaQueryService

    service = TcaQueryService()
    return {
        "case": "tca_report(limit=200)",
        **_timed(lambda: service.build_tca_report(TcaFilters(limit=200)), iterations),
    }


def _orders_case(iterations: int) -> dict:
    from datetime import datetime

    from schemas import Order, OrderFilters
    from services.order_projections import enrich_orders, filter_orders

    now = datetime.now().isoformat()
    symbols = [f"T{i:03d} US Equity" for i in range(50)]
    orders = [
        Order(
            id=str(i),
            symbol=symbols[i % len(symbols)],
            side="BUY",
            status="NEW",
            orderType="LIMIT",
            quantity=1000,
            remainingQuantity=1000,
            price=100.0,
            timeInForce="DAY",
            account="ACC",
            trader="TRADER",
            createdAt=now,
            updatedAt=now,
            currency="USD",
            exchange="US",
        )
        for i in range(1500)
    ]
    price_changes = {symbol: 0.01 for symbol in symbols}
    adv5d = {symbol: 1_000_000.0 for symbol in symbols}
    mkt_vwap = {symbol: 100.0 for symbol in symbols}
    fx_rates = {"USD": 1.0}
    ticker_currencies = {symbol: "USD" for symbol in symbols}
    round_lot_sizes = {symbol: 100 for symbol in symbols}
    order_last_prices = {order.id: 100.5 for order in orders}
    filters = OrderFilters(exchange="US")

    def run() -> None:
        enriched = enrich_orders(
            orders,
            price_changes=price_changes,
            adv5d=adv5d,
            mkt_vwap=mkt_vwap,
            fx_rates=fx_rates,
            ticker_currencies=ticker_currencies,
            round_lot_sizes=round_lot_sizes,
            order_last_prices=order_last_prices,
            odd_lot_markets={"JP"},
            derive_exchange=lambda ticker: "US",
        )
        filter_orders(enriched, filters, round_lot_sizes=round_lot_sizes, odd_lot_markets={"JP"})

    return {"case": "orders_enrich_filter(1500)", **_timed(run, iterations)}


CASES: dict[str, Callable[[int], dict]] = {
    "market": _market_case,
    "report": _report_case,
    "orders": _orders_case,
}


def main() -> int:
    parser = argparse.ArgumentParser(description="关键链路性能基线")
    parser.add_argument("--case", choices=["all", *CASES], default="all")
    parser.add_argument("--iterations", type=int, default=5)
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()

    selected = CASES if args.case == "all" else {args.case: CASES[args.case]}
    results = []
    for name, case in selected.items():
        try:
            results.append(case(args.iterations))
        except Exception as exc:  # 单条链路失败不阻断其它链路
            results.append({"case": name, "error": f"{type(exc).__name__}: {exc}"})

    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=2))
    else:
        for item in results:
            if "error" in item:
                print(f"{item['case']}: ERROR {item['error']}")
            else:
                print(f"{item['case']}: p50={item['p50_ms']}ms p95={item['p95_ms']}ms max={item['max_ms']}ms")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
