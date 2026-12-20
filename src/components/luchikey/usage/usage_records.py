#!/usr/bin/env python3
"""Fetch hourly usage records for the active API key and print a summary."""

import json
import os
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

USAGE_URL = os.environ["LUCHIKEY_USAGE_URL"]
API_KEY = os.environ["LUCHIKEY_API_KEY"]

end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
start = end - timedelta(hours=1)

cursor = None
records = []

while True:
    params = {
        "start_time": start.isoformat().replace("+00:00", "Z"),
        "end_time": end.isoformat().replace("+00:00", "Z"),
        "limit": "500",
    }
    if cursor:
        params["cursor"] = cursor

    url = f"{USAGE_URL}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {API_KEY}"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    records.extend(payload.get("data", []))
    next_cursor = payload.get("next_cursor")
    if not payload.get("has_more") or not next_cursor or next_cursor == cursor:
        break
    cursor = next_cursor

total_net_cost = sum(
    float(r.get("net_actual_cost") if r.get("net_actual_cost") is not None else (r.get("actual_cost") or 0))
    for r in records
)
print(
    f"Fetched {len(records)} records (net cost: ${total_net_cost:.4f}) "
    f"from {start.isoformat()} to {end.isoformat()}"
)
