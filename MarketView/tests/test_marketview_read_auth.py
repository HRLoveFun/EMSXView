"""MarketView 只读路由鉴权回归。

六个只读 GET 端点必须与 monitor/pool/handoff 一样 fail-closed（无 token → 401），
有效 JWT → 不被鉴权拦截。
"""

from __future__ import annotations

import jwt
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import config
from routers import baseline, export_orders, marketview, pretrade, regime

ROUTES = (
    (marketview.router, "/api/marketview/snapshot", {}),
    (marketview.router, "/api/marketview/intraday-features", {"tickers": "AAPL US Equity"}),
    (baseline.router, "/api/marketview/daily-baseline", {"tickers": "AAPL US Equity"}),
    (regime.router, "/api/marketview/market-regime", {"markets": "US"}),
    (pretrade.router, "/api/marketview/pretrade-board", {}),
    (export_orders.router, "/api/marketview/pre-trade-orders", {}),
)


@pytest.mark.parametrize("router,path,params", ROUTES)
def test_readonly_routes_require_token(router, path, params, monkeypatch):
    monkeypatch.setattr(config, "JWT_SECRET", "testsecret")
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app, raise_server_exceptions=False)
    response = client.get(path, params=params)
    assert response.status_code == 401, (path, response.status_code)


@pytest.mark.parametrize("router,path,params", ROUTES)
def test_readonly_routes_accept_valid_token(router, path, params, monkeypatch):
    monkeypatch.setattr(config, "JWT_SECRET", "testsecret")
    monkeypatch.setattr(config, "EXPORT_INBOX_DIR", "")
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app, raise_server_exceptions=False)
    token = jwt.encode({"sub": "u1", "role": "viewer"}, "testsecret", algorithm="HS256")
    response = client.get(path, params=params, headers={"Authorization": f"Bearer {token}"})
    assert response.status_code != 401, (path, response.status_code)
