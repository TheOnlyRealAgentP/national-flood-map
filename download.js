/* Flood areas as files for GIS and CAD: GeoPackage, Shapefile, GeoJSON, KML, with a table of the streams
 * and a read-me. The work itself is done in download-worker.js and core/src/job.rs.
 */
'use strict';

const CELLS = 256 * 2 ** 14;       // cells of the flood map around the world
const MAX_TILES = 400;             // about 30 by 30 miles at 40 degrees north
const FORMATS = [
  { k: 'gpkg', n: 0, name: 'GeoPackage', says: 'QGIS, ArcGIS Pro', ends: ['.gpkg'] },
  { k: 'shp', n: 1, name: 'Shapefile', says: 'any GIS, Civil 3D', ends: ['.shp', '.shx', '.dbf'] },
  { k: 'geojson', n: 2, name: 'GeoJSON', says: 'web maps, scripts', ends: ['.geojson'] },
  { k: 'kml', n: 3, name: 'KML', says: 'Google Earth', ends: ['.kml'] },
];
const get = { area: null, floods: new Set([100]), formats: new Set(['gpkg']), plane: false, ring: null, drawing: null, worker: null, ready: null, turn: 0 };

/* ---------------------------------------------------------------- the area */
const cellOf = ([lon, lat]) => [(lon + 180) / 360 * CELLS, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * CELLS];
function gridOf(ring) {
  const c = ring.map(cellOf), xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
  const x0 = Math.floor(Math.min(...xs) / 256), x1 = Math.floor(Math.max(...xs) / 256), y0 = Math.floor(Math.min(...ys) / 256), y1 = Math.floor(Math.max(...ys) / 256);
  return { ring: c, x0, x1, y0, y1, tiles: (x1 - x0 + 1) * (y1 - y0 + 1) };
}
/** Corners of the part of the map that no panel covers. */
function viewRing() {
  const box = map.getCanvas().getBoundingClientRect(), free = { l: box.left + 6, t: box.top + 6, r: box.right - 6, b: box.bottom - 6 };
  for (const [q, side] of [['#panel-left', 'l'], ['#panel-right', 'r'], ['#dock', 'b']]) {
    const e = $(q), p = e?.getBoundingClientRect(); if (!p?.width || !p.height || p.top >= box.bottom - 6) continue;
    if (side === 'b' || innerWidth <= 760) free.b = Math.min(free.b, p.top - 6); else if (side === 'l') free.l = Math.max(free.l, p.right + 6); else free.r = Math.min(free.r, p.left - 6);
  }
  return [[free.l, free.t], [free.r, free.t], [free.r, free.b], [free.l, free.b]].map(([x, y]) => { const c = map.unproject([x - box.left, y - box.top]); return [c.lng, c.lat]; });
}
function ringSize(ring) { // m2 on the sphere that fits the middle latitude
  const la = ring.reduce((s, p) => s + p[1], 0) / ring.length, k = M_LON * Math.cos(la * Math.PI / 180); let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]); return Math.abs(a / 2) * k * M_LAT;
}
/** The watershed that is open, or else the one in the middle of the map. */
function shedHere() {
  let h = state.selectedHuc;
  if (!h && map) h = map.queryRenderedFeatures(map.project(map.getCenter()), { layers: ['huc8-hit'] })[0]?.properties.h;
  const c = h && BY_HUC.get(h); return c?.s === 'mapped' && Object.values(c.w || {}).some((v) => v > 0) ? c : null;
}
function inRing(ring, [x, y]) { let odd = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if ((ring[i][1] > y) !== (ring[j][1] > y) && x < (ring[j][0] - ring[i][0]) * (y - ring[i][1]) / (ring[j][1] - ring[i][1]) + ring[i][0]) odd = !odd; return odd; }

