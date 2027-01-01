/* National Flood Map -- MapLibre GL JS 5 + PMTiles, no build step.
 *
 * Data:
 *   flood.pmtiles    raster, 8-bit PNG tiles; pixel value = bit mask of flooded return periods
 *                    (bit 0 = 2 yr ... bit 6 = 500 yr, bit 7 = 1000 yr). Colored in the browser.
 *   streams.pmtiles  vector, layer "streams": NWM reaches with discharge and flooded area per period
 *   data/huc8.pmtiles, data/catalog.json, data/stats.json, data/search/*.json  (served with the site)
 */
'use strict';

// a local copy reads dist/; add ?hosted to use the published data instead
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname) && !new URLSearchParams(location.search).has('hosted');
const CONFIG = {
  // big files: Hugging Face dataset (resolve/main serves range requests with CORS)
  dataBase: LOCAL ? new URL('dist/', location.href).href
                  : 'https://huggingface.co/datasets/TheOnlyRealAgentP/national-flood-map-data/resolve/main/',
  // stage of each reach at each flood, one small file per watershed (build/stages.py)
  stages: new URL('data/stages/', location.href).href,
  hfPage: 'https://huggingface.co/datasets/TheOnlyRealAgentP/national-flood-map-data',
  site: new URL('./', location.href).href,
  // THE SWITCH: true hatches the 500-year flood where its flow is not to be relied on (unsure.js). ?hatch shows it without the switch.
  hatch500: false || new URLSearchParams(location.search).has('hatch'),
};

const PERIODS = [2, 5, 10, 25, 50, 100, 500];
const CHANCE = { 2: '50%', 5: '20%', 10: '10%', 25: '4%', 50: '2%', 100: '1%', 500: '0.2%' };
const DESC = {
  2: 'Reached about every other year. Close to the land along the channel.',
  5: 'A common high-water event, about once every five years on average.',
  10: 'A 10% chance in any year; about two in three over a 10-year span.',
  25: 'A 4% chance in any year; roughly a one-in-three chance over 10 years.',
  50: 'A 2% chance in any year; larger floods reach well beyond the channel.',
  100: 'A 1% chance in any year, the same odds as FEMA’s “base flood” (about one in four over a 30-year mortgage).',
  500: 'A 0.2% chance in any year: a rare, extreme flood. Mapped only where the LP-III method was used.',
};
// Ordinal blue ramp; the most frequent flood gets the strongest contrast against the basemap.
// Validated (dataviz validateOrdinal) against the basemap land color: every step clears 2:1,
// lightness is monotone and single-hue. Seven classes in one hue cannot reach the 0.06 adjacent
// lightness gap (best possible is 0.047), so the exact periods at any point are also given by
// the click readout, the per-period toggles and single-period mode.
const RAMP = {
  light: ['#0d366b', '#104281', '#184f95', '#1c5cab', '#256abf', '#3987e5', '#6da7ec'],
  dark:  ['#86b6ef', '#6da7ec', '#5598e7', '#3987e5', '#2a78d6', '#256abf', '#184f95'],
};
const SINGLE = { light: '#1c5cab', dark: '#86b6ef' };
// Zoomed-out view: watersheds shaded by the percent of their area in the 100-year floodplain
// (sequential blue; the lightest step means "near zero" and recedes toward the surface).
const SHARE_BREAKS = [1, 2.5, 5, 10, 20];
const SHARE = {
  light: ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#1c5cab', '#0d366b'],
  dark:  ['#104281', '#1c5cab', '#2a78d6', '#5598e7', '#86b6ef', '#cde2fb'],
};
const SHARE_LABELS = ['< 1%', '1–2.5%', '2.5–5%', '5–10%', '10–20%', '≥ 20%'];
const HANDOFF_ZOOM = 6.5; // below: watershed shading; above: the flood raster
const STATUS = {
  mapped: { label: 'Mapped', color: '#2a78d6' },
  dry:    { label: 'Run, no discharge', color: '#eb6834' },
  notrun: { label: 'Not run (HAND available)', color: '#6250d6' },
  nohand: { label: 'No NOAA HAND', color: '#9a9890' },
};

