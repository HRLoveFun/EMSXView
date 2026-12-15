#!/usr/bin/env python
"""轻量流程指标记录（JSONL）—— 供 self_check 与复核收尾复用。

用法::

    python scripts/devtools/metrics.py record --kind review --effort medium \
        --diff-lines 240 --findings 4 --confirmed 2 --duration-s 180
    python scripts/devtools/metrics.py summary --limit 30

默认写入仓库根 ``logs/process_metrics.jsonl``（已被 .gitignore 忽略）。
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_LOG = PROJECT_ROOT / "logs" / "process_metrics.jsonl"


def _force_utf8_stdout() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001 - 非文本流或旧环境忽略
            pass


def append_event(path: Path, event: dict) -> bool:
    """追加一条指标；自动建目录，写入失败返回 False。"""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(event, ensure_ascii=False) + "\n")
        return True
    except OSError as exc:
        print(f"[metrics] 写入失败: {exc}", file=sys.stderr)
        return False


def make_event(kind: str, **fields) -> dict:
    """构造统一时间戳的事件字典。"""
    event = {
        "timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "kind": kind,
    }
    event.update({k: v for k, v in fields.items() if v is not None})
    return event


def load_events(path: Path) -> list[dict]:
    """读取全部指标；坏行静默跳过。"""
    if not path.exists():
        return []
    events: list[dict] = []
    try:
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                item = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(item, dict):
                events.append(item)
    except OSError:
        return []
    return events


def summarize(path: Path, limit: int = 30) -> dict:
    """按 kind 汇总最近 limit 条事件的计数与均值。"""
    events = load_events(path)[-limit:] if limit > 0 else load_events(path)
    grouped: dict[str, dict] = {}
    for event in events:
        kind = str(event.get("kind") or "unknown")
        bucket = grouped.setdefault(kind, {"count": 0, "_sums": {}, "_counts": {}})
        bucket["count"] += 1
        for key, value in event.items():
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                bucket["_sums"][key] = bucket["_sums"].get(key, 0) + float(value)
                bucket["_counts"][key] = bucket["_counts"].get(key, 0) + 1
    result: dict[str, dict] = {}
    for kind, bucket in grouped.items():
        result[kind] = {"count": bucket["count"]}
        for key, total in bucket["_sums"].items():
            result[kind][f"avg_{key}"] = round(total / bucket["_counts"][key], 2)
    return result


def _record(args: argparse.Namespace) -> int:
    output = Path(args.output) if args.output else DEFAULT_LOG
    fields = {
        "task": args.task,
        "effort": args.effort,
        "diff_lines": args.diff_lines,
        "findings": args.findings,
        "confirmed": args.confirmed,
        "duration_s": args.duration_s,
        "notes": args.notes,
    }
    if not append_event(output, make_event(args.kind, **fields)):
        return 1
    print(f"[metrics] 已记录 {args.kind} → {output}")
    return 0


def _summary(args: argparse.Namespace) -> int:
    output = Path(args.output) if args.output else DEFAULT_LOG
    print(json.dumps(summarize(output, args.limit), ensure_ascii=False, indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    _force_utf8_stdout()
    parser = argparse.ArgumentParser(prog="metrics", description="轻量流程指标记录")
    sub = parser.add_subparsers(dest="command", required=True)

    rec = sub.add_parser("record", help="追加一条指标")
    rec.add_argument("--kind", default="review", help="事件类型（默认 review）")
    rec.add_argument("--task", default=None)
    rec.add_argument("--effort", default=None)
    rec.add_argument("--diff-lines", type=int, default=None)
    rec.add_argument("--findings", type=int, default=None)
    rec.add_argument("--confirmed", type=int, default=None)
    rec.add_argument("--duration-s", type=float, default=None)
    rec.add_argument("--notes", default=None)
    rec.add_argument("--output", default=None)
    rec.set_defaults(func=_record)

    summ = sub.add_parser("summary", help="按类型汇总最近指标")
    summ.add_argument("--limit", type=int, default=30)
    summ.add_argument("--output", default=None)
    summ.set_defaults(func=_summary)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
