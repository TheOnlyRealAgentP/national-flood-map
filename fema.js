/* FEMA's flood zones beside ours: the National Flood Hazard Layer, drawn by FEMA's own map service in our colors
 * (purple, hatched), from zoom 13 on, as FEMA allows. A click on the map says the zone in words.
 */
'use strict';

const FEMA_ZOOM = 13, seenFema = new Map();
function femaDrawing(ink) {
  const c = [1, 3, 5].map((i) => parseInt(ink.slice(i, i + 2), 16)).concat(255);
  const layer = (id, where, style, width, thin, line = 'esriSLSSolid') => ({ id, source: { type: 'mapLayer', mapLayerId: 28 }, definitionExpression: where,
    drawingInfo: { transparency: 0, showLabels: false, renderer: { type: 'simple', symbol: { type: 'esriSFS', style, color: [...c.slice(0, 3), thin], outline: { type: 'esriSLS', style: line, color: c, width } } } } });
  return [layer(101, "ZONE_SUBTY LIKE '%FLOODWAY%'", 'esriSFSDiagonalCross', 1.5, 110),
    layer(102, "SFHA_TF = 'T' AND (ZONE_SUBTY IS NULL OR ZONE_SUBTY NOT LIKE '%FLOODWAY%')", 'esriSFSForwardDiagonal', 1.5, 170),
    layer(103, "FLD_ZONE = 'X' AND ZONE_SUBTY LIKE '0.2 PCT%'", 'esriSFSNull', 1, 0, 'esriSLSDash')];
}
/* MapLibre loads a limited number of pictures at a time and shares that number among all layers. FEMA's service can be
 * slow, and our own flood tiles must never wait for it: so the number is raised, and FEMA gets six places and 25 seconds. */