const state = {
  mode: 'stacked',            // stacked | single
  enabled: new Set(PERIODS),  // stacked mode
  single: 100,                // single mode
  opacity: 0.85,
  base: 'map',
  proj: 'globe',
  theme: 'auto',
  streams: true,
  huc8: true,
  coverage: false,
  terrain: false,
  leftCollapsed: false,
  selectedHuc: null,
  selectedReach: null,
  highlightName: null,
  unit: 'ft',                 // ft: US units | m: metric
  fema: false,                // FEMA's flood zones over ours
  flowCheck: true,            // mark streams whose flow does not fit a gauge
  redraw: null,               // draws the open details panel again
};

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const store = {
  get(k, d) { try { const v = localStorage.getItem('nfm_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('nfm_' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const fmt = (n, d = 0) => n == null || Number.isNaN(n) ? '–' : Number(n).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
const fmtSig = (n) => n == null || Number.isNaN(n) ? '–' : n === 0 ? '0' : (Math.abs(n) >= 100 ? fmt(n, 0) : Math.abs(n) >= 10 ? fmt(n, 1) : fmt(n, 2));
// One unit setting for the whole page, US units first. Data are metric; these turn them into text.
const CFS = 35.3147;
const isUS = () => state.unit !== 'm';
const flowUnit = () => (isUS() ? 'ft³/s' : 'm³/s'), flowIn = (cms) => (cms == null ? null : isUS() ? cms * CFS : cms);
const areaUnit = () => (isUS() ? 'mi²' : 'km²'), areaIn = (km2) => (km2 == null ? null : isUS() ? km2 * 0.386102 : km2);
const lengthUnit = () => (isUS() ? 'mi' : 'km'), lengthIn = (km) => (km == null ? null : isUS() ? km * 0.621371 : km);
const uFlow = (cms) => (cms == null ? '–' : `${isUS() ? fmt(cms * CFS, cms * CFS < 10 ? 1 : 0) : fmtSig(cms)} ${flowUnit()}`);
const uArea = (km2, d = 0) => (km2 == null ? '–' : `${fmt(areaIn(km2), d)} ${areaUnit()}`);
const uLength = (km, d = 0) => (km == null ? '–' : `${fmt(lengthIn(km), d)} ${lengthUnit()}`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim();

function isDark() {
  if (state.theme === 'dark') return true;
  if (state.theme === 'light') return false;
  return matchMedia('(prefers-color-scheme: dark)').matches;
}
function themeKey() { return isDark() ? 'dark' : 'light'; }

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

/* ------------------------------------------------------------------ data */
let CATALOG = [], BY_HUC = new Map(), STATS = null, META = null;

async function loadJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

/* ------------------------------------------------------------------ flood tiles */
const pmProtocol = new pmtiles.Protocol();
maplibregl.addProtocol('pmtiles', pmProtocol.tile);
const floodPM = new pmtiles.PMTiles(CONFIG.dataBase + 'flood.pmtiles');
const valueCache = new Map(); // "z/x/y" -> Uint8Array(65536) | null
const CACHE_MAX = 800;
let floodVersion = 0;
let LUT = new Uint8ClampedArray(256 * 4);
let EMPTY_PNG = null;

function hexRgb(h) { return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); }

function rebuildLut() {
  const lut = new Uint8ClampedArray(256 * 4);
  const ramp = RAMP[themeKey()];
  for (let v = 1; v < 256; v++) {
    let col = null;
    if (state.mode === 'single') {
      const b = PERIODS.indexOf(state.single);
      if (v >> b & 1) col = SINGLE[themeKey()];
    } else {
      for (let b = 0; b < PERIODS.length; b++) {
        if ((v >> b & 1) && state.enabled.has(PERIODS[b])) { col = ramp[b]; break; }
      }
    }
    if (col) { const [r, g, bl] = hexRgb(col); lut.set([r, g, bl, 255], v * 4); }
  }
  LUT = lut;
}

/** Colors for one flood alone. */
function lutOf(bit) {
  const lut = new Uint8ClampedArray(256 * 4), c = hexRgb(SINGLE[themeKey()]);
  for (let v = 1; v < 256; v++) if (v >> bit & 1) lut.set([...c, 255], v * 4);
  return lut;
}

async function emptyPng() {
  if (!EMPTY_PNG) {
    const c = new OffscreenCanvas(1, 1);
    c.getContext('2d').clearRect(0, 0, 1, 1); // convertToBlob needs a context
    EMPTY_PNG =await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
  }
  return EMPTY_PNG;
}

async function tileValues(z, x, y, signal) {
  const key = `${z}/${x}/${y}`;
  if (valueCache.has(key)) {
    const v = valueCache.get(key); valueCache.delete(key); valueCache.set(key, v); return v;
  }
  const res = await floodPM.getZxy(z, x, y, signal);
  let vals = null;
  if (res && res.data && res.data.byteLength) {
    const bmp = await createImageBitmap(new Blob([res.data], { type: 'image/png' }),
      { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const px = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    vals = new Uint8Array(bmp.width * bmp.height);
    for (let i = 0, j = 0; i < vals.length; i++, j += 4) vals[i] = px[j];
    bmp.close?.();
  }
  valueCache.set(key, vals);
  if (valueCache.size > CACHE_MAX) valueCache.delete(valueCache.keys().next().value);
  return vals;
}

maplibregl.addProtocol('flood', async (params, abort) => {
  const m = params.url.match(/^flood:\/\/v\d+(?:p(\d+))?\/(\d+)\/(\d+)\/(\d+)/); // p: one flood alone, for side by side
  const [z, x, y] = m.slice(2).map(Number), alone = m[1] ? PERIODS.indexOf(Number(m[1])) : -1;
  const vals = await tileValues(z, x, y, abort.signal);
  if (!vals) return { data: await emptyPng() };
  const n = Math.round(Math.sqrt(vals.length));
  const img = new ImageData(n, n);
  const out = img.data, lut = alone < 0 ? LUT : lutOf(alone);
  let any = false;
  const unsure = CONFIG.hatch500 && (state.mode === 'single' ? state.single === 500 : state.enabled.has(500) || alone === 6) ? await window.nfmUnsure(vals, z, x, y) : null;
  if (unsure) return { data: await hatchedTile(vals, n, lut, unsure, z) };
  for (let i = 0, j = 0; i < vals.length; i++, j += 4) {
    const v = vals[i];
    if (v) { const k = v * 4; if (lut[k + 3]) { out[j] = lut[k]; out[j + 1] = lut[k + 1]; out[j + 2] = lut[k + 2]; out[j + 3] = 255; any = true; } }
  }
  if (!any) return { data: await emptyPng() };
  const c = new OffscreenCanvas(n, n);
  c.getContext('2d').putImageData(img, 0, 0);
  return { data: await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer() };
});

function refreshFlood() {
  rebuildLut();
  floodVersion++;
  const src = map && map.getSource('flood');
  if (src) src.setTiles([`flood://v${floodVersion}/{z}/{x}/{y}`]);
}

/* ------------------------------------------------------------------ basemap style */
function palette() {
  return isDark() ? {
    bg: '#191a1c', land: '#1d1f22', wood: '#1f2622', grass: '#20251f', ice: '#262a2e', sand: '#26241f',
    water: '#0f2235', waterway: '#1a3a5c', park: '#1e2620', building: '#27292c',
    road: '#3a3d42', roadMajor: '#4a4e55', roadCase: '#191a1c', rail: '#34363a',
    border: '#6b6f78', borderState: '#4d5158', label: '#d6d7da', labelHalo: '#121314', waterLabel: '#7fa7cf',
    stream: '#c9d6e6', streamCase: 'rgba(0,0,0,0.35)', huc: 'rgba(240,239,236,0.35)', hucSel: '#f0efec', hilite: '#f08a5d',
  } : {
    bg: '#f3f1ec', land: '#f3f1ec', wood: '#e3eadc', grass: '#e9eedd', ice: '#f5f8fa', sand: '#efe9d8',
    water: '#bcd3e8', waterway: '#9dbfde', park: '#dfe8d3', building: '#e2ded6',
    road: '#ffffff', roadMajor: '#ffffff', roadCase: '#d7d2c7', rail: '#cfcac0',
    border: '#7e7a72', borderState: '#a8a398', label: '#3d3b37', labelHalo: '#ffffff', waterLabel: '#3f6a94',
    stream: '#24476b', streamCase: 'rgba(255,255,255,0.6)', huc: 'rgba(40,40,40,0.35)', hucSel: '#0b0b0b', hilite: '#eb6834',
  };
}

const NAME = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']];
const FONT = ['Noto Sans Regular'];
const FONT_B = ['Noto Sans Bold'];
const FONT_I = ['Noto Sans Italic'];

function buildStyle() {
  const p = palette();
  const sat = state.base === 'satellite', relief = state.base === 'relief';
  const vis = (on) => (on ? 'visible' : 'none');
  const vec = !sat; // vector land/water fills hidden over imagery
  const order = ['interpolate', ['linear'], ['get', 'o'], 1, 0.5, 4, 1.1, 7, 2.2, 10, 3.6];
  // zoom must be the top-level input, so each extra width (casing, highlight) is added per stop
  const sw = (add = 0) => ['interpolate', ['exponential', 1.6], ['zoom'],
    4, ['+', ['*', order, 0.45], add], 8, ['+', ['*', order, 0.8], add],
    12, ['+', ['*', order, 1.4], add], 15, ['+', ['*', order, 2.4], add]];
  const streamWidth = sw();
  const coverageColor = ['match', ['get', 's'],
    'mapped', STATUS.mapped.color, 'dry', STATUS.dry.color, 'notrun', STATUS.notrun.color, STATUS.nohand.color];
  const sel = state.selectedHuc || '';

  return {
    version: 8,
    projection: { type: state.proj },
    ...(state.terrain ? { terrain: { source: 'dem', exaggeration: 1.5 } } : {}),
    sky: isDark()
      ? { 'sky-color': '#0b1220', 'horizon-color': '#1c2a3a', 'fog-color': '#121a24', 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0] }
      : { 'sky-color': '#bcd7f2', 'horizon-color': '#e9f1fa', 'fog-color': '#f3f6fa', 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0] },
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet',
        attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>' },
      imagery: { type: 'raster', tileSize: 256, maxzoom: 16,
        tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}'],
        attribution: 'Imagery: USGS The National Map' },
      relief: { type: 'raster', tileSize: 256, maxzoom: 13,
        tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}'],
        attribution: 'Relief: USGS The National Map' },
      // AWS Open Data terrain (Mapzen Terrarium encoding), keyless; one source for shading, one for 3D
      'dem-hs': { type: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: 15,
        tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
        attribution: 'Terrain: AWS Terrain Tiles' },
      dem: { type: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: 15,
        tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'] },
      flood: { type: 'raster', tileSize: 256, minzoom: 0, maxzoom: 14, tiles: [`flood://v${floodVersion}/{z}/{x}/{y}`],
        bounds: [-125.5, 24, -66.5, 49.6],
        attribution: 'Floods: FIMserv, NOAA OWP, NWM' },
      huc8: { type: 'vector', url: 'pmtiles://' + new URL('data/huc8.pmtiles', CONFIG.site).href, promoteId: 'h',
        attribution: 'Watersheds: USGS WBD' },
      streams: { type: 'vector', url: 'pmtiles://' + CONFIG.dataBase + 'streams.pmtiles', promoteId: 'id',
        attribution: 'Streams: NOAA NWM, NHDPlus V2' },
      ...window.nfmFema?.sources(),
      ...window.nfmStyle?.sources(),
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': p.bg } },
      { id: 'imagery', type: 'raster', source: 'imagery', layout: { visibility: vis(sat) } },
      { id: 'landcover', type: 'fill', source: 'omt', 'source-layer': 'landcover', layout: { visibility: vis(vec) },
        paint: { 'fill-color': ['match', ['get', 'class'], 'wood', p.wood, 'forest', p.wood, 'grass', p.grass, 'ice', p.ice, 'sand', p.sand, p.grass],
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 3, 0.5, 10, 0.8] } },
      { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', layout: { visibility: vis(vec) }, paint: { 'fill-color': p.park, 'fill-opacity': 0.6 } },
      { id: 'hillshade', type: 'hillshade', source: 'dem-hs', layout: { visibility: vis(state.base === 'map' || state.terrain) },
        paint: { 'hillshade-exaggeration': isDark() ? 0.25 : 0.3, 'hillshade-illumination-anchor': 'map',
          'hillshade-shadow-color': isDark() ? 'rgba(0,0,0,0.55)' : 'rgba(70,60,40,0.35)',
          'hillshade-highlight-color': isDark() ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.35)',
          'hillshade-accent-color': isDark() ? 'rgba(0,0,0,0.3)' : 'rgba(70,60,40,0.2)' } },
      { id: 'relief', type: 'raster', source: 'relief', layout: { visibility: vis(relief) },
        paint: { 'raster-opacity': isDark() ? 0.35 : 0.55, 'raster-saturation': -1, 'raster-contrast': isDark() ? -0.2 : 0 } },
      { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', layout: { visibility: vis(vec) }, paint: { 'fill-color': p.water } },
      { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', minzoom: 8, layout: { visibility: vis(vec && !state.streams) },
        paint: { 'line-color': p.waterway, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 14, 2] } },
      { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14, layout: { visibility: vis(vec) }, paint: { 'fill-color': p.building } },
      { id: 'road-case', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 7,
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: vis(vec) },
        paint: { 'line-color': p.roadCase, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 7, 1, 12, 4, 16, 14] } },
      { id: 'road-minor', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12,
        filter: ['in', ['get', 'class'], ['literal', ['tertiary', 'minor', 'service']]],
        layout: { 'line-cap': 'round', 'line-join': 'round', visibility: vis(vec) },
        paint: { 'line-color': p.road, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 12, 0.6, 16, 6] } },
      { id: 'road', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 5,
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': sat ? 'rgba(255,255,255,0.45)' : p.roadMajor,
          'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 5, 0.5, 12, 2.5, 16, 11] } },
      { id: 'coverage', type: 'fill', source: 'huc8', 'source-layer': 'huc8', layout: { visibility: vis(state.coverage) },
        paint: { 'fill-color': coverageColor, 'fill-opacity': 0.35 } },
      { id: 'share', type: 'fill', source: 'huc8', 'source-layer': 'huc8', maxzoom: 7.5,
        filter: ['has', 'f'], layout: { visibility: vis(!state.coverage) },
        paint: { 'fill-color': ['step', ['get', 'f'], ...SHARE[themeKey()].flatMap((c, i) => (i ? [SHARE_BREAKS[i - 1], c] : [c]))],
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 3, 0.85, 5.5, 0.8, 7, 0] } },
      { id: 'flood', type: 'raster', source: 'flood',
        paint: { 'raster-opacity': floodOpacity(), 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } },
      ...(window.nfmFema?.layers() ?? []),
      ...(window.nfmFlowLayers?.() ?? []),
      { id: 'streams-case', type: 'line', source: 'streams', 'source-layer': 'streams', layout: { visibility: vis(state.streams), 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': p.streamCase, 'line-width': sw(1.5) } },
      { id: 'streams', type: 'line', source: 'streams', 'source-layer': 'streams', layout: { visibility: vis(state.streams), 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': sat ? '#d9ecff' : p.stream, 'line-width': streamWidth, 'line-opacity': 0.9 } },
      { id: 'streams-named', type: 'line', source: 'streams', 'source-layer': 'streams',
        filter: ['==', ['get', 'n'], state.highlightName || '\u0000'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': p.hilite, 'line-width': sw(2.5) } },
      { id: 'streams-sel', type: 'line', source: 'streams', 'source-layer': 'streams',
        filter: ['==', ['get', 'id'], state.selectedReach ? state.selectedReach.id : -1],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': p.hilite, 'line-width': sw(4) } },
      { id: 'huc8-line', type: 'line', source: 'huc8', 'source-layer': 'huc8', layout: { visibility: vis(state.huc8) },
        paint: { 'line-color': sat ? 'rgba(255,255,255,0.55)' : p.huc,
          'line-width': ['interpolate', ['linear'], ['zoom'],
            3, ['case', ['boolean', ['feature-state', 'hover'], false], 2.2, 0.3],
            8, ['case', ['boolean', ['feature-state', 'hover'], false], 2.4, 0.9],
            12, ['case', ['boolean', ['feature-state', 'hover'], false], 2.8, 1.4]] } },
      { id: 'huc8-hit', type: 'fill', source: 'huc8', 'source-layer': 'huc8', paint: { 'fill-color': '#000', 'fill-opacity': 0 } },
      { id: 'huc8-sel', type: 'line', source: 'huc8', 'source-layer': 'huc8', filter: ['==', ['get', 'h'], sel],
        paint: { 'line-color': sat ? '#ffffff' : p.hucSel, 'line-width': 2.5 } },
      { id: 'boundary-state', type: 'line', source: 'omt', 'source-layer': 'boundary',
        filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
        paint: { 'line-color': sat ? 'rgba(255,255,255,0.6)' : p.borderState, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.6, 10, 1.4], 'line-dasharray': [3, 2] } },
      { id: 'boundary-country', type: 'line', source: 'omt', 'source-layer': 'boundary',
        filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
        paint: { 'line-color': sat ? 'rgba(255,255,255,0.8)' : p.border, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 8, 2] } },
      { id: 'water-label', type: 'symbol', source: 'omt', 'source-layer': 'water_name', minzoom: 4,
        filter: ['==', ['geometry-type'], 'Point'],
        layout: { 'text-field': NAME, 'text-font': FONT_I, 'text-size': 12 },
        paint: { 'text-color': sat ? '#d9ecff' : p.waterLabel, 'text-halo-color': sat ? 'rgba(0,0,0,0.6)' : p.labelHalo, 'text-halo-width': 1.2 } },
      { id: 'water-label-line', type: 'symbol', source: 'omt', 'source-layer': 'water_name', minzoom: 4,
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: { 'text-field': NAME, 'text-font': FONT_I, 'text-size': 12, 'symbol-placement': 'line' },
        paint: { 'text-color': sat ? '#d9ecff' : p.waterLabel, 'text-halo-color': sat ? 'rgba(0,0,0,0.6)' : p.labelHalo, 'text-halo-width': 1.2 } },
      { id: 'stream-label', type: 'symbol', source: 'streams', 'source-layer': 'streams', minzoom: 9,
        filter: ['!=', ['get', 'n'], ''],
        layout: { visibility: vis(state.streams), 'text-field': ['get', 'n'], 'text-font': FONT_I, 'text-size': 11, 'symbol-placement': 'line', 'symbol-spacing': 400 },
        paint: { 'text-color': sat ? '#d9ecff' : p.waterLabel, 'text-halo-color': sat ? 'rgba(0,0,0,0.6)' : p.labelHalo, 'text-halo-width': 1.2 } },
      { id: 'road-label', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 12,
        layout: { 'text-field': NAME, 'text-font': FONT, 'text-size': 10, 'symbol-placement': 'line' },
        paint: { 'text-color': p.label, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.2 } },
      { id: 'place-small', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 8,
        filter: ['in', ['get', 'class'], ['literal', ['town', 'village']]],
        layout: { 'text-field': NAME, 'text-font': FONT, 'text-size': 11 },
        paint: { 'text-color': sat ? '#fff' : p.label, 'text-halo-color': sat ? 'rgba(0,0,0,0.7)' : p.labelHalo, 'text-halo-width': 1.4 } },
      { id: 'place-city', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 4,
        filter: ['==', ['get', 'class'], 'city'],
        layout: { 'text-field': NAME, 'text-font': FONT_B, 'text-size': ['interpolate', ['linear'], ['zoom'], 4, 11, 10, 15] },
        paint: { 'text-color': sat ? '#fff' : p.label, 'text-halo-color': sat ? 'rgba(0,0,0,0.7)' : p.labelHalo, 'text-halo-width': 1.5 } },
      { id: 'place-state', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 3, maxzoom: 7,
        filter: ['==', ['get', 'class'], 'state'],
        layout: { 'text-field': NAME, 'text-font': FONT, 'text-size': 11, 'text-transform': 'uppercase', 'text-letter-spacing': 0.12 },
        paint: { 'text-color': sat ? '#fff' : p.label, 'text-opacity': 0.6, 'text-halo-color': sat ? 'rgba(0,0,0,0.7)' : p.labelHalo, 'text-halo-width': 1.2 } },
      ...(window.nfmStyle?.layers() ?? []),
    ],
  };
}

/* ------------------------------------------------------------------ map */
let map, scaleBar;
function initMap() {
  rebuildLut();
  map = new maplibregl.Map({
    container: 'map',
    style: buildStyle(),
    center: [-97.5, 39], zoom: 3.4, minZoom: 1.5, maxZoom: 17,
    hash: 'map',
    attributionControl: { compact: true },
    canvasContextAttributes: { preserveDrawingBuffer: true },
    preserveDrawingBuffer: true,
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  scaleBar = new maplibregl.ScaleControl({ unit: isUS() ? 'imperial' : 'metric' });
  map.addControl(scaleBar, 'bottom-right');
  map.addControl(new maplibregl.GeolocateControl({ fitBoundsOptions: { maxZoom: 11 } }), 'top-right');

  window.nfmReady?.();
  window.nfmFlowsReady?.();
  window.nfmFemaReady?.();
  window.nfmToolsReady?.();

  // thin loading bar while tiles are in flight (shown only if loading lasts > 250 ms)
  let loadT = null;
  map.on('dataloading', () => { if (!loadT) loadT = setTimeout(() => { $('#loading').hidden = false; }, 250); });
  // 'idle' never fires while any source has failed, so also clear the bar once rendered tiles are in
  const doneLoading = () => { clearTimeout(loadT); loadT = null; $('#loading').hidden = true; };
  map.on('idle', doneLoading);
  map.on('render', () => { if (loadT || !$('#loading').hidden) { if (map.areTilesLoaded()) doneLoading(); } });
  map.once('load', () => {
    if (state.terrain) applyTerrain(false);
    renderShareLegend(); renderMiniLegend();
    if (innerWidth <= 760) $('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  });
  map.on('moveend', () => window.nfmMoved?.());
  let wasOut = null;
  map.on('zoomend', () => {
    const out = map.getZoom() < HANDOFF_ZOOM;
    if (out !== wasOut) { wasOut = out; renderShareLegend(); renderMiniLegend(); }
  });

  let hovered = null;
  const hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8 });
  map.on('mousemove', (e) => {
    const reach = state.streams && map.getZoom() >= 6 && pickReach(e.point);
    const huc = map.queryRenderedFeatures(e.point, { layers: ['huc8-hit'] })[0];
    const h = huc && huc.properties.h;
    if (hovered !== h) {
      if (hovered) map.setFeatureState({ source: 'huc8', sourceLayer: 'huc8', id: hovered }, { hover: false });
      hovered = h || null;
      if (hovered) map.setFeatureState({ source: 'huc8', sourceLayer: 'huc8', id: hovered }, { hover: true });
    }
    map.getCanvas().style.cursor = reach || huc ? 'pointer' : '';
    if (window.nfmNearSection?.(e.point)) hoverPopup.remove(); // it would cover the section's name, and the profile says more
    else if (reach) {
      hoverPopup.setLngLat(e.lngLat).setHTML(`<strong>${esc(reach.properties.n || 'Unnamed reach')}</strong><br>100-year flow ${uFlow(reach.properties.q100)}`).addTo(map);
    } else if (huc && map.getZoom() < 9) {
      const c = BY_HUC.get(h);
      const f = huc.properties.f;
      hoverPopup.setLngLat(e.lngLat).setHTML(`<strong>${esc(c ? c.n : h)}</strong><br>HUC8 ${esc(h)} · `
        + (f != null ? `${fmt(f, 1)}% in the 100-year floodplain` : esc(STATUS[c?.s]?.label || ''))).addTo(map);
    } else hoverPopup.remove();
  });
  map.on('mouseout', () => hoverPopup.remove());
  const clickPopup = new maplibregl.Popup({ closeButton: true, offset: 6, maxWidth: '260px' });
  // the watershed's panel opens with the same click: move the map just so far that no panel covers the box
  const uncover = () => {
    const el = clickPopup.getElement(); if (!el) return;
    const box = map.getContainer().getBoundingClientRect(), p = map.project(clickPopup.getLngLat()), edge = (q) => { const e = $(q), r = e?.getBoundingClientRect(); return e && !e.hidden && r.width && r.height && r.top < innerHeight - 6 ? r : null; }, right = edge('#panel-right');
    let dx = 0, dy = 0;
    if (innerWidth <= 760) { if (right) dy = Math.max(0, p.y + 16 - (right.top - box.top)); } else {
      const room = el.offsetWidth / 2 + 14, least = (edge('#panel-left')?.right ?? box.left) - box.left + room, most = (right ? right.left : box.right) - box.left - room, x = least > most ? (least + most) / 2 : Math.max(least, Math.min(most, p.x)); dx = p.x - x;
    }
    if (Math.abs(dx) > 1 || dy > 1) map.panBy([dx, dy], { duration: 250 });
  };
  map.on('click', async (e) => {
    if (window.nfmTool?.(e)) { hoverPopup.remove(); return; } // the cross-section tool takes the click
    const reach = state.streams && pickReach(e.point);
    if (reach) { selectReach(reach); return; }
    const huc = map.queryRenderedFeatures(e.point, { layers: ['huc8-hit'] })[0];
    const official = state.fema && map.getZoom() >= 13;
    if (huc && !(official && innerWidth <= 760)) selectHuc(huc.properties.h, { fly: false }); // on a phone the panel would cover the box with FEMA's zone
    const at = await floodAt(e.lngLat);
    if (at && (at.periods.length || official)) {
      const ours = at.periods.length ? `Floods at the ${at.periods.map((p) => p + '-').join(', ').replace(/-$/, '')}-year flood${at.periods.length > 1 ? 's' : ''}` : 'Not flooded on this map';
      const doubt = CONFIG.hatch500 && at.periods.includes(500) && window.nfmUnsureHere?.(huc?.properties.h) ? `<br><span class="sub">500-year flood: not reliable here. The flow behind it does not fit the 100-year flow.</span>` : '';
      clickPopup.setLngLat(e.lngLat).setHTML(`${official ? '<p class="by-fema"><b>FEMA:</b> <span>asking…</span></p>' : ''}<strong>${ours}</strong>${doubt}`
        + (at.z < 14 ? `<br><span class="sub">Zoomed out: somewhere in this ${isUS() ? `${fmt(at.cell / 0.3048)} ft` : `${fmt(at.cell)} m`} cell. Zoom in for the exact spot.</span>` : '')).addTo(map);
      uncover();
      if (official) { const el = clickPopup.getElement().querySelector('.by-fema span'); window.nfmFemaZone([e.lngLat.lng, e.lngLat.lat]).catch(() => 'its service does not answer right now.').then((t) => { el.textContent = t; if (el.isConnected) { clickPopup.setLngLat(clickPopup.getLngLat()); uncover(); } }); } // the box is wider now: place it anew
    } else clickPopup.remove();
  });
  map.on('error', (e) => {
    const msg = String(e?.error?.message || e?.error || '');
    console.warn('map error:', msg);
    if (/flood\.pmtiles|streams\.pmtiles/.test(msg) && !initMap._warned) {
      initMap._warned = true; toast('Some map data could not be loaded. Try reloading the page.');
    }
  });
}

// Which return periods flood the pixel under a point (the tile set's own bit mask).
async function floodAt(lngLat) {
  const z = Math.max(0, Math.min(14, Math.round(map.getZoom())));
  const n = 256 * 2 ** z;
  const sin = Math.sin(lngLat.lat * Math.PI / 180);
  const px = (lngLat.lng + 180) / 360 * n;
  const py = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n;
  const tx = Math.floor(px / 256), ty = Math.floor(py / 256);
  const vals = await tileValues(z, tx, ty).catch(() => null);
  const cell = 2 * Math.PI * 6378137 * Math.cos(lngLat.lat * Math.PI / 180) / n;
  if (!vals) return { z, cell, periods: [] };
  const v = vals[(Math.floor(py) - ty * 256) * 256 + (Math.floor(px) - tx * 256)];
  return { z, cell, periods: PERIODS.filter((p, i) => v >> i & 1) };
}

function pickReach(point) {
  const box = [[point.x - 5, point.y - 5], [point.x + 5, point.y + 5]];
  const feats = map.queryRenderedFeatures(box, { layers: ['streams'] });
  if (!feats.length) return null;
  feats.sort((a, b) => (b.properties.o || 0) - (a.properties.o || 0));
  return feats[0];
}

// Zoomed out, every pixel is the OR of many source pixels, so small creeks widen into bands;
// fading the layer there keeps regional views calm, and it reaches full strength by zoom 11.
function floodOpacity() {
  const o = state.opacity;
  return ['interpolate', ['linear'], ['zoom'], 5.5, 0, 7, o * 0.65, 9, o * 0.75, 11, o];
}

function restyle() {
  if (!map) return;
  map.setStyle(buildStyle(), { diff: true });
  window.nfmRestyled?.();
  document.body.classList.toggle('dark-map', isDark());
}

/* ------------------------------------------------------------------ legend & controls */
function renderLegend() {
  const ramp = RAMP[themeKey()];
  const has500 = STATS ? STATS.periods['500'].hucs : 0;
  const single = state.mode === 'single';
  $('#legend').hidden = single;
  $('#rp-slider').hidden = !single;
  $('#legend').innerHTML = PERIODS.map((p, i) => {
    const on = state.enabled.has(p);
    const extra = p === 500 ? ` <span class="sub">${fmt(has500)} watersheds</span>` : '';
    return `<li class="${on ? '' : 'off'}" title="${esc(DESC[p])}"><label><input type="checkbox" value="${p}" ${on ? 'checked' : ''}>
      <span class="sw" style="background:${ramp[i]}"></span>
      <span class="lbl">${p}-year</span>${extra}<span class="chance">${CHANCE[p]}/yr</span></label></li>`;
  }).join('');
  $('#mode-hint').textContent = single
    ? 'Everything the chosen flood reaches. Slide to watch the floodplain grow.'
    : 'Each place is colored by the most frequent flood that reaches it.';
  $$('#legend input').forEach((el) => el.addEventListener('change', () => {
    const p = Number(el.value);
    if (el.checked) state.enabled.add(p); else state.enabled.delete(p);
    saveState(); renderLegend(); refreshFlood();
  }));
  // slider (single-period mode)
  $('#rp-range').value = PERIODS.indexOf(state.single);
  $('#rp-swatch').style.background = SINGLE[themeKey()];
  $('#rp-label').textContent = `${state.single}-year flood`;
  $('#rp-chance').textContent = `${CHANCE[state.single]} chance each year`;
  $('#rp-desc').textContent = DESC[state.single];
  renderShareLegend();
  renderMiniLegend();
  $('#note-500').textContent = has500
    ? `500-year extents exist only where the LP-III method was used (${fmt(has500)} watersheds). Elsewhere the 100-year flood is the largest.`
    : '';
  if (has500 && CONFIG.hatch500) $('#note-500').innerHTML += ' <span class="hatch-key"></span>Hatched: 500-year flood, not reliable there.';
  $('#coverage-legend').innerHTML = Object.entries(STATUS).map(([k, s]) =>
    `<li><span class="sw" style="background:${s.color};opacity:.7"></span>${s.label}<span class="chance">${fmt(STATS?.coverage.status[k] || 0)}</span></li>`).join('');
}

function renderShareLegend() {
  const el = $('#share-legend');
  if (!el) return;
  const out = map ? map.getZoom() < HANDOFF_ZOOM : true;
  el.hidden = !out || state.coverage;
  el.innerHTML = `<div class="share-title">Zoomed out: share of each watershed in the 100-year floodplain</div>
    <div class="share-bar">${SHARE[themeKey()].map((c, i) => `<span style="background:${c}" title="${SHARE_LABELS[i]}"></span>`).join('')}</div>
    <div class="share-lab"><span>0</span>${SHARE_BREAKS.map((b) => `<span>${b}%</span>`).join('')}<span></span></div>
    <div class="hint">Zoom in to see the mapped flood extents.</div>`;
}

function renderMiniLegend() {
  const el = $('#mini-legend');
  if (map && map.getZoom() < HANDOFF_ZOOM && !state.coverage) {
    el.innerHTML = `<div><strong>Share in the 100-year floodplain</strong></div>
      <div class="bar">${SHARE[themeKey()].map((c) => `<span style="background:${c}"></span>`).join('')}</div>
      <div class="lab"><span>0</span>${SHARE_BREAKS.map((b) => `<span>${b}%</span>`).join('')}</div>`;
    return;
  }
  if (state.mode === 'single') {
    el.innerHTML = `<div><span class="sw" style="display:inline-block;width:14px;height:10px;border-radius:2px;vertical-align:-1px;background:${SINGLE[themeKey()]}"></span>
      <strong>${state.single}-year flood</strong> · ${CHANCE[state.single]} chance each year</div>`;
    return;
  }
  const ramp = RAMP[themeKey()];
  const shown = PERIODS.filter((p) => state.enabled.has(p));
  el.innerHTML = `<div><strong>Flood extent</strong> · most frequent flood, in years</div>
    <div class="bar">${shown.map((p) => `<span style="background:${ramp[PERIODS.indexOf(p)]}" title="${p}-year"></span>`).join('')}</div>
    <div class="lab each">${shown.map((p) => `<span>${p}</span>`).join('')}</div>`;
}

function setLeftCollapsed(c) {
  state.leftCollapsed = c;
  $('#panel-left').classList.toggle('collapsed', c);
  $('#btn-open-left').hidden = !c;
  $('#mini-legend').hidden = !(c || innerWidth <= 760);
  document.documentElement.style.setProperty('--left-w', c ? '0px' : '320px');
  saveState();
}

let playTimer = null;
function togglePlay() {
  const btn = $('#rp-play');
  if (playTimer) {
    clearInterval(playTimer); playTimer = null;
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="play" d="M8 5v14l11-7z"/></svg>';
    btn.setAttribute('aria-label', 'Play through return periods');
    return;
  }
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="play" d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
  btn.setAttribute('aria-label', 'Pause');
  const step = () => {
    const i = (PERIODS.indexOf(state.single) + 1) % PERIODS.length;
    state.single = PERIODS[i]; renderLegend(); refreshFlood();
  };
  step();
  playTimer = setInterval(step, 1600);
}

/** The one place where units change. */
function setUnits(u) {
  state.unit = u; store.set('unit', u);
  $('#btn-units').textContent = u === 'm' ? 'm' : 'ft';
  $('#btn-units').title = `Units: ${u === 'm' ? 'metric' : 'US'}. Click for ${u === 'm' ? 'US units' : 'metric'}.`;
  scaleBar?.setUnit(isUS() ? 'imperial' : 'metric');
  if (!$('#panel-right').hidden) state.redraw?.();
  if ($('#dlg-stats').open) openStats();
  if (STATS) fillAbout();
  window.nfmUnits?.();
}

function setSeg(attr, val) {
  $$(`[data-${attr}]`).forEach((b) => b.setAttribute('aria-checked', String(b.dataset[attr] === val)));
}

function bindControls() {
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    state.mode = b.dataset.mode; setSeg('mode', state.mode); saveState(); renderLegend(); refreshFlood();
  }));
  $$('[data-base]').forEach((b) => b.addEventListener('click', () => {
    state.base = b.dataset.base; setSeg('base', state.base); saveState(); restyle();
  }));
  $$('[data-proj]').forEach((b) => b.addEventListener('click', () => {
    state.proj = b.dataset.proj; setSeg('proj', state.proj); saveState();
    map.setProjection({ type: state.proj });
  }));
  $('#opacity').addEventListener('input', (e) => {
    state.opacity = Number(e.target.value); map.setPaintProperty('flood', 'raster-opacity', floodOpacity()); saveState();
  });
  const layerToggle = (id, key) => $(id).addEventListener('change', (e) => {
    state[key] = e.target.checked; saveState(); restyle();
    if (key === 'fema') window.nfmFemaChanged?.();
    if (key === 'flowCheck') { $('#flow-legend').hidden = !state.flowCheck; markFlows(); }
    if (key === 'coverage') { $('#coverage-legend').hidden = !state.coverage; renderShareLegend(); renderMiniLegend(); }
  });
  layerToggle('#lyr-streams', 'streams');
  layerToggle('#lyr-huc8', 'huc8');
  layerToggle('#lyr-coverage', 'coverage');
  layerToggle('#lyr-flow', 'flowCheck');
  layerToggle('#lyr-fema', 'fema');
  $('#btn-units').addEventListener('click', () => setUnits(isUS() ? 'm' : 'ft'));
  $('#lyr-terrain').addEventListener('change', (e) => {
    state.terrain = e.target.checked; saveState(); applyTerrain(true);
  });
  $('#rp-range').addEventListener('input', (e) => {
    state.single = PERIODS[Number(e.target.value)]; saveState(); renderLegend(); refreshFlood();
  });
  $('#rp-play').addEventListener('click', togglePlay);
  $('#btn-collapse-left').addEventListener('click', () => setLeftCollapsed(true));
  $('#btn-open-left').addEventListener('click', () => setLeftCollapsed(false));
  $('#btn-share').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(location.href); toast('Link to this view copied'); }
    catch { prompt('Copy this link:', location.href); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); $('#search').focus(); }
  });

  $('#btn-theme').addEventListener('click', () => {
    state.theme = { auto: 'light', light: 'dark', dark: 'auto' }[state.theme];
    applyTheme(); saveState(); renderLegend(); refreshFlood(); restyle();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.theme === 'auto') { renderLegend(); refreshFlood(); restyle(); }
  });
  $('#btn-panel').addEventListener('click', () => $('#panel-left').classList.toggle('open'));
  $('#close-right').addEventListener('click', closeDetails);
  $('#btn-stats').addEventListener('click', openStats);
  $('#btn-about').addEventListener('click', () => $('#dlg-about').showModal());
  $$('[data-open="about"]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); $('#dlg-about').showModal(); }));
  $$('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $$('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

  const menu = $('#export-menu'), btn = $('#btn-export');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden; btn.setAttribute('aria-expanded', String(!menu.hidden));
    $('[data-export="huc"]').disabled = !(state.selectedHuc && BY_HUC.get(state.selectedHuc)?.s === 'mapped');
  });
  document.addEventListener('click', () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); });
  $$('[data-export]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.export;
    if (k === 'png') exportPng();
    if (k === 'gis') window.nfmGet();
    if (k === 'report') window.nfmReport();
    if (k === 'huc') selectHuc(state.selectedHuc, { fly: false, scrollTo: 'downloads' });
    if (k === 'stats') downloadStatsCsv();
    if (k === 'catalog') downloadCatalogCsv();
  }));
}

