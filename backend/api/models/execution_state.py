from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import BigInteger, DateTime, Float, Integer, String, Text, UniqueConstraint
from sqlalchemy import JSON

# 048：JSONB → 跨方言 JSON——SQLite 演练环境可用；PostgreSQL 上 JSON 类型
# 同样有效（本仓库未使用 JSONB 操作符查询），既有 PG 表结构不受影响。
JSONPayload = JSON

# 048：SQLite 主键自增仅对 Integer 生效（BigInteger PK 不触发 ROWID 自增）——
# 跨方言主键类型：PostgreSQL 仍为 BIGINT，SQLite 映射为 INTEGER 自增。
BigIntPK = BigInteger().with_variant(Integer, "sqlite")
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def to_datetime(value):
    """内存 dict 的 ISO 字符串 -> datetime（失败返回 None）。"""
    if value is None or isinstance(value, datetime):
        return value
    try:
        return datetime.fromisoformat(value)
    except (ValueError, TypeError):
        return None


class Base(DeclarativeBase):
    pass


class OrderProjection(Base):
    __tablename__ = "orders_projection"

    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, unique=True, index=True)
    order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    trader: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    payload: Mapped[dict] = mapped_column(JSONPayload, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)


class RouteProjection(Base):
    __tablename__ = "routes_projection"
    __table_args__ = (
        UniqueConstraint("sequence", "route_id", name="uq_routes_projection_sequence_route_id"),
    )

    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    route_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    broker: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    payload: Mapped[dict] = mapped_column(JSONPayload, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)


class RouteStrategyParam(Base):
    """下单/改单时提交的策略参数快照（232）。

    实时路由订阅不保证每个券商都推送 ``strategyPartRate1/2`` 与策略窗口；
    这里保留下单时实际提交的 ``strategyParams`` 原样载荷，并用保守规则提取
    cap/窗口，供 route-speed 在券商字段缺失时兜底。券商实时值始终优先。
    """

    __tablename__ = "route_strategy_params"
    __table_args__ = (
        UniqueConstraint("order_id", "route_id", name="uq_route_strategy_params_order_route"),
    )

    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    route_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    broker: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    strategy_name: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    strategy_type: Mapped[str] = mapped_column(String(32), nullable=False, default="")
    param_json: Mapped[dict] = mapped_column(JSONPayload, nullable=False, default=dict)
    part_rate1: Mapped[float | None] = mapped_column(Float, nullable=True)
    part_rate2: Mapped[float | None] = mapped_column(Float, nullable=True)
    start_time: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    end_time: Mapped[str] = mapped_column(String(16), nullable=False, default="")
    source: Mapped[str] = mapped_column(String(24), nullable=False, default="route_order")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


class RouteSpeedBaseline(Base):
    """Route Speed 区间基线（232）。

    首次采样建立；写入运营库后，后端重启可恢复，避免 ``since_first_sample``
    在每次重启后重新起算。基线的 epoch/cum_volume/cum_vwap/filled 是行情与
    路由成交的绝对快照，不随进程生命周期变化。
    """

    __tablename__ = "route_speed_baselines"

    route_key: Mapped[str] = mapped_column(String(128), primary_key=True)
    epoch: Mapped[float] = mapped_column(Float, nullable=False)
    cum_volume: Mapped[float | None] = mapped_column(Float, nullable=True)
    cum_vwap: Mapped[float | None] = mapped_column(Float, nullable=True)
    filled: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    basis: Mapped[str] = mapped_column(
        String(24), nullable=False, default="since_first_sample"
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utc_now, onupdate=utc_now
    )


class AuditEvent(Base):
    __tablename__ = "audit_events"

    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    action: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    actor: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    endpoint: Mapped[str] = mapped_column(String(128), nullable=False)
    result: Mapped[str] = mapped_column(String(32), nullable=False)
    correlation_id: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    payload_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)


class SubscriptionWatermark(Base):
    __tablename__ = "subscription_watermarks"

    stream_name: Mapped[str] = mapped_column(String(64), primary_key=True)
    last_sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_event_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)


class RoutingDecisionRecord(Base):
    """路由决策日志（057 DL-21/075，影子方式；运营库）。

    不可变记录：决策时点的候选集、参数摘要、四版本号。写入失败不阻断
    提案生成（影子语义）；查询按 order_id / trace_id / as_of 索引。
    """

    __tablename__ = "routing_decisions"

    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    decision_id: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    trace_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    as_of: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    mode: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    schema_version: Mapped[str] = mapped_column(String(48), nullable=False)
    # 214（DL-22）：决策来源 MANUAL/PLAN/ENGINE/ENGINE_DEFAULT（覆盖率按来源披露）
    source: Mapped[str] = mapped_column(String(24), nullable=False, default="ENGINE", index=True)
    payload: Mapped[dict] = mapped_column(JSONPayload, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utc_now)
    # 214：实际路由回填时间（仅 actual_routes/rewrite_reason 允许后更新）
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
