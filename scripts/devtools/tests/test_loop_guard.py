"""loop_guard 收敛护栏测试。"""
from __future__ import annotations

import io
import json
import sys

from scripts.devtools import loop_guard


def _bash(cmd: str, sid: str = "s1", cwd: str = "C:/repo") -> dict:
    return {
        "session_id": sid,
        "hook_event_name": "PreToolUse",
        "tool_name": "Bash",
        "cwd": cwd,
        "tool_input": {"command": cmd},
    }


def _decision(out: dict) -> str | None:
    return (out.get("hookSpecificOutput") or {}).get("permissionDecision")


def test_third_identical_command_denied():
    state: dict = {}
    base = 1_700_000_000.0
    out1, state = loop_guard.evaluate(_bash("echo hi"), state, base)
    out2, state = loop_guard.evaluate(_bash("echo  hi "), state, base + 1)
    out3, state = loop_guard.evaluate(_bash("echo hi"), state, base + 2)
    out4, state = loop_guard.evaluate(_bash("echo hi"), state, base + 3)
    assert out1 == {} and out2 == {}
    assert _decision(out3) == "deny"
    assert _decision(out4) == "deny"
    assert "收敛护栏" in out3["hookSpecificOutput"]["permissionDecisionReason"]


def test_different_command_allowed():
    state: dict = {}
    base = 1_700_000_000.0
    for i, cmd in enumerate(("cmd a", "cmd b", "cmd c")):
        out, state = loop_guard.evaluate(_bash(cmd), state, base + i)
        assert out == {}


def test_edit_resets_session_counts_only_on_post_tool_use():
    state: dict = {}
    base = 1_700_000_000.0
    for i in range(2):
        _, state = loop_guard.evaluate(_bash("pytest -q"), state, base + i)
    pre_edit = {"session_id": "s1", "hook_event_name": "PreToolUse", "tool_name": "Edit"}
    out, state = loop_guard.evaluate(pre_edit, state, base + 2)
    assert out == {}
    denied, state = loop_guard.evaluate(_bash("pytest -q"), state, base + 3)
    assert _decision(denied) == "deny"

    post_edit = {"session_id": "s1", "hook_event_name": "PostToolUse", "tool_name": "Edit"}
    out, state = loop_guard.evaluate(post_edit, state, base + 4)
    assert out == {}
    for i in range(2):
        out, state = loop_guard.evaluate(_bash("pytest -q"), state, base + 5 + i)
        assert out == {}


def test_window_expiry_allows_again():
    state: dict = {}
    base = 1_700_000_000.0
    for i in range(2):
        _, state = loop_guard.evaluate(_bash("tail log"), state, base + i)
    out, state = loop_guard.evaluate(_bash("tail log"), state, base + loop_guard.WINDOW_SEC + 5)
    assert out == {}


def test_non_bash_tools_ignored():
    state: dict = {}
    for _ in range(5):
        out, state = loop_guard.evaluate({"session_id": "s1", "tool_name": "Read"}, state, 1.0)
        assert out == {}


def test_cwd_is_part_of_command_key():
    state: dict = {}
    base = 1_700_000_000.0
    for i, cwd in enumerate(("C:/backend", "C:/CostView", "C:/MarketView")):
        out, state = loop_guard.evaluate(_bash("pytest -q", cwd=cwd), state, base + i)
        assert out == {}
    out, state = loop_guard.evaluate(_bash("pytest -q", cwd="C:/backend"), state, base + 3)
    assert out == {}
    out, state = loop_guard.evaluate(_bash("pytest -q", cwd="C:/backend"), state, base + 4)
    assert _decision(out) == "deny"


def test_normalize_preserves_quoted_whitespace():
    assert loop_guard._normalize('echo "a  b"') != loop_guard._normalize('echo "a b"')
    assert loop_guard._normalize("echo   hi  ") == "echo hi"
    state: dict = {}
    base = 1_700_000_000.0
    for i, cmd in enumerate(('echo "a  b"', 'echo "a b"', 'echo "a  b"')):
        out, state = loop_guard.evaluate(_bash(cmd), state, base + i)
        assert out == {}


def test_malformed_nested_state_self_heals(tmp_path, monkeypatch):
    path = tmp_path / "loop_state.json"
    monkeypatch.setenv(loop_guard.ENV_STATE_FILE, str(path))
    state = {
        "sessions": {
            "s1": {
                "updated": 1_700_000_000.0,
                "commands": {"k": {"ts": 5, "cmd": "echo x"}},
            }
        }
    }
    path.write_text(json.dumps(state), encoding="utf-8")
    # 坏条目被丢弃（不抛 TypeError），随后 3 次重复仍能正常拦截并落盘自愈
    assert loop_guard.handle_event(_bash("echo x", sid="s1")) == {}
    assert loop_guard.handle_event(_bash("echo x", sid="s1")) == {}
    denied = loop_guard.handle_event(_bash("echo x", sid="s1"))
    assert _decision(denied) == "deny"
    healed = json.loads(path.read_text(encoding="utf-8"))
    entry = healed["sessions"]["s1"]["commands"]
    assert len(entry) == 1
    assert next(iter(entry.values()))["ts"]
    assert not list(tmp_path.glob("*.lock"))


def test_handle_event_fail_open_and_persist(tmp_path, monkeypatch):
    path = tmp_path / "loop_state.json"
    monkeypatch.setenv(loop_guard.ENV_STATE_FILE, str(path))
    path.write_text("{bad json", encoding="utf-8")
    assert loop_guard.handle_event(_bash("echo x")) == {}
    for _ in range(2):
        loop_guard.handle_event(_bash("echo x"))
    denied = loop_guard.handle_event(_bash("echo x"))
    assert _decision(denied) == "deny"
    payload = json.loads(path.read_text(encoding="utf-8"))
    assert "s1" in payload["sessions"]


def test_stdin_utf8_chinese_command(tmp_path, monkeypatch):
    path = tmp_path / "loop_state.json"
    monkeypatch.setenv(loop_guard.ENV_STATE_FILE, str(path))
    payload = json.dumps(_bash('grep -rn "配置" docs'), ensure_ascii=False).encode("utf-8")
    fake_stdin = type("FakeStdin", (), {"buffer": io.BytesIO(payload)})()
    monkeypatch.setattr(sys, "stdin", fake_stdin)
    assert loop_guard._read_stdin_text() == payload.decode("utf-8")
    assert loop_guard.handle_event(_bash('grep -rn "配置" docs')) == {}
    entry = next(iter(json.loads(path.read_text(encoding="utf-8"))["sessions"]["s1"]["commands"].values()))
    assert entry["cmd"] == 'grep -rn "配置" docs'


def test_selftest(capsys):
    assert loop_guard._selftest() == 0
    assert json.loads(capsys.readouterr().out) == {"ok": True}
