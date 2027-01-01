"""Pictures made from the logo in icons/: touch icon, 192 and 512 px icons, and the picture for shared links.

    python build/icons.py            needs Playwright with Chromium, and the internet for the map picture
"""
import os
import subprocess
import sys
import tempfile
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(REPO, "icons")
browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH", os.path.join(os.path.expanduser("~"), ".cache", "ms-playwright"))
tmp = tempfile.TemporaryDirectory(prefix="nfm-icons-")
os.environ.update(HOME=tmp.name, PLAYWRIGHT_BROWSERS_PATH=browsers)
from playwright.sync_api import sync_playwright  # noqa: E402

PORT = 8092
CARD = """
  .topbar, .panel, .fab, .mini-legend, .toast, .loading, .maplibregl-control-container, dialog { display: none !important; }
  .layout { inset: 0 !important; }
  #card { position: fixed; left: 0; top: 0; bottom: 0; width: 560px; z-index: 99; display: flex; flex-direction: column; justify-content: center; padding: 0 70px 0 64px;
    background: linear-gradient(90deg, #fff 0 78%, rgba(255,255,255,0)); font-family: Inter, sans-serif; color: #0b0b0b; }
  #card img { width: 132px; height: 132px; margin: 0 0 26px -10px; }
  #card h1 { font-size: 58px; line-height: 1.05; font-weight: 700; letter-spacing: -.025em; margin: 0 0 20px; }
  #card p { font-size: 27px; line-height: 1.35; color: #3d3b37; margin: 0; width: 400px; }
  #card small { font-size: 21px; color: #1c5cab; margin-top: 26px; font-weight: 600; }"""

srv = subprocess.Popen([sys.executable, os.path.join(REPO, "build", "serve.py"), str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    time.sleep(1.5)
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        page = b.new_page()
        tile = open(os.path.join(ICONS, "tile.svg"), encoding="utf-8").read()
        for name, size in (("apple-touch-icon", 180), ("icon-192", 192), ("icon-512", 512)):
            page.set_viewport_size({"width": size, "height": size})
            page.set_content(f"<style>*{{margin:0}}svg{{display:block;width:{size}px;height:{size}px}}</style>{tile}")
            page.screenshot(path=os.path.join(ICONS, name + ".png"))
        # a real piece of the map: the Weber River at Morgan, Utah
        page = b.new_page(viewport={"width": 1200, "height": 630}, color_scheme="light")
        page.add_init_script("localStorage.setItem('nfm_state', JSON.stringify({ proj: 'mercator', flowCheck: false, huc8: false, theme: 'light', enabled: [2, 5, 10, 25, 50, 100, 500] }))")
        page.goto(f"http://localhost:{PORT}/?hosted#map=13.1/41.047/-111.722", wait_until="domcontentloaded", timeout=90000)
        page.wait_for_function("window.__nfm?.map?.isStyleLoaded()", timeout=120000)
        page.evaluate("(css) => { const s = document.createElement('style'); s.textContent = css; document.head.append(s); const c = document.createElement('div'); c.id = 'card'; c.innerHTML = '<img src=\"icons/icon.svg\" alt=\"\"><h1>National Flood Map</h1><p>Flood areas, cross sections and water levels for US streams</p><small>nationalfloodmap.com</small>'; document.body.append(c); window.__nfm.map.resize(); }", CARD)
        page.wait_for_timeout(1500)
        page.wait_for_function("window.__nfm.map.areTilesLoaded()", timeout=120000)
        page.wait_for_timeout(2500)
        page.screenshot(path=os.path.join(ICONS, "share.png"))
        b.close()
finally:
    srv.terminate()
    srv.wait()
    tmp.cleanup()
for f in sorted(os.listdir(ICONS)):
    print(f, os.path.getsize(os.path.join(ICONS, f)) // 1024, "KB")