/* ---------------------------------------------------------------- streams of the area */
const streamsPM = new pmtiles.PMTiles(CONFIG.dataBase + 'streams.pmtiles');
/** Features of one layer of a vector tile: { properties, lines } with corners in tile parts of 0 to 1. */
function readTile(buf) {
  const b = new Uint8Array(buf), d = new DataView(b.buffer, b.byteOffset, b.byteLength), txt = new TextDecoder(), out = [];
  const num = (c) => { let v = 0, m = 1, x; do { x = b[c.at++]; v += (x & 127) * m; m *= 128; } while (x > 127); return v; }, zig = (v) => (v % 2 ? -(v + 1) / 2 : v / 2);
  const each = (at, end, use) => { const c = { at }; while (c.at < end) { const key = num(c), kind = key & 7, tag = key >> 3; if (kind === 2) { const n = num(c); use(tag, c.at, c.at + n); c.at += n; } else if (kind === 0) use(tag, num(c)); else { use(tag, c.at, kind === 1 ? 8 : 4); c.at += kind === 1 ? 8 : 4; } } };
  each(0, b.length, (t, at, end) => {
    if (t !== 3) return; const keys = [], values = [], feats = []; let size = 4096;
    each(at, end, (k, p, q) => {
      if (k === 2) feats.push([p, q]); else if (k === 3) keys.push(txt.decode(b.subarray(p, q))); else if (k === 5) size = p;
      else if (k === 4) { let v = null; each(p, q, (w, a, z) => { v = w === 1 ? txt.decode(b.subarray(a, z)) : w === 2 ? d.getFloat32(a, true) : w === 3 ? d.getFloat64(a, true) : w === 6 ? zig(a) : w === 7 ? !!a : a; }); values.push(v); }
    });
    for (const [p, q] of feats) {
      const f = { properties: {}, lines: [] };
      each(p, q, (k, a, z) => {
        if (k === 2) { const c = { at: a }; while (c.at < z) { const key = keys[num(c)]; f.properties[key] = values[num(c)]; } }
        if (k === 4) { const c = { at: a }; let x = 0, y = 0, line = null; while (c.at < z) { const m = num(c), n = m >> 3; if ((m & 7) === 7) continue; for (let i = 0; i < n; i++) { x += zig(num(c)); y += zig(num(c)); if ((m & 7) === 1) f.lines.push(line = []); line.push([x / size, y / size]); } } }
      });
      out.push(f);
    }
  });
  return out;
}
async function streamsInside(ring) {
  const z = (await streamsPM.getHeader()).maxZoom, k = 2 ** (14 - z), g = gridOf(ring), side = 256 * k, found = new Map(), todo = [];
  for (let y = Math.floor(g.y0 / k); y <= Math.floor(g.y1 / k); y++) for (let x = Math.floor(g.x0 / k); x <= Math.floor(g.x1 / k); x++) todo.push([x, y]);
  await Promise.all(todo.map(async ([x, y]) => {
    const t = await streamsPM.getZxy(z, x, y); if (!t?.data) return;
    for (const f of readTile(t.data)) if (!found.has(f.properties.id) && f.lines.some((l) => l.some(([u, v]) => inRing(g.ring, [(x + u) * side, (y + v) * side])))) found.set(f.properties.id, f.properties);
  }));
  return [...found.values()];
}
function readCsv(text) {
  const rows = [[]]; let v = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') v += c; else if (text[i + 1] === '"') { v += c; i++; } else quoted = false; } else if (c === '"') quoted = true; else if (c === ',') { rows.at(-1).push(v); v = ''; } else if (c === '\n') { rows.at(-1).push(v); rows.push([]); v = ''; } else if (c !== '\r') v += c;
  }
  if (v || rows.at(-1).length) rows.at(-1).push(v); else rows.pop();
  const head = rows.shift(); return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
async function streamsOfShed(h) {
  const n = (v) => (v === '' || v == null ? null : Number(v));
  return readCsv(await ask(`${CONFIG.dataBase}reaches/${h}.csv`, (r) => r.text(), { timeout: 60000, tries: 2 })).map((r) => ({ id: Number(r.feature_id), n: r.name, h: r.huc8, o: Number(r.order), L: n(r.length_m) / 1000, s: n(r.slope), g: r.gage, da: n(r.drainage_km2), lk: r.lake === 'True' ? 1 : 0,
    ...Object.fromEntries(PERIODS.flatMap((p) => [[`q${p}`, n(r[`q${p}yr_cms`])], [`a${p}`, n(r[`flooded${p}yr_km2`])]])) }));
}
async function streamTable(reaches, floods) {
  const us = isUS(), q = us ? 'cfs' : 'cms', u = us ? 'ft' : 'm', a = us ? 'acres' : 'km2', r = (v, d) => (v == null || !Number.isFinite(v) ? '' : Number(v.toFixed(d)));
  const head = ['feature_id', 'name', 'huc8', 'stream_order', us ? 'length_mi' : 'length_km', 'slope', us ? 'drainage_mi2' : 'drainage_km2', 'usgs_gauge_here',
    ...floods.flatMap((p) => [`flow_${p}yr_${q}`, `water_above_bed_${p}yr_${u}`, `flooded_${p}yr_${a}`]), 'checked_at_gauge', 'map_flow_over_gauge_flow_100yr', 'flow_check', 'note'];
  const rows = [], sum = { all: reaches.length, checked: 0, low: 0, high: 0, beyond: 0, odd: 0 };
  for (const p of reaches.sort((x, y) => y.o - x.o || (y.da ?? 0) - (x.da ?? 0))) {
    const st = await stagesOf(p).catch(() => null), c = flowCheck(p.id), why = st?.why;
    if (c) { sum.checked++; if (c.fit === 'low') sum.low++; if (c.fit === 'high') sum.high++; } if (why === 4) sum.beyond++; if (st?.odd && floods.includes(500)) sum.odd++;
    rows.push([p.id, p.n, p.h, p.o, r(us ? p.L * 0.621371 : p.L, 2), r(p.s, 5), r(us ? p.da * 0.386102 : p.da, 1), p.g,
      ...floods.flatMap((t) => { const i = PERIODS.indexOf(t), h = st?.stages[i], f = p[`q${t}`], w = p[`a${t}`]; return [f == null ? '' : r(us ? f * CFS : f, us ? 1 : 3), r(us ? h / 0.3048 : h, 2), w == null ? '' : r(us ? w * 247.105 : w, us ? 2 : 5)]; }),
      c ? c.gauge.g : '', c ? r(c.ratio, 2) : '', c ? { low: 'map under half of the gauge', high: 'map more than double the gauge', ok: 'within a factor of 2' }[c.fit] : 'no gauge to check against', [st ? NO_STAGE[why] || '' : 'Heights could not be read.', regionText(p, floods, st), floods.includes(500) ? oddText(st) : ''].filter(Boolean).map(plain).join(' ')]);
  }
  return { text: csv(head, rows), sum, sheds: [...new Set(reaches.map((p) => p.h))].map((h) => BY_HUC.get(h)).filter(Boolean), regions: [...new Set(reaches.map((p) => regionText({ h: p.h, id: -1 }, floods)))].filter(Boolean) };
}

