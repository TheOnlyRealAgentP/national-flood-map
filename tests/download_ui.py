"""The download panel in a browser.

    python tests/download_ui.py --out DIR [--only view,drawn,watershed,largest,empty,down,stop,keyboard,phone]

Then: python tests/download_check.py DIR/*.zip
"""
import argparse
import os
import subprocess
import sys
import tempfile
import time

home = tempfile.TemporaryDirectory(prefix="nfm-dl-")
os.environ.update(PLAYWRIGHT_BROWSERS_PATH=os.path.join(os.path.expanduser("~"), ".cache", "ms-playwright"), HOME=home.name)
from playwright.sync_api import sync_playwright  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--only", default="view,drawn,watershed,largest,empty,down,stop,keyboard,phone")
ap.add_argument("--port", default="8094")
ap.add_argument("--site", default="", help="test this address and not the local copy")
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
bad = 0
FARGO = "#map=13/46.858/-96.785"


def check(name, ok, detail=""):
    global bad
    bad += not ok
    print(("PASS " if ok else "FAIL ") + name + (f"  ({str(detail)[:220]})" if detail != "" else ""), flush=True)


def page_at(b, where, width=1280, height=800, mobile=False, dark=False):
    c = b.new_context(viewport={"width": width, "height": height}, is_mobile=mobile, has_touch=mobile, accept_downloads=True, color_scheme="dark" if dark else "light")
    g = c.new_page()
    g.set_default_timeout(150000)
    g.errors = []
    g.on("pageerror", lambda e: g.errors.append(str(e)[:200]))
    g.goto((args.site or f"http://localhost:{args.port}/?hosted") + where, wait_until="domcontentloaded")
    g.wait_for_function("window.__nfm?.map?.isStyleLoaded() && window.__nfm.map.areTilesLoaded()")
    g.wait_for_timeout(1000)
    return g


def shot(g, name):
    g.screenshot(path=os.path.join(args.out, name + ".png"))


def open_panel(g):
    g.click("#btn-export")
    g.click("[data-export=gis]")
    g.wait_for_selector("#details .get")
    g.wait_for_timeout(400)


def make(g, wait=150000):
    a = time.time()
    g.click("[data-make]")
    g.wait_for_selector(".get-go a[download], .get-go .warn", timeout=wait)
    return round(time.time() - a, 1), " | ".join(g.inner_text(".get-go").split("\n"))


def save(g):
    with g.expect_download() as d:
        g.click(".get-go a[download]")
    p = os.path.join(args.out, d.value.suggested_filename)
    d.value.save_as(p)
    return p


def all_formats(g, *floods):
    for k in ("shp", "geojson", "kml"):
        g.check(f"[value={k}]", force=True)
    for f in floods:
        g.check(f'[name=get-flood][value="{f}"]', force=True)


def draw(g, corners):
    g.click("[data-draw]")
    box = g.evaluate("(()=>{const b=document.querySelector('#map canvas').getBoundingClientRect();return[b.left,b.top,b.width,b.height]})()")
    for x, y in corners:
        g.mouse.click(box[0] + box[2] * x, box[1] + box[3] * y)
        g.wait_for_timeout(450)


