"""The site report: one letter page, as a PDF.   python tests/report_check.py --out DIR [--only fargo,creek,texas,phone,ask,dark]"""
import argparse
import os
import re
import subprocess
import sys
import tempfile
import time

home = tempfile.TemporaryDirectory(prefix="nfm-rep-")
os.environ.update(PLAYWRIGHT_BROWSERS_PATH=os.path.join(os.path.expanduser("~"), ".cache", "ms-playwright"), HOME=home.name)
from playwright.sync_api import sync_playwright  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--only", default="fargo,creek,texas,phone,ask,dark,slow,down")
ap.add_argument("--port", default="8087")
ap.add_argument("--site", default="", help="test this address and not the local copy")
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = args.site or f"http://localhost:{args.port}/?hosted"
bad = 0
FARGO = "#map=14/46.858/-96.785"


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:260]})" if detail != "" else ""), flush=True)


SPOT = """(who) => { const m = window.__nfm.map, b = m.getCanvas().getBoundingClientRect(); for (const f of m.queryRenderedFeatures({ layers: ['streams'] }).filter((f) => !who || f.properties.id === who))
  for (const l of f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates) for (let i = 1; i < l.length; i++) { const s = m.project([(l[i][0] + l[i - 1][0]) / 2, (l[i][1] + l[i - 1][1]) / 2]), x = s.x + b.left, y = s.y + b.top;
    if (x > 40 && x < innerWidth - 60 && y > 130 && y < innerHeight - 60 && document.elementFromPoint(x, y) === m.getCanvas()) return { x, y }; } return null; }"""


def page_at(b, where, width=1280, height=800, mobile=False, dark=False, fema="answers"):
    c = b.new_context(viewport={"width": width, "height": height}, is_mobile=mobile, has_touch=mobile, device_scale_factor=2 if mobile else 1, color_scheme="dark" if dark else "light")
    g = c.new_page()
    g.set_default_timeout(300000)
    g.errors = []
    g.on("pageerror", lambda e: g.errors.append(str(e)[:200]))
    # an outside service that fails once is asked again by the page; only the page's own errors count
    outside = ("nationalmap.gov", "fema.gov", "openfreemap.org", "huggingface.co", "usgs.gov")
    g.on("console", lambda m: g.errors.append(m.text[:200]) if m.type == "error" and not any(o in m.text + str(m.location.get("url", "")) for o in outside) else None)
    if fema != "answers":  # only the pictures of the zones fail, not the questions about levels
        g.route("**/NFHL/MapServer/export**", (lambda r: r.abort()) if fema == "down" else (lambda r: None))
    g.goto(BASE + where, wait_until="domcontentloaded")
    g.wait_for_function("window.__nfm?.map?.isStyleLoaded() && window.__nfm.map.areTilesLoaded()")
    g.wait_for_timeout(1000)
    return g


def pdf_of(b, g, name):
    html = g.evaluate("window.__nfmReport.report.html")
    c = b.new_context()
    p = c.new_page()
    p.set_content(html, wait_until="load")
    f = os.path.join(args.out, name + ".pdf")
    p.pdf(path=f, prefer_css_page_size=True, print_background=True)
    c.close()
    info = subprocess.run(["pdfinfo", f], capture_output=True, text=True).stdout
    text = subprocess.run(["pdftotext", "-layout", f, "-"], capture_output=True, text=True).stdout
    subprocess.run(["pdftoppm", "-r", "110", "-png", f, os.path.join(args.out, name)], check=False)
    return int(re.search(r"Pages:\s+(\d+)", info).group(1)), re.search(r"Page size:\s+(.*)", info).group(1), re.sub(r"\s+", " ", text)


