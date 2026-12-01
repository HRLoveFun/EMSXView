"""统一提交服务 (S14/054) —— 单笔与批量建议确认共用同一套提交状态机。

收敛第二份审计发现的缺口：
- batch-confirm 未接入授权校验/建议锁/持久化回写（本服务统一提供）；
- 504/响应丢失后建议回退 PENDING_CONFIRM 允许盲目重发（改为 NEEDS_REVIEW 冻结，
  人工核对后经 resolve 解除）；
- batch 流的 bytes 序列化 TypeError（统一行解码）。

提交状态机：
  PENDING_CONFIRM → CONFIRMING → SUBMITTED
                              → NEEDS_REVIEW（结果未知，冻结）
                              → PENDING_CONFIRM（明确失败，可重试）
  NEEDS_REVIEW → SUBMITTED（resolve: 人工核对确认已成交）
               → REJECTED（resolve: 人工核对确认未成交/放弃）
"""

from __future__ import annotations

import enum
import logging
from dataclasses import dataclass
from typing import Any, Optional

from fastapi import HTTPException

logger = logging.getLogger(__name__)


class ProposalStatus(str, enum.Enum):
    """建议状态机（与内存 dict / DB status 列共用词汇表）。"""

    PENDING_CONFIRM = "PENDING_CONFIRM"
    CONFIRMING = "CONFIRMING"
    SUBMITTED = "SUBMITTED"
    NEEDS_REVIEW = "NEEDS_REVIEW"
    REJECTED = "REJECTED"


@dataclass
class SubmissionResult:
    """单条建议的提交结果（端点层据此组装响应/流行）。"""

    proposal_id: int
    outcome: str  # SUBMITTED / NEEDS_REVIEW / FAILED / BLOCKED
    route_id: Optional[int] = None
    detail: Optional[str] = None
    http_status: Optional[int] = None  # BLOCKED 时携带 403/400


def _initial_block(proposal: dict, proposal_id: int) -> Optional[SubmissionResult]:
    """提交前的状态校验；非 PENDING_CONFIRM 时返回 BLOCKED。"""
    status = proposal.get("status")
    if status == ProposalStatus.CONFIRMING.value:
        return SubmissionResult(
            proposal_id=proposal_id,
            outcome="BLOCKED",
            detail="already being confirmed",
            http_status=409,
        )
    if status == ProposalStatus.NEEDS_REVIEW.value:
        return SubmissionResult(
            proposal_id=proposal_id,
            outcome="BLOCKED",
            detail="needs manual review — use resolve endpoint",
            http_status=409,
        )
    if status != ProposalStatus.PENDING_CONFIRM.value:
        return SubmissionResult(
            proposal_id=proposal_id,
            outcome="BLOCKED",
            detail=f"status '{status}' not PENDING_CONFIRM",
            http_status=400,
        )
    return None


async def _compliance_block(
    proposal: dict,
    compliance_check,
    *,
    proposal_id: int,
    correlation_id: str,
    audit_result,
) -> Optional[SubmissionResult]:
    """A02 合规检查：仅 BLOCK 阻断，WARN 记录后放行。"""
    if compliance_check is None:
        return None
    violations = await compliance_check(proposal)
    blocking = [v for v in violations if v.get("severity") == "BLOCK"]
    warned = [v for v in violations if v.get("severity") == "WARN"]
    for warning_violation in warned:
        logger.warning(
            "submission %s pre-trade warning: %s %s",
            correlation_id,
            warning_violation.get("code", ""),
            warning_violation.get("message", ""),
        )
    if not blocking:
        return None
    # 返回 BLOCKED 而非抛出：单笔端点转 400，批量流按条输出 BLOCKED，
    # 避免批量流在生成器内抛异常导致整批中断（A02 批量收敛）。
    proposal["status"] = ProposalStatus.PENDING_CONFIRM.value
    if audit_result:
        audit_result(correlation_id, "fail")
    return SubmissionResult(
        proposal_id=proposal_id,
        outcome="BLOCKED",
        detail={
            "message": "Pre-trade compliance check failed",
            "violations": blocking,
        },
        http_status=400,
    )


async def _authorization_block(
    proposal: dict,
    authorization_check,
    *,
    correlation_id: str,
    audit_result,
) -> None:
    """PM 授权检查：超限 / 父订单缺失时回退状态并抛 HTTPException。"""
    if authorization_check is None:
        return
    authz = await authorization_check(proposal)
    if not (authz and authz.get("outcome") in ("exceeded", "parent_missing")):
        return
    proposal["status"] = ProposalStatus.PENDING_CONFIRM.value
    if audit_result:
        audit_result(correlation_id, "fail")
    if authz.get("outcome") == "parent_missing":
        # A07：缓存缺失不再跳过检查，明确拒绝并要求刷新订单簿
        raise HTTPException(
            409,
            detail={"message": "Parent order not in subscription cache", **authz},
        )
    raise HTTPException(
        403,
        detail={"message": "PM authorization limit exceeded", **authz},
    )


def _route_request(proposal: dict):
    from schemas import RouteOrderRequest

    return RouteOrderRequest(
        orderId=proposal["parent_order_id"],
        broker=proposal["broker"],
        quantity=proposal["quantity"],
        orderType=proposal.get("order_type") or "LIMIT",
        price=proposal.get("limit_price"),
        timeInForce=proposal.get("tif") or "DAY",
        strategyParams=proposal.get("strategy_params"),
    )


