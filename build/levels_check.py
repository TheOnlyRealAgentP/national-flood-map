"""Our 100-year level against FEMA's 1% level in watersheds chosen beforehand -> data/levels-check.json

    python build/levels_check.py CHOSEN.json SCORED_DIR STAGES.log

CHOSEN.json: the test watersheds, drawn at random before any level was computed. SCORED_DIR/<huc8>.out: FEMA's
sections there, run through the page's own code (section-data.js and lib/nfm_core.wasm). STAGES.log: from build/stages.py.
Every section that was measured is in the output, also those without a level and the bad ones.
"""
import glob
import json
import os
import re
import sys
import time
from collections import Counter

import numpy as np

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FT, SCATTER = 1 / 0.3048, 1.2
chosen = json.load(open(sys.argv[1]))
catalog = {c["h"]: c for c in json.load(open(os.path.join(REPO, "data", "catalog.json")))["hucs"]}
g = json.load(open(os.path.join(REPO, "data", "gauges.json")))
gauges = [dict(zip(g["cols"], r)) for r in g["rows"]]
ratio, i = {}, 0
c = json.load(open(os.path.join(REPO, "data", "flow-check.json")))
for step, k in zip(c["id"], c["g"]):
    i += step
    ratio[i] = gauges[k]["o"][5] / gauges[k]["u"][5]

WHY = {1: "no flow", 2: "not in NOAA's table", 3: "lake", 4: "flow beyond the table"}


def verdict(x):
    """'' for a level, else the reason the page gives"""
    if x["dry"]:
        return "the map shows no flood"
    if x["why"]:
        return WHY[x["why"]]
    if x["levels"][5]["verdict"] == 1:
        return "no flood at the stream"
    if x["bed"] is None:
        return "too few edges"
    if x["spread"] > SCATTER:
        return "edges contradict each other"
    return ""


rows, watersheds = [], 0
for w in chosen["watersheds"]:
    f = os.path.join(sys.argv[2], w["h"] + ".out")
    if not os.path.exists(f):
        continue
    S = json.load(open(f))
    watersheds += bool(S)
    for x in S:
        why = verdict(x)
        q = ratio.get(x["fid"])
        rows.append([w["h"], w["st"], x["lon"], x["lat"], (x["river"] or "").strip(), (x["letter"] or "").strip(), round(x["fema"] * FT, 1),
                     None if why else round(x["level100"] * FT, 1), why, None if q is None else round(q, 2), x["order"], x["fid"]])
# coverage of all reaches, by the first state of the watershed
cover = {}
for line in open(sys.argv[3]):
    m = re.match(r"(\d{8}) done: (\d+) reaches, (\d+) with stages; without: no flow (\d+), not in table (\d+), lake (\d+), beyond table (\d+); (\d+) floods", line)
    if m:
        st = next(s for s in catalog[m[1]]["st"].split(",") if s not in ("CN", "MX"))
        cover.setdefault(st, {})[m[1]] = [int(v) for v in m.groups()[1:]]
cover = [[st, *np.sum(list(v.values()), axis=0).tolist()] for st, v in sorted(cover.items())]


def summary(S):
    have = [r for r in S if r[7] is not None]
    d = np.array([r[7] - r[6] for r in have])
    out = {"n": len(S), "levels": len(have)}
    if len(d) >= 5:
        p = lambda q: round(float(np.percentile(d, q)), 1)
        out.update(median=p(50), q1=p(25), q3=p(75), p5=p(5), p95=p(95), typical=round(float(np.median(abs(d))), 1), within2=round(100 * float(np.mean(abs(d) <= 2))), within5=round(100 * float(np.mean(abs(d) <= 5))))
    return out


fit = lambda r: "no gauge to check the flow" if r[9] is None else "flow under half of the gauge's" if r[9] <= 0.5 else "flow over double the gauge's" if r[9] >= 2 else "flow within a factor of 2 of the gauge's"
region = lambda r: catalog[r[0]]["h2"].replace(" Region", "")
part = lambda key: [{"k": k, **summary([r for r in rows if key(r) == k])} for k in sorted({key(r) for r in rows})]
order = lambda r: "small streams (order 1 to 2)" if r[10] <= 2 else "middle (order 3 to 4)" if r[10] <= 4 else "rivers (order 5 and up)"
res = {"made": time.strftime("%Y-%m-%d"), "chosen": chosen["chosen"], "rule": chosen["rule"], "watersheds": watersheds, "asked": len(chosen["watersheds"]),
       "all": summary(rows), "flow": part(fit), "order": part(order), "region": part(region), "state": part(lambda r: r[1]), "why": Counter(r[8] for r in rows if r[8]).most_common(),
       "cover_cols": ["state", "reaches", "with_stages", "no_flow", "not_in_table", "lake", "beyond_table", "floods_left_out"], "cover": cover,
       "cols": ["huc8", "state", "lon", "lat", "river", "section", "fema_ft", "map_ft", "why_no_level", "flow_ratio", "order", "reach"], "rows": rows}
json.dump(res, open(os.path.join(REPO, "data", "levels-check.json"), "w"), separators=(",", ":"))
print(watersheds, "watersheds;", res["all"])
for k in ("flow", "order", "region"):
    for r in res[k]:
        print("  ", r)
print(res["why"])
t = np.sum([c[1:] for c in cover], axis=0)
print("reaches", dict(zip(res["cover_cols"][1:], t.tolist())))
for r in sorted([r for r in rows if r[7] is not None], key=lambda r: -abs(r[7] - r[6]))[:12]:
    print("  worst", r)
print(os.path.getsize(os.path.join(REPO, "data", "levels-check.json")) // 1024, "KB")
