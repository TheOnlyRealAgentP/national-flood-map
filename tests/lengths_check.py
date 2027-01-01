"""Reads what tests/lengths_check.js writes and compares it with PROJ's geodesics (pyproj)."""
import json
import sys

from pyproj import Geod

LIMIT = 3e-4  # 0.03 %
geod, d, bad = Geod(ellps="GRS80"), json.load(sys.stdin), 0


def check(name, ok, detail):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + f"  ({detail})")


for name in dict.fromkeys(r["name"] for r in d["rows"]):
    rows = [(r, geod.inv(*r["a"], *r["b"])[2]) for r in d["rows"] if r["name"] == name]
    st = max(abs(v / true - 1) for r, true in rows for v in (r["station"], r["back"]) if v)
    page = max(abs(r["metres"] / true - 1) for r, true in rows)
    move = max(abs(true / r["long"] - 1) for r, true in rows)
    area = max(abs(v / abs(geod.polygon_area_perimeter(*zip(*r["ring"]))[0]) - 1) for r in d["rings"] if r["name"] == name for v in (r["area"], r["turned"]))
    check(name, max(st, page, move, area) < LIMIT and all(r["rising"] for r, _ in rows), f"off by at most: stations both ways {st:.1e}, distance {page:.1e}, moves {move:.1e}, areas {area:.1e}")
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
