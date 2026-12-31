"""State plane zones (NAD83, feet) for the exports -> data/spcs83.json

Zone definitions come from the EPSG and Esri entries of the PROJ database (pyproj). The zone
shapes are the counties each definition names, joined from the US Census Bureau's cartographic
boundary file (public domain). They are simplified, so within about 1 km of a zone's edge the
neighbor may be picked; the coordinates are right for the zone that is named.

    python build/spcs.py cb_2023_us_county_5m.shp
"""
import json
import os
import re
import sys
import unicodedata

import geopandas as gpd
import pandas as pd
from pyproj import CRS
from pyproj.database import query_crs_info
from shapely.geometry import MultiPolygon, box

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "spcs83.json")
SKIP = {"Alaska", "Hawaii", "Puerto Rico"}   # no flood extents there
FT = {"foot": 0.3048, "US survey foot": 1200 / 3937}


def plain(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\bsaint\b", "st", re.sub(r"\bsainte\b", "ste", s))
    s = re.sub(r"[^a-z]", "", s)
    return {"dade": "miamidade", "mountrial": "mountrail", "shannon": "oglalalakota"}.get(s, s)  # typing error and new names


def params(crs):
    """[kind, lat0, lon0, sp1 or k0, sp2, false easting m, false northing m]; kind 1 = LCC, 2 = TM"""
    op = crs.coordinate_operation
    v = {p.name: p.value * (p.unit_conversion_factor if "asting" in p.name or "orthing" in p.name else 1) for p in op.params}
    g = lambda *names: next(v[n] for n in names if n in v)
    e = g("Easting at false origin", "False easting")
    n = g("Northing at false origin", "False northing")
    lat0, lon0 = g("Latitude of false origin", "Latitude of natural origin"), g("Longitude of false origin", "Longitude of natural origin")
    if op.method_name == "Transverse Mercator":
        return [2, lat0, lon0, v["Scale factor at natural origin"], 0, e, n]
    if op.method_name == "Lambert Conic Conformal (2SP)":
        return [1, lat0, lon0, v["Latitude of 1st standard parallel"], v["Latitude of 2nd standard parallel"], e, n]
    raise ValueError(op.method_name)


def key(crs):
    """The definition as something comparable, whatever name and foot it goes by."""
    try:
        p = params(crs)
    except (ValueError, KeyError, StopIteration):
        return None
    par = sorted(round(v, 5) for v in p[3:5])
    return (p[0], round(p[1], 4), round(p[2], 4), *par, round(p[5]), round(p[6]))


def main(shp):
    # Esri's entries give every zone with its number; EPSG's the foot the state chose, where there is one
    esri, epsg = {}, {}
    for c in query_crs_info(auth_name="ESRI", pj_types="PROJECTED_CRS", allow_deprecated=True):
        m = re.match(r"NAD_1983_StatePlane_.*_FIPS_(\d{4})_Feet$", c.name)
        if m and m.group(1) != "1600":  # Kentucky: the two zones, not the single one
            esri[m.group(1)] = c
    for c in query_crs_info(auth_name="EPSG", pj_types="PROJECTED_CRS"):
        if re.match(r"NAD83 / .*\((ft|ftUS)\)$", c.name) and "BLM" not in c.name:
            k = key(CRS.from_epsg(c.code))
            epsg.setdefault(k, []).append(c)
    counties = gpd.read_file(shp).to_crs(4326)
    counties["key"] = counties.NAME.map(plain)
    # Washington's law cuts Grant County at 47 degrees 30 minutes
    grant = counties[(counties.STATE_NAME == "Washington") & (counties.key == "grant")]
    parts = [grant.assign(key=k, GEOID=k, geometry=grant.intersection(box(-125, a, -110, b)))
             for k, a, b in (("grantnorthofapproximatelyn", 47.5, 50), ("grantsouthofapproximatelyn", 45, 47.5))]
    counties = pd.concat([counties.drop(grant.index), *parts], ignore_index=True)
    zones, picks, used = [], [], {}
    for number, c in sorted(esri.items(), key=lambda x: x[1].name):
        area = c.area_of_use.name
        m = re.match(r"United States \(USA\) - ([A-Z][A-Za-z ]+?)(?: - | east| west| north| south| offshore| onshore| mainland|;|$)", area)
        state = m.group(1).strip() if m else None
        if state in SKIP or state is None or state not in set(counties.STATE_NAME):
            if state not in SKIP:
                print("left out:", c.name, "|", area[:90])
            continue
        st = counties[counties.STATE_NAME == state]
        tail = re.search(r"count(?:y|ies)(?: of)?:? (.*)$|parishes(?: of)?:? (.*)$", area)
        pick = st
        if tail:
            names = [plain(x) for x in re.split(r";|\band\b(?=[^;]*$)", (tail.group(1) or tail.group(2)).rstrip(".")) if x.strip()]
            pick = st[st.key.isin(names)] if state != "Connecticut" else st  # one zone; Census has new regions there
            missing = set(names) - set(st.key)
            if missing and state != "Connecticut":
                print("check names:", c.name, missing)
        # New Jersey and New York East share one definition, so the state must fit too. Utah has
        # an entry in each foot; its law says US survey foot, which sorts last.
        same = [x for x in epsg.get(key(CRS.from_authority("ESRI", c.code)), []) if x.name.startswith(f"NAD83 / {state}")]
        e = max(same, key=lambda x: x.name) if same else None
        auth, use = ("EPSG", e.code) if e else ("ESRI", c.code)
        crs = CRS.from_authority(auth, use)
        unit = crs.axis_info[0].unit_name
        zones.append({"name": re.sub(r"\s*\(ft(US)?\)$", "", crs.name).replace("NAD83 / ", "") if e else c.name[20:-15].replace("_", " "),
                      "fips": number, "crs": f"{auth}:{use}",
                      "foot": "US survey" if abs(FT[unit] - 0.3048) > 1e-9 else "international", "p": [round(v, 9) for v in params(crs)]})
        used.update({g: len(zones) - 1 for g in pick.GEOID})
    lower = counties[~counties.STATE_NAME.isin(SKIP | {"American Samoa", "Guam", "United States Virgin Islands", "Commonwealth of the Northern Mariana Islands"})]
    left = lower[~lower.GEOID.isin(used)]
    # independent cities and the like: the zone of the neighbor with the longest common border
    done = lower[lower.GEOID.isin(used)].to_crs(5070)
    for i, c in left.to_crs(5070).iterrows():
        near = done[(done.STATE_NAME == c.STATE_NAME) | (c.STUSPS == "DC") & (done.STUSPS == "MD")]
        border = near.intersection(c.geometry.buffer(200)).area
        used[c.GEOID] = used[near.loc[border.idxmax()].GEOID]
    print(len(zones), "zones;", len(left), "places given their neighbor's zone:", ", ".join(left.NAME + " " + left.STUSPS))
    lower = lower.assign(zone=lower.GEOID.map(used))
    g = lower.dissolve("zone").geometry.sort_index()
    assert len(g) == len(zones)
    g = g.map(lambda s: s if s.geom_type in ("Polygon", "MultiPolygon") else MultiPolygon([p for p in s.geoms if p.geom_type == "Polygon"]))
    g = g.simplify_coverage(0.01)
    for z, s in zip(zones, g):
        polys = [s] if s.geom_type == "Polygon" else sorted(s.geoms, key=lambda p: -p.area)
        # rings as whole numbers of 0.001 degree, each point as the step from the one before
        rings = []
        for p in polys:
            pts, prev, out = [(round(x * 1000), round(y * 1000)) for x, y in p.exterior.coords], (0, 0), []
            for q in pts:
                if q != prev:
                    out += [q[0] - prev[0], q[1] - prev[1]]
                    prev = q
            if len(out) >= 8:
                rings.append(out)
        z["b"] = [round(v, 2) for v in s.bounds]
        z["rings"] = rings
    with open(OUT, "w") as f:
        json.dump({"about": "NAD83 state plane zones in feet. p: 1 = Lambert (lat0, lon0, parallels, false easting and northing in m), 2 = transverse Mercator (lat0, lon0, scale, 0, ...). Shapes: US Census Bureau counties, simplified.", "zones": zones}, f, separators=(",", ":"))
    print(os.path.getsize(OUT) // 1024, "KB")


main(sys.argv[1])
