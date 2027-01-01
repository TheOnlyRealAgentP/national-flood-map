"""Measuring and side by side.   python tests/tools_check.py --out DIR [--site ADDRESS]      (needs pyproj)"""
import argparse
import os
import re
import subprocess
import sys
import tempfile
import time

from pyproj import Geod

home = tempfile.TemporaryDirectory(prefix="nfm-tool-")
os.environ.update(PLAYWRIGHT_BROWSERS_PATH=os.path.join(os.path.expanduser("~"), ".cache", "ms-playwright"), HOME=home.name)
from playwright.sync_api import sync_playwright  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--port", default="8085")
ap.add_argument("--site", default="", help="test this address and not the local copy")
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = args.site or f"http://localhost:{args.port}/?hosted"
bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:240]})" if detail != "" else ""), flush=True)


# share of flood blue and of FEMA purple in the left and the right half of what is on screen (both maps, as one sees them)
HALVES = """async () => { const m = window.__nfm.map, b = window.__nfmTools.beside.map; await new Promise((go) => setTimeout(go, 400));
  const see = (map) => new Promise((ok) => { map.once('render', () => { const c = map.getCanvas(), k = document.createElement('canvas'); k.width = 400; k.height = 240; const x = k.getContext('2d', { willReadFrequently: true }); x.drawImage(c, 0, 0, 400, 240); ok(x.getImageData(0, 0, 400, 240).data); }); map.triggerRepaint(); });
  const count = (d) => { let blue = 0, purple = 0; for (let i = 0; i < d.length; i += 4) { const [r, g, z] = [d[i], d[i + 1], d[i + 2]]; if (z > r + 60 && g > r + 15) blue++; if (z > r + 25 && r > g + 12) purple++; } return [blue, purple].map((v) => Math.round(1000 * v / 96000) / 10); };
  return { left: count(await see(m)), right: b ? count(await see(b)) : null }; }"""

