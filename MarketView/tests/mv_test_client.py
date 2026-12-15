"""MarketView 测试客户端工厂。"""
from __future__ import annotations


def make_test_client(app, *, authed: bool = True):
    from fastapi.testclient import TestClient
    from auth import require_token

    if authed:
        app.dependency_overrides[require_token] = lambda: {
            "sub": "test_user", "name": "Test User", "role": "admin",
        }
    return TestClient(app)
