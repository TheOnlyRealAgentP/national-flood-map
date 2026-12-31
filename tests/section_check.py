"""Browser checks for the cross-section tool, against the published data and the live USGS service.

    python tests/section_check.py [--shots DIR]

Runs Chromium with a temporary HOME, so nothing is left in the user's folders. The numbers on the
page are compared with a second USGS service (the Elevation Point Query Service).
"""
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH", os.path.join(os.path.expanduser("~"), ".cache", "ms-playwright"))
tmp = tempfile.TemporaryDirectory(prefix="nfm-test-")
os.environ.update(HOME=tmp.name, PLAYWRIGHT_BROWSERS_PATH=browsers,
                  **{f"XDG_{k}_HOME": os.path.join(tmp.name, k.lower()) for k in ("CONFIG", "DATA", "CACHE", "STATE")})
from playwright.sync_api import sync_playwright  # noqa: E402

shots = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None
PORT = 8093
srv = subprocess.Popen([sys.executable, os.path.join(REPO, "build", "serve.py"), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""), flush=True)


def ground(lon, lat):
    """Ground height (m) from USGS; the services fail now and then, so ask both, a few times."""
    urls = (f"https://epqs.nationalmap.gov/v1/json?x={lon}&y={lat}&units=Meters&wkid=4326",
            "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/identify?returnGeometry=false"
            f"&geometryType=esriGeometryPoint&geometry=%7B%22x%22:{lon},%22y%22:{lat},%22spatialReference%22:%7B%22wkid%22:4326%7D%7D&f=json")
    for k in range(6):
        try:
            return float(json.load(urllib.request.urlopen(urls[k % 2], timeout=60))["value"])
        except Exception as e:
            print("  USGS:", e)
            time.sleep(3)
    return None


def ready(page):
    page.wait_for_function("window.__nfm?.map?.isStyleLoaded() && window.__nfm.map.areTilesLoaded()", timeout=90000)
    time.sleep(1.5)


try:
    time.sleep(1.5)
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for name, w, h, mobile in (("wide", 1440, 900, False), ("tablet", 1000, 700, True), ("phone", 390, 844, True)):
            ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=mobile, has_touch=mobile, device_scale_factor=1 if name == "wide" else 2)
            page = ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(f"http://localhost:{PORT}/?hosted#map=13.2/41.045/-111.69", wait_until="domcontentloaded")
            ready(page)
            # the largest stream in view, away from the panels
            pt = page.evaluate("""() => { const m = window.__nfm.map, c = m.getCanvas(), W = c.clientWidth, H = c.clientHeight;
                const f = m.queryRenderedFeatures({layers: ['streams']}).sort((a, b) => b.properties.o - a.properties.o);
                for (const ft of f) for (const l of ft.geometry.type === 'LineString' ? [ft.geometry.coordinates] : ft.geometry.coordinates) for (const q of l) {
                  const s = m.project(q); if (s.x > (W > 760 ? 380 : 40) && s.x < W - 90 && s.y > 120 && s.y < H * 0.6) return {x: s.x, y: s.y, o: ft.properties.o, n: ft.properties.n}; } return null; }""")
            check(f"{name}: a stream is in view", bool(pt), json.dumps(pt))
            page.click("#btn-section")
            t = time.time()
            box = page.locator("#map").bounding_box()
            page.mouse.click(box["x"] + pt["x"], box["y"] + pt["y"])
            try:
                page.wait_for_selector(".xs .ground", timeout=75000)
            except Exception:
                check(f"{name}: section drawn", False, page.inner_text("#toast")); continue
            took = time.time() - t
            s = page.evaluate("""() => { const s = window.__nfmSection.section.list.at(-1); return { len: s.st.at(-1), n: s.st.length, step: s.step, a: s.a, b: s.b, mid: s.pts[Math.floor(s.pts.length / 3)], z: s.z[Math.floor(s.pts.length / 3)], levels: s.levels }; }""")
            check(f"{name}: section drawn", s["n"] > 20, f"{s['len']:.0f} m, {s['n']} points, {took:.1f} s")
            if name == "wide":
                q = ground(*s["mid"])
                if q is None:
                    print("SKIP ground against the USGS point service (it did not answer)")
                else:
                    check("ground agrees with the USGS point service within 0.3 m", abs(q - s["z"]) < 0.3, f"{s['z']:.2f} / {q:.2f} m")
                with page.expect_download() as d:
                    page.click("[data-xs-csv]")
                rows = open(d.value.path()).read().splitlines()
                check("CSV has one row per point, in feet", len(rows) == s["n"] + 1 and abs(float(rows[-1].split(",")[0]) - s["len"] / 0.3048) < 0.02, rows[0])
            check(f"{name}: no horizontal scroll", page.evaluate("document.documentElement.scrollWidth") <= w)
            check(f"{name}: no page errors", not errors, "; ".join(errors[:2]))
            if shots:
                os.makedirs(shots, exist_ok=True)
                page.screenshot(path=os.path.join(shots, f"section-{name}.png"))
            ctx.close()
        b.close()
finally:
    srv.terminate()
    srv.wait()
    tmp.cleanup()
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