function applyTheme() {
  if (state.theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', state.theme);
  $('#btn-theme').title = `Color theme: ${state.theme === 'auto' ? 'automatic' : state.theme}`;
}

function saveState() {
  store.set('state', { mode: state.mode, enabled: [...state.enabled], single: state.single, opacity: state.opacity,
    base: state.base, proj: state.proj, theme: state.theme, streams: state.streams, huc8: state.huc8, coverage: state.coverage,
    terrain: state.terrain, leftCollapsed: state.leftCollapsed, flowCheck: state.flowCheck, fema: state.fema });
}
function loadState() {
  const s = store.get('state', null);
  if (!s) return;
  Object.assign(state, s, { enabled: new Set(s.enabled || PERIODS) });
}
function syncControls() {
  setSeg('mode', state.mode); setSeg('base', state.base); setSeg('proj', state.proj);
  $('#opacity').value = state.opacity;
  $('#lyr-streams').checked = state.streams; $('#lyr-huc8').checked = state.huc8; $('#lyr-coverage').checked = state.coverage;
  $('#lyr-terrain').checked = state.terrain;
  $('#lyr-fema').checked = state.fema; $('#fema-legend').hidden = !state.fema;
  $('#lyr-flow').checked = state.flowCheck; $('#flow-legend').hidden = !state.flowCheck;
  setUnits(store.get('unit', 'ft') === 'm' ? 'm' : 'ft');
  $('#coverage-legend').hidden = !state.coverage;
  if (state.leftCollapsed && innerWidth > 760) setLeftCollapsed(true);
  if (innerWidth <= 760) $('#mini-legend').hidden = false; // phones: the panel is a closed bottom sheet
}

function applyTerrain(animate) {
  if (!map) return;
  if (state.terrain) {
    map.setTerrain({ source: 'dem', exaggeration: 1.5 });
    if (animate && map.getPitch() < 30) map.easeTo({ pitch: 55, duration: 900 });
  } else {
    map.setTerrain(null);
    if (animate) map.easeTo({ pitch: 0, duration: 600 });
  }
  map.setLayoutProperty('hillshade', 'visibility', state.base === 'map' || state.terrain ? 'visible' : 'none');
}

/* ------------------------------------------------------------------ HUC8 list */
function stateList() {
  const names = new Set();
  for (const c of CATALOG) if (c.ps) names.add(c.ps);
  return [...names].sort();
}
function renderHucList() {
  const st = $('#f-state').value, status = $('#f-status').value, q = norm($('#f-text').value || '');
  const rows = CATALOG.filter((c) => (!st || c.ps === st || (c.st || '').split(',').includes(STATE_ABBR[st]))
    && (!status || c.s === status) && (!q || c.h.startsWith(q) || norm(c.n).includes(q)));
  $('#huc-count').textContent = `${fmt(rows.length)} of ${fmt(CATALOG.length)}`;
  const shown = rows.slice(0, 400);
  $('#huc-list').innerHTML = shown.map((c) => `<li><button data-h="${c.h}"><span class="dot" style="background:${STATUS[c.s].color}"></span>
    <span class="nm">${esc(c.n)}</span><span class="code">${c.h}</span></button></li>`).join('')
    + (rows.length > shown.length ? `<li class="sub" style="padding:6px 4px">${fmt(rows.length - shown.length)} more; narrow the filter</li>` : '');
}
const STATE_ABBR = {
  Alabama: 'AL', Alaska: 'AK', 'American Samoa': 'AS', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT',
  Delaware: 'DE', 'District Of Columbia': 'DC', Florida: 'FL', Georgia: 'GA', Guam: 'GU', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN',
  Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN',
  Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM',
  'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Puerto Rico': 'PR',
  'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', 'US Virgin Islands': 'VI', Utah: 'UT',
  Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY', 'Northern Mariana Islands': 'MP',
};
function bindHucList() {
  const sel = $('#f-state');
  const names = Object.keys(STATE_ABBR).sort();
  sel.innerHTML = '<option value="">All states</option>' + names.map((n) => `<option>${esc(n)}</option>`).join('');
  ['#f-state', '#f-status'].forEach((id) => $(id).addEventListener('change', renderHucList));
  $('#f-text').addEventListener('input', debounce(renderHucList, 120));
  $('#huc-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-h]');
    if (b) { selectHuc(b.dataset.h); $('#panel-left').classList.remove('open'); }
  });
  renderHucList();
}

