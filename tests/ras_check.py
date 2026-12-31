"""Compare what HEC-RAS made of our import file with what the page measured.

    python tests/ras_check.py expected.json test.g01

test.g01 is the geometry HEC-RAS wrote after Geometric Data > File > Import Geometry Data > GIS Format
(or HECRASController.Geometry_GISImport) of sections.RASImport.sdf from the HEC-RAS package.
"""
import json
import re
import sys

import numpy as np

US = 3937 / 1200
want = json.load(open(sys.argv[1]))
cuts, cur, need = [], None, 0
for line in open(sys.argv[2]).read().splitlines():
    if line.startswith("River Reach="):
        reach = line[12:].split(",")[0].strip()
    elif line.startswith("Type RM Length L Ch R ="):
        cur = {"river": reach, "rs": float(line.split(",")[1]), "v": []}
        cuts.append(cur)
    elif line.startswith("#Sta/Elev="):
        need = 2 * int(line.split("=")[1])
        cur["n"] = need // 2
    elif need > 0:  # fixed columns of 8 characters
        v = [float(x) for x in re.findall(r".{1,8}", line)]
        cur["v"] += v
        need -= len(v)
print(len(cuts), "sections in HEC-RAS:", ", ".join(f"{c['river']} {c['rs']:g} ({c['n']} points)" for c in cuts))
bad = len(cuts) != len(want)
used = set()
for c in cuts:
    st, z = np.array(c["v"][::2]), np.array(c["v"][1::2])
    # the section of ours with the same length and first elevation
    i = min((i for i in range(len(want)) if i not in used), key=lambda i: abs(want[i]["st"][-1] * US - st[-1]) + abs(want[i]["z"][0] * US - z[0]))
    used.add(i)
    ours = np.array(want[i]["st"]) * US, np.array(want[i]["z"], float) * US
    # HEC-RAS counts stations along the map grid, we along the ground: a scale of a few parts in 100,000
    scale = st[-1] / ours[0][-1]
    ours = ours[0] * scale, ours[1]
    miss = np.abs(np.interp(st, *ours) - z).max()               # points HEC-RAS holds
    shape = np.abs(np.interp(ours[0], st, z) - ours[1]).max()   # what thinning changed
    ok = miss < 0.05 and abs(scale - 1) < 2e-4 and c["n"] <= 500
    bad |= not ok
    print("PASS" if ok else "FAIL", f"{want[i]['name']}: {len(ours[0])} points measured, {c['n']} in HEC-RAS, largest difference at a point {miss:.3f} ft, of the whole shape {shape:.3f} ft, grid to ground scale {scale:.6f}")
levels = [w["river"] for w in sorted(want, key=lambda w: -(w["river"] or 0))]
if all(levels) and len({c["river"] for c in cuts}) == 1:
    order = [c["rs"] for c in cuts]
    print("river stations fall going downstream:", order == sorted(order, reverse=True), order)
sys.exit(bool(bad))
