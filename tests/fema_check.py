"""FEMA's flood zones on the map.   python tests/fema_check.py --out DIR [--only fargo,far,nomap,down,slow,phone,covered,photo]"""
import argparse
import os
import subprocess
import sys
import tempfile
import time

home = tempfile.TemporaryDirectory(prefix="nfm-fema-")
os.environ.update(PLAYWRIGHT_BROWSERS_PATH=os.path.join(os.path.expanduser("~"), ".cache", "ms-playwright"), HOME=home.name)
from playwright.sync_api import sync_playwright  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--only", default="fargo,far,nomap,down,slow,phone,covered,photo")
ap.add_argument("--port", default="8091")
ap.add_argument("--site", default="", help="test this address and not the local copy")
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
bad = 0


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:220]})" if detail != "" else ""), flush=True)


def page_at(b, where, width=1280, height=800, mobile=False, dark=False, block=None):
    c = b.new_context(viewport={"width": width, "height": height}, is_mobile=mobile, has_touch=mobile, accept_downloads=True, color_scheme="dark" if dark else "light")
    g = c.new_page()
    g.set_default_timeout(150000)
    g.errors, g.asked = [], []
    g.on("pageerror", lambda e: g.errors.append(str(e)[:200]))
    g.on("request", lambda r: g.asked.append(r.url) if "NFHL/MapServer/export" in r.url else None)
    if block:
        g.route(block, lambda r: r.abort())
    g.goto((args.site or f"http://localhost:{args.port}/?hosted") + where, wait_until="domcontentloaded")
    g.wait_for_function("window.__nfm?.map?.isStyleLoaded() && window.__nfm.map.areTilesLoaded()")
    return g


def switch_on(g):
    if g.is_visible("#btn-panel"):
        g.click("#btn-panel")
        g.wait_for_timeout(400)
    g.check("#lyr-fema")
    g.wait_for_timeout(1200)
    try:
        g.wait_for_function("window.__nfm.map.areTilesLoaded()", timeout=60000)
    except Exception:
        pass
    g.wait_for_timeout(1500)


def purple(g):  # share of the map's picture in FEMA's purple
    return g.evaluate("""() => { const m = window.__nfm.map, c = m.getCanvas(), k = document.createElement('canvas'); k.width = 400; k.height = 300; const x = k.getContext('2d'); m.triggerRepaint();
      return new Promise((ok) => m.once('render', () => { x.drawImage(c, 0, 0, c.width, c.height, 0, 0, 400, 300); const d = x.getImageData(0, 0, 400, 300).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 2] > d[i] + 25 && d[i] > d[i + 1] + 8) n++; ok(Math.round(1000 * n / 120000) / 10); })); }""")