/* ------------------------------------------------------------------ details panels */
function openDetails(html) {
  $('#details').innerHTML = html;
  $('#panel-right').hidden = false;
  window.nfmPanel?.();
}
function closeDetails() {
  $('#panel-right').hidden = true;
  window.nfmPanel?.();
  state.selectedHuc = null; state.selectedReach = null; state.redraw = null;
  setHashParam('huc', null);
  if (map) { map.setFilter('huc8-sel', ['==', ['get', 'h'], '']); map.setFilter('streams-sel', ['==', ['get', 'id'], -1]); }
}

function hucBounds(c) {
  return c.b ? [[c.b[0], c.b[1]], [c.b[2], c.b[3]]] : null;
}

async function selectHuc(h, opts = {}) {
  const c = BY_HUC.get(h);
  if (!c) return;
  state.selectedHuc = h; state.selectedReach = null;
  setHashParam('huc', h);
  map.setFilter('huc8-sel', ['==', ['get', 'h'], h]);
  map.setFilter('streams-sel', ['==', ['get', 'id'], -1]);
  if (opts.fly !== false) {
    const b = hucBounds(c);
    if (b) map.fitBounds(b, { padding: { top: 40, bottom: 40, left: window.innerWidth > 760 ? 360 : 20, right: window.innerWidth > 760 ? 400 : 20 }, maxZoom: 11 });
    else {
      const f = map.querySourceFeatures('huc8', { sourceLayer: 'huc8', filter: ['==', ['get', 'h'], h] })[0];
      if (f) map.fitBounds(bboxOf(f.geometry), { padding: 60, maxZoom: 10 });
    }
  }
  state.redraw = () => selectHuc(h, { fly: false });
  openDetails(hucHtml(c));
  bindChartTips($('#details'));
  $('#details [data-gis]')?.addEventListener('click', () => window.nfmGet('shed'));
  $('#details [data-meta]')?.addEventListener('click', () => downloadBlob(`${h}_metadata.json`, JSON.stringify(hucMetadata(c), null, 2), 'application/json'));
  if (opts.scrollTo) $('#details #downloads')?.scrollIntoView({ behavior: 'smooth' });
}

