from datetime import date, datetime
from zoneinfo import ZoneInfo


def current_local_date() -> date:
    return datetime.now(ZoneInfo("Asia/Kolkata")).date()
