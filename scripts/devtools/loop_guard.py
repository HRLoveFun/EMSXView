#!/usr/bin/env python
"""PreToolUse 收敛护栏：拦截同一 Bash 命令短时间无意义重复（轮询鬼打墙）。

由用户级 `~/.claude/settings.json` 注册（绝对路径调用，安装片段见 scripts/README.md）：
- `PreToolUse`（matcher=Bash）：同一会话 + 同一 cwd 下，同一归一化命令在
  WINDOW_SEC 秒内第 MAX_REPEATS 次起拒绝执行；
- `PostToolUse`（matcher=Edit|Write|MultiEdit|NotebookEdit）：成功编辑后重置该会话计数
  （改动后复跑同命令合法；失败的编辑走 PostToolUseFailure，不重置）。
- 任何异常 / 状态损坏一律 fail-open（输出空对象，不阻断正常工具调用）。

状态文件默认 `~/.claude/hooks/.loop_guard_state.json`，测试可用环境变量
`LOOP_GUARD_STATE_FILE` 覆盖。
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import time
from contextlib import contextmanager
from pathlib import Path

WINDOW_SEC = 180
MAX_REPEATS = 3
MAX_STATE_AGE_SEC = 6 * 3600
MAX_SESSIONS = 50
MAX_COMMANDS_PER_SESSION = 200
LOCK_STALE_SEC = 5.0
LOCK_WAIT_SEC = 1.0
RESET_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
ENV_STATE_FILE = "LOOP_GUARD_STATE_FILE"


def _force_utf8_stdout() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001 - 非文本流或旧环境忽略
            pass


def _read_stdin_text() -> str:
    """按 UTF-8 读取事件（Windows 默认 cp1252 会把中文命令弄坏）。"""
    try:
        return sys.stdin.buffer.read().decode("utf-8-sig", errors="replace")
    except Exception:  # noqa: BLE001 - 测试替身 / 非标准输入回退
        try:
            return sys.stdin.read()
        except Exception:  # noqa: BLE001 - 非法输入 fail-open
            return ""


def _state_path() -> Path:
    override = os.environ.get(ENV_STATE_FILE, "").strip()
    if override:
        return Path(override)
    return Path.home() / ".claude" / "hooks" / ".loop_guard_state.json"


def _normalize(cmd: str) -> str:
    """引号外空白折叠为单空格；引号内原样保留（避免语义不同命令误碰撞）。"""
    text = str(cmd or "").strip()
    out: list[str] = []
    quote = ""
    prev_space = False
    for ch in text:
        if quote:
            out.append(ch)
            if ch == quote:
                quote = ""
        elif ch in ("'", '"'):
            quote = ch
            out.append(ch)
            prev_space = False
        elif ch.isspace():
            if not prev_space:
                out.append(" ")
                prev_space = True
        else:
            out.append(ch)
            prev_space = False
    return "".join(out).strip()


def _command_key(cmd: str, cwd: str = "") -> str:
    cwd_key = os.path.normcase(os.path.abspath(cwd)) if cwd else ""
    raw = f"{cwd_key}\0{_normalize(cmd)}"
    return hashlib.sha1(raw.encode("utf-8", errors="replace")).hexdigest()


def _load_state(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:  # noqa: BLE001 - 状态损坏按空处理
        return {}


def _save_state(path: Path, state: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f".{path.name}.{os.getpid()}.{time.time_ns()}.tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)
    except Exception:  # noqa: BLE001 - 状态写入失败不影响工具执行
        pass


@contextmanager
def _state_lock(path: Path):
    """跨进程轻量锁（O_EXCL 锁文件 + 短暂重试）；失败时返回 False 由调用方 fail-open。"""
    lock = path.with_name(path.name + ".lock")
    acquired = False
    try:
        lock.parent.mkdir(parents=True, exist_ok=True)
        deadline = time.monotonic() + LOCK_WAIT_SEC
        while time.monotonic() < deadline:
            try:
                fd = os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.close(fd)
                acquired = True
                break
            except FileExistsError:
                try:
                    if time.time() - lock.stat().st_mtime > LOCK_STALE_SEC:
                        lock.unlink(missing_ok=True)
                        continue
                except OSError:
                    pass
                time.sleep(0.02)
            except OSError:
                break
    except OSError:
        pass
    try:
        yield acquired
    finally:
        if acquired:
            try:
                lock.unlink()
            except OSError:
                pass


def _recent_stamps(entry: dict, now: float) -> list[float]:
    raw = entry.get("ts")
    if not isinstance(raw, list):
        return []
    return [
        float(stamp)
        for stamp in raw
        if isinstance(stamp, (int, float))
        and not isinstance(stamp, bool)
        and now - float(stamp) <= WINDOW_SEC
    ]


def _prune_sessions(sessions: dict, now: float) -> None:
    for sid, session in list(sessions.items()):
        if not isinstance(session, dict):
            sessions.pop(sid, None)
            continue
        updated = session.get("updated", 0)
        if not isinstance(updated, (int, float)) or isinstance(updated, bool):
            sessions.pop(sid, None)
            continue
        if now - float(updated) > MAX_STATE_AGE_SEC:
            sessions.pop(sid, None)
            continue
        commands = session.get("commands")
        if not isinstance(commands, dict):
            session["commands"] = {}
            continue
        for key, entry in list(commands.items()):
            if not isinstance(entry, dict) or not isinstance(entry.get("ts"), list):
                commands.pop(key, None)
                continue
            stamps = _recent_stamps(entry, now)
            if stamps:
                entry["ts"] = stamps
            else:
                commands.pop(key, None)
    if len(sessions) > MAX_SESSIONS:
        ordered = sorted(
            sessions.items(),
            key=lambda item: float((item[1] or {}).get("updated", 0) or 0),
        )
        for sid, _ in ordered[: len(sessions) - MAX_SESSIONS]:
            sessions.pop(sid, None)


def _trim_commands(commands: dict) -> None:
    if len(commands) <= MAX_COMMANDS_PER_SESSION:
        return
    ordered = sorted(
        commands.items(),
        key=lambda item: max(item[1].get("ts", [0]) or [0]),
    )
    for key, _ in ordered[: len(commands) - MAX_COMMANDS_PER_SESSION]:
        commands.pop(key, None)


def _deny_output(sample: str, attempt: int) -> dict:
    reason = (
        f"检测到同一 Bash 命令在 {WINDOW_SEC}s 内第 {attempt} 次重复（收敛护栏，命令: {sample}）。"
        "不要继续轮询相同目标：先确认等待对象是否仍会变化（旧 PID / 已封闭日志 / 静默跳过），"
        "改用一次不同证据或后台 watch，并汇总当前状态与下一步。"
    )
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }


def _apply_event(event: dict, sessions: dict, now: float) -> dict:
    """在已加载/清理的 sessions 上处理单次事件，返回 hook 输出。"""
    tool = str(event.get("tool_name") or "")
    event_name = str(event.get("hook_event_name") or "")
    sid = str(event.get("session_id") or event.get("cwd") or "unknown")
    if tool in RESET_TOOLS:
        if event_name == "PostToolUse":
            sessions.pop(sid, None)
        return {}
    if tool != "Bash" or event_name == "PostToolUse":
        return {}

    tool_input = event.get("tool_input")
    cmd = tool_input.get("command") if isinstance(tool_input, dict) else ""
    normalized = _normalize(str(cmd or ""))
    if not normalized:
        return {}
    cwd = str(event.get("cwd") or "")

    session = sessions.get(sid)
    if not isinstance(session, dict):
        session = {"updated": now, "commands": {}}
        sessions[sid] = session
    session["updated"] = now
    commands = session.get("commands")
    if not isinstance(commands, dict):
        commands = {}
        session["commands"] = commands
    key = _command_key(normalized, cwd)
    entry = commands.get(key)
    if not isinstance(entry, dict):
        entry = {"ts": [], "cmd": str(cmd or "").strip()[:240]}
    stamps = _recent_stamps(entry, now)
    commands[key] = entry
    if len(stamps) >= MAX_REPEATS - 1:
        return _deny_output(entry.get("cmd", normalized[:240]), len(stamps) + 1)
    stamps.append(now)
    entry["ts"] = stamps
    _trim_commands(commands)
    return {}


def evaluate(event: dict, state: dict, now: float | None = None) -> tuple[dict, dict]:
    """根据事件更新会话状态；返回 (hook_output, new_state)。"""
    now = time.time() if now is None else float(now)
    sessions = state.get("sessions") if isinstance(state, dict) else None
    if not isinstance(sessions, dict):
        sessions = {}
    _prune_sessions(sessions, now)
    new_state = {"sessions": sessions}
    output = _apply_event(event, sessions, now)
    return output, new_state


def handle_event(event: dict) -> dict:
    """加锁读取-评估-落盘；任何异常 fail-open。"""
    try:
        path = _state_path()
        with _state_lock(path) as locked:
            state = _load_state(path)
            output, new_state = evaluate(event, state)
            if locked:
                _save_state(path, new_state)
        return output if isinstance(output, dict) else {}
    except Exception:  # noqa: BLE001 - 护栏不得破坏正常工具调用
        return {}


def _selftest() -> int:
    state: dict = {}
    base = 1_700_000_000.0
    bash = lambda cmd="" : {  # noqa: E731
        "session_id": "selftest",
        "hook_event_name": "PreToolUse",
        "tool_name": "Bash",
        "cwd": "C:/repo",
        "tool_input": {"command": cmd},
    }
    out1, state = evaluate(bash("echo hi"), state, base)
    out2, state = evaluate(bash("echo hi"), state, base + 1)
    out3, state = evaluate(bash("echo hi"), state, base + 2)
    if out1 or out2 or out3.get("hookSpecificOutput", {}).get("permissionDecision") != "deny":
        return 1
    edit = {"session_id": "selftest", "hook_event_name": "PostToolUse", "tool_name": "Edit"}
    out4, state = evaluate(edit, state, base + 3)
    out5, state = evaluate(bash("echo hi"), state, base + 4)
    if out4 or out5:
        return 1
    print(json.dumps({"ok": True}))
    return 0


def main() -> int:
    _force_utf8_stdout()
    if len(sys.argv) > 1 and sys.argv[1] == "selftest":
        return _selftest()
    try:
        raw = _read_stdin_text()
        event = json.loads(raw) if raw.strip() else {}
    except Exception:  # noqa: BLE001 - 非法输入 fail-open
        event = {}
    if not isinstance(event, dict):
        event = {}
    output = handle_event(event)
    if output:
        print(json.dumps(output, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
