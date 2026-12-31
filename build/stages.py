"""How high the water stands above the model's river bed, for every reach and flood -> data/stages/<huc8>.json

NOAA's HAND release holds, for each piece of stream, a table of stage against flow (hydrotable.parquet in
the public bucket ciroh-owp-hand-fim). This looks up the map's flows in it, the way NOAA's program does when
it draws the extent. The page adds the stage to the river bed it reads from the edges of the floods.

    python build/stages.py download DIR           tables into DIR/tables: three connections, resumable,
                                                  size and checksum compared with the bucket's listing
    python build/stages.py run DIR [WORKERS] [HUC8 ...]
                                                  one file per watershed, saved when done; DIR/stages.log says
                                                  done, skipped or failed, and why
DIR also holds reaches/<huc8>.csv, the reach tables of the Hugging Face dataset.

A file: floods (years), id (NWM reach, as steps), why (index in id -> reason, only where there is no stage),
cm (for each reach with stages the first stage, then the rise to each next flood; -1 = none for this flood;
-2 = none, because this flood would come out lower than a smaller one).
Reasons: 1 no flow, 2 reach not in the table, 3 lake or reservoir, 4 100-year flow beyond the end of the table.
A table is never extended.
"""
import csv
import hashlib
import json
import os
import re
import sys
import time
import urllib.request
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed

import numpy as np

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, "data", "stages")
BUCKET = "https://ciroh-owp-hand-fim.s3.amazonaws.com/"
RELEASE = "hand_fim_4_9_9_0"
PERIODS = [2, 5, 10, 25, 50, 100, 500]
HAS, NO_FLOW, NO_TABLE, LAKE, BEYOND = range(5)


def mapped():
    return sorted(c["h"] for c in json.load(open(os.path.join(REPO, "data", "catalog.json")))["hucs"] if c["s"] == "mapped")


# ---------------------------------------------------------------- download

def get(url, tries=6):
    for k in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "national-flood-map build script"}), timeout=120).read()
        except Exception as e:
            error = e
            time.sleep(4 * (k + 1))
    raise error


def download(folder):
    os.makedirs(os.path.join(folder, "tables"), exist_ok=True)

    def one(h):
        path = os.path.join(folder, "tables", h + ".parquet")
        listing = get(f"{BUCKET}?list-type=2&prefix={RELEASE}/{h}/hydrotable.parquet&max-keys=1").decode()
        size = re.search(r"<Size>(\d+)</Size>", listing)
        if not size:
            return h, "no table in the bucket"
        size, tag = int(size[1]), re.search(r"<ETag>(?:&quot;|\")?([0-9a-f-]+)", listing)[1]
        for _ in range(3):
            if os.path.exists(path) and os.path.getsize(path) == size and ("-" in tag or hashlib.md5(open(path, "rb").read()).hexdigest() == tag):
                return h, "ok"
            with open(path + ".part", "wb") as f:
                f.write(get(f"{BUCKET}{RELEASE}/{h}/hydrotable.parquet"))
            os.replace(path + ".part", path)
        return h, "size or checksum differs"

    with ThreadPoolExecutor(3) as pool:
        result = dict(pool.map(one, mapped()))
    print(Counter(result.values()), [h for h, r in result.items() if r != "ok"])


# ---------------------------------------------------------------- stages

def pieces(table):
    """reach -> [(river's own branch?, lake?, flows, stages)], one entry for each piece of stream in the table"""
    import pyarrow.parquet as pq
    t = pq.read_table(table).to_pandas().reset_index().sort_values(["branch_id", "HydroID", "stage"], kind="stable")
    branch, piece, reach = (t[c].astype(np.int64).to_numpy() for c in ("branch_id", "HydroID", "feature_id"))
    flow, stage = t.discharge_cms.to_numpy(float), t.stage.to_numpy(float)
    lake = t.LakeID.astype(np.int64).to_numpy() != -999
    cut = np.flatnonzero(np.r_[True, (np.diff(branch) != 0) | (np.diff(piece) != 0), True])
    out = {}
    for i, j in zip(cut[:-1], cut[1:]):
        ok = np.isfinite(flow[i:j]) & (flow[i:j] >= 0)
        if ok.sum() > 1:
            out.setdefault(int(reach[i]), []).append((branch[i] != 0, bool(lake[i]), flow[i:j][ok], stage[i:j][ok]))
    return out


