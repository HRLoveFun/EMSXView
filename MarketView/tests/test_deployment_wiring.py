"""Deployment-wiring regression tests for the MarketView microservice.

MarketView is deliberately NOT mounted by the core backend
(``backend/api/tests/test_marketview_router.py`` asserts the 404). Production
therefore needs two things that used to be missing:

1. the compose stack must run MarketView and publish it on the internal
   network (plus a loopback port for health probes), and
2. both Nginx variants must route ``/api/marketview/`` directly to it.

These tests fail if either half is dropped again.
"""
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def _read(relative_path: str) -> str:
    return (REPO_ROOT / relative_path).read_text(encoding="utf-8")


def test_marketview_dockerfile_exists():
    assert (REPO_ROOT / "MarketView" / "Dockerfile").is_file()


def test_compose_runs_marketview_with_runtime_settings():
    compose = _read("backend/docker-compose.yml")

    assert "\n  marketview:\n" in compose
    assert "dockerfile: MarketView/Dockerfile" in compose
    # Container must listen on all interfaces; config.py defaults to loopback.
    assert "MARKETVIEW_HOST=0.0.0.0" in compose
    assert "http://localhost:8001/openapi.json" in compose
    # Read-only data root and Redis handoff backend.
    assert "EMSXVIEW_DATA_DIR=/data" in compose
    assert "EMSXVIEW_HANDOFF_BACKEND=redis" in compose


def test_core_backend_uses_redis_handoff_exchange():
    compose = _read("backend/docker-compose.yml")
    # Scope to the backend service (before the postgres service) so the
    # marketview block's own environment does not satisfy the assertion.
    backend_block = compose.split("\n  postgres:\n", 1)[0]

    assert "EMSXVIEW_HANDOFF_BACKEND=redis" in backend_block
    assert "EMSXVIEW_REDIS_URL=redis://redis:6379/0" in backend_block


def test_backend_mounts_data_root_readonly():
    compose = _read("backend/docker-compose.yml")
    backend_block = compose.split("\n  postgres:\n", 1)[0]
    assert "EMSXVIEW_DATA_DIR=/data" in backend_block
    assert "${EMSXVIEW_DATA_DIR:-/data}:/data:ro" in backend_block

    host_compose = _read("backend/docker-compose.host.yml")
    host_backend = host_compose.split("\n  frontend:\n", 1)[0]
    assert "EMSXVIEW_DATA_DIR=/data" in host_backend
    assert "${EMSXVIEW_DATA_DIR:-/data}:/data:ro" in host_backend


def test_host_compose_runs_marketview_on_loopback():
    compose = _read("backend/docker-compose.host.yml")

    assert "\n  marketview:\n" in compose
    assert "network_mode: host" in compose
    assert "MARKETVIEW_HOST=127.0.0.1" in compose


def test_bridge_nginx_routes_marketview_directly():
    nginx = _read("backend/config/nginx.conf")

    assert "location /api/marketview/" in nginx
    assert "proxy_pass http://marketview:8001/api/marketview/;" in nginx
    # Must not fall through to the core backend, which has no such routes.
    assert "proxy_pass http://backend:3000/api/marketview" not in nginx


def test_host_nginx_routes_marketview_directly():
    nginx = _read("backend/config/nginx-host.conf")

    assert "location /api/marketview/" in nginx
    assert "proxy_pass http://127.0.0.1:8001/api/marketview/;" in nginx


def test_deploy_script_probes_marketview_health():
    deploy = _read("scripts/deploy/deploy.sh")

    assert "check_marketview_health" in deploy
    assert "openapi.json" in deploy
    # Compose and its .env live under backend/, not the repo root.
    assert 'COMPOSE_FILE="$COMPOSE_DIR/docker-compose.yml"' in deploy
