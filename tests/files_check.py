"""Read the sample files of `cargo run --example sample_files DIR` with SQLite, GDAL and Shapely.

    python tests/files_check.py DIR
"""
import os
import sqlite3
import sys

import geopandas as gpd

D, bad = sys.argv[1], 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))


db = sqlite3.connect(os.path.join(D, "sample.gpkg"))
check("SQLite finds the file sound", db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], str(db.execute("PRAGMA integrity_check").fetchall())[:200])
check("no broken references", not db.execute("PRAGMA foreign_key_check").fetchall())
check("it says GeoPackage 1.3", db.execute("PRAGMA application_id").fetchone()[0] == 0x47504B47 and db.execute("PRAGMA user_version").fetchone()[0] == 10300)
check("keys work", db.execute("SELECT count(*) FROM gpkg_contents WHERE table_name = 'flood_extent'").fetchone()[0] == 1 and [r[0] for r in db.execute("SELECT srs_id FROM gpkg_spatial_ref_sys ORDER BY srs_id")] == [-1, 0, 4326])
for end in ("gpkg", "shp"):
    g = gpd.read_file(os.path.join(D, "sample." + end))
    n = g.explode(index_parts=False)
    check(f"{end}: two floods with valid shapes", len(g) == 2 and g.geometry.is_valid.all(), f"{len(n)} polygons, {sum(len(p.interiors) for p in n.geometry)} holes")
    check(f"{end}: areas are the cells", all(abs(a / 1e-8 / c - 1) < 1e-6 for a, c in zip(g.geometry.area, g.cells)), str((g.geometry.area / 1e-8).round(1).tolist()))
    check(f"{end}: attributes", g.period_yr.tolist() == [2, 100] and g.label.tolist() == ["2-year flood", "100-year flood"])
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
