"""What the map says about flows in the watersheds with two sources.   python tests/regions_check.py --out DIR [--site ADDRESS]"""
import argparse
import csv
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import zipfile

home = tempfile.TemporaryDirectory(prefix="nfm-reg-")
os.environ.update(PLAYWRIGHT_BROWSERS_PATH=os.path.join(os.path.expanduser("~"), ".cache", "ms-playwright"), HOME=home.name)
from playwright.sync_api import sync_playwright  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--port", default="8089")
ap.add_argument("--site", default="", help="test this address and not the local copy")
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = args.site or f"http://localhost:{args.port}/?hosted"
bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:260]})" if detail != "" else ""), flush=True)


server = subprocess.Popen([sys.executable, os.path.join(root, "build", "serve.py"), args.port], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for name, w, h, mobile in (("computer", 1280, 800, False), ("phone", 390, 844, True)):
            c = b.new_context(viewport={"width": w, "height": h}, is_mobile=mobile, has_touch=mobile, accept_downloads=True)
            g = c.new_page()
            g.set_default_timeout(300000)
            errors = []
            g.on("pageerror", lambda e: errors.append(str(e)[:200]))
            # an outside service that fails once is asked again by the page; only the page's own errors count
            outside = ("nationalmap.gov", "fema.gov", "openfreemap.org", "huggingface.co", "usgs.gov")
            g.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" and not any(o in m.text + str(m.location.get("url", "")) for o in outside) else None)
            g.goto(BASE + "#map=13/28.06/-98.10", wait_until="domcontentloaded")
            g.wait_for_function("window.__nfm?.map?.isStyleLoaded() && window.__nfm.map.areTilesLoaded()")
            g.evaluate("loadFlows().then(() => true)")
            if name == "computer":
                said = g.evaluate("CATALOG.map((c) => [c.h, c.m, regionText({ h: c.h, id: -1 })])")
                small = [x for x in said if "probably too small" in x[2] and "2- to 100-year" in x[2]]
                check("the sentence stands in 88 of the 126 watersheds, and only there", len(small) == 88 and all(x[1] == "Hybrid" for x in said if x[2]), len(small))
                by = {x[0]: x[2] for x in said}
                check("not in New England, where the flows fit", by["01040002"] == "" and by["01040001"] == "")
                check("Houston: only the 500-year flow, too large", "2- to 100" not in by["12040104"] and "about 9 times" in by["12040104"] and "too large" in by["12040104"], by["12040104"])
                check("Nueces: both", "about half of what 23" in by["12110111"] and "2.5 times" in by["12110111"], by["12110111"])
            g.evaluate("stagesOf({ h: '12110111', id: 0 }).then(() => true)")
            far = g.evaluate("""async () => { const f = window.__nfm.map.querySourceFeatures('streams', { sourceLayer: 'streams' }).filter((f) => f.properties.h === '12110111'); let n = 0, wrong = 0, at = null;
              for (const q of f) { const p = q.properties, s = await stagesOf(p), odd = p.q100 > 0 && p.q500 / p.q100 > 5.001; if (!!s.odd !== odd && !(p.q500 / p.q100 > 4.9 && p.q500 / p.q100 < 5.1)) wrong++; if (odd) { n++; at ??= q; } if (odd && Number.isFinite(s.stages[6])) wrong++; }
              if (at) selectReach(at); return [n, wrong]; }""")
            check(f"{name}: impossible 500-year flows are marked and get no height", far[0] > 0 and far[1] == 0, far)
            g.wait_for_selector("[data-odd]")
            check(f"{name}: the stream panel says so", "times the 100-year flow" in g.inner_text("[data-odd]"), g.inner_text("[data-odd]"))
            pick = """(own) => { const f = window.__nfm.map.querySourceFeatures('streams', { sourceLayer: 'streams' }).find((f) => f.properties.h === '12110111' && f.properties.n && f.properties.q100 && !!flowCheck(f.properties.id) === own); if (f) selectReach(f); return !!f; }"""
            check(f"{name}: a stream without a gauge", g.evaluate(pick, False))
            g.wait_for_selector("[data-region]")
            text = g.inner_text("[data-region]")
            check(f"{name}: the stream panel says it", "probably too small" in text, text)
            g.evaluate("document.querySelector('[data-region]').scrollIntoView({block:'center'})")
            g.wait_for_timeout(500)
            g.screenshot(path=os.path.join(args.out, f"{name}-reach.png"), timeout=200000)
            if g.evaluate(pick, True):
                g.wait_for_timeout(300)
                text = g.inner_text("#details")
                check(f"{name}: with an own gauge the gauge speaks", "At USGS gauge" in text and "2- to 100-year flows in this river region" not in text)
            g.click("#close-right")
            if name == "computer":
                made = g.evaluate("""() => { const m = window.__nfm.map, box = m.getBounds();
                  for (const q of m.querySourceFeatures('streams', { sourceLayer: 'streams' })) {
                    if (q.properties.h !== '12110111' || flowCheck(q.properties.id) || q.geometry.type !== 'LineString') continue;
                    for (const p of q.geometry.coordinates.slice(1, -1)) {
                      const r = box.contains(p) && pickReach(m.project(p)); if (!r || flowCheck(r.properties.id) || r.properties.h !== '12110111') continue;
                      return squareTo({ lng: p[0], lat: p[1] }, r).then(({ a, b, at, reach }) => { addSection(a, b, { at, reach, flow: 1 }); return true; });
                    } } return false; }""")
                check("a section at such a stream", made)
                g.wait_for_function("window.__nfmSection.section.cur?.state === 'ready' && document.querySelector('#dock [data-region]')")
                check("the section panel says it", "probably too small" in g.inner_text("#dock [data-region]"))
                g.wait_for_timeout(1500)
                g.evaluate("document.querySelector('#dock [data-region]').scrollIntoView({block:'center'})")
                g.wait_for_timeout(300)
                g.screenshot(path=os.path.join(args.out, "computer-section.png"), timeout=200000)
                g.click("[data-files]")
                with g.expect_download() as d:
                    g.click("[data-get=csv]")
                f = os.path.join(args.out, "section.csv")
                d.value.save_as(f)
                check("the section's file says it", "in this river region" in open(f, encoding="utf-8").read())
                g.click("[data-close-dock]")
                g.evaluate("window.nfmGet('view')")
                g.click("[data-make]")
                g.wait_for_selector(".get-go a[download], .get-go .warn")
                with g.expect_download() as d:
                    g.click(".get-go a[download]")
                f = os.path.join(args.out, "areas.zip")
                d.value.save_as(f)
                z = zipfile.ZipFile(f)
                note = re.sub(r"\s+", " ", z.read("README.txt").decode())
                rows = [r for r in csv.DictReader(io.StringIO(z.read("streams.csv").decode())) if r["huc8"] == "12110111"]
                free = [r for r in rows if r["flow_check"].startswith("no gauge")]
                check("read-me and table say it", "in this river region" in note and free and all("in this river region" in r["note"] for r in free), (free or [{}])[0].get("note"))
                check("the 500-year flow is named only when it was asked for", "500-year flow" not in note.split("HOW THE FLOWS")[1].split("LIMITS")[0])
                g.check('[name=get-flood][value="500"]', force=True)
                g.click("[data-make]")
                g.wait_for_selector(".get-go a[download], .get-go .warn")
                with g.expect_download() as d:
                    g.click(".get-go a[download]")
                d.value.save_as(f)
                z = zipfile.ZipFile(f)
                note = re.sub(r"\s+", " ", z.read("README.txt").decode())
                rows = list(csv.DictReader(io.StringIO(z.read("streams.csv").decode())))
                odd = [r for r in rows if "cannot" in r["note"] or "times the 100-year flow" in r["note"]]
                check("with the 500-year flood: read-me and table warn of it", "more than 5 times the 100-year flow" in note and odd and all(r["water_above_bed_500yr_ft"] == "" for r in odd), f"{len(odd)} of {len(rows)} streams")
            check(f"{name}: no errors", not errors, errors[:3] or "")
            check(f"{name}: no sideways scroll", g.evaluate("document.documentElement.scrollWidth") <= w)
            g.goto((args.site or f"http://localhost:{args.port}/") + "validation.html", wait_until="domcontentloaded")
            g.wait_for_selector("#t-two table")
            g.wait_for_timeout(1500)
            g.evaluate("document.querySelector('#two-sources').scrollIntoView()")
            g.wait_for_timeout(400)
            g.screenshot(path=os.path.join(args.out, f"{name}-page.png"), timeout=200000)
            n = g.locator("#t-two tbody tr:not(.group)").count()
            want = json.load(open(os.path.join(root, "data", "flow-regions.json"), encoding="utf-8"))["regions"]
            check(f"{name}: the accuracy page lists the river regions", n == len(want) == 13 and sum(v["watersheds"] for v in want.values()) == 126 and g.evaluate("document.documentElement.scrollWidth") <= w, n)
            c.close()
        b.close()
finally:
    server.terminate()
    server.wait()
    home.cleanup()
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
