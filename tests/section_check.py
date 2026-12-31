"""Browser checks for the cross-section tool, against the published data and the live services.

    python tests/section_check.py [--out DIR] [--only wide,phone,...]

Chromium runs with a temporary HOME, so nothing is left in the user's folders. Pictures and one
of each export file go to DIR; tests/export_check.py reads the files with other programs.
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


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


OUT = arg("--out", os.path.join(tmp.name, "out"))
ONLY = set(arg("--only", "").split(",")) - {""}
os.makedirs(OUT, exist_ok=True)
PORT = 8093
srv = subprocess.Popen([sys.executable, os.path.join(REPO, "build", "serve.py"), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
URL = f"http://localhost:{PORT}/?hosted"
MORGAN = "#map=13.6/41.0452/-111.69"
# a line across the gravel pit south of the Weber River at Uintah, Utah, and the river north of it
PIT = "#map=14/41.134/-111.903&xs=-111.904200,41.130050,-111.902000,41.137500,1,0.64,,16020102,5,Uintah%20pit"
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


def tiles(page):
    page.wait_for_function("window.__nfm?.map?.isStyleLoaded() && window.__nfm.map.areTilesLoaded()", timeout=90000)
    page.wait_for_timeout(1500)


def cur(page, what):
    return page.evaluate(f"(() => {{ const s = window.__nfmSection.section.cur; return s && ({what}); }})()")


def settled(page, state="ready"):
    page.wait_for_function(f"window.__nfmSection.section.cur?.state === '{state}'", timeout=200000)
    if state == "ready":
        page.wait_for_function("window.__nfmSection.section.cur?.fema", timeout=180000)
        try:  # the survey date is a bonus; the page does without it when USGS does not answer
            page.wait_for_function("window.__nfmSection.section.cur?.source", timeout=60000)
        except Exception:
            print("  USGS did not say when the ground was surveyed")
    page.wait_for_timeout(900)


def stream(page, name):
    """A place on screen where the stream with this name, or this reach number, can be clicked."""
    return page.evaluate("""(name) => { const m = window.__nfm.map, W = innerWidth, box = m.getCanvas().getBoundingClientRect();
        for (const f of m.queryRenderedFeatures({layers: ['streams']}).filter((f) => f.properties.n === name || f.properties.id === name)) for (const l of f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates) for (let i = 1; i < l.length; i++) {
          const s = m.project([(l[i][0] + l[i-1][0]) / 2, (l[i][1] + l[i-1][1]) / 2]);
          const x = s.x + box.left, y = s.y + box.top, el = document.elementFromPoint(x, y);
          if (x > 60 && x < W - 90 && y > 170 && y < innerHeight - 90 && el === m.getCanvas()) return {x, y}; } return null; }""", name)


def whole(page, name):
    """A long page in parts: Chromium repeats a picture after 8,192 pixels."""
    height, width = page.evaluate("document.documentElement.scrollHeight"), page.viewport_size["width"]
    for k, y in enumerate(range(0, height, 6000)):
        page.screenshot(path=os.path.join(OUT, f"{name}-{k + 1}.png"), full_page=True, clip={"x": 0, "y": y, "width": width, "height": min(6000, height - y)})


def fits(page, name, width):
    check(f"{name}: no horizontal scroll", page.evaluate("document.documentElement.scrollWidth") <= width)


try:
    time.sleep(1.5)
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])

        def visit(where, w=1440, h=900, mobile=False, block=None):
            ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=mobile, has_touch=mobile, device_scale_factor=2 if mobile else 1, accept_downloads=True)
            page = ctx.new_page()
            page.errors = []
            # MapLibre 5.6 now and then loses one frame on a long flight (PLAN.md, "Known"); everything else counts
            page.on("pageerror", lambda e: print("  note: MapLibre lost a frame") if "_updateRetainedTiles" in (e.stack or "") else page.errors.append(str(e)))
            page.blocked = [block] if block else []
            page.route("**/*", lambda r: r.abort() if any(x and x in r.request.url for x in page.blocked) else r.continue_())
            page.goto(URL + where, wait_until="domcontentloaded")
            tiles(page)
            return page

        def click_weber(page):
            page.click("#btn-section")
            at = stream(page, "Weber River")
            assert at, "the Weber River is not on screen"
            page.mouse.click(at["x"], at["y"])
            page.wait_for_selector("#dock:not([hidden])", timeout=20000)

        def want(name):
            return not ONLY or name in ONLY

        if want("wide"):
            page = visit("#map=14.2/41.0475/-111.7045")
            click_weber(page)
            settled(page)
            s = cur(page, "{ len: s.st.at(-1), n: s.st.length, z: s.z, pts: s.pts, levels: s.levels, flow: s.flow, stream: s.stream, fema: s.fema, source: s.source, name: s.name, at: s.at }")
            check("section made from a click on a stream", s["n"] > 20 and s["name"] == "Weber River" and s["flow"] == 1, f"{s['len']:.0f} m, {s['n']} points")
            i = s["n"] // 3
            q = ground(*s["pts"][i])
            print("SKIP ground against the USGS point service (it did not answer)") if q is None else check("ground agrees with the USGS point service within 0.3 m", abs(q - s["z"][i]) < 0.3, f"{s['z'][i]:.2f} / {q:.2f} m")
            check("ground source has cell size and survey date", s["source"] and s["source"]["res"] <= 10 and s["source"]["from"], json.dumps(s["source"]))
            check("FEMA levels near the section, in NAVD88", s["fema"]["near"] and s["fema"]["near"][0]["datum"] == "NAVD88", "; ".join(f"{f['letter']} {f['level'] / 0.3048:.1f} ft {f['d']:.0f} m {f['where']}" for f in s["fema"]["near"]))
            ours = page.evaluate("(() => { const o = ourLevels(window.__nfmSection.section.cur); return { from: o.from, why: o.why, rows: o.rows.map((r) => [r.p, r.level]) }; })()")
            given = [v for _, v in ours["rows"] if v is not None and v == v]
            check("levels come from the model's stages", ours["from"] == "stages" and (ours["why"] or len(given) > 3), json.dumps(ours)[:160])
            check("the flow check is in the panel", "gauge" in page.inner_text("[data-flow]").lower(), page.inner_text("[data-flow]")[:160])
            check("given levels never fall", all(a <= c for a, c in zip(given, given[1:])), str([round(v / 0.3048, 1) for v in given]))
            ok = page.evaluate("""() => { const m = window.__nfm.map, d = document.querySelector('#dock').getBoundingClientRect(), c = m.getCanvas().getBoundingClientRect(), s = window.__nfmSection.section.cur;
                return [s.a, s.b].every((p) => { const q = m.project(p); return q.y + c.top < d.top && q.x + c.left > 340; }); }""")
            check("both ends of the line are in view beside the panels", ok)
            # pointing at the profile shows the place on the map, and the other way round
            box = page.locator(".xs-chart > svg").bounding_box()
            page.mouse.move(box["x"] + box["width"] * 0.5, box["y"] + 60)
            page.wait_for_timeout(300)
            dot = page.evaluate("window.__nfm.map.getSource('xs-dot').serialize().data.geometry?.coordinates")
            check("pointing at the profile marks the map", dot and "Station" in page.inner_text(".xs-at"), page.inner_text(".xs-at"))
            mid = page.evaluate("""() => { const m = window.__nfm.map, c = m.getCanvas().getBoundingClientRect(), s = window.__nfmSection.section.cur, q = m.project(s.pts[Math.floor(s.pts.length * 0.4)]); return [q.x + c.left, q.y + c.top]; }""")
            page.mouse.move(*mid)
            page.wait_for_timeout(300)
            check("pointing at the line marks the profile", abs((cur(page, "s.point") or -99) - s["n"] * 0.4) < s["n"] * 0.08, f"{cur(page, 's.point')} of {s['n']}")
            page.mouse.move(mid[0] + 45, mid[1])
            page.wait_for_timeout(300)
            check("no box covers the name of the section", page.locator(".maplibregl-popup").count() == 0)
            page.mouse.move(*mid)
            page.wait_for_timeout(300)
            page.screenshot(path=os.path.join(OUT, "section-wide.png"))
            # name, second section drawn from the right bank to the left, list
            page.fill("#xs-name", "Bridge site A")
            page.evaluate("document.activeElement.blur()")
            ends = [[q + d * (2 if k else 1) * 0 for k, q in enumerate(e)] for e, d in ((s["pts"][-1], 0), (s["pts"][0], 0))]
            page.evaluate("window.__nfm.map.panBy([-160, 0], {duration: 0})")
            tiles(page)
            pts = page.evaluate("""(e) => { const m = window.__nfm.map, c = m.getCanvas().getBoundingClientRect(); return e.map((p) => { const q = m.project(p); return [q.x + c.left, q.y + c.top]; }); }""", ends)
            page.click("[data-new]")
            for x, y in pts:  # 70 px beside the first section, right bank first
                page.mouse.click(x + 40, y - 12)
                page.wait_for_timeout(400)
            settled(page)
            t = cur(page, "{ a: s.a, b: s.b, flow: s.flow, n: window.__nfmSection.section.list.length, name: s.name }")
            near = lambda u, v: abs(u[0] - v[0]) + abs(u[1] - v[1])
            check("a line drawn from right to left is turned to look downstream", t["n"] == 2 and t["flow"] == 1 and near(t["a"], s["pts"][0]) < near(t["a"], s["pts"][-1]), json.dumps({k: t[k] for k in ("n", "flow", "name")}))
            page.click("[data-flip]")
            settled(page)
            check("flip says which way one looks", "upstream" in page.inner_text(".xs-facing").lower())
            page.click("[data-flip]")
            settled(page)
            # drag one end
            before = cur(page, "s.st.at(-1)")
            h = page.locator(".xs-end").first.bounding_box()
            page.mouse.move(h["x"] + 11, h["y"] + 11)
            page.mouse.down()
            page.mouse.move(h["x"] + 11, h["y"] - 40, steps=6)
            page.mouse.up()
            settled(page)
            check("dragging an end measures again", abs(cur(page, "s.st.at(-1)") - before) > 5, f"{before:.0f} -> {cur(page, 's.st.at(-1)'):.0f} m")
            page.screenshot(path=os.path.join(OUT, "section-two.png"))
            # files
            page.click(".xs-tabs [data-id]:first-child")
            settled(page)
            for kind in ("csv", "svg", "png", "dxfp", "dxf", "ras"):
                page.click("[data-files]")
                with page.expect_download(timeout=60000) as d:
                    page.click(f"[data-get={kind}]")
                d.value.save_as(os.path.join(OUT, d.value.suggested_filename))
                check(f"download {kind}", os.path.getsize(os.path.join(OUT, d.value.suggested_filename)) > 500, d.value.suggested_filename)
            with open(os.path.join(OUT, "expected.json"), "w") as f:
                json.dump(page.evaluate("window.__nfmSection.section.list.map((s) => ({ name: s.name, st: s.st, z: s.z, pts: s.pts, mask: s.mask, flow: s.flow, levels: s.levels, fema: s.fema.near }))"), f)
            # units, theme, link
            page.click("[data-unit]")
            check("metric switch", " m " in page.inner_text(".dock-body") + " " and "m NAVD88" in page.inner_text(".xs-side"))
            page.click("[data-unit]")
            page.click("#btn-theme"); page.click("#btn-theme")
            page.wait_for_timeout(2500)
            check("lines stay on the map after a change of theme", page.evaluate("window.__nfm.map.queryRenderedFeatures({layers: ['xs']}).length") > 0)
            page.screenshot(path=os.path.join(OUT, "section-dark.png"))
            link = page.evaluate("location.hash")
            check("no page errors (wide)", not page.errors, "; ".join(page.errors[:2]))
            page.context.close()
            page = visit(link)
            settled(page)
            check("a link brings the sections back", [q for q in page.evaluate("window.__nfmSection.section.list.map((s) => s.name)")] == ["Bridge site A", "Weber River"], link[:120])
            check("no page errors (link)", not page.errors, "; ".join(page.errors[:2]))
            page.context.close()

        if want("ras"):
            # three sections of one river, one of them long enough to need thinning
            page = visit(MORGAN)
            for left, right in (([-111.6935, 41.0375], [-111.6700, 41.0530]), ([-111.7085, 41.0520], [-111.7068, 41.0565]), ([-111.7030, 41.0480], [-111.7010, 41.0535])):
                page.evaluate("([a, b]) => { window.__nfmSection.addLine(a, b); }", [left, right])
                settled(page)
            check("three sections know the direction of flow", page.evaluate("window.__nfmSection.section.list.every((s) => s.flow === 1)"), str(page.evaluate("window.__nfmSection.section.list.map((s) => [s.name, s.st.length])")))
            page.click("[data-files]")
            with page.expect_download(timeout=60000) as d:
                page.click("[data-get=ras]")
            os.makedirs(os.path.join(OUT, "ras3"), exist_ok=True)
            d.value.save_as(os.path.join(OUT, "ras3", d.value.suggested_filename))
            with open(os.path.join(OUT, "ras3", "expected.json"), "w") as f:
                json.dump(page.evaluate("window.__nfmSection.section.list.map((s) => ({ name: s.name, st: s.st, z: s.z, pts: s.pts, river: s.river }))"), f)
            page.screenshot(path=os.path.join(OUT, "section-three.png"))
            check("no page errors (three sections)", not page.errors, "; ".join(page.errors[:2]))
            page.context.close()

        if want("pit"):
            page = visit(PIT)
            settled(page)
            low = cur(page, "s.low.filter(Boolean).length / s.low.length")
            check("the gravel pit at Uintah is marked", low > 0.2, f"{low:.0%} of the line")
            check("the panel explains it", "Gravel pits" in page.inner_text(".xs-side"))
            page.screenshot(path=os.path.join(OUT, "section-pit.png"))
            check("no page errors (pit)", not page.errors, "; ".join(page.errors[:2]))
            page.context.close()

        for name, w, h in (("tablet", 1000, 700), ("phone", 390, 844)):
            if want(name):
                page = visit(MORGAN, w, h, True)
                click_weber(page)
                settled(page)
                fits(page, name, w)
                page.screenshot(path=os.path.join(OUT, f"section-{name}.png"))
                if name == "phone":
                    check("phone: the legend is out of the way", not page.is_visible("#mini-legend"))
                    page.evaluate("document.querySelector('.dock-body').scrollTo(0, 330)")
                    page.wait_for_timeout(300)
                    page.screenshot(path=os.path.join(OUT, "section-phone-table.png"))
                    check("phone: the table fits", page.evaluate("[...document.querySelectorAll('.xs-side *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 1)"))
                check(f"no page errors ({name})", not page.errors, "; ".join(page.errors[:2]))
                page.context.close()

        if want("problems"):
            page = visit("#map=9/33.2/-96.9")
            for number, words in (("1278534", "smaller than the 100-year flow"), ("15259072", "may be too small or missing here")):
                page.fill("#search", number)
                page.wait_for_selector("#search-results .res", timeout=30000)
                page.click("#search-results .res")
                try:
                    page.wait_for_function(f"document.querySelector('#details')?.innerText.includes({json.dumps(words)})", timeout=120000)
                    ok = True
                except Exception:
                    ok = False
                check(f"the stream panel warns: {words}", ok, page.inner_text("#details")[:80].replace("\n", " "))
                page.screenshot(path=os.path.join(OUT, f"problem-{number}.png"))
            check("no page errors (problems)", not page.errors, "; ".join(page.errors[:2]))
            page.context.close()

        if want("flows"):
            page = visit("#map=10.4/46.85/-96.80")
            page.wait_for_function("FLOW.byReach && marked.size > 0", timeout=30000)
            page.wait_for_timeout(1500)
            page.screenshot(path=os.path.join(OUT, "flows-map.png"))
            check("streams with flows that do not fit are marked", page.evaluate("marked.size") > 5, f"{page.evaluate('marked.size')} reaches in view")
            at = stream(page, 6667867)
            page.mouse.click(at["x"], at["y"])
            page.wait_for_timeout(1200)
            text = page.inner_text("[data-flow]")
            check("the stream panel names the gauge and the ratio", "05054000" in text and "37%" in text and "too small" in text, text[:200])
            page.screenshot(path=os.path.join(OUT, "flows-reach.png"))
            page.click("#btn-units")
            check("one switch turns the whole page metric", "m³/s" in page.inner_text("#details") and "ft³/s" not in page.inner_text("#details") and page.evaluate("window.__nfmSection.section.unit") == "m")
            page.click("#btn-units")
            page.click("#lyr-flow")
            page.wait_for_timeout(400)
            check("the marks can be switched off", page.evaluate("window.__nfm.map.getLayoutProperty('flow-low', 'visibility')") == "none")
            page.goto(f"http://localhost:{PORT}/validation.html")
            page.wait_for_selector("#usa a", timeout=20000)
            page.wait_for_timeout(800)
            check("the validation page draws its map and tables", page.locator("#usa a").count() > 3000 and page.locator(".cmp").count() >= 6, f"{page.locator('#usa a').count()} gauges, {page.locator('.cmp').count()} tables")
            check("the validation page has everything once", page.locator("h1").count() == 1 and page.locator("#usa svg").count() == 1)
            whole(page, "validation")
            page.set_viewport_size({"width": 390, "height": 844})
            fits(page, "validation on a phone", 390)
            page.screenshot(path=os.path.join(OUT, "validation-phone.png"))
            check("no page errors (flows)", not page.errors, "; ".join(page.errors[:2]))
            page.context.close()

        if want("failures"):
            page = visit(MORGAN)
            page.blocked = ["3DEPElevation", "hazards.fema.gov"]
            click_weber(page)
            settled(page, "failed")
            page.wait_for_timeout(2500)
            text = page.inner_text("#dock")
            check("USGS down: said so, coarse preview, no levels, no files", "did not answer" in text and cur(page, "s.rough") and "our estimate: about" not in text.lower() and page.is_disabled("[data-files]") and "dry" not in page.inner_text(".xs-chart"))
            page.screenshot(path=os.path.join(OUT, "section-usgs-down.png"))
            page.blocked.append("photon.komoot.io")
            page.fill("#search", "weber")
            page.wait_for_selector("#search-results .res", timeout=20000)
            check("place service down: rivers and watersheds are still found", "Weber River" in page.inner_text("#search-results"))
            page.fill("#search", "")
            page.keyboard.press("Escape")
            page.blocked = ["hazards.fema.gov"]
            page.click("[data-again]")
            page.wait_for_function("window.__nfmSection.section.cur?.state === 'ready' && window.__nfmSection.section.cur.fema", timeout=200000)
            page.wait_for_timeout(500)
            check("try again works; FEMA down: said so", "FEMA’s map service did not answer" in page.inner_text("#dock"))
            page.context.close()

        if want("keyboard"):
            page = visit(MORGAN)
            at = stream(page, "Weber River")
            page.evaluate("""(p) => { const m = window.__nfm.map, c = m.getCanvas().getBoundingClientRect(); m.jumpTo({center: m.unproject([p.x - c.left, p.y - c.top])}); }""", at)
            tiles(page)
            page.focus("#btn-section")
            page.keyboard.press("Enter")
            page.wait_for_timeout(300)
            page.keyboard.press("Enter")
            settled(page)
            page.focus(".xs-chart > svg")
            page.keyboard.press("ArrowRight")
            check("keyboard only: section made and read", cur(page, "s.name") == "Weber River" and "Station" in page.inner_text(".xs-at"), page.inner_text(".xs-at"))
            check("no page errors (keyboard)", not page.errors, "; ".join(page.errors[:2]))
            page.context.close()
        b.close()
finally:
    srv.terminate()
    srv.wait()
    tmp.cleanup()
print("all passed" if not bad else f"{bad} failed")
sys.exit(bool(bad))
