"""连接机制缺陷回归测试（2026-12 修复批次）。

覆盖四类链路：
1. 下游↔彭博：connect 不阻塞事件循环、请求超时不传 nextEvent(0)、async resync、名称会话重置、
   refdata queried 状态机；
2. 下游↔网关：WS 静默超时、分块 connected 语义、targets 稳定排序、契约版本校验、WS URL 派生、
   错误 envelope 分类；
3. 前后端：realtime 广播快照/慢客户端超时、replay 期间广播不抛出 deque mutated；
4. 上游↔下游：Redis handoff candidate_trace_id/list 全量、盘中库 URI 转义。
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))
REPO_ROOT = API_ROOT.parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

os.environ.setdefault("JWT_SECRET", "testsecret")
os.environ.setdefault("BYPASS_AUTH", "true")

from data_access import IntradayStoreReader  # noqa: E402
from platform_data.adapters.redis_handoff import RedisHandoffExchangeAdapter  # noqa: E402
from platform_data.contracts.handoff_contracts import (  # noqa: E402
    BrokerStrategyRecommendation,
    ExecutionPostTradeHandoff,
    HandoffMetadata,
)
from services import gateway_client as gc  # noqa: E402
from services import realtime_gateway as rg_mod  # noqa: E402
from services.bloomberg.connection import BloombergConnectionManager  # noqa: E402
from services.bloomberg.enrichment import MarketDataEnrichmentService  # noqa: E402
from services.bloomberg.request_handler import EMSXRequestHandler  # noqa: E402
from services.bloomberg.security_names import SecurityNamesService  # noqa: E402
from services.bloomberg.subscriptions import EMSXSubscriptionEngine  # noqa: E402
from services.gateway_client import (  # noqa: E402
    GatewayClient,
    GatewayContractMismatch,
    GatewayError,
    GatewayStream,
    GatewayStreamTimeout,
    GatewayUnavailable,
)
from services.gateway_mktdata import GatewayMktdataFeed  # noqa: E402
from services.realtime_gateway import RealtimeGateway  # noqa: E402


# ── 下游↔彭博 ────────────────────────────────────────────────────────────────


def test_connection_connect_runs_sync_build_off_event_loop(monkeypatch) -> None:
    mgr = BloombergConnectionManager(SimpleNamespace())
    threads: list[threading.Thread] = []

    def fake_connect_sync() -> bool:
        threads.append(threading.current_thread())
        mgr.connected = True
        mgr.session = object()
        return True

    monkeypatch.setattr(mgr, "_connect_sync", fake_connect_sync)
    assert asyncio.run(mgr.connect()) is True
    assert threads and threads[0] is not threading.current_thread()
    mgr.connected = False
    mgr.session = None


def test_connection_disconnect_resets_refdata_flag() -> None:
    mgr = BloombergConnectionManager(SimpleNamespace())
    mgr._refdata_service_available = True
    mgr._mktdata_connected = True
    mgr.disconnect()
    assert mgr._refdata_service_available is False
    assert mgr._mktdata_connected is False


def test_send_request_never_passes_zero_timeout_and_exits_on_deadline() -> None:
    import blpapi

    class _UnrelatedResponse:
        def eventType(self):
            return blpapi.Event.RESPONSE

        def __iter__(self):
            return iter([])

    class _SlowSession:
        def __init__(self) -> None:
            self.timeouts: list[int] = []

        def sendRequest(self, request, correlationId=None):  # noqa: N802
            return None

        def nextEvent(self, timeout_ms):  # noqa: N802
            self.timeouts.append(timeout_ms)
            assert timeout_ms > 0, "nextEvent(0) 是永久阻塞语义"
            time.sleep(0.02)
            return _UnrelatedResponse()

    conn = SimpleNamespace(connected=True, pool_index=0)
    sess = _SlowSession()
    conn.request_sessions = [sess]
    conn.request_locks = [threading.Lock()]
    handler = EMSXRequestHandler(conn, SimpleNamespace(), SimpleNamespace(BLOOMBERG_TIMEOUT=30))

    with pytest.raises(HTTPException) as exc_info:
        handler._send_request(object())

    assert exc_info.value.status_code == 504
    assert exc_info.value.detail["outcome"] == "unknown"
    assert sess.timeouts and all(ms > 0 for ms in sess.timeouts)


def test_async_resync_callback_is_dispatched(monkeypatch) -> None:
    engine = EMSXSubscriptionEngine(SimpleNamespace(), None)
    engine._last_order_api_seq_num = 3
    scheduled: list = []
    monkeypatch.setattr(engine, "_dispatch_to_main_loop", scheduled.append)

    async def on_gap(stream: str):
        return stream

    engine.register_resync_callback(on_gap)
    engine._msg_safe_int = lambda msg, name, default=0: 5 if name == "API_SEQ_NUM" else 0
    engine._track_api_seq_num(object(), "order")

    assert len(scheduled) == 1
    scheduled[0].close()


def test_security_names_resets_session_after_fetch_failure(monkeypatch) -> None:
    service = SecurityNamesService()

    class _DeadSession:
        def __init__(self) -> None:
            self.stopped = 0

        def stop(self) -> None:
            self.stopped += 1

    dead = _DeadSession()
    service._session = dead

    def boom(_tickers):
        raise RuntimeError("blpapi down")

    monkeypatch.setattr(service, "_fetch", boom)
    names, missing = service.get_names(["A"])
    assert names == {} and missing == ["A"]
    assert service._session is None
    assert dead.stopped == 1


def test_security_names_request_timeout_resets_session(monkeypatch) -> None:
    from services.bloomberg import security_names as sn

    class _Element:
        def appendValue(self, value):
            return None

    class _Request:
        def getElement(self, name):
            return _Element()

    class _Service:
        def createRequest(self, name):
            return _Request()

    class _TimeoutSession:
        def __init__(self) -> None:
            self.stopped = 0

        def getService(self, name):
            return _Service()

        def sendRequest(self, request):
            return None

        def nextEvent(self, timeout_ms):
            time.sleep(0.005)
            return SimpleNamespace(eventType=lambda: 99)

        def stop(self) -> None:
            self.stopped += 1

    monkeypatch.setattr(sn, "REQUEST_TIMEOUT_SEC", 0.02)
    service = sn.SecurityNamesService()
    session = _TimeoutSession()
    service._session = session

    names, missing = service.get_names(["A"])
    assert names == {} and missing == ["A"]
    assert service._session is None
    assert session.stopped == 1


def _enrichment_service() -> tuple[MarketDataEnrichmentService, SimpleNamespace]:
    settings = SimpleNamespace(
        EMSXVIEW_GATEWAY_SHADOW_EXTRA_TICKERS="",
        EMSXVIEW_INTRADAY_STATE_ENABLED=True,
        ODD_LOT_MARKETS=["JP"],
        BLOOMBERG_HOST="localhost",
        BLOOMBERG_PORT=8194,
    )
    conn = SimpleNamespace(
        mktdata_session=None,
        mktdata_connected=False,
        _refdata_service_available=True,
        refdata_service_available=True,
        mktdata_connected_setter=None,
    )
    engine = SimpleNamespace(stop_event=threading.Event(), orders={})
    return MarketDataEnrichmentService(conn, engine, settings), conn


def test_enrichment_reset_and_session_lost_clear_refdata_state() -> None:
    service, conn = _enrichment_service()
    service._round_lot_queried_tickers = {"A"}
    service._round_lot_refdata_pending = True
    service.reset()
    assert service._round_lot_queried_tickers == set()
    assert service._round_lot_refdata_pending is False

    conn._refdata_service_available = True
    service._on_mktdata_session_lost()
    assert conn._refdata_service_available is False


def test_enrichment_send_failure_does_not_mark_queried(monkeypatch) -> None:
    service, conn = _enrichment_service()

    class _Element:
        def appendValue(self, value):
            return None

    class _Request:
        def getElement(self, name):
            return _Element()

    class _Svc:
        def createRequest(self, name):
            return _Request()

    class _Sess:
        def getService(self, name):
            return _Svc()

    service._orders_symbols = {"A US Equity"}
    service._orders_symbol_exchange = [("A JP", "JP")]

    monkeypatch.setattr(service, "_send_refdata_request", lambda *a, **k: (False, False))
    service._maybe_query_ticker_currencies(_Sess())
    service._maybe_query_round_lot_sizes(_Sess())
    assert "A US Equity" not in service._crncy_queried_tickers
    assert "A JP" not in service._round_lot_queried_tickers

    # Duplicate（已在途）应保持 pending 但不把新 ticker 标为已查询
    monkeypatch.setattr(service, "_send_refdata_request", lambda *a, **k: (True, False))
    service._crncy_refdata_pending = False
    service._maybe_query_ticker_currencies(_Sess())
    assert service._crncy_refdata_pending is True
    assert "A US Equity" not in service._crncy_queried_tickers


# ── 下游↔网关 ────────────────────────────────────────────────────────────────


class _IdleStream:
    def __init__(self) -> None:
        self.closed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        self.closed = True

    async def __anext__(self):
        await asyncio.sleep(30)
        raise StopAsyncIteration

    async def close(self) -> None:
        self.closed = True


def test_gateway_consume_raises_silent_stream_timeout() -> None:
    class _HangWS:
        async def recv(self) -> str:
            await asyncio.sleep(30)
            return ""

        async def close(self) -> None:
            return None

    async def _connect(_url: str):
        return _HangWS()

    stream = GatewayStream("ws://gateway.test", connect=_connect, recv_timeout=0.05)
    feed = GatewayMktdataFeed(
        SimpleNamespace(close=lambda: None),
        targets=lambda: [],
        fields=lambda: [],
        on_quotes=lambda *_a: None,
    )

    async def scenario() -> None:
        async with stream:
            with pytest.raises(GatewayStreamTimeout):
                await asyncio.wait_for(feed._consume(stream), timeout=1.0)

    asyncio.run(scenario())


def test_gateway_feed_connected_requires_all_chunks() -> None:
    feed = GatewayMktdataFeed(
        SimpleNamespace(close=lambda: None),
        targets=lambda: [],
        fields=lambda: [],
        on_quotes=lambda *_a: None,
    )
    feed._chunk_count = 2
    feed._connected_chunks.add(0)
    assert feed.connected is False
    feed._connected_chunks.add(1)
    assert feed.connected is True


class _RecordingClient:
    def __init__(self, streams_per_open: int = 1, *, mismatch: bool = False) -> None:
        self.opened: list[tuple[list[str], list[str]]] = []
        self.closed = False
        self._streams_per_open = streams_per_open
        self._mismatch = mismatch

    def open_stream(self, tickers, fields, recv_timeout=0):
        self.opened.append((list(tickers), list(fields)))
        return _IdleStream()

    async def ensure_compatible(self):
        if self._mismatch:
            raise GatewayContractMismatch("gateway-v2 != gateway-v1")
        return {"contract_version": "gateway-v1"}

    async def close(self) -> None:
        self.closed = True


def test_gateway_feed_rejects_contract_mismatch() -> None:
    client = _RecordingClient(mismatch=True)
    feed = GatewayMktdataFeed(
        client,
        targets=lambda: ["A"],
        fields=lambda: ["VWAP"],
        on_quotes=lambda *_a: None,
    )
    asyncio.run(feed._run())
    assert client.opened == []
    assert client.closed is True


def test_gateway_feed_sorts_targets_and_reuses_streams() -> None:
    client = _RecordingClient()
    holder: dict = {}
    calls = {"n": 0}

    def targets():
        calls["n"] += 1
        if calls["n"] >= 4 and "feed" in holder:
            holder["feed"].stop()
        return ["B", "A"] if calls["n"] % 2 else ["A", "B"]

    feed = GatewayMktdataFeed(
        client,
        targets=targets,
        fields=lambda: ["VWAP"],
        on_quotes=lambda *_a: None,
        poll_interval=0.005,
        backoff_initial=0.005,
    )
    holder["feed"] = feed
    asyncio.run(feed._run())
    assert client.opened and client.opened[0][0] == ["A", "B"]
    assert len(client.opened) == 1, "目标集合未变时稳定排序不应重开 WS"


def test_gateway_client_derives_ws_url_from_http_base() -> None:
    client = GatewayClient("https://gw.example:8101")
    stream = client.open_stream(["AAPL US Equity"])
    assert stream._url.startswith("wss://gw.example:8101/ws/gw/v1/marketdata?")


def test_gateway_client_rejects_non_integer_envelope_code() -> None:
    async def scenario() -> None:
        transport = httpx.MockTransport(
            lambda request: httpx.Response(
                200,
                json={"code": "bad", "message": "x", "data": None},
            )
        )
        client = GatewayClient("http://127.0.0.1:8101", transport=transport)
        async with client:
            with pytest.raises(GatewayError) as exc_info:
                await client.quote(["AAPL US Equity"])
        assert exc_info.value.code == 3001

    asyncio.run(scenario())


def test_gateway_client_health_maps_transport_errors_without_tripping_circuit() -> None:
    def _raise(request: httpx.Request):
        raise httpx.ConnectError("down", request=request)

    client = GatewayClient(
        "http://127.0.0.1:8101",
        transport=httpx.MockTransport(_raise),
    )

    async def scenario() -> None:
        async with client:
            with pytest.raises(GatewayUnavailable):
                await client.health()
        assert client.circuit_state == "closed"

    asyncio.run(scenario())


# ── 前后端 ────────────────────────────────────────────────────────────────────


def test_realtime_replay_snapshot_survives_concurrent_broadcast() -> None:
    async def scenario() -> None:
        gw = RealtimeGateway(buffer_size=10)
        started = asyncio.Event()
        release = asyncio.Event()
        sends = {"n": 0}

        class _SlowWS:
            async def accept(self):
                return None

            async def send_text(self, payload: str):
                sends["n"] += 1
                if sends["n"] == 1:
                    started.set()
                    await release.wait()

        ws = _SlowWS()
        # 不把 ws 注册进 _connections：只验证 replay_since 的快照迭代
        await gw.broadcast_order({"id": "0"}, event_type="update")
        task = asyncio.create_task(gw.replay_since(ws, 0))
        await started.wait()
        await gw.broadcast_order({"id": "1"}, event_type="update")
        release.set()
        count = await task
        assert count == 1

    asyncio.run(scenario())


def test_realtime_slow_client_is_dropped_after_send_timeout(monkeypatch) -> None:
    monkeypatch.setattr(rg_mod, "_SEND_TIMEOUT_SECONDS", 0.05)

    async def scenario() -> None:
        gw = RealtimeGateway(buffer_size=10)

        class _SlowWS:
            async def accept(self):
                return None

            async def send_text(self, payload: str):
                await asyncio.sleep(1.0)

        class _GoodWS:
            def __init__(self) -> None:
                self.messages: list[str] = []

            async def accept(self):
                return None

            async def send_text(self, payload: str):
                self.messages.append(payload)

        slow = _SlowWS()
        good = _GoodWS()
        await gw.connect(slow)
        await gw.connect(good)
        await gw.broadcast_order({"id": "1"}, event_type="update")
        assert gw.client_count == 1
        assert len(good.messages) == 1

    asyncio.run(scenario())


# ── 上游↔下游 / 数据 ─────────────────────────────────────────────────────────


class _FakePipeline:
    def execute(self):
        return []


class _FakeRedis:
    def __init__(self, rows: list[bytes]) -> None:
        self.rows = rows
        self.lrange_args: list[tuple] = []

    def lrange(self, key, start, end):
        self.lrange_args.append((key, start, end))
        return self.rows[start : None if end == -1 else end + 1]


def test_redis_handoff_roundtrip_preserves_candidate_trace_id() -> None:
    adapter = object.__new__(RedisHandoffExchangeAdapter)
    metadata = HandoffMetadata(
        contract_version="v1",
        source="ExecutionView",
        handoff_target="CostView",
        generated_at="2026-12-15T00:00:00+00:00",
        trace_id="trace-1",
        origin_trace_id=None,
        source_maturity="GA",
    )
    handoff = ExecutionPostTradeHandoff(
        metadata=metadata,
        order_id="1001",
        parent_execution_id=None,
        broker="GS",
        strategy="VWAP",
        asset_class="EQTY",
        urgency="normal",
        route_ids=["1"],
        strategy_params={},
        candidate_trace_id="mv-trace-42",
    )
    raw = adapter._serialize(handoff)
    restored = adapter._deserialize_post_trade(raw)
    assert restored is not None
    assert restored.candidate_trace_id == "mv-trace-42"


def test_redis_handoff_list_scans_all_bounded_items() -> None:
    adapter = object.__new__(RedisHandoffExchangeAdapter)
    metadata = HandoffMetadata(
        contract_version="v1",
        source="CostView",
        handoff_target="ExecutionView",
        generated_at="2026-12-15T00:00:00+00:00",
        trace_id="trace-2",
        origin_trace_id=None,
        source_maturity="GA",
    )
    matching = BrokerStrategyRecommendation(
        metadata=metadata,
        cohort="broker_strategy",
        asset_class="EQTY",
        broker="GS",
        strategy="VWAP",
        urgency="normal",
        sample_size=10,
        arrival_bps=None,
        implementation_bps=None,
        severity="normal",
        rationale="",
    )
    other = BrokerStrategyRecommendation(**{**matching.__dict__, "broker": "MS"})
    rows = [adapter._serialize(matching)] + [
        adapter._serialize(other) for _ in range(11)
    ]
    adapter._redis = _FakeRedis(rows)

    result = adapter.list_cost_to_execution(broker="GS", limit=1)
    assert len(result) == 1 and result[0].broker == "GS"
    assert adapter._redis.lrange_args == [(adapter._KEY_CV_TO_EV, 0, -1)]


def test_redis_handoff_rebuild_preserves_v2_fields() -> None:
    adapter = object.__new__(RedisHandoffExchangeAdapter)
    import platform_data.contracts.handoff_contracts as hc
    from platform_data.contracts.market_contracts import MarketCandidatePayload

    metadata = HandoffMetadata(
        contract_version="v1", source="MarketView", handoff_target="ExecutionView",
        generated_at="2026-12-15T00:00:00+00:00", trace_id="t",
        origin_trace_id=None, source_maturity="Scaffold",
    )
    payload = MarketCandidatePayload(
        source="test", handoff_target="ExecutionView", trade_date=None,
        pool_id="p1", pool_label=None, filters=None, sort=None,
        row_count=0, candidates=[],
    )
    handoff = hc.ExecutionCandidateHandoff(
        metadata=metadata, trade_date=None, pool_id="p1", pool_label=None,
        candidate_payload=payload,
        schema_version=hc.HANDOFF_SCHEMA_VERSION,
        pretrade_items=({"equ_ticker": "A", "qty": 1},),
    )
    restored = adapter._deserialize_handoff(adapter._serialize(handoff))
    assert restored is not None
    assert restored.schema_version == hc.HANDOFF_SCHEMA_VERSION
    assert restored.pretrade_items == ({"equ_ticker": "A", "qty": 1},)
    assert restored.metadata.source_maturity == "Scaffold"


def test_redis_handoff_ev_to_cv_capacity_eviction() -> None:
    import platform_data.contracts.handoff_contracts as hc

    adapter = object.__new__(RedisHandoffExchangeAdapter)
    adapter._redis = _FakeHashRedis()
    for i in range(hc.HANDOFF_MAX_EXECUTION_TO_COST + 2):
        adapter._redis.hset(
            adapter._KEY_EV_TO_CV, f"order-{i}",
            adapter._serialize(ExecutionPostTradeHandoff(
                metadata=HandoffMetadata(
                    contract_version="v1", source="ExecutionView",
                    handoff_target="CostView",
                    generated_at=f"2026-12-15T00:{i // 60:02d}:{i % 60:02d}+00:00",
                    trace_id=f"t-{i}", origin_trace_id=None,
                    source_maturity="GA",
                ),
                order_id=f"order-{i}", parent_execution_id=None,
                broker=None, strategy=None, asset_class=None, urgency=None,
                route_ids=[], strategy_params={},
            ))
        )

    adapter._trim_execution_to_cost()
    remaining = adapter._redis.hash
    assert len(remaining) == hc.HANDOFF_MAX_EXECUTION_TO_COST
    assert b"order-0" not in remaining and b"order-1" not in remaining
    assert f"order-{hc.HANDOFF_MAX_EXECUTION_TO_COST + 1}".encode() in remaining


class _FakeHashRedis:
    def __init__(self) -> None:
        self.hash: dict[bytes, bytes] = {}

    def hset(self, key, field, value):
        f = field.encode() if isinstance(field, str) else field
        v = value if isinstance(value, bytes) else str(value).encode()
        self.hash[f] = v

    def hlen(self, key):
        return len(self.hash)

    def hgetall(self, key):
        return dict(self.hash)

    def hdel(self, key, field):
        f = field.encode() if isinstance(field, str) else field
        return 1 if self.hash.pop(f, None) is not None else 0


def test_ws_orders_rejects_invalid_token_with_4401(monkeypatch) -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect
    from config import settings
    from routers import realtime
    from services.realtime_gateway import realtime_gw

    monkeypatch.setattr(settings, "BYPASS_AUTH", False)
    app = FastAPI()
    app.include_router(realtime.router)
    before = realtime_gw.client_count
    with TestClient(app) as client:
        with client.websocket_connect("/ws/orders?token=bad") as ws:
            with pytest.raises(WebSocketDisconnect) as exc_info:
                ws.receive_json()
            assert exc_info.value.code == 4401
    assert realtime_gw.client_count == before


def test_intraday_reader_uri_escapes_special_directory(tmp_path) -> None:
    root = tmp_path / "data #dir"
    db_dir = root / "intraday"
    db_dir.mkdir(parents=True)
    db_path = db_dir / "intraday_20261027.db"
    import sqlite3

    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE intraday_order_snapshots (trade_date TEXT)")
    conn.execute(
        "INSERT INTO intraday_order_snapshots (trade_date) VALUES ('20261027')"
    )
    conn.commit()
    conn.close()

    reader = IntradayStoreReader("20261027", data_dir=root)
    assert reader.available() is True
    assert reader.dataset_status("intraday_order_snapshots") == "ok"


class _FakeLuaRedis:
    """模拟 Redis eval 的 CAS 脚本语义（bytes 返回，对齐 decode_responses=False）。"""

    def __init__(self) -> None:
        self.strings: dict[str, bytes] = {}
        self.hashes: dict[str, dict[str, bytes]] = {}
        self.expires: list[tuple] = []

    @staticmethod
    def _newer(script: str) -> bool:
        return "LUA_HSET" in script or "HGET" in script and "HSET" in script

    def eval(self, script, numkeys, key, *args):
        if "HGET" in script or "HSET" in script and "cjson" in script and "ARGV[4]" in script:
            order_id, payload, ts, ttl = args
            h = self.hashes.setdefault(key, {})
            existing = h.get(order_id)
            if existing:
                try:
                    data = json.loads(existing)
                    meta = data.get("metadata") if isinstance(data, dict) else None
                    if isinstance(meta, dict) and isinstance(meta.get("generated_at"), str):
                        if meta["generated_at"] > ts:
                            return [0, existing]
                except Exception:  # noqa: BLE001 - 坏 JSON 可覆盖
                    pass
            h[order_id] = payload if isinstance(payload, bytes) else str(payload).encode("utf-8")
            self.expires.append((key, ttl))
            return [1, h[order_id]]
        payload, ts, ttl = args
        existing = self.strings.get(key)
        if existing:
            try:
                data = json.loads(existing)
                meta = data.get("metadata") if isinstance(data, dict) else None
                if isinstance(meta, dict) and isinstance(meta.get("generated_at"), str):
                    if meta["generated_at"] > ts:
                        return [0, existing]
            except Exception:  # noqa: BLE001
                pass
        self.strings[key] = payload if isinstance(payload, bytes) else str(payload).encode("utf-8")
        self.expires.append((key, ttl))
        return [1, self.strings[key]]


def _make_mv_handoff(adapter, ts: str):
    import platform_data.contracts.handoff_contracts as hc
    from platform_data.contracts.market_contracts import MarketCandidatePayload
    metadata = HandoffMetadata(
        contract_version="v1", source="MarketView", handoff_target="ExecutionView",
        generated_at=ts, trace_id="t", origin_trace_id=None, source_maturity="GA",
    )
    payload = MarketCandidatePayload(
        source="test", handoff_target="ExecutionView", trade_date=None,
        pool_id="p1", pool_label=None, filters=None, sort=None,
        row_count=0, candidates=[],
    )
    return hc.ExecutionCandidateHandoff(
        metadata=metadata, trade_date=None, pool_id="p1", pool_label=None,
        candidate_payload=payload,
    )


def test_redis_handoff_mv_newest_wins_is_atomic(monkeypatch) -> None:
    adapter = object.__new__(RedisHandoffExchangeAdapter)
    adapter._redis = _FakeLuaRedis()
    newer = _make_mv_handoff(adapter, "2026-12-15T10:00:00+00:00")
    older = _make_mv_handoff(adapter, "2026-12-15T09:00:00+00:00")
    equal = _make_mv_handoff(adapter, "2026-12-15T10:00:00+00:00")

    mp = __import__("pytest").MonkeyPatch()
    try:
        mp.setattr("platform_data.adapters.redis_handoff._now_iso", lambda: newer.metadata.generated_at)
        assert adapter.publish_market_to_execution(newer.candidate_payload).metadata.generated_at == newer.metadata.generated_at
        mp.setattr("platform_data.adapters.redis_handoff._now_iso", lambda: older.metadata.generated_at)
        kept = adapter.publish_market_to_execution(older.candidate_payload)
    finally:
        mp.undo()
    assert kept.metadata.generated_at == newer.metadata.generated_at
    # 相等时间戳覆盖（与内存后端一致）；坏 JSON 可覆盖
    adapter._redis.strings[adapter._KEY_MV_TO_EV] = b"{broken"
    mp = __import__("pytest").MonkeyPatch()
    try:
        mp.setattr("platform_data.adapters.redis_handoff._now_iso", lambda: equal.metadata.generated_at)
        written = adapter.publish_market_to_execution(equal.candidate_payload)
    finally:
        mp.undo()
    assert written.metadata.generated_at == "2026-12-15T10:00:00+00:00"
    assert adapter._redis.expires


def test_redis_handoff_ev_newest_wins_is_atomic() -> None:
    from platform_data.contracts.handoff_contracts import ExecutionToCostHandoffRequest
    adapter = object.__new__(RedisHandoffExchangeAdapter)
    adapter._redis = _FakeLuaRedis()

    def _req(ts_holder):
        return ExecutionToCostHandoffRequest(
            order_id="1001", parent_execution_id=None, broker="GS", strategy="VWAP",
            asset_class="EQTY", urgency="normal", route_ids=[], strategy_params={},
        )

    monkeypatch = __import__("pytest").MonkeyPatch()
    try:
        monkeypatch.setattr("platform_data.adapters.redis_handoff._now_iso", lambda: "2026-12-15T10:00:00+00:00")
        first = adapter.publish_execution_to_cost(_req(None))
        monkeypatch.setattr("platform_data.adapters.redis_handoff._now_iso", lambda: "2026-12-15T09:00:00+00:00")
        kept = adapter.publish_execution_to_cost(_req(None))
    finally:
        monkeypatch.undo()
    assert kept.metadata.generated_at == "2026-12-15T10:00:00+00:00"
    assert first.order_id == "1001"


def test_handoff_redis_unavailable_classification() -> None:
    from platform_data.adapters.handoff import is_handoff_redis_unavailable
    assert is_handoff_redis_unavailable(ConnectionError("down"))
    assert is_handoff_redis_unavailable(TimeoutError("timeout"))
    assert not is_handoff_redis_unavailable(ValueError("too large"))


def test_data_default_root_matches_upstream() -> None:
    from pathlib import Path
    from data_access.config import Config
    assert Config.DEFAULT_DATA_DIR == Path.home() / "emsx_data"
    assert "D:" not in str(Config.DEFAULT_DATA_DIR)


def test_handoff_routes_return_503_when_redis_unavailable() -> None:
    import asyncio
    import sys
    from pathlib import Path
    backend_dir = str(Path(__file__).resolve().parents[1])
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)
    from routers import orders_handoff as oh

    class _DownExchange:
        def publish_execution_to_cost(self, *_a, **_kw):
            raise ConnectionError("redis down")

        def get_market_to_execution(self):
            raise ConnectionError("redis down")

    mp = __import__("pytest").MonkeyPatch()
    try:
        mp.setattr(oh, "get_shared_handoff_exchange", lambda: _DownExchange())
        req = oh.PostTradeHandoffRequest(
            order_id="1", broker="GS", strategy="VWAP",
            asset_class="EQTY", urgency="normal",
        )
        resp = asyncio.run(oh.publish_post_trade_handoff(req, user={"sub": "u"}))
        assert resp.status_code == 503
        assert b"handoff_redis_unavailable" in resp.body
        resp2 = asyncio.run(oh.get_active_candidate_handoff(user={"sub": "u"}))
        assert resp2.status_code == 503
    finally:
        mp.undo()


def test_handoff_routes_keep_422_for_value_error() -> None:
    import asyncio
    import sys
    from pathlib import Path
    backend_dir = str(Path(__file__).resolve().parents[1])
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)
    from routers import orders_handoff as oh

    class _TooLargeExchange:
        def publish_execution_to_cost(self, *_a, **_kw):
            raise ValueError("strategy_params too large")

    mp = __import__("pytest").MonkeyPatch()
    try:
        mp.setattr(oh, "get_shared_handoff_exchange", lambda: _TooLargeExchange())
        req = oh.PostTradeHandoffRequest(
            order_id="1", broker="GS", strategy="VWAP",
            asset_class="EQTY", urgency="normal",
        )
        resp = asyncio.run(oh.publish_post_trade_handoff(req, user={"sub": "u"}))
        assert resp.status_code == 422
    finally:
        mp.undo()