function bboxOf(geom) {
  let minx = 180, miny = 90, maxx = -180, maxy = -90;
  const walk = (a) => { if (typeof a[0] === 'number') { minx = Math.min(minx, a[0]); maxx = Math.max(maxx, a[0]); miny = Math.min(miny, a[1]); maxy = Math.max(maxy, a[1]); } else a.forEach(walk); };
  walk(geom.coordinates);
  return [[minx, miny], [maxx, maxy]];
}

function hucHtml(c) {
  const st = STATUS[c.s];
  const head = `<div class="kicker">Watershed · HUC8 ${c.h}</div><h2>${esc(c.n)}</h2>
    <p class="subtitle">${esc([c.h6, c.h4, c.h2].filter(Boolean).join(' · '))}</p>
    <span class="badge"><span class="dot" style="background:${st.color}"></span>${st.label}</span>`;
  const kvBase = [['States', c.st], ['Area', uArea(c.a)]];
  if (c.s !== 'mapped') {
    const why = {
      dry: 'This watershed was run, but no return-period discharge was available for its reaches (the CIROH flows cover the lower 48 only), so no flood extent was produced.',
      notrun: 'NOAA publishes HAND data for this watershed, but it was not run: it lies outside the US.',
      nohand: 'NOAA does not publish HAND data for this watershed (open water, or outside the HAND coverage), so it cannot be mapped with this method.',
    }[c.s];
    return head + kv([...kvBase, ...(c.m ? [['Method', c.m], ['HAND release', c.hv]] : [])]) + `<p class="msg">${why}</p>`;
  }
  const periods = c.p;
  const bars = periods.map((p) => ({ k: String(p), v: areaIn(c.w[String(p)] ?? 0), tip: `${p}-year: ${uArea(c.w[String(p)], 1)}` }));
  const covTxt = c.cov == null ? '' : `${fmt(c.cov, 1)}% of reaches`;
  const rows = [
    ...kvBase,
    ['Method', c.m === 'CIROH' ? 'CIROH return-period flows' : c.m === 'LP-III' ? 'LP-III fit, NWM retrospective' : c.m],
    ['Periods', periods.map((p) => p + '').join(', ') + ' yr'],
    ...(c.cov != null ? [['CIROH coverage', covTxt]] : []),
    ['HAND release', c.hv || '–'],
    ['Mapped on', c.d || '–'],
    ['Reaches', fmt(c.r)], ['Stream length', uLength(c.km)], ['Named reaches', fmt(c.nm)], ['USGS gauges', fmt(c.g)],
    ...(c.nb ? [['Nesting breaks', `${fmt(c.nb)} px <span class="sub" title="Pixels wet at a shorter return period but dry at a longer one">?</span>`]] : []),
  ];
  const base = CONFIG.dataBase;
  const anyWet = Object.values(c.w || {}).some((v) => v > 0);
  return head + kv(rows)
    + (anyWet ? `<div class="section-title">Flooded area by return period, years</div>` + barChart(bars, areaUnit())
      : '<p class="msg">The model found no flooding beyond the channel at any return period here (a small coastal watershed).</p>')
    + table(['Return period', 'Annual chance', `Flooded, ${areaUnit()}`], periods.map((p) => [`${p}-year`, CHANCE[p], fmt(areaIn(c.w[String(p)]), 2)]))
    + `<div class="section-title" id="downloads">Downloads</div>
      <div class="downloads">
        ${anyWet ? '<button data-gis>Flood areas for GIS<small>GeoPackage, Shapefile, GeoJSON, KML</small></button>' : ''}
        ${anyWet ? `<a href="${base}cogs/${c.h}.tif" download>Flood extent GeoTIFF<small>bit mask, all periods</small></a>` : ''}
        <a href="${base}reaches/${c.h}.csv" download>Reach table (CSV)<small>${fmt(c.r)} reaches</small></a>
        <button data-meta>Metadata (JSON)<small>this watershed</small></button>
      </div>`;
}

function kv(rows) {
  return `<dl class="kv">${rows.filter((r) => r[1] != null && r[1] !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${typeof v === 'string' && v.includes('<span') ? v : esc(v)}</dd>`).join('')}</dl>`;
}
function table(head, rows, cls = '') {
  return `<table class="tbl ${cls}"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function hucMetadata(c) {
  return {
    huc8: c.h, name: c.n, states: c.st, area_km2: c.a, huc2: c.h2, huc4: c.h4, huc6: c.h6, status: STATUS[c.s].label,
    method: c.m, return_periods_yr: c.p, flooded_km2: c.w, hand_release: c.hv, ciroh_reach_coverage_pct: c.cov,
    mapped_on: c.d, reaches: c.r, stream_km: c.km, named_reaches: c.nm, usgs_gages: c.g, nesting_break_pixels: c.nb,
    bounds_wgs84: c.b, files: { flood_geotiff: `${CONFIG.dataBase}cogs/${c.h}.tif`, reaches_csv: `${CONFIG.dataBase}reaches/${c.h}.csv` },
    dataset: META ? { title: META.title, version: META.version, license: META.license, citation: META.citation } : undefined,
  };
}

function selectReach(f) {
  const p = f.properties;
  state.selectedReach = p; state.selectedHuc = p.h;
  map.setFilter('streams-sel', ['==', ['get', 'id'], p.id]);
  map.setFilter('huc8-sel', ['==', ['get', 'h'], p.h]);
  showReach(p);
  const again = () => { if (state.selectedReach === p) showReach(p); };
  stagesOf(p).then((g) => { p.stage = g; again(); }).catch(() => {});
  if (!FLOW.byReach) loadFlows().then(again, again);
}

