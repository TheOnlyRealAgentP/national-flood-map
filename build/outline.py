"""State outlines for the picture on validation.html -> data/us-states.json (SVG paths, Albers, km).

    python build/outline.py cb_2023_us_state_20m.shp      US Census Bureau, public domain
"""
import json
import os
import sys

import geopandas as gpd

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "us-states.json")
g = gpd.read_file(sys.argv[1])
g = g[~g.STUSPS.isin(["AK", "HI", "PR"])].to_crs(5070)
g["geometry"] = g.geometry.simplify_coverage(4000)
rows = []
for _, r in g.sort_values("STUSPS").iterrows():
    d = ""
    for p in (r.geometry.geoms if r.geometry.geom_type == "MultiPolygon" else [r.geometry]):
        if p.area < 1e8:
            continue
        q = [(round(x / 1000), round(-y / 1000)) for x, y in p.exterior.coords]
        d += "M%d,%d" % q[0] + "".join("l%d,%d" % (b[0] - a[0], b[1] - a[1]) for a, b in zip(q, q[1:-1]) if a != b) + "z"
    rows.append([r.STUSPS, d])
b = g.total_bounds / 1000
json.dump({"about": "Lower 48 states, NAD83 Conus Albers (EPSG:5070), km, y down. Source: US Census Bureau.", "box": [round(b[0]), round(-b[3]), round(b[2] - b[0]), round(b[3] - b[1])], "states": rows}, open(OUT, "w"), separators=(",", ":"))
print(os.path.getsize(OUT) // 1024, "KB", json.load(open(OUT))["box"])
