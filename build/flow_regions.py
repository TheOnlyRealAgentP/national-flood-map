"""How the flows fit in the watersheds that take them from two sources (method "Hybrid"), by river region (HUC4).

    python build/flow_regions.py        # data/gauges.json, data/catalog.json -> data/flow-regions.json

CIROH's flows give the 2- to 100-year floods there, our own LP-III fit the 500-year flood. The middle values of
map / gauge differ a lot between regions, so a sentence about all of these watersheds would be wrong in some.
"""
import json
import os
import statistics
from collections import defaultdict
from datetime import date

DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
YEARS = [2, 5, 10, 25, 50, 100, 500]


def load(name):
    with open(os.path.join(DATA, name), encoding="utf-8") as f:
        return json.load(f)


catalog, gauges = load("catalog.json"), load("gauges.json")
if not isinstance(catalog, list):
    catalog = next(v for v in catalog.values() if isinstance(v, list))
sheds = {c["h"]: c for c in catalog if c.get("m") == "Hybrid"}
rows = [dict(zip(gauges["cols"], r)) for r in gauges["rows"]]
found = defaultdict(list)
for r in rows:
    if r["h"] in sheds and r.get("fit") and r["o"] and r["u"]:
        found[r["h"][:4]].append([o / u if o and u else None for o, u in zip(r["o"], r["u"])])
out = {}
for h4 in sorted({h[:4] for h in sheds}):
    got = found.get(h4, [])
    mid = [[x[i] for x in got if x[i]] for i in range(7)]
    small = [v for m in mid[:6] for v in m]
    out[h4] = {"name": next(c["h4"] for h, c in sheds.items() if h[:4] == h4), "watersheds": sum(h[:4] == h4 for h in sheds), "gauges": len(got),
               "by_year": {str(y): round(statistics.median(m), 2) for y, m in zip(YEARS, mid) if m},
               "to100": round(statistics.median(small), 2) if small else None, "gauges500": len(mid[6])}
with open(os.path.join(DATA, "flow-regions.json"), "w", encoding="utf-8") as f:
    json.dump({"about": "Middle value of map flow / USGS gauge flow in the watersheds with the method Hybrid, by HUC4. to100: all 2- to 100-year values together.",
               "made": date.today().isoformat(), "regions": out}, f, separators=(",", ":"), ensure_ascii=False)
print(len(out), "regions,", sum(v["watersheds"] for v in out.values()), "watersheds,", sum(v["gauges"] for v in out.values()), "gauges")