server = subprocess.Popen([sys.executable, os.path.join(root, "build", "serve.py"), args.port], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        todo = args.only.split(",")
        if "view" in todo:
            g = page_at(b, FARGO)
            open_panel(g)
            shot(g, "view-1")
            all_formats(g, 2)
            t, said = make(g)
            check("what the map shows: files ready, size named", "Save" in said and "KB" in said, f"{t} s: {said}")
            save(g)
            shot(g, "view-2")
            g.evaluate("window.__nfm.map.panBy([300,0],{duration:0})")
            g.wait_for_selector("[data-make]")
            check("the map moved: the old files are gone", g.query_selector(".get-go a[download]") is None)
            g.evaluate("window.__nfm.map.jumpTo({zoom:7})")
            g.wait_for_timeout(1500)
            check("too large an area cannot be asked for", g.is_disabled("[name=get-area][value=view]") and g.is_disabled("[data-make]") and "Too large" in g.inner_text("#details .get"))
            check("no page errors (view)", not g.errors, g.errors or "")
            g.context.close()
        if "drawn" in todo:
            g = page_at(b, FARGO, dark=True)
            open_panel(g)
            draw(g, [(.35, .2), (.62, .25), (.55, .5), (.66, .8), (.6, .22)])
            check("an outline that crosses itself cannot be taken", g.is_disabled("#draw-bar [data-done]") and "crosses itself" in g.inner_text("#draw-bar"))
            g.click("#draw-bar [data-undo]")
            check("undo takes the last corner away", g.evaluate("window.__nfmGet.get.drawing.length") == 4)
            box = g.query_selector("#map canvas").bounding_box()
            g.mouse.click(box["x"] + box["width"] * .36, box["y"] + box["height"] * .7)
            g.wait_for_timeout(400)
            shot(g, "drawn-1")
            g.click("#draw-bar [data-done]")
            all_formats(g, 2, 25)
            g.check('[name=get-plane][value="1"]', force=True)
            t, said = make(g)
            check("an area with a dent: files ready", "Save" in said, f"{t} s: {said}")
            save(g)
            g.wait_for_timeout(300)
            shot(g, "drawn-2")
            check("no page errors (drawn)", not g.errors, g.errors or "")
            g.context.close()
        for name, huc in (("watershed", "16020101"), ("largest", "08080202")):
            if name not in todo:
                continue
            g = page_at(b, f"#map=9/40.8/-111.1&huc={huc}")
            g.click("#details [data-gis]")
            g.wait_for_timeout(1500)
            check(f"{name}: size of the GeoTIFF is named before", "MB" in g.inner_text("[data-tif]") or "KB" in g.inner_text("[data-tif]"), g.inner_text("[data-tif]"))
            if name == "watershed":
                all_formats(g, 2)
            t, said = make(g)
            check(f"{name}: files ready", "Save" in said, f"{t} s: {said}")
            save(g)
            shot(g, name)
            check(f"no page errors ({name})", not g.errors, g.errors or "")
            g.context.close()
        if "empty" in todo:
            g = page_at(b, FARGO)
            open_panel(g)
            g.uncheck('[name=get-flood][value="100"]', force=True)
            check("no flood chosen: nothing to prepare", g.is_disabled("[data-make]"))
            g.check('[name=get-flood][value="500"]', force=True)
            t, said = make(g)
            check("a flood the map does not have here: said so", "no 500-year flood" in said, said)
            g.context.close()
        if "down" in todo:
            g = page_at(b, "#map=9/40.8/-111.1&huc=16020101")
            g.route("**/cogs/**", lambda r: r.abort())
            g.click("#details [data-gis]")
            t, said = make(g)
            check("the data do not answer: said so, with a second try", "did not answer" in said and "Try again" in said, said)
            g.unroute("**/cogs/**")
            g.route("**/reaches/**", lambda r: r.abort())
            t, said = make(g)
            check("only the streams are missing: files without their table", "Save" in said and "could not be read" in said, said)
            g.context.close()
        if "stop" in todo:
            g = page_at(b, "#map=9/40.8/-111.1&huc=16020101")
            g.route("**/cogs/**", lambda r: (time.sleep(3), r.continue_()))
            g.click("#details [data-gis]")
            g.click("[data-make]")
            g.click("[data-stop]")
            g.wait_for_selector("[data-make]")
            g.wait_for_timeout(5000)
            check("stop stops", g.query_selector(".get-go a[download]") is None and g.query_selector("[data-make]") is not None)
            g.click("#close-right")
            check("no page errors (stop)", not g.errors, g.errors or "")
            g.context.close()
        if "keyboard" in todo:
            g = page_at(b, FARGO)
            open_panel(g)
            g.focus("[data-draw]")
            g.keyboard.press("Enter")
            for key in ("ArrowLeft", "ArrowUp", "ArrowRight"):
                g.keyboard.press(key)
                g.wait_for_timeout(700)
                g.keyboard.press("Enter")
                g.wait_for_timeout(200)
            n = g.evaluate("window.__nfmGet.get.drawing.length")
            g.click("#draw-bar [data-done]")
            check("an area drawn with the keyboard", n == 3 and g.is_checked("[name=get-area][value=drawn]"), n)
            g.context.close()
        if "phone" in todo:
            g = page_at(b, FARGO, 390, 844, mobile=True)
            open_panel(g)
            shot(g, "phone-1")
            draw(g, [(.4, .25), (.72, .22), (.72, .6), (.45, .65)])
            shot(g, "phone-2")
            g.click("#draw-bar [data-done]")
            t, said = make(g)
            check("phone: files ready", "Save" in said, f"{t} s: {said}")
            g.wait_for_timeout(600)
            shot(g, "phone-3")
            check("phone: no sideways scroll", g.evaluate("document.documentElement.scrollWidth") <= 390)
            check("no page errors (phone)", not g.errors, g.errors or "")
            g.context.close()
        b.close()
finally:
    server.terminate()
    server.wait()
    home.cleanup()
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
