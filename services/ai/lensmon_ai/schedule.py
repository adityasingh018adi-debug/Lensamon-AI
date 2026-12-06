"""Rule schedules.

Format (null = always active):
  {"tz": "Asia/Kolkata", "windows": [{"days": [1, 2, 3, 4, 5], "start": "22:00", "end": "06:00"}]}
days are ISO weekdays (1 = Monday). A window whose end is before its start runs overnight and
belongs to the day it starts on. start == end means the whole day.
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo


def _mins(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def is_active(schedule: dict | None, at: datetime) -> bool:
    if not schedule or not schedule.get("windows"):
        return True
    local = at.astimezone(ZoneInfo(schedule.get("tz") or "Asia/Kolkata"))
    day = local.isoweekday()
    prev = 7 if day == 1 else day - 1
    m = local.hour * 60 + local.minute
    for w in schedule["windows"]:
        days = set(w.get("days") or range(1, 8))
        s, e = _mins(w["start"]), _mins(w["end"])
        if s == e:
            if day in days:
                return True
        elif s < e:
            if day in days and s <= m < e:
                return True
        elif (day in days and m >= s) or (prev in days and m < e):
            return True
    return False
