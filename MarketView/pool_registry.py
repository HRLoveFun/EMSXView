"""指数池注册表（057 节点一重定义）。

数据源优先级（DL-31）：
1. 管道 ``index_constituent.db``（``platform_data.adapters.index_pool``）；
2. 仓库内 ``MarketView/pools/index_pools.json`` 验证池（缺表/空表时回落）。

响应必须透出 ``source=table|config`` 与 ``as_of``，禁止把验证池当实时指数。
缓存按 DB/配置文件的 mtime 失效，管道每日写入后无需重启 MarketView。
"""

from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

from data_access.config import Config as DataConfig
from platform_data.adapters.index_pool import IndexPoolAdapter
from platform_data.contracts.exchange_session_contracts import SESSION_REGISTRY
from platform_data.contracts.index_pool_contracts import IndexPool, IndexPoolMember

CONFIG_PATH = Path(__file__).resolve().parent / "pools" / "index_pools.json"

#: 默认池可用环境变量覆盖；表存在时首选 SPX。
DEFAULT_POOL_ID = os.getenv("MARKETVIEW_DEFAULT_POOL", "SPX")

#: 池列表顺序（默认池排第一，前端下拉不按字母乱跳）。
PREFERRED_POOL_ORDER: tuple[str, ...] = (
    "SPX", "HSI", "SHSZ300", "SXXP", "NKY", "KOSPI2", "AS51",
)

# 行情侧交易所码 → 会话注册表键（与 MarketView/market_clock.py 的别名保持一致）
MARKET_CODE_ALIASES = {
    "CH": "C1", "EU": "GR", "GY": "GR",
    # Not BDIB-whitelisted sessions; nearest registered market for display.
    "DC": "SS", "PW": "GR",
}


def market_code_for(exchange: str) -> str:
    """'GY' → 'GR'；未注册的市场原样返回，由调用方标 unknown。"""
    code = (exchange or "").strip().upper()
    code = MARKET_CODE_ALIASES.get(code, code)
    return code if code in SESSION_REGISTRY else (code or "unknown")


def _mtime(path: Path) -> float:
    try:
        return path.stat().st_mtime
    except OSError:
        return 0.0


@lru_cache(maxsize=4)
def _load_config_pools(_config_mtime: float) -> tuple[IndexPool, ...]:
    """读仓库配置并缓存；文件缺失/损坏时抛错（不静默返回空池）。"""
    payload = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    as_of = str(payload.get("updated_at") or "")
    pools: list[IndexPool] = []
    for item in payload.get("pools", []):
        members = tuple(
            IndexPoolMember(
                equ_ticker=str(member["equ_ticker"]).strip(),
                name=(member.get("name") or None),
                exchange=str(member.get("exchange") or "").strip().upper(),
                market_code=market_code_for(str(member.get("exchange") or "")),
                session_market=market_code_for(str(member.get("exchange") or "")),
                currency=member.get("currency"),
                weight_pct=member.get("weight_pct"),
            )
            for member in item.get("members", [])
            if member.get("equ_ticker")
        )
        pools.append(
            IndexPool(
                pool_id=str(item["pool_id"]),
                label=str(item.get("label") or item["pool_id"]),
                description=str(item.get("description") or ""),
                source="config",
                as_of=as_of,
                members=members,
                index_ticker=str(item.get("index_ticker") or ""),
            )
        )
    return tuple(pools)


@lru_cache(maxsize=4)
def _load_table_pools(_db_mtime: float) -> tuple[IndexPool, ...] | None:
    """表可用时返回池列表；缺库/缺表/空表时返回 None 交给配置回落。"""
    try:
        return tuple(IndexPoolAdapter().list_pools())
    except Exception:
        return None


def _ordered(pools: tuple[IndexPool, ...]) -> tuple[IndexPool, ...]:
    rank = {pool_id: index for index, pool_id in enumerate(PREFERRED_POOL_ORDER)}
    return tuple(
        sorted(pools, key=lambda pool: (rank.get(pool.pool_id, len(rank)), pool.pool_id))
    )


def load_pools() -> tuple[IndexPool, ...]:
    table = _load_table_pools(_mtime(DataConfig.INDEX_CONSTITUENT_DB))
    if table:
        return _ordered(table)
    return _order_config(_load_config_pools(_mtime(CONFIG_PATH)))


def _order_config(pools: tuple[IndexPool, ...]) -> tuple[IndexPool, ...]:
    """配置池保持文件顺序（dev-validation 在首位）。"""
    return pools


def list_pools() -> list[IndexPool]:
    return list(load_pools())


def get_pool(pool_id: str | None = None) -> IndexPool:
    """按 pool_id 取池；默认池缺失时回落到列表首项，未知池抛 ValueError。"""
    pools = load_pools()
    target = pool_id or DEFAULT_POOL_ID
    for pool in pools:
        if pool.pool_id == target:
            return pool
    if pool_id is None and pools:
        return pools[0]
    raise ValueError(f"Unknown index pool: {target}")