server = subprocess.Popen([sys.executable, os.path.join(root, "build", "serve.py"), args.port], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for name, w, h, mobile, dark in (("computer", 1280, 800, False, False), ("phone", 390, 844, True, True)):
            c = b.new_context(viewport={"width": w, "height": h}, is_mobile=mobile, has_touch=mobile, color_scheme="dark" if dark else "light")
            g = c.new_page()
            g.set_default_timeout(300000)
            errors = []
            g.on("pageerror", lambda e: errors.append(str(e)[:200]))
            # an outside service that fails once is asked again by the page; only the page's own errors count
            outside = ("nationalmap.gov", "fema.gov", "openfreemap.org", "huggingface.co", "usgs.gov", "fema.js")
            g.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" and not any(o in m.text + str(m.location.get("url", "")) for o in outside) else None)
            g.goto(BASE + "#map=14/46.858/-96.785", wait_until="domcontentloaded")
            g.wait_for_function("window.__nfm?.map?.isStyleLoaded() && window.__nfm.map.areTilesLoaded()")
            # measuring
            g.click("#btn-ruler")
            want = [(-96.7860, 46.8610), (-96.7795, 46.8610), (-96.7795, 46.8565), (-96.7860, 46.8565)]
            for q in want:
                x, y = g.evaluate("(q) => { const m = window.__nfm.map, r = m.getCanvas().getBoundingClientRect(), p = m.project(q); return [p.x + r.left, p.y + r.top]; }", list(q))
                g.mouse.click(x, y)
                g.wait_for_timeout(450)
            at = g.evaluate("window.__nfmTools.ruler.pts")
            geod = Geod(ellps="GRS80")
            far = sum(geod.inv(*at[i], *at[i + 1])[2] for i in range(3)) / 0.3048
            area = abs(geod.polygon_area_perimeter([q[0] for q in at], [q[1] for q in at])[0]) / 4046.8726
            said = g.inner_text("#draw-bar p")
            found = [float(v.replace(",", "")) for v in re.findall(r"([\d,.]+) (?:ft|acres)", said)]
            check(f"{name}: length and area agree with PROJ (length within 0.03%)", len(found) == 2 and abs(found[0] / far - 1) < 3e-4 and abs(found[1] / area - 1) < 1e-2, f"{said} / {far:.0f} ft, {area:.1f} acres")
            g.screenshot(path=os.path.join(args.out, f"{name}-measure.png"), timeout=200000)
            g.click("#draw-bar [data-back]")
            check(f"{name}: undo takes a point back", g.evaluate("window.__nfmTools.ruler.pts.length") == 3)
            g.click("#draw-bar [data-end]")
            check(f"{name}: closing leaves nothing behind", g.is_hidden("#draw-bar") and g.evaluate("window.__nfmTools.ruler.pts.length") == 0 and not g.evaluate("document.body.classList.contains('picking')"))
            # side by side
            g.click("#btn-beside")
            g.wait_for_function("window.__nfmTools.beside.map?.isStyleLoaded() && window.__nfmTools.beside.map.areTilesLoaded() && window.__nfmFema.open === 0")
            g.wait_for_timeout(2500)
            s = g.evaluate(HALVES)
            check(f"{name}: left our floods, right only FEMA's zones", s["left"][0] > 3 and s["left"][1] < 0.5 and s["right"][0] < 0.5 and s["right"][1] > 0.8, s)
            g.screenshot(path=os.path.join(args.out, f"{name}-fema.png"), timeout=200000)
            box = g.query_selector("#beside-bar").bounding_box()
            before = g.evaluate("window.__nfmTools.beside.at")
            g.mouse.move(box["x"] + 14, box["y"] + 200)
            g.mouse.down()
            g.mouse.move(box["x"] - 60, box["y"] + 200, steps=4)
            g.mouse.up()
            after = g.evaluate("window.__nfmTools.beside.at")
            g.keyboard.press("ArrowRight")
            check(f"{name}: the bar follows the hand and the arrow keys", before - after > 0.03 and abs(g.evaluate("window.__nfmTools.beside.at") - after - 0.03) < 1e-6, (round(before, 3), round(after, 3)))
            g.evaluate("window.__nfm.map.jumpTo({ center: [-96.79, 46.85], zoom: 13.4, bearing: 20 })")
            g.wait_for_timeout(500)
            check(f"{name}: both maps move together", g.evaluate("(() => { const a = window.__nfm.map, b = window.__nfmTools.beside.map; return Math.abs(a.getZoom() - b.getZoom()) + Math.abs(a.getCenter().lng - b.getCenter().lng) + Math.abs(a.getBearing() - b.getBearing()); })()") < 1e-6)
            g.evaluate("window.__nfm.map.jumpTo({ center: [-96.785, 46.858], zoom: 14, bearing: 0 })")
            g.select_option("#beside-top select", "2")
            g.wait_for_timeout(1500)
            g.wait_for_function("window.__nfmTools.beside.map.areTilesLoaded()")
            g.wait_for_timeout(1500)
            s = g.evaluate(HALVES)
            check(f"{name}: right the 2-year flood alone, smaller than all floods", 0.5 < s["right"][0] < s["left"][0] * 0.9 and s["right"][1] < 0.5, s)
            g.screenshot(path=os.path.join(args.out, f"{name}-2-year.png"), timeout=200000)
            g.select_option("#beside-top select", "satellite")
            g.wait_for_timeout(1500)
            g.wait_for_function("window.__nfmTools.beside.map.areTilesLoaded()")
            check(f"{name}: satellite right, map left", g.evaluate("[window.__nfmTools.beside.map.getLayoutProperty('imagery','visibility'), window.__nfm.map.getLayoutProperty('imagery','visibility')]") == ["visible", "none"])
            g.wait_for_timeout(1500)
            g.screenshot(path=os.path.join(args.out, f"{name}-satellite.png"), timeout=200000)
            check(f"{name}: no sideways scroll", g.evaluate("document.documentElement.scrollWidth") <= w)
            g.click("#btn-theme")
            g.wait_for_timeout(1200)
            g.click("#beside-top button")
            check(f"{name}: closed without a trace", g.evaluate("!document.querySelector('#map-right') && !document.querySelector('#beside-bar') && !window.__nfmTools.beside.map"))
            check(f"{name}: no errors", not errors, errors[:3] or "")
            c.close()
        # FEMA does not answer: side by side must say so and not show an empty map in silence
        c = b.new_context(viewport={"width": 1280, "height": 800})
        g = c.new_page()
        g.set_default_timeout(300000)
        g.route("**/NFHL/MapServer/export**", lambda r: r.abort())
        g.goto(BASE + "#map=14/46.858/-96.785", wait_until="domcontentloaded")
        g.wait_for_function("window.__nfm?.map?.isStyleLoaded() && window.__nfm.map.areTilesLoaded()")
        g.click("#btn-beside")
        g.wait_for_function("/does not answer/.test(document.querySelector('#beside-top p')?.textContent || '')")
        check("FEMA down: side by side says that the zones are missing", "Zones are missing" in g.inner_text("#beside-top p"), g.inner_text("#beside-top p"))
        g.unroute("**/NFHL/MapServer/export**")
        g.evaluate("window.__nfm.map.panBy([40, 0], { duration: 0 })")
        g.wait_for_function("/No purple/.test(document.querySelector('#beside-top p')?.textContent || '') && window.__nfmFema.open === 0 && window.__nfmTools.beside.map.areTilesLoaded()")
        g.wait_for_timeout(1500)
        check("FEMA back: after moving the map the zones are there", g.evaluate(HALVES)["right"][1] > 0.5)
        c.close()
        b.close()
finally:
    server.terminate()
    server.wait()
    home.cleanup()
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