server = subprocess.Popen([sys.executable, os.path.join(root, "build", "serve.py"), args.port], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        todo = args.only.split(",")
        for name, dark in (("fargo", False), ("fargo-dark", True)):
            if "fargo" not in todo:
                continue
            g = page_at(b, "#map=14/46.858/-96.785", dark=dark)
            check(f"{name}: FEMA is not asked before the layer is on", not g.asked)
            before = purple(g)
            switch_on(g)
            check(f"{name}: FEMA's zones are drawn", purple(g) > before + 1, f"{before} -> {purple(g)} % purple, {len(g.asked)} pictures")
            g.screenshot(path=os.path.join(args.out, f"{name}.png"))
            g.mouse.click(560, 560)
            g.wait_for_function("document.querySelector('.by-fema span') && !/asking/.test(document.querySelector('.by-fema span').textContent)")
            check(f"{name}: a click says FEMA's zone first, then ours", g.inner_text(".maplibregl-popup-content").startswith("FEMA"), g.inner_text(".maplibregl-popup-content").replace("\n", " | "))
            g.screenshot(path=os.path.join(args.out, f"{name}-click.png"))
            check(f"{name}: no page errors", not g.errors, g.errors or "")
            g.context.close()
        if "far" in todo:
            g = page_at(b, "#map=11/46.858/-96.785")
            switch_on(g)
            check("zoomed out: said so, FEMA not asked", "Zoom in" in g.inner_text("#fema-state") and not g.asked, g.inner_text("#fema-state"))
            g.evaluate("window.__nfm.map.jumpTo({zoom:13.2})")
            g.wait_for_function("/purple/i.test(document.querySelector('#fema-state').textContent)")
            for _ in range(60):
                if g.asked:
                    break
                g.wait_for_timeout(500)
            check("zoomed in: they come", len(g.asked) > 0, g.inner_text("#fema-state"))
            g.reload(wait_until="domcontentloaded")
            g.wait_for_function("window.__nfm?.map?.isStyleLoaded()")
            check("the choice is remembered", g.is_checked("#lyr-fema") and g.is_visible("#fema-legend"))
            g.context.close()
        if "nomap" in todo:
            g = page_at(b, "#map=13.5/42.3/-117.0")
            switch_on(g)
            g.wait_for_function("document.querySelector('#fema-state').textContent.length > 5")
            check("no FEMA map here: said so", "no digital map" in g.inner_text("#fema-state"), g.inner_text("#fema-state"))
            g.context.close()
        if "down" in todo:
            g = page_at(b, "#map=14/46.858/-96.785", block="**/hazards.fema.gov/**")
            switch_on(g)
            g.wait_for_function("/does not answer/.test(document.querySelector('#fema-state').textContent)")
            check("FEMA down: said so, our map stays", not g.errors, g.inner_text("#fema-state"))
            g.unroute("**/hazards.fema.gov/**")
            g.evaluate("window.__nfm.map.panBy([30, 0], { duration: 0 })")
            g.wait_for_timeout(1500)
            g.wait_for_function("window.__nfmFema.open === 0 && window.__nfm.map.areTilesLoaded()")
            g.wait_for_timeout(1500)
            check("FEMA back: a small move of the map brings the zones", purple(g) > 1 and "does not answer" not in g.inner_text("#fema-state"), f"{purple(g)} % purple, {g.inner_text('#fema-state')}")
            g.context.close()
        if "slow" in todo:
            g = page_at(b, "#map=14/46.858/-96.785", 1920, 1080)
            held = []
            g.route("**/NFHL/MapServer/export**", lambda r: held.append(r))  # FEMA never answers
            g.check("#lyr-fema")
            g.wait_for_timeout(1500)
            a = time.time()
            g.evaluate("window.__nfm.map.jumpTo({center:[-96.79,46.80]})")
            g.wait_for_timeout(300)
            g.wait_for_function("window.__nfm.map.isSourceLoaded('flood') && window.__nfm.map.isSourceLoaded('streams')", timeout=150000)
            check("FEMA slow: our flood tiles and streams are there while it is still silent", g.evaluate("window.__nfmFema.open") > 0, f"{time.time() - a:.1f} s after a jump, {len(held)} questions to FEMA unanswered")
            g.wait_for_function("/Waiting/.test(document.querySelector('#fema-state').textContent)", timeout=90000)
            g.mouse.click(700, 200)
            g.wait_for_selector(".maplibregl-popup-content, #panel-right:not([hidden])", timeout=90000)
            check("FEMA slow: said so, and a click answers", True, g.inner_text("#fema-state"))
            g.wait_for_function("/does not answer/.test(document.querySelector('#fema-state').textContent)", timeout=150000)
            check("FEMA slow: given up after a while", not g.errors, g.inner_text("#fema-state"))
            g.unroute("**/NFHL/MapServer/export**")
            for r in held:
                try:
                    r.abort()
                except Exception:
                    pass
            g.context.close()
        if "phone" in todo:
            g = page_at(b, "#map=14/46.858/-96.785", 390, 844, mobile=True)
            switch_on(g)
            g.evaluate("document.querySelector('#lyr-fema').scrollIntoView()")
            g.wait_for_timeout(300)
            g.screenshot(path=os.path.join(args.out, "phone-1.png"))
            g.click("#btn-panel")
            g.wait_for_timeout(500)
            g.screenshot(path=os.path.join(args.out, "phone-2.png"))
            g.mouse.click(120, 560)
            g.wait_for_function("document.querySelector('.by-fema span') && !/asking/.test(document.querySelector('.by-fema span').textContent)")
            g.wait_for_timeout(600)
            seen = g.evaluate("(() => { const r = document.querySelector('.maplibregl-popup-content').getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && !!e.closest('.maplibregl-popup') && r.left >= 0 && r.right <= innerWidth; })()")
            g.screenshot(path=os.path.join(args.out, "phone-3.png"))
            check("phone: the box with FEMA's zone is in full view", seen, g.inner_text(".maplibregl-popup-content").replace("\n", " | "))
            check("phone: no sideways scroll", g.evaluate("document.documentElement.scrollWidth") <= 390)
            g.context.close()
        if "covered" in todo:  # the box of a click must lie free beside the panels that open with it
            free = """() => { const e = document.querySelector('.maplibregl-popup-content'), r = e?.getBoundingClientRect(); if (!r) return null; let hidden = 0;
              for (const u of [0.03, 0.5, 0.97]) for (const v of [0.06, 0.5, 0.94]) { const q = document.elementFromPoint(r.left + r.width * u, r.top + r.height * v); if (!q || !q.closest('.maplibregl-popup')) hidden++; } return { hidden, left: Math.round(r.left), right: Math.round(r.right), bottom: Math.round(r.bottom) }; }"""
            wet = """([x0, x1, y0, y1]) => (async () => { const m = window.__nfm.map, b = m.getCanvas().getBoundingClientRect(); for (let y = y1; y > y0; y -= 7) for (let x = x1; x > x0; x -= 7) { const q = { x: x - b.left, y: y - b.top }; if (document.elementFromPoint(x, y) !== m.getCanvas() || pickReach(q)) continue;
              const f = await floodAt(m.unproject([q.x, q.y])); if (f?.periods.length) return [x, y]; } return null; })()"""
            for name, w, h, mobile, zones, spots in (("computer", 1280, 800, False, False, [(1040, 1215, 200, 700), (345, 480, 200, 700)]), ("computer with FEMA", 1280, 800, False, True, [(1200, 620), (350, 400)]), ("narrow window", 1024, 768, False, True, [(960, 600)]), ("phone", 390, 844, True, False, [(20, 330, 520, 780)])):
                g = page_at(b, "#map=13/46.848/-96.790", w, h, mobile)
                if zones:
                    switch_on(g)
                for n, spot in enumerate(spots):
                    at = list(spot) if len(spot) == 2 else g.evaluate(wet, list(spot))
                    if not at:
                        check(f"{name}: a flooded place to click was found", False, spot)
                        continue
                    g.mouse.click(*at)
                    g.wait_for_selector(".maplibregl-popup-content")
                    if zones:
                        g.wait_for_function("!/asking/.test(document.querySelector('.by-fema span')?.textContent || 'asking')")
                    g.wait_for_timeout(900)
                    r = g.evaluate(free)
                    check(f"{name}, place {n + 1}: the click box lies free beside the panel", r and r["hidden"] == 0 and r["left"] >= 0 and r["right"] <= w and g.is_visible("#panel-right"), (at, r))
                    g.screenshot(path=os.path.join(args.out, f"covered-{name.replace(' ', '-')}-{n + 1}.png"), timeout=200000)
                    g.click("#close-right")
                    g.evaluate("window.__nfm.map.jumpTo({ center: [-96.790, 46.848], zoom: 13 })")
                    g.wait_for_timeout(1500)
                check(f"{name}: no page errors", not g.errors, g.errors or "")
                g.context.close()
        if "photo" in todo:
            g = page_at(b, "#map=14/46.858/-96.785")
            switch_on(g)
            g.click("#btn-export")
            with g.expect_download() as d:
                g.click("[data-export=png]")
            d.value.save_as(os.path.join(args.out, "export.png"))
            check("the exported picture is there", os.path.getsize(os.path.join(args.out, "export.png")) > 100000)
            g.context.close()
        b.close()
finally:
    server.terminate()
    server.wait()
    home.cleanup()
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
