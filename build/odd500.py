"""Mark reaches whose 500-year flow cannot be right because it is far larger than the 100-year flow.

    python build/odd500.py DIR        # DIR holds the published reaches/<huc8>.csv; adds "odd500" to data/stages/<huc8>.json
                                      # and writes data/unsure500.json

At 4,161 of the 4,179 USGS gauges with both flows the 500-year flow is at most 5 times the 100-year flow (Texas: 3.7 at most).
odd500: { place in the list of reaches: how many times }. The page then gives no 500-year height or level and says why.
"""
import csv
import json
import os
import sys

LIMIT = 5
SHARE = 0.1  # watersheds with more of such reaches are hatched as a whole: the map tiles do not know the reach
ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "stages")
reaches = files = 0
unsure = []
for name in sorted(os.listdir(ROOT)):
    path, table = os.path.join(ROOT, name), os.path.join(sys.argv[1], name.replace(".json", ".csv"))
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    if 500 not in d["floods"]:
        continue
    times, count = {}, 0
    with open(table, encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            a, b = r.get("q100yr_cms"), r.get("q500yr_cms")
            count += bool(a and b and float(a) > 0)
            if a and b and float(a) > 0 and float(b) / float(a) > LIMIT:
                times[int(r["feature_id"])] = round(float(b) / float(a))
    if len(times) > SHARE * max(count, 1):
        unsure.append(name[:8])
    at, odd = 0, {}
    for i, step in enumerate(d["id"]):
        at += step
        if at in times:
            odd[str(i)] = times[at]
    d.pop("odd500", None)
    if odd:
        d["odd500"] = odd
        reaches += len(odd)
        files += 1
    with open(path, "w", encoding="utf-8") as f:
        json.dump(d, f, separators=(",", ":"))
with open(os.path.join(ROOT, "..", "unsure500.json"), "w", encoding="utf-8") as f:
    json.dump({"about": "Watersheds where the 500-year flow is more than 5 times the 100-year flow on over 10% of the reaches.", "hucs": unsure}, f, separators=(",", ":"))
print(reaches, "reaches in", files, "watersheds;", len(unsure), "watersheds with more than", f"{SHARE:.0%}")