/* ---------------------------------------------------------------- coordinates */
/** Description of a state plane zone in the words ArcGIS and GDAL both read. */
function planeWkt(z) {
  const par = (n, v) => `PARAMETER["${n}",${v}]`, [kind, lat, lon, a, b, fe, fn] = z.p, ft = (v) => Number((v * z.k).toFixed(6));
  return `PROJCS["NAD_1983_${z.short.replace(/\W+/g, '_')}_Feet",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["${kind === 1 ? 'Lambert_Conformal_Conic' : 'Transverse_Mercator'}"],`
    + [par('False_Easting', ft(fe)), par('False_Northing', ft(fn)), par('Central_Meridian', lon), ...(kind === 1 ? [par('Standard_Parallel_1', a), par('Standard_Parallel_2', b)] : [par('Scale_Factor', a)]), par('Latitude_Of_Origin', lat)].join(',')
    + `,UNIT["${z.k === USFT ? 'Foot_US' : 'Foot'}",${z.k === USFT ? '0.3048006096012192' : '0.3048'}]]`;
}
const DEGREES = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
/** What the files need to know about their coordinates: [8 numbers for the job, authority, code, name, WKT]. */
function systemOf(z) {
  if (!z) return { plane: [0, 0, 0, 0, 0, 0, 0, 1], words: ['EPSG', '4326', 'WGS 84', DEGREES], name: 'longitude and latitude, WGS 84 (EPSG:4326)', wkt: DEGREES };
  const own = z.crs.match(/^(EPSG|ESRI):(\d+)$/), wkt = planeWkt(z);
  return { plane: [...z.p, z.k], words: own ? [own[1], own[2], z.name, wkt] : ['NONE', '100001', z.name, wkt], name: `${z.name} (${z.crs})`, wkt };
}

