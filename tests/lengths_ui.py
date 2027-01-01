"""The stations in the files of a section end at the section's length, and that length is the true one.

    python tests/lengths_ui.py --out DIR [--site ADDRESS]       (needs pyproj; tests/export_check.py reads the files with ezdxf)
"""
import argparse
import csv
import io
import os
import re
import subprocess
import sys
import tempfile
import time
import zipfile

from pyproj import Geod

home = tempfile.TemporaryDirectory(prefix="nfm-len-")
os.environ.update(PLAYWRIGHT_BROWSERS_PATH=os.path.join(os.path.expanduser("~"), ".cache", "ms-playwright"), HOME=home.name)
from playwright.sync_api import sync_playwright  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--port", default="8083")
ap.add_argument("--site", default="", help="test this address and not the local copy")
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = args.site or f"http://localhost:{args.port}/?hosted"
GEOD, bad = Geod(ellps="GRS80"), 0
PLACES = {"fargo": [(-96.7835, 46.8600), (-96.7790, 46.8570)], "houston": [(-95.3990, 29.7640), (-95.3930, 29.7590)],
          "warroad, far north": [(-95.3250, 48.9080), (-95.3170, 48.9040)], "florida, far south": [(-81.3900, 25.8620), (-81.3800, 25.8600)]}
FT, USFT = 1 / 0.3048, 3937 / 1200


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:240]})" if detail != "" else ""), flush=True)


def ground_lines(path):
    """Corner points of the ground lines in a DXF file: pairs of a group number and a value."""
    t = open(path, encoding="utf-8").read().splitlines()
    out, kind, one = [], None, {}
    for code, value in zip((int(v) for v in t[0::2]), t[1::2]):
        if code == 0:
            if kind == "VERTEX" and one.get(8) == "XS_GROUND":
                out[-1].append((float(one[10]), float(one[20])))
            kind, one = value.strip(), {}
            if kind == "POLYLINE":
                out.append([])
        else:
            one[code] = value.strip()
    return [q for q in out if q]


server = subprocess.Popen([sys.executable, os.path.join(root, "build", "serve.py"), args.port], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for name, (a, z) in PLACES.items():
            c = b.new_context(viewport={"width": 1280, "height": 800}, accept_downloads=True)
            g = c.new_page()
            g.set_default_timeout(300000)
            g.goto(BASE + f"#map=14/{(a[1] + z[1]) / 2}/{(a[0] + z[0]) / 2}", wait_until="domcontentloaded")
            g.wait_for_function("window.__nfm?.map?.isStyleLoaded() && window.__nfm.map.areTilesLoaded()")
            true = GEOD.inv(*a, *z)[2]

            def save(kind):
                g.click("[data-files]")
                with g.expect_download() as d:
                    g.click(f"[data-get={kind}]")
                f = os.path.join(args.out, f"{name.split(',')[0]}-{kind}-{d.value.suggested_filename}")
                d.value.save_as(f)
                return f

            for way, (s, e) in {"there": (a, z), "back": (z, a)}.items():
                g.evaluate("([a, b]) => { window.__nfmSection.addLine(a, b); }", [list(s), list(e)])
                g.wait_for_function("window.__nfmSection.section.cur?.state === 'ready' && window.__nfmSection.section.cur.fema")
                g.wait_for_timeout(800)
                long = g.evaluate("window.__nfmSection.section.cur.st.at(-1)")
                shown = float(re.search(r"([\d,]+) ft long", g.evaluate("sectionSvgFile(window.__nfmSection.section.cur)")).group(1).replace(",", ""))
                rows = list(csv.DictReader(line for line in open(save("csv"), encoding="utf-8") if not line.startswith("#")))
                last = float(rows[-1]["station_ft"])
                xs = [q[0] for q in ground_lines(save("dxfp"))[0]]
                check(f"{name}, {way}: length is PROJ's within 0.03%, and CSV, picture and CAD profile end there",
                      abs(long / true - 1) < 3e-4 and float(rows[0]["station_ft"]) == 0 and abs(last - long * FT) < 0.006 and abs(shown - long * FT) <= 0.5 and abs(min(xs)) < 0.001 and abs(max(xs) - long * USFT) < 0.002,
                      f"PROJ {true * FT:.2f} ft, section {long * FT:.2f}, CSV {last:.2f}, picture {shown:.0f}, CAD {max(xs):.3f}")
            both = g.evaluate("window.__nfmSection.section.list.map((s) => s.st.at(-1))")
            check(f"{name}: the same length in both directions", abs(both[0] - both[1]) < 1e-6, both)
            pack = zipfile.ZipFile(save("ras"))
            table = next(n for n in pack.namelist() if n.endswith(".csv"))
            ends = {}
            for r in csv.reader(io.StringIO(pack.read(table).decode())):
                try:
                    ends[(r[0], r[2])] = float(r[3])
                except (ValueError, IndexError):
                    continue
            check(f"{name}: the HEC-RAS table ends at the length", len(ends) == 2 and all(abs(v - both[0] * USFT) < 0.011 for v in ends.values()), ends)
            # in the plan files the line has state plane coordinates; there a length differs by the scale of the projection (under 0.05%)
            flat = ground_lines(save("dxf"))
            far = [((q[-1][0] - q[0][0]) ** 2 + (q[-1][1] - q[0][1]) ** 2) ** 0.5 for q in flat]
            check(f"{name}: the CAD plan agrees within the scale of its projection", len(far) == 2 and all(abs(v / (both[0] * USFT) - 1) < 5e-4 for v in far), [round(v, 2) for v in far])
            c.close()
        b.close()
finally:
    server.terminate()
    server.wait()
    home.cleanup()
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
