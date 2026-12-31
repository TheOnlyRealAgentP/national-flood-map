"""Our discharges against USGS peak-flow statistics -> data/gauges.json (one row per gauge) and data/validation.json.

Input: reaches/<huc8>.csv from the Hugging Face dataset, and for each state the peak-flow statistics
of the USGS StreamStats gage service (gagestatsservices, statistic group PFS) as stats/<state>.json.

A gauge counts only if its drainage area and that of our reach agree within 25%: the gauge numbers in the
National Water Model sit on some reaches where the gauge measures another arm or a canal.

    python build/gauges.py DIR      (DIR holds reaches/, stats/, types.json)
"""
import csv
import glob
import json
import os
import sys

import numpy as np

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = sys.argv[1]
PERIODS = [2, 5, 10, 25, 50, 100, 500]
AEP = {"PK50AEP": 2, "PK20AEP": 5, "PK10AEP": 10, "PK4AEP": 25, "PK2AEP": 50, "PK1AEP": 100, "PK0_2AEP": 500}
CFS, KM2 = 35.3147, 2.589988

catalog = {c["h"]: c for c in json.load(open(os.path.join(REPO, "data", "catalog.json")))["hucs"]}
types = {r["id"]: r["code"] for r in json.load(open(os.path.join(D, "types.json")))}
reach = {}
for f in glob.glob(os.path.join(D, "reaches", "*.csv")):
    for r in csv.DictReader(open(f, encoding="utf-8")):
        g = r["gage"].strip()
        if g and (g not in reach or float(r["drainage_km2"] or 0) > float(reach[g]["drainage_km2"] or 0)):
            reach[g] = r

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
        if not area or not mine:
            no_area += 1
            fit = None
        else:
            fit = 0.8 <= mine / area <= 1.25
            other_area += not fit
        lon, lat = s["location"]["coordinates"]
        rows.append({"g": s["code"].strip(), "n": s["name"].strip(), "id": int(r["feature_id"]), "h": r["huc8"], "st": os.path.basename(f)[:2], "x": round(lon, 4), "y": round(lat, 4),
                     "yr": years, "reg": bool(s["isRegulated"]), "a": round(area, 1) if area else None, "fit": fit,
                     "u": [q.get(t) for t in PERIODS], "o": [round(ours[t], 1) if t in ours else None for t in PERIODS], "m": catalog[r["huc8"]]["m"], "ord": int(r["order"])})
good = [r for r in rows if r["fit"]]
print(len(reach), "reaches with a gauge;", len(rows), "with USGS peak statistics;", no_area, "without a drainage area,", other_area, "with another drainage area;", len(good), "compared")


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


area = lambda r: "under 10" if r["a"] < 10 else "10 to 100" if r["a"] < 100 else "100 to 1,000" if r["a"] < 1000 else "1,000 to 10,000" if r["a"] < 10000 else "over 10,000"
res = {"made": __import__("time").strftime("%Y-%m-%d"), "gauges": {"on_reaches": len(reach), "with_statistics": len(rows), "no_area": no_area, "other_area": other_area, "compared": len(good)},
       "periods": [{"p": t, **(score(good, i) or {})} for i, t in enumerate(PERIODS)],
       "state": group("state", lambda r: r["st"]), "area": group("area", area, order=["under 10", "10 to 100", "100 to 1,000", "1,000 to 10,000", "over 10,000"]),
       "regulated": group("regulated", lambda r: "regulated" if r["reg"] else "not marked as regulated"), "method": group("method", lambda r: r["m"]),
       "record": group("record", lambda r: "no length given" if not r["yr"] else "under 20 years" if r["yr"] < 20 else "20 to 50 years" if r["yr"] < 50 else "50 years or more")}
json.dump(res, open(os.path.join(REPO, "data", "validation.json"), "w"), separators=(",", ":"))
cols = ["g", "n", "id", "h", "x", "y", "yr", "reg", "a", "fit", "u", "o"]
json.dump({"about": "Peak flows in ft3/s. u: USGS StreamStats gage statistics, o: this map; for " + ", ".join(map(str, PERIODS)) + " years. a: drainage area (mi2) by USGS; fit: agrees with ours within 25%.",
           "cols": cols, "rows": [[r[c] for c in cols] for r in rows]}, open(os.path.join(REPO, "data", "gauges.json"), "w"), separators=(",", ":"))
for k in ("periods", "area", "regulated", "method", "record", "state"):
    print("==", k)
    for r in res[k]:
        print("  ", r if k == "periods" else (r["k"], r["p100"]))
print({f: os.path.getsize(os.path.join(REPO, "data", f)) // 1024 for f in ("gauges.json", "validation.json")}, "KB")