def stages_of(parts, flows):
    """One stage for each flood: the middle value of the reach's pieces. (stages, reason)"""
    none = np.full(len(PERIODS), np.nan)
    if not np.isfinite(flows[:6]).any():
        return none, NO_FLOW
    if not parts:
        return none, NO_TABLE
    own = [p for p in parts if p[0]] or parts            # the river's own branch, where it has one
    dry = [p for p in own if not p[1]]
    if len(dry) * 2 < len(own) or not dry:
        return none, LAKE
    inside = np.array([[np.isfinite(q) and q <= p[2].max() for q in flows] for p in dry])
    beyond = np.array([[np.isfinite(q) and q > p[2].max() for q in flows] for p in dry])
    if beyond[:, 5].mean() >= 0.5:
        return none, BEYOND
    value = np.array([[np.interp(q, p[2], p[3]) if ok else np.nan for q, ok in zip(flows, row)] for p, row in zip(dry, inside)])
    out = none.copy()
    for i in range(len(PERIODS)):
        good = value[:, i][np.isfinite(value[:, i])]
        if len(good) and beyond[:, i].mean() < 0.5:
            out[i] = np.median(good)
    return out, HAS


def one(folder, h):
    parts = pieces(os.path.join(folder, "tables", h + ".parquet"))
    rows = []
    with open(os.path.join(folder, "reaches", h + ".csv"), encoding="utf-8") as f:
        for r in csv.DictReader(f):
            flows = np.array([float(r[f"q{p}yr_cms"]) if r.get(f"q{p}yr_cms") else np.nan for p in PERIODS])
            rows.append((int(r["feature_id"]), *stages_of(parts.get(int(r["feature_id"])), flows)))
    rows.sort(key=lambda r: r[0])
    floods = [i for i in range(len(PERIODS)) if any(np.isfinite(r[1][i]) for r in rows)]
    cm, why, falls = [], {}, 0
    for k, (_, s, reason) in enumerate(rows):
        if reason:
            why[k] = reason
            continue
        last = 0
        for i in floods:
            v = -1 if not np.isfinite(s[i]) else int(round(s[i] * 100))
            # Happens where the 500-year flow comes from another method than the rest and is smaller than the
            # 100-year flow, and where NOAA's table falls. Nothing is bent: this flood gets no stage.
            if 0 <= v < last - 1:
                falls += 1
                v = -2
            elif 0 <= v < last:
                v = last            # one centimeter of rounding
            cm.append(v if v < 0 else v - last)
            last = max(last, v)
    ids = [r[0] for r in rows]
    path = os.path.join(OUT, h + ".json")
    with open(path + ".part", "w") as f:
        json.dump({"floods": [PERIODS[i] for i in floods], "id": [b - a for a, b in zip([0, *ids], ids)], "why": why, "cm": cm}, f, separators=(",", ":"))
    os.replace(path + ".part", path)
    count = Counter(r[2] for r in rows)
    return [len(rows), *(count[k] for k in range(5)), falls, os.path.getsize(path)]


def run(folder, workers, hucs):
    os.makedirs(OUT, exist_ok=True)
    log = open(os.path.join(folder, "stages.log"), "a", buffering=1)
    todo = [h for h in hucs if not os.path.exists(os.path.join(OUT, h + ".json"))]
    log.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} start: {len(hucs)} asked, {len(hucs) - len(todo)} there already, {workers} workers\n")
    t0, total = time.time(), Counter()
    with ProcessPoolExecutor(workers) as pool:
        jobs = {}
        for h in todo:
            missing = [f for f in (f"tables/{h}.parquet", f"reaches/{h}.csv") if not os.path.exists(os.path.join(folder, f))]
            if missing:
                log.write(f"{h} skipped: no {missing[0]}\n")
                total["skipped"] += 1
            else:
                jobs[pool.submit(one, folder, h)] = h
        for j in as_completed(jobs):
            try:
                n = j.result()
                log.write(f"{jobs[j]} done: {n[0]} reaches, {n[1]} with stages; without: no flow {n[2]}, not in table {n[3]}, lake {n[4]}, beyond table {n[5]}; {n[6]} floods lower than a smaller one, left out; {n[7]} bytes\n")
                total["done"] += 1
            except Exception as e:
                log.write(f"{jobs[j]} FAILED: {e!r}\n")
                total["failed"] += 1
    print(dict(total), f"{time.time() - t0:.0f} s")


if __name__ == "__main__":
    if sys.argv[1] == "download":
        download(sys.argv[2])
    else:
        run(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 1, sys.argv[4:] or mapped())
