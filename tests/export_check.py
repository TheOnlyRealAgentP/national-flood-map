"""Read the files of tests/section_check.py --out DIR with other programs and compare the numbers.

    pip install ezdxf pyproj
    python tests/export_check.py DIR
"""
import csv
import io
import json
import os
import re
import sys
import xml.dom.minidom
import zipfile

import ezdxf
from pyproj import Transformer

D = sys.argv[1]
want = json.load(open(os.path.join(D, "expected.json")))
bad = 0
US = 3937 / 1200


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))


def find(end):
    return next(os.path.join(D, f) for f in sorted(os.listdir(D)) if f.endswith(end))


s = want[0]
lines = open(find(".csv"), encoding="utf-8").read().splitlines()
notes = [n for n in lines if n.startswith("#")]
rows = list(csv.DictReader(io.StringIO("\n".join(n for n in lines if not n.startswith("#")))))
code = re.search(r"\((EPSG:\d+|ESRI:\d+)\)", " ".join(notes)).group(1)
T = Transformer.from_crs("EPSG:4269", code, always_xy=True)
check("CSV: one row per point, source, date and limits in it", len(rows) == len(s["st"]) and all(any(w in n for n in notes) for w in ("USGS 3D", "surveyed", "Limits:")), f"{len(rows)} rows, {code}")
off = max(max(abs(a - b) for a, b in zip(T.transform(p[0], p[1]), (float(r["easting_ft"]), float(r["northing_ft"])))) for p, r in zip(s["pts"], rows))
check("CSV: state plane coordinates agree with PROJ", off < 0.02, f"largest difference {off:.4f} ft")

plan = ezdxf.readfile(find("sections-plan.dxf"))
audit = plan.audit()
check("plan DXF: read without errors", not audit.has_errors, f"{len(audit.errors)} errors, {len(audit.fixes)} fixes, {plan.dxfversion}")
lines3d = [e for e in plan.modelspace().query("POLYLINE") if e.dxf.layer == "XS_GROUND"]
check("plan DXF: one 3D line per section", len(lines3d) == len(want) and all(e.is_3d_polyline for e in lines3d))
worst = 0
for e, q in zip(lines3d, want):
    for v, p, z in zip(e.vertices, q["pts"], q["z"]):
        x, y = T.transform(p[0], p[1])
        worst = max(worst, abs(v.dxf.location.x - x), abs(v.dxf.location.y - y), abs(v.dxf.location.z - z * US))
check("plan DXF: every vertex at its true place and height", worst < 0.02, f"largest difference {worst:.4f} ft")
text = " ".join(e.dxf.text for e in plan.modelspace().query("TEXT"))
check("plan DXF: coordinate system, source and limits written in the drawing", "state plane" in text and "USGS 3D" in text and "Limits:" in text)

prof = ezdxf.readfile(find("-profile.dxf"))
audit = prof.audit()
check("profile DXF: read without errors", not audit.has_errors, f"{len(audit.errors)} errors; layers {sorted(k.dxf.name for k in prof.layers)}")
g = [e for e in prof.modelspace().query("POLYLINE") if e.dxf.layer == "XS_GROUND"][0]
worst = max(max(abs(v.dxf.location.x - st * US), abs(v.dxf.location.y - z * US)) for v, st, z in zip(g.vertices, s["st"], s["z"]))
check("profile DXF: stations and elevations", worst < 0.01, f"largest difference {worst:.4f} ft")

xml.dom.minidom.parse(find(".svg"))
check("SVG: well formed", True)
check("PNG: a picture", open(find("bridge-site-a.png"), "rb").read(8) == b"\x89PNG\r\n\x1a\n")

z = zipfile.ZipFile(find(".zip"))
check("ZIP: sound", z.testzip() is None and len(z.namelist()) == 3, ", ".join(z.namelist()))
# RASImport.sdf against HEC's page "RAS GIS Import File (RASImport.sdf)", HEC-RAS User's Manual
sdf = z.read("sections.RASImport.sdf").decode().splitlines()
body = [n for n in sdf if n and not n.startswith("#")]
order = [body.index(k) for k in ("BEGIN HEADER:", "END HEADER:", "BEGIN STREAM NETWORK:", "END STREAM NETWORK:", "BEGIN CROSS-SECTIONS:", "END CROSS-SECTIONS:")]
check("SDF: blocks present and in order", order == sorted(order))
head = {k.strip(): v.strip() for k, v in (n.split(":", 1) for n in body[1:order[1]])}
check("SDF: units and counts", head["UNITS"] == "US CUSTOMARY" and int(head["NUMBER OF CROSS-SECTIONS"]) == len(want) == body.count("CROSS-SECTION:") and int(head["NUMBER OF REACHES"]) == body.count("REACH:"))
net = body[order[2] + 1:order[3]]
ends = {n.split(",")[3].strip() for n in net if n.startswith("ENDPOINT:")}
points = {n.split(":")[1].strip() for n in net if "POINT:" in n and not n.startswith("ENDPOINT")}
check("SDF: reaches run between listed endpoints", len(ends) >= 2 and points == ends)
cuts, cur, mode = [], None, None
for n in body[order[4] + 1:order[5]]:
    t = n.strip()
    if t == "CROSS-SECTION:":
        cur = {"CUT LINE": [], "SURFACE LINE": []}
    elif t == "END:":
        cuts.append(cur)
        mode = None
    elif re.match(r"^[A-Z][A-Z -]*:", t):
        k, v = t.split(":", 1)
        mode = k if k in ("CUT LINE", "SURFACE LINE") else None
        if not mode:
            cur[k] = v.strip()
    else:
        cur[mode].append([float(v) for v in t.split(",")])
check("SDF: each section has river, reach, station, a cut line and at most 500 surface points",
      all(c["STREAM ID"] and len(c["STREAM ID"]) <= 16 and c["REACH ID"] and float(c["STATION"]) > 0 and len(c["CUT LINE"]) >= 2 and all(len(p) == 2 for p in c["CUT LINE"])
          and 2 <= len(c["SURFACE LINE"]) <= 500 and all(len(p) == 3 for p in c["SURFACE LINE"]) for c in cuts), str([len(c["SURFACE LINE"]) for c in cuts]))
table = list(csv.reader(io.StringIO(z.read("sections.csv").decode())))
check("RAS table: HEC's columns, stations rise", table[0] == ["River", "Reach", "River Station", "Station", "Elevation"]
      and all(float(a[3]) < float(b[3]) for a, b in zip(table[1:], table[2:]) if a[:3] == b[:3]), f"{len(table) - 1} rows")
readme = z.read("README.txt").decode()
check("RAS read-me: source, date, limits, what is missing", all(w in readme for w in ("USGS 3D", "surveyed", "Limits:", "River bed", "placeholders")))
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