function showReach(p) {
  state.redraw = () => showReach(p);
  const c = BY_HUC.get(p.h), gauge = p.g ? FLOW.byNumber?.get(String(p.g)) : null, check = flowCheck(p.id);
  const wet = (km2) => (km2 == null ? '–' : isUS() ? fmt(km2 * 247.105, km2 < 0.04 ? 1 : 0) : fmt(km2, 3));
  const high = p.stage && !p.stage.why ? (t) => { const v = p.stage.stages[PERIODS.indexOf(t)]; return Number.isFinite(v) ? fmt(isUS() ? v / 0.3048 : v, 1) : '–'; } : null;
  const periods = PERIODS.filter((t) => p['q' + t] != null);
  const usgs = (t) => { const v = gauge?.u[PERIODS.indexOf(t)]; return v == null ? null : flowIn(v / CFS); };
  const pts = periods.map((t) => ({ x: t, y: flowIn(p['q' + t]) })), theirs = PERIODS.map((t) => ({ x: t, y: usgs(t) })).filter((q) => q.y != null);
  const site = p.g ? `<a href="https://waterdata.usgs.gov/monitoring-location/USGS-${encodeURIComponent(p.g)}/" target="_blank" rel="noopener">${esc(p.g)}</a>` : null;
  const rows = [
    ['NWM feature ID', String(p.id)],
    ['Watershed', c ? `${c.n} (${p.h})` : p.h],
    ['Stream order', p.o], ['Length', uLength(p.L, 2)],
    ['Slope', p.s != null ? `${fmt(p.s * 100, 2)}%` : null],
    ['Drainage area', p.da != null ? uArea(p.da, p.da < 26 ? 1 : 0) : null],
    ['Lake reach', p.lk ? 'yes' : null],
  ];
  openDetails(`<div class="kicker">Stream reach</div><h2>${esc(p.n || 'Unnamed reach')}</h2>
    <p class="subtitle">${c ? esc(c.m) + ' method' : ''}</p>`
    + kv(rows) + (site ? `<dl class="kv"><dt>USGS gauge</dt><dd>${site}</dd></dl>` : '')
    + `<div class="section-title">Peak flow by return period</div>` + lineChart(pts, flowUnit(), theirs)
    + `<p class="${check && check.fit !== 'ok' ? 'xs-box warn' : 'note'}" data-flow>${esc(flowText(p.id, p.g))} <a href="validation.html">How good is this map?</a></p>`
    + (regionText(p, PERIODS, p.stage) ? `<p class="xs-box warn" data-region>${esc(regionText(p, PERIODS, p.stage))}</p>` : '')
    + table(['Return period', `Map, ${flowUnit()}`, ...(theirs.length ? [`USGS, ${flowUnit()}`] : []), ...(high ? [`Above bed, ${isUS() ? 'ft' : 'm'}`] : []), `Flooded, ${isUS() ? 'acres' : 'km²'}`],
      PERIODS.filter((t) => p['q' + t] != null || usgs(t) != null).map((t) => [`${t}-year`, p['q' + t] == null ? '–' : fmtSig(flowIn(p['q' + t])), ...(theirs.length ? [usgs(t) == null ? '–' : fmtSig(usgs(t))] : []), ...(high ? [high(t)] : []), wet(p['a' + t])]))
    + (p.q500 != null && p.q100 != null && p.q500 < p.q100 ? `<p class="xs-box warn">The 500-year flow here (${uFlow(p.q500)}) is smaller than the 100-year flow (${uFlow(p.q100)}). That cannot be right: the two come from different methods. Do not use the 500-year flood of this reach.</p>` : '')
    + (p.stage?.odd ? `<p class="xs-box warn" data-odd>${esc(oddText(p.stage))}</p>` : '')
    + (NO_STAGE[p.stage?.why] ? `<p class="${p.stage.why === 4 ? 'xs-box warn' : 'note'}">${NO_STAGE[p.stage.why]}</p>` : high ? '<p class="note">Above bed: height of the water over the model’s river bed, from NOAA’s tables. For a level, make a cross section.</p>' : '')
    + (theirs.length ? `<p class="note">USGS: peak-flow statistics from the StreamStats gage service${gauge.reg ? '; flows here are regulated' : ''}.</p>` : '')
    + `<p class="note">Flooded area is counted inside this reach's own NWM catchment.</p>
      <div class="actions-row"><button class="btn" data-goto-huc>Open watershed</button>
      ${p.n ? `<button class="btn" data-hl-name>Highlight “${esc(p.n)}”</button>` : ''}</div>`);
  bindChartTips($('#details'));
  $('#details [data-goto-huc]').addEventListener('click', () => selectHuc(p.h));
  $('#details [data-hl-name]')?.addEventListener('click', () => highlightName(p.n));
}

function highlightName(name) {
  state.highlightName = name;
  map.setFilter('streams-named', ['==', ['get', 'n'], name || '\u0000']);
}

/* ------------------------------------------------------------------ small SVG charts */
function barChart(items, unit) {
  const W = 320, H = 150, B = 22, T = 8;
  const max = Math.max(...items.map((d) => d.v), 0) || 1;
  const nice = niceMax(max), L = Math.max(44, 10 + 6.4 * fmtSig(nice).length);
  const bw = (W - L) / items.length;
  const y = (v) => T + (H - T - B) * (1 - v / nice);
  const ticks = [0, nice / 2, nice];
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Flooded area by return period, ${unit}">
    <g class="grid">${ticks.map((t) => `<line x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/>`).join('')}</g>
    <g class="axis">${ticks.map((t) => `<text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${fmtSig(t)}</text>`).join('')}
      ${items.map((d, i) => `<text x="${L + bw * i + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(d.k)}</text>`).join('')}</g>
    ${items.map((d, i) => {
      const x = L + bw * i + bw * 0.18, w = bw * 0.64, top = y(d.v), h = Math.max(0, H - B - top);
      const r = Math.min(4, w / 2, h);
      const path = h > 0 ? `M${x},${H - B} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${H - B} Z` : '';
      return `<path class="bar" d="${path}"/><rect class="hit" x="${L + bw * i}" y="${T}" width="${bw}" height="${H - T - B}" data-tip="${esc(d.tip)}" data-i="${i}"/>`;
    }).join('')}
  </svg></div>`;
}

// pts: this map; other: USGS at the same scale, drawn as open squares so the two differ without color
function lineChart(pts, unit, other = []) {
  if (!pts.length) return '<p class="msg">No discharge values.</p>';
  const W = 320, H = 170, L = 50, B = 24, T = 12, R = 12;
  const lx = (t) => Math.log10(t), all = [...pts, ...other], xs = [...new Set(all.map((p) => p.x))].sort((a, b) => a - b);
  const x0 = lx(xs[0]), x1 = lx(xs[xs.length - 1]) || x0 + 1;
  const max = niceMax(Math.max(...all.map((p) => p.y)) || 1);
  const x = (t) => L + (W - L - R) * (x1 === x0 ? 0.5 : (lx(t) - x0) / (x1 - x0));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 2, max], path = (q) => q.map((p, i) => `${i ? 'L' : 'M'}${x(p.x)},${y(p.y)}`).join(' ');
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Peak flow by return period, ${unit}">
    <g class="grid">${ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/>`).join('')}</g>
    <g class="axis">${ticks.map((t) => `<text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${fmtSig(t)}</text>`).join('')}
      ${xs.map((t) => `<text x="${x(t)}" y="${H - 6}" text-anchor="middle">${t}</text>`).join('')}</g>
    <path class="line two" d="${path(other)}"/><path class="line" d="${path(pts)}"/>
    ${other.map((p) => `<rect class="pt two" x="${x(p.x) - 4}" y="${y(p.y) - 4}" width="8" height="8"/>`).join('')}
    ${pts.map((p) => `<circle class="pt" cx="${x(p.x)}" cy="${y(p.y)}" r="4"/>`).join('')}
    ${other.map((p) => `<circle class="hit" cx="${x(p.x)}" cy="${y(p.y)}" r="9" data-tip="USGS ${p.x}-year: ${esc(fmtSig(p.y))} ${unit}"/>`).join('')}
    ${pts.map((p) => `<circle class="hit" cx="${x(p.x)}" cy="${y(p.y)}" r="9" data-tip="Map ${p.x}-year: ${esc(fmtSig(p.y))} ${unit}"/>`).join('')}
  </svg>${other.length ? '<div class="chart-key"><span><i class="dot-key"></i>This map</span><span><i class="sq-key"></i>USGS gauge statistics</span></div>' : ''}</div>`;
}

function niceMax(v) {
  const e = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * e >= v) return m * e;
  return 10 * e;
}

function bindChartTips(root) {
  $$('.chart', root).forEach((ch) => {
    let tip = null;
    ch.addEventListener('mousemove', (e) => {
      const t = e.target.closest('[data-tip]');
      $$('.bar', ch).forEach((b) => b.classList.remove('hot'));
      if (!t) { tip?.remove(); tip = null; return; }
      if (t.dataset.i != null) $$('.bar', ch)[Number(t.dataset.i)]?.classList.add('hot');
      if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; ch.appendChild(tip); }
      tip.textContent = t.dataset.tip;
      const r = ch.getBoundingClientRect(), tr = t.getBoundingClientRect();
      tip.style.left = `${tr.left - r.left + tr.width / 2}px`;
      tip.style.top = `${Math.max(14, tr.top - r.top + (t.tagName === 'circle' ? 10 : 0))}px`;
    });
    ch.addEventListener('mouseleave', () => { tip?.remove(); tip = null; $$('.bar', ch).forEach((b) => b.classList.remove('hot')); });
  });
}

/* ------------------------------------------------------------------ search */
const nameShards = new Map();
async function nameShard(k) {
  if (!nameShards.has(k)) nameShards.set(k, loadJSON(`data/search/n_${k}.json`).catch(() => []));
  return nameShards.get(k);
}
// Feature-ID shards live with the big data: sorted ids as deltas, coordinates in 1e-4 degrees.
const idShards = new Map();
async function idLookup(id) {
  const shard = (BigInt(id) % 256n).toString(16).padStart(2, '0');
  if (!idShards.has(shard)) idShards.set(shard, loadJSON(`${CONFIG.dataBase}search/i_${shard}.json`).catch(() => null));
  const d = await idShards.get(shard);
  if (!d) return null;
  const want = Number(id);
  let cur = 0;
  for (let i = 0; i < d.d.length; i++) {
    cur += d.d[i];
    if (cur === want) return [d.x[i] / 1e4, d.y[i] / 1e4];
    if (cur > want) break;
  }
  return null;
}

// Places and addresses: Photon (komoot), an OpenStreetMap geocoder that is free and keyless.
// One request per paused query (debounced), results cached, US only.
const geoCache = new Map();
async function geocode(q) {
  const key = q.toLowerCase();
  if (geoCache.has(key)) return geoCache.get(key);
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&lang=en&bbox=-179.2,17.5,-64.5,71.5`;
  const p = fetch(url, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : { features: [] })).then((j) => (j.features || [])
    .filter((f) => (f.properties.countrycode || '').toUpperCase() === 'US')
    .slice(0, 5)
    .map((f) => {
      const pr = f.properties, e = pr.extent;
      const detail = [pr.city && pr.city !== pr.name ? pr.city : null, pr.county, pr.state].filter(Boolean).join(', ');
      const name = pr.name || [pr.housenumber, pr.street].filter(Boolean).join(' ') || 'Place';
      return { name: pr.housenumber && pr.street ? `${pr.housenumber} ${pr.street}` : name, detail: detail || (pr.osm_value || ''),
        center: f.geometry.coordinates, bbox: e ? [e[0], e[3], e[2], e[1]] : null };
    })).catch(() => { geoCache.delete(key); return []; });
  geoCache.set(key, p);
  return p;
}

