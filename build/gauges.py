"""Our discharges against USGS peak-flow statistics.

    data/gauges.json      one row for each gauge with statistics
    data/flow-check.json  which gauge each reach can be checked against
    data/validation.json  summary for validation.html

Input: reaches/<huc8>.csv from the Hugging Face dataset, and for each state the peak-flow statistics
of the USGS StreamStats gage service (gagestatsservices, statistic group PFS) as stats/<state>.json.

The gauge numbers in the National Water Model sit on some reaches where the gauge measures another arm or a
canal. So a gauge counts only if something shows that it is the same stream (fit in gauges.json):
    1  its drainage area and that of our reach agree within 25%
    2  it carries the name of our stream, and its area is within half to double of ours, or not given.
       At Fargo, for example, USGS counts 6,800 mi2 for the Red River and NHDPlus 10,965
    0  neither;  null  no area given and no matching name

A gauge speaks for the reaches of the same river (NHDPlus V2 level path) whose drainage area is 0.5 to 1.5
times the gauge's. USGS uses this range to carry gauge statistics along a stream (Wood and others, 2016,
SIR 2016-5083, doi 10.3133/sir20165083). Where two gauges qualify, the nearer one along the river counts.

    python build/gauges.py DIR      (DIR holds reaches/, stats/, types.json and vaa.parquet, the NHDPlus V2
                                     attributes of HydroShare resource 6092c8a62fac45be97a09bfd0b0bf726)
"""
import csv
import glob
import json
import os
import re
import sys

import numpy as np
import pyarrow.parquet as pq

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = sys.argv[1]
PERIODS = [2, 5, 10, 25, 50, 100, 500]
AEP = {"PK50AEP": 2, "PK20AEP": 5, "PK10AEP": 10, "PK4AEP": 25, "PK2AEP": 50, "PK1AEP": 100, "PK0_2AEP": 500}
CFS, KM2 = 35.3147, 2.589988

catalog = {c["h"]: c for c in json.load(open(os.path.join(REPO, "data", "catalog.json")))["hucs"]}
types = {r["id"]: r["code"] for r in json.load(open(os.path.join(D, "types.json")))}
reach, mapped = {}, set()
for f in glob.glob(os.path.join(D, "reaches", "*.csv")):
    for r in csv.DictReader(open(f, encoding="utf-8")):
        g = r["gage"].strip()
        mapped.add(int(r["feature_id"]))
        if g and (g not in reach or float(r["drainage_km2"] or 0) > float(reach[g]["drainage_km2"] or 0)):
            reach[g] = r

SHORT = {"R": "RIVER", "RV": "RIVER", "RIV": "RIVER", "C": "CREEK", "CR": "CREEK", "CK": "CREEK", "CRK": "CREEK", "FK": "FORK", "F": "FORK", "FRK": "FORK",
         "BR": "BRANCH", "B": "BRANCH", "N": "NORTH", "S": "SOUTH", "E": "EAST", "W": "WEST", "M": "MIDDLE", "MF": "MIDDLE FORK", "NF": "NORTH FORK", "SF": "SOUTH FORK",
         "EF": "EAST FORK", "WF": "WEST FORK", "BYU": "BAYOU", "L": "LITTLE", "LTL": "LITTLE", "ST": "SAINT", "BK": "BROOK", "RN": "RUN"}


def spelled(name):
    return " ".join(SHORT.get(t, t) for t in re.sub(r"[^A-Z0-9 ]", " ", name.upper().replace("'", "")).split())


rows, no_area, other_area, seen = [], 0, 0, set()
for f in sorted(glob.glob(os.path.join(D, "stats", "*.json"))):
    for s in json.load(open(f)):
        r = reach.get(s["code"].strip())
        if not r or s["code"] in seen:
            continue
        q, years, cites = {}, None, {}
        for x in s["statistics"]:
            t = AEP.get(types.get(x["regressionTypeID"], ""))
            if t and x["value"] and x["unitTypeID"] == 44 and (t not in q or x["isPreferred"]):
                q[t] = x["value"]
                years = x.get("yearsofRecord") or years
        ours = {t: float(r[f"q{t}yr_cms"]) * CFS for t in PERIODS if r.get(f"q{t}yr_cms")}
        if not q or not ours:
            continue
        area = next((c["value"] for c in s.get("characteristics") or [] if (c.get("variableType") or {}).get("code") == "DRNAREA"), None)
        mine = float(r["drainage_km2"] or 0) / KM2
        seen.add(s["code"])
        named = bool(r["name"]) and (spelled(s["name"]) + " ").startswith(spelled(r["name"]) + " ")
        if area and mine:
            fit = 1 if 0.8 <= mine / area <= 1.25 else 2 if named and 0.5 <= mine / area <= 2 else 0
            other_area += not fit
        else:
            fit = 2 if named else None
            no_area += not named
        lon, lat = s["location"]["coordinates"]
        rows.append({"g": s["code"].strip(), "n": s["name"].strip(), "id": int(r["feature_id"]), "h": r["huc8"], "st": os.path.basename(f)[:2], "x": round(lon, 4), "y": round(lat, 4),
                     "yr": years, "reg": bool(s.get("isRegulated")), "a": round(area, 1) if area else None, "b": round(mine, 1), "fit": fit,
                     "u": [q.get(t) for t in PERIODS], "o": [round(ours[t], 1) if t in ours else None for t in PERIODS], "m": catalog[r["huc8"]]["m"], "ord": int(r["order"])})
good = [r for r in rows if r["fit"]]
print(len(reach), "reaches with a gauge;", len(rows), "with USGS peak statistics;", no_area, "without a drainage area,", other_area, "with another drainage area;", len(good), "compared,", sum(r["fit"] == 2 for r in good), "of them by name")