server = subprocess.Popen([sys.executable, os.path.join(root, "build", "serve.py"), args.port], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        places = {"fargo": (FARGO, 6667867, {}), "creek": ("#map=15/41.0494/-111.7157", 10274948, {}), "texas": ("#map=14/28.06/-98.10", None, {}), "phone": (FARGO, 6667867, {"width": 390, "height": 844, "mobile": True}), "ask": (FARGO, 6667867, {}), "dark": (FARGO, 6667867, {"dark": True}),
                  "slow": (FARGO, 6667867, {"fema": "slow"}), "down": (FARGO, 6667867, {"fema": "down"})}
        for name in args.only.split(","):
            where, who, how = places[name]
            g = page_at(b, where, **how)
            if name == "ask":  # from the menu, without a section
                g.click("#btn-export")
                g.click("[data-export=report]")
            else:
                g.click("#btn-section")
            at = g.evaluate(SPOT, who)
            g.mouse.click(at["x"], at["y"])
            if name != "ask":
                g.wait_for_selector("[data-files]")
                g.click("[data-files]")
                g.click("[data-get=report]")
            g.wait_for_function("!window.__nfm.map.isMoving()")
            before = g.evaluate("(() => { const m = window.__nfm.map; return [m.getZoom(), m.getCenter().lng, m.getCenter().lat]; })()")
            g.wait_for_function("document.querySelector('#dlg-report [data-print]')?.disabled === false && document.querySelector('#dlg-report iframe')?.hidden === false")
            check(f"{name}: title is the section's name, the note is empty", g.input_value("#report-note") == "" and g.input_value("#report-title") == g.evaluate("window.__nfmReport.report.s.name"), g.input_value("#report-title"))
            g.fill("#report-note", "Test project, nobody")
            g.wait_for_timeout(1500)
            g.screenshot(path=os.path.join(args.out, f"{name}-window.png"), timeout=200000)
            pages, size, text = pdf_of(b, g, name)
            check(f"{name}: one letter page, letters of 7.4 points or more", pages == 1 and size.startswith("612 x 792") and g.evaluate('parseFloat(document.querySelector(`#dlg-report iframe`).contentDocument.body.style.getPropertyValue(`--f`))') >= 7.4, f"{pages} page, {size}, {g.evaluate('window.__nfmReport.report.high'):.2f} in high, letters {g.evaluate('document.querySelector(`#dlg-report iframe`).contentDocument.body.style.getPropertyValue(`--f`)')}")
            shown = g.evaluate("[window.__nfmReport.report.picture.fema, window.__nfmReport.report.picture.all]")
            silent = name in ("slow", "down")
            check(f"{name}: " + ("FEMA's pictures are missing, and the page says so" if silent else "FEMA's zones are in the picture, all tiles loaded"), (shown[0] == "failed" and "zones could not be read and are missing" in text) if silent else (shown == ["zones", True] and "FEMA 1% zone" in text), shown)
            check(f"{name}: FEMA first, limits, sources, note", 0 < text.find("Not a regulatory map") < text.find("1. FEMA") and "Limits." in text and "Sources." in text and "Test project, nobody" in text and not re.search(r"undefined|NaN|\[object", text))
            check(f"{name}: flows and levels are in the table", len(re.findall(r"\d+-year \([\d.]+%\)", text)) >= 6, re.findall(r"100-year \(1%\)[^a-z]*", text)[:1])
            after = g.evaluate("(() => { const m = window.__nfm.map; return [m.getZoom(), m.getCenter().lng, m.getCenter().lat]; })()")
            check(f"{name}: the map stands where it was", name == "ask" or all(abs(x - y) < 1e-6 for x, y in zip(before, after)), (before, after))
            if name == "fargo":
                check("fargo: gauge and warning", "05054000" in text and "37% of the gauge" in text and "902.3" in text)
            if name == "texas":
                check("texas: FEMA's zone without a level is named", "FEMA has a flood zone here, but no level." in text)
                check("texas: the river region's flows are named", "river region" in text or "times the 100-year flow" in text)
            check(f"{name}: title and note are not stored", "nobody" not in g.evaluate("JSON.stringify({...localStorage, ...sessionStorage})") and "nobody" not in g.url)
            small = g.evaluate("(() => { const d = document.querySelector('#dlg-report iframe').contentDocument; return parseFloat(getComputedStyle(d.querySelector('.small p')).fontSize) * 0.75; })()")
            check(f"{name}: the lowest block is 7.4 points or more", small >= 7.39, f"{small:.1f} points")
            g.click("#dlg-report [data-shut]")
            check(f"{name}: FEMA layer and theme as before, no errors", g.evaluate("window.__nfm.map.getLayoutProperty('fema','visibility')") == "none" and not [e for e in g.errors if not (silent and "ERR_FAILED" in e)], g.errors[:2] or "")
            g.context.close()
        b.close()
finally:
    server.terminate()
    server.wait()
    home.cleanup()
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
