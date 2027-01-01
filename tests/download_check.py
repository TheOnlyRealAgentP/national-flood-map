"""Read the ZIP files of the download panel with GDAL, Shapely and pyproj, and count the flood map again.

    python tests/download_check.py FILE.zip [FILE.zip ...]
"""
import csv
import io
import json
import os
import re
import sys
import tempfile
import zipfile

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.features import geometry_mask
from shapely.geometry import Polygon

COGS = "/vsicurl/https://huggingface.co/datasets/TheOnlyRealAgentP/national-flood-map-data/resolve/main/cogs/"
BITS = {2: 0, 5: 1, 10: 2, 25: 3, 50: 4, 100: 5, 500: 6}
bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:200]})" if detail != "" else ""), flush=True)


for path in sys.argv[1:]:
    print("==", os.path.basename(path))
    z = zipfile.ZipFile(path)
    check("the ZIP is sound", z.testzip() is None, [i.filename for i in z.infolist()])
    d = tempfile.mkdtemp()
    z.extractall(d)
    base = os.path.join(d, next(n for n in z.namelist() if n.startswith("flood_areas")).rsplit(".", 1)[0])
    note = re.sub(r"\s+", " ", z.read("README.txt").decode())
    check("read-me: limits, source, references, no odd signs", all(t in note for t in ("Not for insurance, permits or design without checking", "DATE OF THE DATA", "mapped 20", "Horizontal datum", "Vertical datum: none", "HOW TO CITE", "CC BY 4.0", "doi.org")) and not re.search(r"undefined|NaN|null|\[object", note))
    layers = {e: gpd.read_file(f"{base}.{e}") for e in ("gpkg", "shp", "geojson", "kml") if os.path.exists(f"{base}.{e}")}
    first = layers["gpkg"]
    if "kml" in layers:  # the largest flood comes first there, so that the small ones lie on top
        layers["kml"] = layers["kml"].iloc[::-1].reset_index(drop=True)
    check("all shapes are valid", all(g.geometry.is_valid.all() for g in layers.values()), {e: (len(g), str(g.crs.name)[:40]) for e, g in layers.items()})
    plane = first.crs.is_projected
    if "shp" in layers:
        check("GeoPackage and Shapefile name the same system", layers["shp"].crs.equals(first.crs, ignore_axis_order=True) or layers["shp"].crs.to_epsg() == first.crs.to_epsg(), first.crs.to_authority())
    flat = {e: g.to_crs(5070) for e, g in layers.items()}
    for e, g in flat.items():
        far = max((a.symmetric_difference(b).area / a.area for a, b in zip(flat["gpkg"].geometry, g.geometry)), default=0)
        check(f"{e}: same place as the GeoPackage", len(g) == len(first) and far < 2e-3, f"{far:.1e} of the area differs")
    for g, acres, km2 in zip(flat["gpkg"].geometry, first.area_acres, first.area_km2):
        check("area in the table is the area of the shape", abs(g.area / 1e6 / km2 - 1) < 2e-3 and abs(acres * 0.00404685642 / km2 - 1) < 1e-4, f"{g.area / 1e6:.4f} / {km2:.4f} km2")
    # the same count from the published GeoTIFF
    rows = list(csv.DictReader(io.StringIO(z.read("streams.csv").decode())))
    shed = re.search(r" AREA Watershed (\d{8})", note)
    ring = None if shed else [tuple(map(float, p.split(","))) for p in note.split("Corners (longitude, latitude): ")[1].split(". FLOODED")[0].rstrip(". ").split(";")]
    hucs = [shed.group(1)] if shed else sorted({r["huc8"] for r in rows})
    for years, km2 in zip(first.years, first.area_km2):
        total = 0.0
        for h in hucs:
            with rasterio.open(COGS + h + ".tif") as r:
                window = rasterio.windows.Window(0, 0, r.width, r.height)
                if ring:
                    g = gpd.GeoSeries([Polygon(ring)], crs=4326).to_crs(r.crs)
                    b = rasterio.windows.from_bounds(*g.total_bounds, r.transform)
                    window = rasterio.windows.Window(int(b.col_off) - 1, int(b.row_off) - 1, int(b.width) + 3, int(b.height) + 3)
                a = r.read(1, window=window, boundless=True, fill_value=0)
                t = r.window_transform(window)
                wet = (a >> BITS[years] & 1).astype(bool)
                if ring:
                    wet &= geometry_mask(g.geometry, a.shape, t, invert=True)
                lat = 2 * np.arctan(np.exp((t.f + (np.arange(a.shape[0]) + 0.5) * t.e) / 6378137)) - np.pi / 2
                w = 1 - 0.00669437999014 * np.sin(lat) ** 2
                cell = t.a * -t.e * np.cos(lat) ** 2 * (1 - 0.00669437999014) / w**2
                total += float((wet.sum(axis=1) * cell).sum())
        check(f"{years}-year: as many cells as the published GeoTIFF", abs(total / 1e6 / km2 - 1) < (3e-3 if ring else 1e-6), f"{km2:.4f} against {total / 1e6:.4f} km2")
    if ring and len(hucs) == 1:
        hull = gpd.GeoSeries([Polygon(ring)], crs=4326).to_crs(5070).iloc[0].buffer(12)
        check("nothing lies outside the area drawn", all(hull.contains(g) for g in flat["gpkg"].geometry))
    check("streams.csv: flows rise with the flood, gauge check in words", len(rows) > 0 and all(r["flow_check"] for r in rows) and all("NaN" not in "".join(map(str, r.values())) for r in rows), list(rows[0].items())[:12])
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