def score(S, i):
    v = np.array([r["o"][i] / r["u"][i] for r in S if r["o"][i] and r["u"][i]])
    if len(v) < 5:
        return None
    return {"n": len(v), "median": round(float(np.median(v)), 2), "q1": round(float(np.percentile(v, 25)), 2), "q3": round(float(np.percentile(v, 75)), 2),
            "within2": round(100 * float(np.mean((v > 0.5) & (v < 2)))), "below": round(100 * float(np.mean(v <= 0.5))), "above": round(100 * float(np.mean(v >= 2)))}


def group(name, key, S=good, order=None):
    out = {}
    for r in S:
        out.setdefault(key(r), []).append(r)
    keys = order or sorted(out)
    return [{"k": k, "p10": score(out[k], 2), "p100": score(out[k], 5)} for k in keys if k in out]


# --- which gauge speaks for which reach
net = pq.read_table(os.path.join(D, "vaa.parquet"), columns=["comid", "levelpathi", "pathlength", "totdasqkm"]).to_pandas()
net = net[net.comid.isin(mapped)]
here = net.set_index("comid")
paths = dict(tuple(net.groupby("levelpathi")))
best = {}   # reach -> (distance km, gauge row, signed distance)
for k, r in enumerate(rows):
    if not r["fit"] or not (r["u"][5] and r["o"][5]) or r["id"] not in here.index:
        continue
    at = here.loc[r["id"]]
    along = paths[at.levelpathi]
    part = along[(along.totdasqkm >= 0.5 * at.totdasqkm) & (along.totdasqkm <= 1.5 * at.totdasqkm)]
    for c, length in zip(part.comid, part.pathlength):
        d = float(length - at.pathlength)      # above zero: the reach is upstream of the gauge
        if c not in best or abs(d) < best[c][0]:
            best[c] = (abs(d), k, d)
ids = sorted(best)
with open(os.path.join(REPO, "data", "flow-check.json"), "w") as f:
    json.dump({"about": "Reaches that a USGS gauge on the same river can check. id: NWM reach, as steps from the one before; g: row in gauges.json; d: river miles from the gauge, above zero when the reach is upstream.",
               "id": [int(b - a) for a, b in zip([0, *ids], ids)], "g": [best[i][1] for i in ids], "d": [round(best[i][2] * 0.621371) for i in ids]}, f, separators=(",", ":"))
q = np.array([rows[best[i][1]]["o"][5] / rows[best[i][1]]["u"][5] for i in ids])
reaches = {"checked": len(ids), "all": len(mapped), "below": int((q <= 0.5).sum()), "above": int((q >= 2).sum())}
print("reaches with a gauge to check against:", reaches)

# --- what was left out, by state (the first state of the gauge's watershed)
state_of = {g: (catalog[r["huc8"]]["st"] or "").split(",")[0] for g, r in reach.items()}
listed = {r["g"]: r for r in rows}
left = {}
for g, st in state_of.items():
    c = left.setdefault(listed[g]["st"] if g in listed else st, {"gauges": 0, "no_statistics": 0, "no_area": 0, "other_area": 0, "compared": 0})
    c["gauges"] += 1
    c["no_statistics" if g not in listed else "no_area" if listed[g]["fit"] is None else "compared" if listed[g]["fit"] else "other_area"] += 1

size = lambda r: r["a"] or r["b"]
area = lambda r: "under 10" if size(r) < 10 else "10 to 100" if size(r) < 100 else "100 to 1,000" if size(r) < 1000 else "1,000 to 10,000" if size(r) < 10000 else "over 10,000"
res = {"made": __import__("time").strftime("%Y-%m-%d"), "gauges": {"on_reaches": len(reach), "with_statistics": len(rows), "no_area": no_area, "other_area": other_area, "compared": len(good), "by_name": sum(r["fit"] == 2 for r in good)}, "reaches": reaches,
       "left_out": [{"k": k, **left[k]} for k in sorted(left) if len(k) == 2],
       "periods": [{"p": t, **(score(good, i) or {})} for i, t in enumerate(PERIODS)],
       "state": group("state", lambda r: r["st"]), "area": group("area", area, order=["under 10", "10 to 100", "100 to 1,000", "1,000 to 10,000", "over 10,000"]),
       "regulated": group("regulated", lambda r: "regulated" if r["reg"] else "not marked as regulated"), "method": group("method", lambda r: r["m"]),
       "match": group("match", lambda r: "drainage area fits" if r["fit"] == 1 else "same name, area differs or not given"),
       "record": group("record", lambda r: "no length given" if not r["yr"] else "under 20 years" if r["yr"] < 20 else "20 to 50 years" if r["yr"] < 50 else "50 years or more")}
json.dump(res, open(os.path.join(REPO, "data", "validation.json"), "w"), separators=(",", ":"))
cols = ["g", "n", "id", "h", "x", "y", "yr", "reg", "a", "b", "fit", "u", "o"]
json.dump({"about": "Peak flows in ft3/s. u: USGS StreamStats gage statistics, o: this map; for " + ", ".join(map(str, PERIODS)) + " years. a: drainage area (mi2) by USGS, b: of our reach; fit: 1 areas agree within 25%, 2 same stream by name, 0 or null not used.",
           "cols": cols, "rows": [[r[c] for c in cols] for r in rows]}, open(os.path.join(REPO, "data", "gauges.json"), "w"), separators=(",", ":"))
for k in ("periods", "area", "regulated", "method", "record", "state"):
    print("==", k)
    for r in res[k]:
        print("  ", r if k == "periods" else (r["k"], r["p100"]))
print({f: os.path.getsize(os.path.join(REPO, "data", f)) // 1024 for f in ("gauges.json", "flow-check.json", "validation.json")}, "KB")