let searchItems = [], searchSel = -1;
async function runSearch(q) {
  const box = $('#search-results');
  const nq = norm(q);
  if (!nq) { box.hidden = true; $('#search').setAttribute('aria-expanded', 'false'); return; }
  const items = [];
  let placesP = null;
  if (/^\d{2,8}$/.test(nq)) {
    for (const c of CATALOG) if (c.h.startsWith(nq)) { items.push({ kind: 'huc', c }); if (items.length >= 8) break; }
  }
  if (/^\d{5,}$/.test(nq)) {
    const at = await idLookup(nq);
    if (at) items.unshift({ kind: 'reach', id: nq, at });
  }
  if (!/^\d+$/.test(nq)) {
    if (nq.length >= 3) placesP = geocode(q);
    for (const c of CATALOG) if (norm(c.n).includes(nq)) { items.push({ kind: 'huc', c }); if (items.length >= 6) break; }
    const k = /^[a-z0-9]/.test(nq) ? nq[0] : '_';
    const rows = await nameShard(k);
    let n = 0;
    for (const r of rows) {
      const nn = norm(r[0]);
      if (nn.startsWith(nq) || (nq.length > 2 && nn.includes(' ' + nq))) {
        items.push({ kind: 'river', r }); if (++n >= 12) break;
      }
    }
  }
  // Places come from an outside service. Wait a moment for it; if it is slow, show rivers and watersheds, and
  // add the places below them when they come, unless the list was closed or somebody is choosing in it.
  const add = (found) => { for (const p of found) items.push({ kind: 'place', p }); };
  const soon = placesP && await Promise.race([placesP, new Promise((go) => setTimeout(go, 600))]);
  if (soon) add(soon);
  showResults(q, items, !!placesP && !soon);
  if (placesP && !soon) { add(await placesP); if (!box.hidden && searchSel < 0) showResults(q, items, false, true); }
}

function showResults(q, items, waiting, late = false) {
  const box = $('#search-results');
  if ($('#search').value.trim() !== q) return; // stale
  searchItems = items; searchSel = -1;
  const hucs = items.filter((i) => i.kind === 'huc'), rivers = items.filter((i) => i.kind === 'river'), reaches = items.filter((i) => i.kind === 'reach');
  const places = items.filter((i) => i.kind === 'place');
  const rowHtml = (it, idx) => {
    if (it.kind === 'place') return `<button class="res" role="option" data-i="${idx}"><span class="ic"><svg viewBox="0 0 24 24"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg></span><span class="t">${esc(it.p.name)}</span><span class="m">${esc(it.p.detail)}</span></button>`;
    if (it.kind === 'huc') return `<button class="res" role="option" data-i="${idx}"><span class="dot" style="background:${STATUS[it.c.s].color}"></span><span class="t">${esc(it.c.n)}</span><span class="m">HUC8 ${it.c.h} · ${esc(it.c.st || '')}</span></button>`;
    if (it.kind === 'river') {
      const [name, o, km, , hucs2] = it.r;
      const c = BY_HUC.get(hucs2[0]);
      return `<button class="res" role="option" data-i="${idx}"><span class="t">${esc(name)}</span><span class="m">order ${o} · ${uLength(km)} · ${esc(c ? c.n : hucs2[0])}${hucs2.length > 1 ? ` +${hucs2.length - 1}` : ''}</span></button>`;
    }
    return `<button class="res" role="option" data-i="${idx}"><span class="t">Reach ${esc(it.id)}</span><span class="m">NWM feature ID</span></button>`;
  };
  let html = '';
  const idx = (it) => items.indexOf(it);
  if (reaches.length) html += '<h4>Reach</h4>' + reaches.map((it) => rowHtml(it, idx(it))).join('');
  const group = places.length ? '<h4>Places</h4>' + places.map((it) => rowHtml(it, idx(it))).join('') : '';
  if (!late) html += group;
  if (rivers.length) html += '<h4>Rivers and streams</h4>' + rivers.map((it) => rowHtml(it, idx(it))).join('');
  if (hucs.length) html += '<h4>Watersheds</h4>' + hucs.map((it) => rowHtml(it, idx(it))).join('');
  if (late) html += group;
  box.innerHTML = (html || waiting && '<div class="empty">Looking for places…</div>' || '<div class="empty">No matches. Try a town, a river, a watershed name, or an 8-digit HUC code.</div>')
    + (places.length ? '<div class="empty small">Place search: Photon / © OpenStreetMap</div>' : '');
  box.hidden = false; $('#search').setAttribute('aria-expanded', 'true');
}

function chooseSearch(i) {
  const it = searchItems[i];
  if (!it) return;
  $('#search-results').hidden = true;
  if (it.kind === 'huc') { selectHuc(it.c.h); return; }
  if (it.kind === 'place') {
    const p = it.p;
    if (p.bbox) map.fitBounds([[p.bbox[0], p.bbox[1]], [p.bbox[2], p.bbox[3]]], { padding: 60, maxZoom: 14 });
    else map.flyTo({ center: p.center, zoom: 13 });
    return;
  }
  if (it.kind === 'river') {
    const [name, , , , , b] = it.r;
    highlightName(name);
    map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 80, maxZoom: 13 });
    toast(`Highlighting ${name}. Click the river for its discharge.`);
    return;
  }
  if (it.kind === 'reach') {
    map.flyTo({ center: it.at, zoom: 13 });
    const turn = chooseSearch.turn = (chooseSearch.turn || 0) + 1, before = state.selectedReach;
    map.once('moveend', async () => { // on a slow line the tiles with the reach can take a while
      for (let k = 0; k < 20; k++) {
        await waitTiles(4000);
        if (turn !== chooseSearch.turn || before !== state.selectedReach) return; // the person went on to something else
        const f = map.querySourceFeatures('streams', { sourceLayer: 'streams', filter: ['==', ['get', 'id'], Number(it.id)] })[0];
        if (f) { selectReach(f); return; }
        await new Promise((go) => setTimeout(go, 500));
      }
      toast('The stream did not load. Try again in a moment.');
    });
  }
}

function bindSearch() {
  const input = $('#search'), pen = document.createElement('canvas').getContext('2d'), hint = () => { // the longest hint that fits
    const c = getComputedStyle(input), room = input.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) - 4; pen.font = c.font;
    input.placeholder = ['Search a place, river, watershed or HUC8 code', 'Search a place, river or watershed', 'Place, river, watershed', 'Search'].find((t) => pen.measureText(t).width <= room) || '';
  };
  hint(); addEventListener('resize', hint); document.fonts?.ready.then(hint);
  input.addEventListener('input', debounce(() => runSearch(input.value.trim()), 250));
  input.addEventListener('keydown', (e) => {
    const opts = $$('#search-results .res');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      searchSel = (searchSel + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
      opts.forEach((o, i) => o.setAttribute('aria-selected', String(i === searchSel)));
    } else if (e.key === 'Enter') {
      const o = opts[Math.max(0, searchSel)];
      if (o) chooseSearch(Number(o.dataset.i));
    } else if (e.key === 'Escape') { $('#search-results').hidden = true; }
  });
  $('#search-results').addEventListener('click', (e) => {
    const b = e.target.closest('.res'); if (b) chooseSearch(Number(b.dataset.i));
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) $('#search-results').hidden = true; });
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

