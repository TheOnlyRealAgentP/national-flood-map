"""Reads what tests/zones_check.js writes and compares each description with the official system of the same number."""
import json
import sys

from pyproj import CRS, Transformer

worst, where = 0.0, ""
zones = json.load(sys.stdin)
for z in zones:
    a, b = (Transformer.from_crs(4269, CRS.from_user_input(c), always_xy=True).transform(*z["at"]) for c in (z["wkt"], z["crs"]))
    d = max(abs(a[0] - b[0]), abs(a[1] - b[1]))
    if d > worst:
        worst, where = d, z["name"]
ok = len(zones) == 106 and worst < 0.01
print(("PASS" if ok else "FAIL") + f" {len(zones)} state plane zones: the .prj file and the official system differ by at most {worst:.5f} ft ({where})")
sys.exit(not ok)
