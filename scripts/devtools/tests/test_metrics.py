"""流程指标工具测试。"""
from __future__ import annotations

import json
from pathlib import Path

from scripts.devtools import metrics


def test_append_and_summarize(tmp_path):
    path = tmp_path / "metrics.jsonl"
    metrics.append_event(path, metrics.make_event("review", duration_s=120, findings=4, confirmed=2))
    metrics.append_event(path, metrics.make_event("review", duration_s=180, findings=2, confirmed=1))
    metrics.append_event(path, metrics.make_event("self_check", duration_s=30, exit_code=0))

    summary = metrics.summarize(path, limit=10)
    assert summary["review"]["count"] == 2
    assert summary["review"]["avg_duration_s"] == 150.0
    assert summary["review"]["avg_findings"] == 3.0
    assert summary["review"]["avg_confirmed"] == 1.5
    assert summary["self_check"]["count"] == 1


def test_load_events_skips_bad_lines(tmp_path):
    path = tmp_path / "metrics.jsonl"
    path.write_text('{"kind": "a", "x": 1}\nnot-json\n{"kind": "b"}\n', encoding="utf-8")
    events = metrics.load_events(path)
    assert [event["kind"] for event in events] == ["a", "b"]


def test_cli_record(tmp_path, capsys):
    path = tmp_path / "metrics.jsonl"
    rc = metrics.main(
        [
            "record",
            "--kind",
            "review",
            "--effort",
            "medium",
            "--findings",
            "3",
            "--confirmed",
            "2",
            "--duration-s",
            "90",
            "--output",
            str(path),
        ]
    )
    assert rc == 0
    lines = path.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 1
    payload = json.loads(lines[0])
    assert payload["kind"] == "review"
    assert payload["findings"] == 3
    assert payload["confirmed"] == 2
    assert payload["duration_s"] == 90.0
    assert "已记录" in capsys.readouterr().out


def test_cli_record_failure_returns_nonzero(tmp_path, capsys):
    rc = metrics.main(
        ["record", "--kind", "review", "--output", str(tmp_path)]
    )
    captured = capsys.readouterr()
    assert rc == 1
    assert "已记录" not in captured.out
    assert "写入失败" in captured.err


def test_summary_cli_empty(tmp_path, capsys):
    path = tmp_path / "missing.jsonl"
    rc = metrics.main(["summary", "--output", str(path)])
    assert rc == 0
    assert json.loads(capsys.readouterr().out) == {}