async def _handle_http_failure(
    exc: HTTPException,
    *,
    proposal: dict,
    proposal_id: int,
    correlation_id: str,
    persist_result,
    audit_result,
) -> SubmissionResult:
    """HTTPException 分支：504 冻结待核对，其余明确失败回退并重抛。"""
    if exc.status_code == 504:
        # 结果未知 (S14/054)：券商可能已收到订单——冻结待人工核对，
        # 不得盲目重发。解除路径：resolve 端点。
        proposal["status"] = ProposalStatus.NEEDS_REVIEW.value
        if persist_result:
            await persist_result(proposal_id, status=ProposalStatus.NEEDS_REVIEW.value)
        if audit_result:
            audit_result(correlation_id, "unknown")
        return SubmissionResult(
            proposal_id=proposal_id,
            outcome="NEEDS_REVIEW",
            detail=str(exc.detail),
        )
    proposal["status"] = ProposalStatus.PENDING_CONFIRM.value
    if audit_result:
        audit_result(correlation_id, "fail")
    raise exc


async def _handle_unexpected_failure(
    proposal: dict,
    *,
    proposal_id: int,
    correlation_id: str,
    persist_result,
    audit_result,
) -> SubmissionResult:
    logger.exception("Failed to submit proposal %d", proposal_id)
    proposal["status"] = ProposalStatus.PENDING_CONFIRM.value
    if persist_result:
        try:
            await persist_result(proposal_id, status=ProposalStatus.PENDING_CONFIRM.value)
        except Exception:
            logger.error("Proposal %d failure write-back failed", proposal_id)
    if audit_result:
        audit_result(correlation_id, "fail")
    return SubmissionResult(
        proposal_id=proposal_id,
        outcome="FAILED",
        detail="Failed to submit proposal",
    )


async def _rollback_confirming(proposal: dict, *, proposal_id: int, persist_result) -> None:
    """A03 兜底：检查阶段抛异常/被取消时状态仍停在 CONFIRMING → 回滚可重试。"""
    if proposal.get("status") != ProposalStatus.CONFIRMING.value:
        return
    proposal["status"] = ProposalStatus.PENDING_CONFIRM.value
    if persist_result:
        try:
            await persist_result(proposal_id, status=ProposalStatus.PENDING_CONFIRM.value)
        except Exception:
            logger.error("Proposal %d rollback write-back failed", proposal_id)


async def submit_proposal_core(
    proposal_id: int,
    proposal: dict,
    bloomberg: Any,
    *,
    correlation_id: str,
    persist_result=None,
    audit_result=None,
    compliance_check=None,
    authorization_check=None,
) -> SubmissionResult:
    """单条建议提交的核心状态机（单笔与批量共用）。

    流程：状态校验 → CONFIRMING → compliance → 授权 → route_order → 终态。
    - 504/结果未知 → NEEDS_REVIEW（冻结，不可重发）+ audit unknown；
    - 明确失败 → PENDING_CONFIRM 回退（可重试）+ audit fail；
    - BLOCKED（compliance/授权拦截）→ 回退 + HTTPException 原样传播。

    persist_result/audit_result/compliance_check/authorization_check 由调用方
    注入（避免本服务与 routers/deps 循环导入）。
    """
    blocked = _initial_block(proposal, proposal_id)
    if blocked:
        return blocked

    proposal["status"] = ProposalStatus.CONFIRMING.value
    proposal["updated_at"] = _now()
    # A03（M1）：未真正发出 route_order 前，任何异常/取消都必须回滚 PENDING_CONFIRM
    route_attempted = False

    try:
        blocked = await _compliance_block(
            proposal,
            compliance_check,
            proposal_id=proposal_id,
            correlation_id=correlation_id,
            audit_result=audit_result,
        )
        if blocked:
            return blocked

        await _authorization_block(
            proposal,
            authorization_check,
            correlation_id=correlation_id,
            audit_result=audit_result,
        )

        # A02：策略注册表与订单合规已收敛到调用方注入的 pre_trade_checks，
        # 此处不再重复执行（避免双层判定与「双份真相」）。
        route_attempted = True
        result = await bloomberg.route_order(_route_request(proposal))
        route_id = result.get("routeId") if isinstance(result, dict) else None

        now = _now()
        proposal.update(
            status=ProposalStatus.SUBMITTED.value,
            route_id=route_id,
            confirmed_at=now,
            submitted_at=now,
            updated_at=now,
        )
        if persist_result:
            await persist_result(proposal_id, status=ProposalStatus.SUBMITTED.value,
                                 route_id=route_id, confirmed_at=now, submitted_at=now)
        if audit_result:
            audit_result(correlation_id, "ok")
        return SubmissionResult(proposal_id=proposal_id, outcome="SUBMITTED", route_id=route_id)

    except HTTPException as exc:
        return await _handle_http_failure(
            exc,
            proposal=proposal,
            proposal_id=proposal_id,
            correlation_id=correlation_id,
            persist_result=persist_result,
            audit_result=audit_result,
        )
    except Exception:
        return await _handle_unexpected_failure(
            proposal,
            proposal_id=proposal_id,
            correlation_id=correlation_id,
            persist_result=persist_result,
            audit_result=audit_result,
        )
    finally:
        if not route_attempted:
            await _rollback_confirming(
                proposal, proposal_id=proposal_id, persist_result=persist_result,
            )


def _now() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()