/* ------------------------------------------------------------------ statistics */
function openStats() {
  const s = STATS;
  const cov = s.coverage;
  const tiles = [
    [fmt(cov.conus_mapped), `of ${fmt(cov.conus_huc8)} lower-48 watersheds mapped`],
    [fmt(lengthIn(s.network.km)), `${isUS() ? 'miles' : 'km'} of stream with flood maps`],
    [fmt(s.network.unique_reaches), 'NWM reaches'],
    [fmt(areaIn(s.flooded_km2['100'])), `${areaUnit()} flooded at 100-year`],
    [fmt(s.network.gaged), 'reaches with a USGS gauge'],
  ];
  const bars = PERIODS.filter((p) => s.flooded_km2[String(p)] > 0).map((p) => ({
    k: String(p), v: areaIn(s.flooded_km2[String(p)]), tip: `${p}-year: ${uArea(s.flooded_km2[String(p)])} in ${fmt(s.periods[String(p)].hucs)} watersheds` }));
  const body = `<div class="tiles">${tiles.map(([v, k]) => `<div class="tile"><div class="v">${v}</div><div class="k">${k}</div></div>`).join('')}</div>
    <div class="grid2">
      <div><div class="section-title">Total flooded area by return period, years</div>${barChart(bars, areaUnit())}
        <p class="note">500-year covers only the ${fmt(s.periods['500'].hucs)} LP-III watersheds, so it is not comparable with the other bars.</p></div>
      <div><div class="section-title">How the watersheds were mapped</div>
        ${table(['Method', 'Watersheds'], Object.entries(s.methods).map(([k, v]) => [k, fmt(v)]))}
        <div class="section-title">Coverage, all ${fmt(cov.huc8_total)} HUC8s</div>
        ${table(['Status', 'Watersheds'], Object.entries(STATUS).map(([k, v]) => [v.label, fmt(cov.status[k] || 0)]))}</div>
    </div>
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="true" data-tab="state">By state</button>
      <button role="tab" aria-selected="false" data-tab="huc2">By region</button>
      <button role="tab" aria-selected="false" data-tab="order">By stream order</button>
    </div>
    <div class="stats-sort" id="stats-sort"></div>
    <div class="table-wrap" id="stats-table"></div>
    <div class="actions-row"><button class="btn" id="stats-csv">Download these tables (CSV)</button></div>`;
  $('#stats-body').innerHTML = body;
  bindChartTips($('#stats-body'));
  const show = (k) => {
    $$('#stats-body [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === k)));
    renderStatsTable(k);
  };
  $$('#stats-body [data-tab]').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
  $('#stats-csv').addEventListener('click', downloadStatsCsv);
  show('state');
  if (!$('#dlg-stats').open) $('#dlg-stats').showModal();
}

function statsRows(k) {
  const s = STATS, A = areaUnit(), L = `Stream ${lengthUnit()}`, r1 = (v) => (v == null ? null : Math.round(v * 10) / 10), area = (v) => r1(areaIn(v)), len = (v) => Math.round(lengthIn(v));
  if (k === 'state') return {
    head: ['State', 'Watersheds', 'Reaches', L, `2-yr ${A}`, `100-yr ${A}`],
    rows: s.by_state.map((r) => [r.state, r.hucs, r.reaches, len(r.km), area(r.flooded_km2['2']), area(r.flooded_km2['100'])]),
  };
  if (k === 'huc2') return {
    head: ['Region', 'HUC8s', 'Mapped', 'Reaches', L, `100-yr ${A}`],
    rows: s.by_huc2.map((r) => [`${r.huc2} ${r.name || ''}`, r.hucs, r.mapped, r.reaches, len(r.km), area(r.flooded_km2['100'] ?? null)]),
  };
  return {
    head: ['Stream order', 'Reaches', L, `Median 100-yr ${flowUnit()}`, `2-yr ${A}`, `100-yr ${A}`],
    rows: s.by_order.map((r) => [r.order, r.reaches, len(r.km), r1(flowIn(r.q100_median)), area(r.flooded_km2['2']), area(r.flooded_km2['100'])]),
  };
}

let statsSort = { k: null, col: 0, dir: 1 };
function renderStatsTable(k) {
  const { head, rows } = statsRows(k);
  if (statsSort.k !== k) statsSort = { k, col: 0, dir: 1 };
  const sorted = [...rows].sort((a, b) => {
    const x = a[statsSort.col], y = b[statsSort.col];
    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * statsSort.dir;
  });
  $('#stats-table').innerHTML = `<table class="tbl"><thead><tr>${head.map((h, i) =>
    `<th class="sortable" data-col="${i}" aria-sort="${statsSort.col === i ? (statsSort.dir > 0 ? 'ascending' : 'descending') : 'none'}">${esc(h)}${statsSort.col === i ? (statsSort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
    <tbody>${sorted.map((r) => `<tr>${r.map((v, i) => `<td data-l="${esc(head[i])}">${typeof v === 'number' ? fmt(v, v % 1 ? 1 : 0) : esc(v ?? '–')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  // on a phone there is no table head to touch
  $('#stats-sort').innerHTML = `Sort by <select aria-label="Sort by">${head.map((h, i) => `<option value="${i}" ${i === statsSort.col ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select><button>${statsSort.col ? (statsSort.dir > 0 ? 'low first' : 'high first') : statsSort.dir > 0 ? 'A to Z' : 'Z to A'}</button>`;
  $('#stats-sort select').addEventListener('change', (e) => { const col = Number(e.target.value); statsSort = { k, col, dir: col ? -1 : 1 }; renderStatsTable(k); });
  $('#stats-sort button').addEventListener('click', () => { statsSort.dir *= -1; renderStatsTable(k); });
  $$('#stats-table th').forEach((th) => th.addEventListener('click', () => {
    const col = Number(th.dataset.col);
    statsSort = { k, col, dir: statsSort.col === col ? -statsSort.dir : (col ? -1 : 1) };
    renderStatsTable(k);
  }));
}

/* ------------------------------------------------------------------ export */
function csv(head, rows) {
  const q = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [head, ...rows].map((r) => r.map(q).join(',')).join('\n') + '\n';
}
function downloadBlob(name, text, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function downloadStatsCsv() {
  const parts = ['state', 'huc2', 'order'].map((k) => {
    const { head, rows } = statsRows(k);
    return `# ${k === 'state' ? 'By state (primary state of each watershed)' : k === 'huc2' ? 'By HUC2 region' : 'By NWM stream order'}\n` + csv(head, rows);
  });
  downloadBlob('national-flood-map-statistics.csv', parts.join('\n'));
}
function downloadCatalogCsv() {
  const head = ['huc8', 'name', 'states', 'area_km2', 'status', 'method', 'periods_yr', ...PERIODS.map((p) => `flooded_${p}yr_km2`),
    'hand_release', 'ciroh_coverage_pct', 'mapped_on', 'reaches', 'stream_km', 'named_reaches', 'usgs_gages', 'huc2_name', 'huc4_name', 'huc6_name'];
  const rows = CATALOG.map((c) => [c.h, c.n, c.st, c.a, STATUS[c.s].label, c.m, (c.p || []).join(' '), ...PERIODS.map((p) => c.w?.[String(p)]),
    c.hv, c.cov, c.d, c.r, c.km, c.nm, c.g, c.h2, c.h4, c.h6]);
  downloadBlob('national-flood-map-watersheds.csv', csv(head, rows));
}

async function exportPng() {
  toast('Preparing image…');
  await waitTiles(8000);
  map.triggerRepaint();
  await new Promise((res) => map.once('render', res));
  const src = map.getCanvas();
  const dpr = src.width / src.clientWidth;
  const out = document.createElement('canvas');
  out.width = src.width; out.height = src.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(src, 0, 0);
  const dark = isDark();
  const ink = dark ? '#f0efec' : '#0b0b0b', ink2 = dark ? '#c3c2b7' : '#52514e', card = dark ? 'rgba(26,26,25,0.92)' : 'rgba(252,252,251,0.94)';
  const s = (v) => v * dpr;
  const periods = state.mode === 'single' ? [state.single] : PERIODS.filter((p) => state.enabled.has(p));
  const W = s(262), lh = s(20), official = state.fema && map.getZoom() >= 13, H = s(64) + lh * (periods.length + (official ? 2 : 0)) + s(official ? 57 : 44);
  const x = s(16), y = out.height - H - s(16);
  ctx.fillStyle = card; roundRect(ctx, x, y, W, H, s(10)); ctx.fill();
  ctx.fillStyle = ink; ctx.font = `700 ${s(14)}px Inter, system-ui, sans-serif`; ctx.fillText('National Flood Map', x + s(12), y + s(22));
  ctx.fillStyle = ink2; ctx.font = `400 ${s(11)}px Inter, system-ui, sans-serif`;
  ctx.fillText(state.mode === 'single' ? `${state.single}-year flood extent` : 'Most frequent flood reaching each place', x + s(12), y + s(40));
  periods.forEach((p, i) => {
    const yy = y + s(54) + lh * i;
    ctx.fillStyle = state.mode === 'single' ? SINGLE[themeKey()] : RAMP[themeKey()][PERIODS.indexOf(p)];
    roundRect(ctx, x + s(12), yy, s(22), s(13), s(3)); ctx.fill();
    ctx.fillStyle = ink; ctx.font = `500 ${s(12)}px Inter, system-ui, sans-serif`; ctx.fillText(`${p}-year`, x + s(42), yy + s(11));
    ctx.fillStyle = ink2; ctx.fillText(`${CHANCE[p]} annual chance`, x + s(110), yy + s(11));
  });
  if (official) [['FEMA 1% zone', true], ['FEMA 0.2% zone', false]].forEach(([t, hatched], i) => {
    const yy = y + s(54) + lh * (periods.length + i), x0 = x + s(12), w = s(22), h = s(13);
    ctx.save(); ctx.strokeStyle = femaColor(); ctx.lineWidth = s(1.3); if (!hatched) ctx.setLineDash([s(3), s(2)]); ctx.strokeRect(x0, yy, w, h);
    if (hatched) { ctx.beginPath(); ctx.rect(x0, yy, w, h); ctx.clip(); ctx.beginPath(); for (let d = -h; d < w; d += s(5)) { ctx.moveTo(x0 + d, yy); ctx.lineTo(x0 + d + h, yy + h); } ctx.stroke(); }
    ctx.restore(); ctx.fillStyle = ink; ctx.font = `500 ${s(12)}px Inter, system-ui, sans-serif`; ctx.fillText(t, x + s(42), yy + s(11));
  });
  ctx.fillStyle = ink2; ctx.font = `400 ${s(9.5)}px Inter, system-ui, sans-serif`;
  const fy = y + s(60) + lh * (periods.length + (official ? 2 : 0));
  ctx.fillText('Research product, not a regulatory flood map.', x + s(12), fy);
  ctx.fillText(`${location.host}${location.pathname} · ${new Date().toISOString().slice(0, 10)}`, x + s(12), fy + s(13));
  ctx.fillText('Basemap © OpenStreetMap, OpenFreeMap; USGS', x + s(12), fy + s(26));
  if (official) ctx.fillText('Flood zones: FEMA National Flood Hazard Layer', x + s(12), fy + s(39));
  out.toBlob((b) => {
    const url = URL.createObjectURL(b);
    const a = Object.assign(document.createElement('a'), { href: url, download: `flood-map-${new Date().toISOString().slice(0, 10)}.png` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('Image saved');
  }, 'image/png');
}
// Resolves when the visible tiles are loaded (or after `ms`), without relying on 'idle',
// which a failed source would block forever.
function waitTiles(ms) {
  return new Promise((res) => {
    if (map.areTilesLoaded()) return res();
    const t = setTimeout(done, ms);
    function check() { if (map.areTilesLoaded()) done(); }
    function done() { clearTimeout(t); map.off('render', check); map.off('idle', done); res(); }
    map.on('render', check); map.on('idle', done);
  });
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/* ------------------------------------------------------------------ about */
function fillAbout() {
  const m = STATS.methods;
  const cov = STATS.coverage;
  const set = (k, v) => $$(`[data-fill="${k}"]`).forEach((el) => { el.textContent = v; });
  set('m-ciroh', fmt(m.CIROH || 0));
  set('m-lp3', fmt((m['LP-III'] || 0) + (m.Hybrid || 0)));
  set('n500', fmt(STATS.periods['500'].hucs));
  set('hand', META?.sources?.hand_release || '4.9.9.0');
  set('coverage', `${fmt(cov.conus_mapped)} of the ${fmt(cov.conus_huc8)} watersheds (HUC8) in the lower 48 states have flood extents, ` +
    `${uLength(STATS.network.km)} of stream in ${fmt(STATS.network.unique_reaches)} NWM reaches. The remaining lower-48 HUC8s are open water or lie mostly in Canada or Mexico.`);
  set('generated', `Data generated ${STATS.generated}.`);
  $$('[data-fill-href="hf"]').forEach((a) => { a.href = CONFIG.hfPage; });
  $('#citation').textContent = META?.citation || '';
  if (META?.dictionary) {
    $('#dictionary').innerHTML = Object.entries(META.dictionary).map(([group, fields]) =>
      `<p><strong>${esc(group)}</strong></p><table class="tbl dict"><thead><tr><th>Field</th><th>Meaning</th></tr></thead><tbody>${
        Object.entries(fields).map(([f, d]) => `<tr><td><code>${esc(f)}</code></td><td>${esc(d)}</td></tr>`).join('')}</tbody></table>`).join('');
  }
}

/* ------------------------------------------------------------------ hash */
function setHashParam(k, v) {
  const p = new URLSearchParams(location.hash.slice(1));
  if (v == null) p.delete(k); else p.set(k, v);
  history.replaceState(null, '', '#' + p.toString().replace(/%2F/g, '/'));
}
function getHashParam(k) { return new URLSearchParams(location.hash.slice(1)).get(k); }

/* ------------------------------------------------------------------ boot */
async function boot() {
  loadState(); applyTheme(); syncControls();
  try {
    const [cat, stats, meta] = await Promise.all([loadJSON('data/catalog.json'), loadJSON('data/stats.json'), loadJSON('data/metadata.json').catch(() => null)]);
    CATALOG = cat.hucs; STATS = stats; META = meta;
    BY_HUC = new Map(CATALOG.map((c) => [c.h, c]));
  } catch (e) {
    toast('Could not load the map catalog. Reload the page to try again.', 8000);
    console.error(e);
  }
  initMap();
  renderLegend(); bindControls(); bindSearch(); bindHucList();
  if (STATS) fillAbout();
  const h = getHashParam('huc');
  if (h) map.once('load', () => selectHuc(h, { fly: !getHashParam('map') }));
  if (!store.get('seenIntro', false) && !h && !navigator.webdriver) {
    $('#dlg-intro').showModal();
    $('#dlg-intro').addEventListener('close', () => store.set('seenIntro', true), { once: true });
  }
  window.__nfm = { map, state, tileValues, LUT: () => LUT, refreshFlood };
}
boot();