maplibregl.setMaxParallelImageRequests(64);
const fema = { running: 0, line: [], open: 0, slow: false, failed: false, timer: null, round: 0 };
const femaTiles = () => [`fema://${femaColor().slice(1)}-${fema.round}/{z}/{x}/{y}`];
const place = () => new Promise((go) => { if (fema.running < 6) { fema.running++; go(); } else fema.line.push(go); });
const leave = () => { const next = fema.line.shift(); if (next) next(); else fema.running--; };
function waiting(n) {
  fema.open += n;
  if (fema.open && !fema.timer) fema.timer = setTimeout(() => { fema.slow = true; femaState(); }, 5000);
  if (!fema.open) { clearTimeout(fema.timer); fema.timer = null; if (fema.slow) { fema.slow = false; femaState(); } }
}
maplibregl.addProtocol('fema', async ({ url }, abort) => {
  const [, ink, z, x, y] = url.match(/^fema:\/\/(\w+)-\d+\/(\d+)\/(\d+)\/(\d+)/), side = 40075016.68557849 / 2 ** z, west = x * side - 20037508.342789244, north = 20037508.342789244 - y * side;
  waiting(1); await place();
  const stop = new AbortController(), late = setTimeout(() => stop.abort(), 25000), off = () => stop.abort(); abort.signal.addEventListener('abort', off);
  try {
    if (abort.signal.aborted) throw new DOMException('no longer needed', 'AbortError');
    // 95 dots an inch keeps zoom 13 just inside the scale at which FEMA draws its zones
    const r = await fetch(`${NFHL}/export?bbox=${[west, north - side, west + side, north].map((v) => v.toFixed(2)).join()}&bboxSR=3857&imageSR=3857&size=512,512&dpi=95&format=png32&transparent=true&f=image&dynamicLayers=${encodeURIComponent(JSON.stringify(femaDrawing(`#${ink}`)))}`, { signal: stop.signal });
    if (!r.ok || !/^image/.test(r.headers.get('content-type') || '')) throw new Error(`FEMA answered ${r.status}`);
    return { data: await r.arrayBuffer() };
  } catch (e) {
    if (!abort.signal.aborted && !fema.failed) { fema.failed = true; femaState(); }
    throw e;
  } finally { clearTimeout(late); abort.signal.removeEventListener('abort', off); leave(); waiting(-1); }
});
window.nfmFema = {
  sources: () => ({ fema: { type: 'raster', tileSize: 512, minzoom: FEMA_ZOOM, maxzoom: 17, tiles: femaTiles(),
    attribution: 'Flood zones: <a href="https://www.fema.gov/flood-maps/national-flood-hazard-layer" target="_blank" rel="noopener">FEMA NFHL</a>' } }),
  layers: () => [{ id: 'fema', type: 'raster', source: 'fema', minzoom: FEMA_ZOOM, layout: { visibility: state.fema ? 'visible' : 'none' }, paint: { 'raster-opacity': 0.85, 'raster-fade-duration': 0 } }],
};

const askFema = (layer, [lon, lat], more) => ask(`${NFHL}/${layer}/query?geometry=${lon.toFixed(6)},${lat.toFixed(6)}&geometryType=esriGeometryPoint&inSR=4326&returnGeometry=false&f=json&${more}`, (r) => r.json(), { timeout: 20000, tries: 2 })
  .then((d) => { if (d.error) throw new Error(d.error.message || 'FEMA'); return d; });
/** Does FEMA have a digital map here? Asked once for each square of about 3 miles. */
function femaCovers([lon, lat]) {
  const key = `${Math.round(lon * 20)}/${Math.round(lat * 20)}`;
  if (!seenFema.has(key)) { const p = askFema(0, [lon, lat], 'returnCountOnly=true').then((d) => d.count > 0); seenFema.set(key, p); p.catch(() => seenFema.delete(key)); }
  return seenFema.get(key);
}
/** FEMA's zone at a point in words. */
async function femaZone(p) {
  const d = await askFema(28, p, 'outFields=FLD_ZONE,ZONE_SUBTY,SFHA_TF,STATIC_BFE,DEPTH,V_DATUM,LEN_UNIT');
  const a = d.features.map((f) => f.attributes).sort((x, y) => (y.SFHA_TF === 'T') - (x.SFHA_TF === 'T'))[0];
  if (!a) return 'no digital map here. That does not mean safe.';
  const sub = a.ZONE_SUBTY || '', metric = inMetres(a.LEN_UNIT), len = (v) => `${num(metric ? v : v * 0.3048)} ${section.unit}`;
  if (a.SFHA_TF === 'T') return `Zone ${a.FLD_ZONE}, the 1% (100-year) flood${/FLOODWAY/.test(sub) ? ', inside the floodway' : ''}.${a.STATIC_BFE > -1000 ? ` Level ${len(a.STATIC_BFE)} ${a.V_DATUM || ''}.` : ''}${a.DEPTH > 0 ? ` Depth ${len(a.DEPTH)}.` : ''}`;
  if (/^0\.2 PCT/.test(sub)) return 'the 0.2% (500-year) flood, outside the 1% zone.';
  if (/LEVEE/.test(sub)) return 'lower risk because of a levee.';
  return a.FLD_ZONE === 'D' ? 'Zone D, hazard not studied.' : a.FLD_ZONE === 'X' ? 'outside its flood zones. Floods can still happen there.' : `Zone ${a.FLD_ZONE}.`;
}
window.nfmFemaZone = femaZone;
window.__nfmFema = fema;

async function femaState() {
  window.nfmBesideNote?.(); // side by side shows FEMA without the layer being on
  const el = $('#fema-state'); $('#fema-legend').hidden = !state.fema; if (!state.fema || !map) return;
  if (map.getZoom() < FEMA_ZOOM) { el.textContent = 'Zoom in closer to see them.'; return; }
  const c = map.getCenter(), turn = femaState.turn = (femaState.turn || 0) + 1;
  let here = true; if (!fema.slow && !fema.failed) try { here = await femaCovers([c.lng, c.lat]); } catch { fema.failed = true; }
  if (turn !== femaState.turn) return;
  el.textContent = fema.failed ? 'FEMA’s map service does not answer right now. Move the map to try again.' : fema.slow ? 'Waiting for FEMA’s map service…'
    : here ? 'No purple does not mean safe: FEMA may show no flood zone there, or have no digital map.' : 'FEMA has no digital map in the middle of this view. That does not mean safe.';
}
window.nfmFemaChanged = femaState;
window.nfmFemaReady = () => {
  let wait = null; map.on('moveend', () => {
    clearTimeout(wait); wait = setTimeout(femaState, 600); if (!fema.failed) return;
    // MapLibre does not ask again for a picture that failed: a new address makes it
    fema.failed = false; fema.round++; for (const m of [map, window.__nfmTools?.beside.map]) m?.getSource('fema')?.setTiles(femaTiles());
  });
  femaState();
};
