"""EMSXView 只读数据访问层 — common 子包（exchange_tz 时区工具）。"""

from datetime import datetime, timezone


def parse_iso_datetime(value: str | None) -> datetime | None:
    """解析 ISO 时间；无时区按 UTC，损坏返回 None（不猜）。"""
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