/* ---------------------------------------------------------------- the read-me */
const SOURCE = 'National Flood Map, https://nationalfloodmap.com. NOAA HAND and National Water Model';
const LIMITS = 'Modeled, research use. Not a FEMA map. Not for insurance, permits or design without checking.';
function readme({ title, areaText, system, floods, traced, sum, sheds, regions, files, when }) {
  const us = isUS(), size = (m2) => `${fmt(m2 / 4046.8726, 1)} acres (${fmt(m2 / 1e6, 3)} km2)`, none = floods.filter((p) => !traced.some((t) => t.years === p && t.cells));
  const para = (t) => wrap(plain(t), 92).join('\n');
  return [`${title}`, '='.repeat(title.length), '', para(`Made ${when.slice(0, 10)} with the National Flood Map, https://nationalfloodmap.com`), '',
    'NOT A REGULATORY MAP', para('Not for insurance, permits or design without checking against a local study, and not for emergency response. These are modeled flood extents for research and first looks, not FEMA Flood Insurance Rate Maps. Dry here does not mean safe. FEMA\'s maps: https://msc.fema.gov'), '',
    'WHAT IS IN HERE', ...files.map(([n, t]) => para(`${n}: ${t}`)), '', 'AREA', para(areaText), '',
    'FLOODED AREA', ...traced.filter((t) => t.cells).map((t) => `${`${t.years}-year`.padEnd(9)} ${`(${100 / t.years}% a year)`.padEnd(13)} ${size(t.area)}, ${fmt(t.polygons)} part${t.polygons === 1 ? '' : 's'}`),
    ...(none.length ? [para(`Nothing for the ${none.map((p) => `${p}-year`).join(', ')} flood: the map has none in this area.${none.includes(500) ? ' The 500-year flood exists in 171 watersheds only.' : ''}`)] : []), '',
    'DATE OF THE DATA', para(`Flood map: version ${META?.version || '1'} of ${META?.generated || '2026'}. The terrain and the streams are those of the releases below; later changes on the ground are not in the map.`),
    ...sheds.map((c) => para(`Watershed ${c.h}, ${c.n}: mapped ${c.d || 'in 2026'}, HAND release ${c.hv || 'not noted'}, flows by the ${c.m} method.`)), '',
    'COORDINATES AND DATUM', para(`Coordinates: ${system.name}. Horizontal datum: ${system.plane[0] ? 'NAD83' : 'WGS 84'}. Vertical datum: none, because the outlines carry no heights.`), ...(system.plane[0] ? [para('The web map is taken as NAD83; expect a shift of up to about 3 to 6 ft against survey control.')] : []),
    para(`GeoJSON and KML always use longitude and latitude, WGS 84.`),
    para(`The outlines follow the cells of the map, 9.55 m wide at the equator and about ${fmt(9.55 * Math.cos(middleNow()[1] * Math.PI / 180), 1)} m here. They are not smoothed.`),
    para(`"water_above_bed" in streams.csv is the height of the water over the model's river bed in ${us ? 'feet' : 'meters'}, not a level. For a water level in NAVD88, make a cross section on the map.`), '',
    'FIELDS OF THE OUTLINES', 'years        return period', 'chance_pct   chance in any one year, %', 'area_acres   flooded area, acres', 'area_km2     flooded area, km2', 'parts        number of separate pieces', 'source, limits', '',
    'HOW THE FLOWS COMPARE WITH USGS GAUGES', para(sum ? `${fmt(sum.all)} stream reach${sum.all === 1 ? ' touches' : 'es touch'} this area. ${sum.checked ? `A USGS gauge on the same river can check ${fmt(sum.checked)} of them. The map's 100-year flow is under half of the gauge's on ${fmt(sum.low)} and more than double on ${fmt(sum.high)}. Where it is too low, the flood is probably drawn too small.` : 'No USGS gauge can check any of them, so nobody knows how well the flows fit here.'}${sum.beyond ? ` On ${fmt(sum.beyond)} the 100-year flow is larger than NOAA's table goes; the flood there may be too small or missing.` : ''}${sum.odd ? ` On ${fmt(sum.odd)} the 500-year flow is more than 5 times the 100-year flow, which is hardly ever seen at a gauge. Mostly the 100-year flow is then too small and the 500-year flow too large. Do not rely on the 500-year flood there.` : ''}` : 'The streams could not be read, so there is no table and no gauge check in this download.'),
    ...regions.map(para), para('How good the map is across the country: https://nationalfloodmap.com/validation.html'), '',
    'LIMITS', para('Levees, dams, bridges and culverts are not represented, or only in part. Pits and hollows lower than the stream show as flooded. Each piece of stream floods only its own strip of land. Small streams depend most on the terrain data.'), '',
    'SOURCES', para('Terrain and rating tables: NOAA Office of Water Prediction, Height Above Nearest Drainage (HAND), release 4.9.9.0. Flows: National Water Model return periods from CIROH, or a Log-Pearson III fit to the NWM v3.0 retrospective. Gauge statistics: USGS StreamStats.'),
    '',
    'HOW TO CITE', para(`Data (license ${META?.license?.data || 'CC BY 4.0'}): ${META?.citation || 'National Flood Map, https://nationalfloodmap.com'}`), para('Papers on the method, and on how certain such maps and flows are:'), '', ...REFERENCES.map(para), ''].join('\r\n');
}
const REFERENCES = [
  'Aristizabal, F., et al. (2023). Extending Height Above Nearest Drainage to model multiple fluvial sources in flood inundation mapping applications for the U.S. National Water Model. Water Resources Research. https://doi.org/10.1029/2022WR032039',
  'Hales, R. C., Sowby, R. B., Williams, G. P., Nelson, E. J., Ames, D. P., Dundas, J. B., & Ogden, J. (2022). SABER: A model-agnostic postprocessor for bias correcting discharge from large hydrologic models. Hydrology, 9(7), 113. https://doi.org/10.3390/hydrology9070113',
  'Maghami, I., Ames, D. P., Aghababaei, A., Chapagain, A. R., Anderson, J. M., & Garcia, J. J. (2026). How well do U.S. National Water Model short-range forecasts predict flood event timing and magnitude? Journal of Hydrology: Regional Studies, 64, 103108. https://doi.org/10.1016/j.ejrh.2026.103108',
  'Omer, C. R., Nelson, E. J., & Zundel, A. K. (2003). Impact of varied data resolution on hydraulic modeling and floodplain delineation. JAWRA, 39(2), 467-475. https://doi.org/10.1111/j.1752-1688.2003.tb04399.x',
  'Smemoe, C. M., Nelson, E. J., Zundel, A. K., & Miller, A. W. (2007). Demonstrating floodplain uncertainty using flood probability maps. JAWRA, 43(2), 359-371. https://doi.org/10.1111/j.1752-1688.2007.00028.x',
  'Wagle, P., et al. (2026). Integrating modeled flood maps from the National Water Model and diverse sources for enhanced forecasting and preparedness. JAWRA, 62(2), e70107. https://doi.org/10.1111/1752-1688.70107',
];

/* ---------------------------------------------------------------- the panel */
const bytesText = (n) => (n >= 1e6 ? `${fmt(n / 1e6, 1)} MB` : `${fmt(Math.max(1, n / 1e3))} KB`);
const areaText = (m2) => (isUS() && m2 < 5.2e6 ? `${fmt(m2 / 4046.8726, m2 < 8e4 ? 1 : 0)} acres` : uArea(m2 / 1e6, m2 < 2.6e7 ? 1 : 0)); // acres up to 2 square miles
const centerOf = (ring) => [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
function tooLarge(ring) { return gridOf(ring).tiles > MAX_TILES; }

const getOpen = () => !$('#panel-right').hidden && !!$('#details .get');
function openGet(area) {
  if (section.mode) setSectionMode(false);
  get.shed = shedHere();
  if (area) get.area = area;
  if (!get.area || (get.area === 'shed' && !get.shed) || (get.area === 'drawn' && !get.ring)) get.area = !tooLarge(viewRing()) ? 'view' : get.shed ? 'shed' : 'view';
  state.redraw = drawGet; drawGet();
}
function drawGet() {
  const view = viewRing(), big = tooLarge(view), c = get.shed, pick = (v, off, title, more) => `<label class="pick ${off ? 'off' : ''}"><input type="radio" name="get-area" value="${v}" ${get.area === v ? 'checked' : ''} ${off ? 'disabled' : ''}><span><b>${title}</b><small>${more}</small></span></label>`;
  openDetails(`<div class="get"><div class="kicker">Download</div><h2>Flood areas for GIS</h2>
    <fieldset><legend>Area</legend>
      ${pick('view', big, 'What the map shows', big ? 'Too large. Zoom in, or take the watershed.' : areaText(ringSize(view)))}
      ${pick('drawn', !get.ring, 'An area I draw', get.ring ? `${areaText(ringSize(get.ring))}, ${get.ring.length} corners` : 'Not drawn yet')}
      <button class="btn" data-draw>${get.ring ? 'Draw again' : 'Draw on the map'}</button>
      ${c ? pick('shed', false, `Watershed ${esc(c.n)}`, `${c.h}, ${uArea(c.a)}`) : ''}</fieldset>
    <fieldset><legend>Floods</legend><div class="chips">${PERIODS.map((p) => `<label><input type="checkbox" name="get-flood" value="${p}" ${get.floods.has(p) ? 'checked' : ''}><span>${p}-year</span></label>`).join('')}</div></fieldset>
    <fieldset><legend>Files</legend>${FORMATS.map((f) => `<label class="pick"><input type="checkbox" name="get-format" value="${f.k}" ${get.formats.has(f.k) ? 'checked' : ''}><span><b>${f.name}</b><small>${f.says}</small></span></label>`).join('')}
      <p class="note">Always with a table of the streams (CSV) and a read-me.</p></fieldset>
    <fieldset><legend>Coordinates</legend>
      <label class="pick"><input type="radio" name="get-plane" value="" ${get.plane ? '' : 'checked'}><span><b>Longitude and latitude</b><small>WGS 84</small></span></label>
      <label class="pick"><input type="radio" name="get-plane" value="1" ${get.plane ? 'checked' : ''}><span><b>State plane, feet</b><small data-zone>NAD83, the zone of the area</small></span></label></fieldset>
    <div class="get-go" aria-live="polite"><button class="btn primary" data-make>Prepare the files</button></div>
    ${c ? `<div class="section-title">As a grid</div><div class="downloads"><a href="${CONFIG.dataBase}cogs/${c.h}.tif" download>GeoTIFF of ${esc(c.n)}<small data-tif>whole watershed, all floods in one file</small></a></div>` : ''}</div>`);
  const root = $('#details .get'), reset = get.reset = () => { stopWork(); $('.get-go', root).innerHTML = '<button class="btn primary" data-make>Prepare the files</button>'; $('[data-make]', root).disabled = !get.floods.size || !get.formats.size; $('[data-make]', root).onclick = makeFiles; };
  root.addEventListener('change', (e) => {
    const t = e.target, flip = (set, v) => { if (t.checked) set.add(v); else set.delete(v); };
    if (t.name === 'get-area') get.area = t.value; if (t.name === 'get-flood') flip(get.floods, Number(t.value)); if (t.name === 'get-format') flip(get.formats, t.value); if (t.name === 'get-plane') get.plane = !!t.value;
    reset(); showArea(); zoneName();
  });
  $('[data-draw]', root).onclick = startDrawing;
  reset(); showArea(); zoneName(); if (get.area === 'view' && big) $('[data-make]', root).disabled = true;
  if (c) fetch(`${CONFIG.dataBase}cogs/${c.h}.tif`, { method: 'HEAD' }).then((r) => { const n = Number(r.headers.get('content-length')), el = $('[data-tif]', root); if (r.ok && n > 2000 && el) el.textContent = `whole watershed, all floods in one file, ${bytesText(n)}`; }).catch(() => {});
}
const ringNow = () => (get.area === 'drawn' ? get.ring : get.area === 'shed' ? null : viewRing());
const middleNow = () => (get.area === 'shed' && get.shed?.b ? [(get.shed.b[0] + get.shed.b[2]) / 2, (get.shed.b[1] + get.shed.b[3]) / 2] : centerOf(ringNow() || viewRing()));
function zoneName() { planeZone(middleNow()).then((z) => { const el = $('#details [data-zone]'); if (el) el.textContent = `NAD83, ${z.short}`; }).catch(() => {}); }
function stopWork() { get.turn++; get.worker?.terminate(); get.worker = null; if (get.ready) { URL.revokeObjectURL(get.ready); get.ready = null; } }

async function makeFiles() {
  stopWork();
  const turn = get.turn, here = () => turn === get.turn, box = $('#details .get-go'), floods = PERIODS.filter((p) => get.floods.has(p)), formats = FORMATS.filter((f) => get.formats.has(f.k)), ring = ringNow(), shed = get.area === 'shed' ? get.shed : null;
  const say = (t, p) => { if (here()) { $('.get-say', box).textContent = t; $('progress', box).value = p; } };
  box.innerHTML = '<p class="get-say">Reading the flood map…</p><progress max="1" value="0"></progress><button class="btn" data-stop>Stop</button>';
  const again = (t, word = 'Try again') => { box.innerHTML = `<p class="xs-box warn">${esc(t)}</p><button class="btn primary" data-make>${word}</button>`; $('[data-make]', box).onclick = makeFiles; };
  $('[data-stop]', box).onclick = () => { stopWork(); drawGet(); };
  const w = get.worker = new Worker('download-worker.js'); let wait = null;
  const answer = (key) => new Promise((ok, no) => { wait = { key, ok, no }; });
  w.onmessage = ({ data: m }) => { if (!here()) return; if (m.progress) say(m.progress < 0.9 ? 'Reading the flood map…' : 'Writing the files…', m.progress); else if (m.failed) wait?.no(new Error(m.failed)); else if (wait && m[wait.key]) wait.ok(m); };
  w.onerror = (e) => wait?.no(new Error(e.message || 'the helper did not start'));
  try {
    const traced = answer('traced'), bits = floods.map((p) => [PERIODS.indexOf(p), p]); traced.catch(() => {});
    if (shed) w.postMessage({ do: 'start', grid: { url: `${CONFIG.dataBase}cogs/${shed.h}.tif` }, floods: bits });
    else {
      const g = gridOf(ring), width = (g.x1 - g.x0 + 1) * 256;
      if (g.tiles > MAX_TILES) throw new Error('this area is too large: zoom in or draw a smaller one');
      w.postMessage({ do: 'start', grid: { left: g.x0 * 256, top: g.y0 * 256, width, ring: g.ring }, floods: bits });
      for (let y = g.y0; y <= g.y1; y++) {
        const band = new Uint8Array(width * 256);
        await Promise.all(Array.from({ length: g.x1 - g.x0 + 1 }, async (_, i) => { const t = await tileValues(14, g.x0 + i, y); if (t) for (let r = 0; r < 256; r++) band.set(t.subarray(r * 256, r * 256 + 256), r * width + i * 256); }));
        if (!here()) return; w.postMessage({ do: 'band', cells: band }, [band.buffer]); say('Reading the flood map…', 0.6 * (y - g.y0 + 1) / (g.y1 - g.y0 + 1));
      }
    }
    w.postMessage({ do: 'trace' });
    const [{ traced: found }, streams, zone] = await Promise.all([traced, (shed ? streamsOfShed(shed.h) : streamsInside(ring)).then(async (r) => { await loadFlows().catch(() => {}); return streamTable(r, floods); }).catch((e) => { console.warn(e); return null; }), get.plane ? planeZone(middleNow()) : null]);
    if (!here()) return;
    if (!found.some((t) => t.cells)) return again(`The map has no ${floods.map((p) => `${p}-year`).join(' or ')} flood in this area.${floods.includes(500) ? ' The 500-year flood exists in 171 watersheds only.' : ''} Choose another flood or another area.`, 'Prepare the files');
    const when = new Date().toISOString(), system = systemOf(zone), plain4 = systemOf(null), name = shed ? shed.h : `${middleNow().map((v) => Math.abs(v).toFixed(3).replace('.', '_')).reverse().join('N_')}W`, base = `flood_areas_${name}`; // ArcGIS takes no dots or hyphens in names
    const title = shed ? `Flood areas of the watershed ${shed.n} (${shed.h})` : 'Flood areas of a part of the map', about = `${title}. ${SOURCE}. Made ${when.slice(0, 10)}. ${LIMITS}`;
    const words = (s) => ['flood_areas', plain(about), ...s.words, when, plain(SOURCE), plain(LIMITS)];
    const colors = floods.map((p) => RAMP.light[PERIODS.indexOf(p)].slice(1)).map((c) => `a0${c.slice(4, 6)}${c.slice(2, 4)}${c.slice(0, 2)}`);
    const texts = [], list = [];
    for (const f of formats) { list.push([f.ends.map((e) => base + e).concat(f.k === 'shp' ? [`${base}.prj`, `${base}.cpg`] : []).join(', '), `${f.name}, one feature for each flood. ${f.n < 2 ? system.name : plain4.name}.`]); if (f.k === 'shp') texts.push([`${base}.prj`, system.wkt], [`${base}.cpg`, 'UTF-8']); }
    if (streams) { texts.push(['streams.csv', streams.text]); list.push(['streams.csv', `${fmt(streams.sum.all)} stream reach${streams.sum.all === 1 ? '' : 'es'} with flow, height of the water above the model's bed, flooded area and gauge check.`]); }
    const where = shed ? `Watershed ${shed.h}, ${shed.n}, ${areaText(shed.a * 1e6)}.` : `${areaText(ringSize(ring))}. Corners (longitude, latitude): ${ring.map((p) => p.map((v) => v.toFixed(6)).join(', ')).join('; ')}.`;
    texts.push(['README.txt', readme({ title, areaText: where, system, floods, traced: found, sum: streams?.sum, sheds: shed ? [shed] : (streams?.sheds || []), regions: streams?.regions || [], files: list, when })]);
    const done = answer('blob'); w.postMessage({ do: 'write', base, texts, formats: formats.map((f) => { const s = f.n < 2 ? system : plain4; return [f.n, f.ends, s.plane, f.n === 3 ? [...words(s), ...colors] : words(s)]; }) });
    const { blob, files } = await done; if (!here()) return;
    w.terminate(); get.worker = null; get.ready = URL.createObjectURL(blob);
    const lines = found.filter((t) => t.cells).map((t) => `<li>${t.years}-year: ${areaText(t.area)} flooded</li>`).join('');
    box.innerHTML = `<ul class="get-list">${lines}${streams ? `<li>${fmt(streams.sum.all)} stream reach${streams.sum.all === 1 ? '' : 'es'}</li>` : '<li class="warn">The streams could not be read. The files come without their table.</li>'}</ul>
      <a class="btn primary" href="${get.ready}" download="${base}.zip">Save ${bytesText(blob.size)} (ZIP)</a>
      <details><summary>${files.length} files, ${bytesText(files.reduce((s, f) => s + f[1], 0))} unpacked</summary><ul class="get-list">${files.map(([n, s]) => `<li>${esc(n)} <span class="sub">${bytesText(s)}</span></li>`).join('')}</ul></details>`;
    $('a', box).focus({ preventScroll: true }); box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch (e) { console.error(e); if (here()) { w.terminate(); get.worker = null; again(/fetch|network|load/i.test(e.message) ? 'The flood data did not answer. Check the connection and try again.' : `The files could not be made: ${e.message}.`); } }
}

/* ---------------------------------------------------------------- drawing the area */
const EMPTY = { type: 'FeatureCollection', features: [] };
function areaShape() {
  const ring = get.drawing || (!getOpen() || get.area === 'shed' ? null : get.area === 'drawn' ? get.ring : tooLarge(viewRing()) ? null : viewRing()); if (!ring?.length) return EMPTY;
  const dots = get.drawing ? ring.map((p, i) => ({ type: 'Feature', properties: { first: i === 0 }, geometry: { type: 'Point', coordinates: p } })) : [];
  const shape = ring.length > 2 ? [{ type: 'Feature', properties: { drawn: !!get.drawing || get.area === 'drawn' }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } }] : ring.length === 2 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } }] : [];
  return { type: 'FeatureCollection', features: [...shape, ...dots] };
}
const showArea = () => map.getSource('area')?.setData(areaShape());
const before = { style: window.nfmStyle, tool: window.nfmTool };
window.nfmStyle = {
  sources: () => ({ ...before.style?.sources(), area: { type: 'geojson', data: areaShape() } }),
  layers: () => {
    const c = isDark() ? '#f08a5d' : '#d9480f', halo = isDark() ? '#121314' : '#ffffff';
    return [{ id: 'area-fill', type: 'fill', source: 'area', filter: ['==', ['get', 'drawn'], true], paint: { 'fill-color': c, 'fill-opacity': 0.08 } }, { id: 'area-line', type: 'line', source: 'area', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': c, 'line-width': 2.5, 'line-dasharray': [2, 1] } },
      { id: 'area-dot', type: 'circle', source: 'area', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': ['case', ['get', 'first'], 8, 5], 'circle-color': c, 'circle-stroke-color': halo, 'circle-stroke-width': 2 } }, ...(before.style?.layers() ?? [])];
  },
};
window.nfmTool = (e) => {
  if (!get.drawing) return before.tool?.(e);
  const first = get.drawing[0] && map.project(get.drawing[0]);
  if (get.drawing.length > 2 && !crossed(get.drawing) && !tooLarge(get.drawing) && Math.hypot(first.x - e.point.x, first.y - e.point.y) < 16) { endDrawing(true); return true; }
  corner([e.lngLat.lng, e.lngLat.lat]); return true;
};
function corner(p) { get.drawing.push(p); showArea(); drawBar(); }
function startDrawing() { stopWork(); get.drawing = []; document.body.classList.add('picking', 'drawing'); $('#panel-left').classList.remove('open'); showArea(); drawBar(); map.getCanvas().focus(); }
function endDrawing(keep) {
  const ring = get.drawing; get.drawing = null; document.body.classList.remove('picking', 'drawing'); $('#draw-bar').hidden = true;
  if (keep && ring.length > 2) { get.ring = ring; get.area = 'drawn'; }
  drawGet();
}
/** Do two sides of the outline cross? */
function crossed(ring) {
  const n = ring.length, side = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue; // neighbors share a corner
    const [a, b, c, d] = [ring[i], ring[i + 1], ring[j], ring[(j + 1) % n]];
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
  }
  return false;
}
function drawBar() {
  const n = get.drawing.length, wrong = n > 2 && (tooLarge(get.drawing) ? 'Too large. Undo the last corner.' : crossed(get.drawing) ? 'The outline crosses itself. Go on, or undo a corner.' : ''), bar = $('#draw-bar'); bar.hidden = false;
  bar.innerHTML = `<p>${wrong || (n > 2 ? areaText(ringSize(get.drawing)) : 'Click the corners of the area')}</p>
    <button class="btn" data-undo ${n ? '' : 'disabled'}>Undo</button><button class="btn" data-off>Cancel</button><button class="btn primary" data-done ${n > 2 && !wrong ? '' : 'disabled'}>Done</button>`;
  $('[data-undo]', bar).onclick = () => { get.drawing.pop(); showArea(); drawBar(); }; $('[data-off]', bar).onclick = () => endDrawing(false); $('[data-done]', bar).onclick = () => endDrawing(true);
}
document.addEventListener('keydown', (e) => {
  if (!get.drawing) return;
  if (e.key === 'Escape') endDrawing(false); if (e.key === 'Backspace' && get.drawing.length) { e.preventDefault(); get.drawing.pop(); showArea(); drawBar(); }
  if (e.key === 'Enter' && document.activeElement === map.getCanvas()) { e.preventDefault(); const c = map.getCenter(); corner([c.lng, c.lat]); }
});
// app.js calls this when the panel on the right gets other contents or closes
window.nfmPanel = () => { if (!getOpen()) stopWork(); if (map?.isStyleLoaded()) showArea(); };
// the area on screen changes with the map, and files made for the old one would be wrong
window.nfmMoved = () => {
  if (!getOpen() || get.drawing) return;
  const el = $('#details [name=get-area][value=view]'), ring = viewRing(), big = tooLarge(ring);
  el.disabled = big; el.closest('.pick').classList.toggle('off', big); el.nextElementSibling.lastElementChild.textContent = big ? 'Too large. Zoom in, or take the watershed.' : areaText(ringSize(ring));
  if (get.area === 'view') { get.reset(); showArea(); zoneName(); if (big) $('#details [data-make]').disabled = true; }
};
window.nfmGet = openGet;
window.__nfmGet = { get, openGet, makeFiles, planeWkt, readTile, streamsInside, gridOf };
