"""J3 10 秒 bar 量 vs 网关 ``VOLUME`` 增量对账（诊断，只读）。

背景：2026-12-11 发现 ZAB PW 的网关 ``VOLUME`` 字段停滞（BID/ASK 仍在更新），
而 J3 bar 显示期间仍有成交，导致 Speed 的 Ivl Fill% 分母偏小。本脚本在同一个
短窗口内同时取网关累计量与 J3 final bar 量，直接判断字段是否停滞。

用法（仓库根）：
    python scripts/diagnose/reconcile_j3_bar_volume.py \
        --tickers "ZAB PW Equity,ACP PW Equity" --seconds 60

退出码：0 = 全部 ok / no_trades；1 = 发现 gateway_stale / bar_gt_gateway。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
try:  # Windows PowerShell 可能仍按 cp1252 输出；诊断脚本统一 UTF-8
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:  # noqa: BLE001
    pass

from data_access import IntradayStoreReader  # noqa: E402
from data_access.common.exchange_tz import get_exchange_timezone  # noqa: E402

J3_SOURCE = "intraday-bar-request-v1"
DEFAULT_GATEWAY = "http://127.0.0.1:8101"


def _exchange_code(ticker: str) -> str:
    parts = str(ticker or "").strip().split()
    if len(parts) >= 3 and parts[-1].lower() == "equity":
        return parts[-2].upper()
    return ""


def _quote(url: str, tickers: list[str]) -> dict:
    query = urllib.parse.urlencode({"tickers": ",".join(tickers)})
    with urllib.request.urlopen(f"{url}/api/gw/v1/quote?{query}", timeout=15) as resp:
        return json.load(resp).get("data") or {}


def _volume(entry: dict) -> tuple[float | None, str | None]:
    item = (entry or {}).get("VOLUME") or {}
    value = item.get("value")
    return (float(value) if value is not None else None), item.get("recv_ts")


def _local_hms(moment: datetime, ticker: str) -> str | None:
    tz_name = get_exchange_timezone(_exchange_code(ticker))
    if not tz_name:
        return None
    return moment.astimezone(ZoneInfo(tz_name)).strftime("%H:%M:%S")


def _classify(
    gateway_delta: float | None, bar_volume: float, tolerance: float,
) -> str:
    if gateway_delta is None:
        return "no_gateway"
    if bar_volume <= 0 and gateway_delta <= 0:
        return "ok_no_trades"
    if bar_volume > 0 and gateway_delta <= 0:
        return "gateway_stale"
    if gateway_delta > 0 and bar_volume > gateway_delta * (1 + tolerance):
        return "bar_gt_gateway"
    if gateway_delta > 0 and bar_volume < gateway_delta * (1 - tolerance):
        return "bar_lt_gateway"
    return "ok"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tickers", required=True,
                        help="逗号分隔 equ_ticker，例如 'ZAB PW Equity,ACP PW Equity'")
    parser.add_argument("--seconds", type=float, default=60.0,
                        help="两次网关采样的间隔（默认 60s）")
    parser.add_argument("--trade-date", default=datetime.now().strftime("%Y%m%d"),
                        help="交易日期 YYYYMMDD（默认服务器本地今天）")
    parser.add_argument("--data-dir", default=None,
                        help="数据根（默认 ${EMSXVIEW_DATA_DIR}）")
    parser.add_argument("--gateway-url", default=DEFAULT_GATEWAY,
                        help=f"网关基址（默认 {DEFAULT_GATEWAY}）")
    parser.add_argument("--tolerance", type=float, default=0.5,
                        help="bar 与网关增量的相对容差（默认 0.5）")
    parser.add_argument("--json", default=None, help="把结果写入 JSON")
    args = parser.parse_args(argv)

    tickers = [t.strip() for t in args.tickers.split(",") if t.strip()]
    if not tickers:
        parser.error("--tickers 不能为空")

    t0 = datetime.now(timezone.utc)
    first = _quote(args.gateway_url, tickers)
    time.sleep(max(1.0, args.seconds))
    t1 = datetime.now(timezone.utc)
    second = _quote(args.gateway_url, tickers)

    reader = IntradayStoreReader(
        args.trade_date, data_dir=Path(args.data_dir) if args.data_dir else None,
    )
    results = []
    for ticker in tickers:
        v0, ts0 = _volume(first.get(ticker) or {})
        v1, ts1 = _volume(second.get(ticker) or {})
        delta = (v1 - v0) if (v0 is not None and v1 is not None) else None
        start_local = _local_hms(t0, ticker)
        end_local = _local_hms(t1, ticker)
        bar_volume = 0.0
        if start_local and end_local and start_local < end_local:
            bars = reader.read_bars_window(ticker, start_local, end_local)
            bar_volume = sum(
                float(bar.get("volume") or 0)
                for bar in bars
                if bar.get("source") == J3_SOURCE
            )
        status = _classify(delta, bar_volume, args.tolerance)
        results.append({
            "ticker": ticker,
            "start_local": start_local,
            "end_local": end_local,
            "gateway_volume_start": v0,
            "gateway_volume_end": v1,
            "gateway_delta": delta,
            "gateway_recv_ts": ts1,
            "bar_volume": bar_volume,
            "status": status,
        })

    print(f"window {t0.isoformat()} -> {t1.isoformat()} ({args.seconds:.0f}s)")
    print(f"{'TICKER':24} {'GW Δ':>12} {'BAR VOL':>12} {'RATIO':>8}  STATUS")
    for item in results:
        ratio = (
            f"{item['bar_volume'] / item['gateway_delta']:.2f}"
            if item["gateway_delta"] else "—"
        )
        print(
            f"{item['ticker']:24} {item['gateway_delta']!s:>12} "
            f"{item['bar_volume']:>12.0f} {ratio:>8}  {item['status']}"
        )
    if args.json:
        Path(args.json).write_text(
            json.dumps({"window": [t0.isoformat(), t1.isoformat()], "results": results},
                       ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    bad = {"gateway_stale", "bar_gt_gateway"}
    return 1 if any(item["status"] in bad for item in results) else 0


if __name__ == "__main__":
    raise SystemExit(main())
