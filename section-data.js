/* Cross sections, part 1: the numbers. Ground (USGS 3DEP), flood extents along a line, FEMA's
 * regulatory levels, state plane coordinates, and the Rust core (core/, lib/nfm_core.wasm).
 * Classic script: shares PERIODS, tileValues, map... with app.js.
 */
'use strict';

const FT = 1 / 0.3048;            // feet in a metre
const USFT = 3937 / 1200;         // US survey feet in a metre
/** Metres in a degree of longitude and of latitude at a latitude, on the ellipsoid (WGS 84; GRS 80 is the same here).
 *  The one place for it in JavaScript. Stations of a section come from the same formula in core/src/lib.rs. */
const degreeAt = (lat) => { const E2 = 0.0066943799901413, f = lat * Math.PI / 180, w = 1 - E2 * Math.sin(f) ** 2, k = 6378137 * Math.PI / 180; return [k * Math.cos(f) / Math.sqrt(w), k * (1 - E2) / w ** 1.5]; };
const DEP = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer';
const NFHL = 'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer';
const RULES = {
  gap: 30,       // dry gaps up to this do not split a flood (m)
  banks: 0.61,   // the banks may differ by 2 ft
  above: 0.1,    // share of the wet ground that may be higher than the banks
  edge: 6,       // the ground at a bank is the median this far around it (m)
  pit: 1,        // wet ground this far below the river is a pit or hollow (m)
  slack: 0.15,   // levels closer than half a foot count as the same
  scatter: 1.2,  // the middle half of the bed readings must lie within 4 ft (set on five watersheds, tested on others)
  // Deepest a 2-year flood stands above the river (m), by stream order. In five watersheds 99 of 100
  // small reaches (order 1 to 3) stay under 3.2 m and orders 5 and 6 under 12.7 m; deeper means a pit.
  hollow: (order) => (order >= 8 ? 25 : order >= 5 ? 13 : 8),
};
const V = { GIVEN: 0, DRY: 1, OPEN: 2, BANKS: 3, ABOVE: 4, PIT: 5, CONTRADICTS: 6, SAME: 7 };

/* ---------------------------------------------------------------- asking public services */
const lanes = { busy: 0, queue: [] };
// Three requests at a time, three tries each; the USGS services are slow and fail now and then.
async function ask(url, read, { timeout = 45000, tries = 3 } = {}) {
  if (lanes.busy >= 3) await new Promise((go) => lanes.queue.push(go));
  lanes.busy++;
  try {
    for (let k = 1; ; k++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(timeout) });
        if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
        const out = await read(r);
        if (out && out.error) throw new Error(`${new URL(url).host}: ${out.error.message || 'error'}`);
        return out;
      } catch (e) {
        if (k >= tries) throw e;
        await new Promise((go) => setTimeout(go, 1500 * k));
      }
    }
  } finally { lanes.busy--; lanes.queue.shift()?.(); }
}
// Ground pictures stay in the browser between visits, so a section is asked for once.
async function askKept(url) {
  const box = await globalThis.caches?.open('nfm-ground').catch(() => null);
  const hit = await box?.match(url);
  if (hit) return hit.arrayBuffer();
  const buf = await ask(url, (r) => r.arrayBuffer());
  readFloatTiff(buf); // do not keep an error page
  if (box) {
    await box.put(url, new Response(buf.slice(0))).catch(() => {});
    const keys = await box.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - 80))) await box.delete(k);
  }
  return buf;
}

/* ---------------------------------------------------------------- Rust core */
const corePromise = fetch('lib/nfm_core.wasm').then((r) => { if (!r.ok) throw new Error('nfm_core.wasm'); return r.arrayBuffer(); })
  .then((b) => WebAssembly.instantiate(b, {})).then((m) => m.instance.exports);
function withArrays(core, arrays, outN, fn) {
  const ptrs = arrays.map((a) => { const p = core.alloc(a.length); new Float64Array(core.memory.buffer, p, a.length).set(a); return p; });
  const out = core.alloc(outN);
  fn(...ptrs, out);
  const res = Array.from(new Float64Array(core.memory.buffer, out, outN));
  arrays.forEach((a, i) => core.release(ptrs[i], a.length));
  core.release(out, outN);
  return res;
}
const stationsOf = (core, pts) => withArrays(core, [pts.flat()], pts.length, (p, o) => core.stations(p, pts.length, o));
function analyse(core, st, z, mask, stream, order, stages) {
  const n = st.length, F = PERIODS.length, r = RULES;
  const out = withArrays(core, [st, z, mask, stages ?? PERIODS.map(() => NaN), [r.gap, r.banks, r.above, r.edge, stream ?? NaN, r.pit, r.slack, r.hollow(order ?? 5)]], 11 * F + 4 + n,
    (a, b, c, s, l, o) => core.section(a, b, c, n, F, s, l, o));
  const levels = PERIODS.map((p, i) => {
    const [verdict, first, last, left, right, level, width, total, stretches, above, same] = out.slice(11 * i, 11 * i + 11);
    return { p, verdict, first, last, left, right, level, width, total, stretches, above, same: PERIODS[same] };
  });
  const [river, bed, spread, readings] = out.slice(11 * F, 11 * F + 4);
  return { levels, river, bed, spread, readings, low: out.slice(11 * F + 4).map(Boolean) };
}
function thinOut(core, st, z, max) {
  const out = withArrays(core, [st, z], st.length + 2, (a, b, o) => core.thinned(a, b, st.length, max, o));
  return { keep: out.slice(2, 2 + out[0]), error: out[1] };
}

/* ---------------------------------------------------------------- the model's stages */
const stageFiles = new Map();
const NO_STAGE = {
  1: 'The map has no flow for this reach, so there is no level.',
  2: 'NOAA’s tables do not have this reach, so there is no level.',
  3: 'The stream runs through a lake or reservoir here. The method gives no level for lakes.',
  4: 'The 100-year flow is larger than NOAA’s table for this reach goes. The table is not extended, so there is no level, and the flood on the map may be too small or missing here.',
};
/** Height of the water above the model's river bed on a reach, for each flood (m, NaN for none), and why when there is none:
 *  0 has stages, 1 no flow, 2 not in NOAA's table, 3 lake, 4 flow beyond the table. */
async function stagesOf(reach) {
  if (!reach?.h) return null;
  if (!stageFiles.has(reach.h)) {
    const p = ask(`${CONFIG.stages}${reach.h}.json`, (r) => r.json(), { timeout: 20000, tries: 2 }).then((d) => {
      const rows = new Map(); let id = 0, k = 0;
      d.id.forEach((step, i) => {
        id += step; const why = d.why[i] ?? 0, cm = [], falls = [];
        if (!why) { let v = 0; for (let f = 0; f < d.floods.length; f++) { const x = d.cm[k++]; if (x === -2) falls.push(d.floods[f]); cm.push(x < 0 ? NaN : (v += x) / 100); } }
        const odd = d.odd500?.[i] || 0; // the 500-year flow is this many times the 100-year flow: not to be believed
        rows.set(id, { why, falls, odd, stages: PERIODS.map((q) => (d.floods.includes(q) && !why && !(odd && q === 500) ? cm[d.floods.indexOf(q)] : NaN)) });
      });
      return rows;
    });
    stageFiles.set(reach.h, p); p.catch(() => stageFiles.delete(reach.h));
  }
  return (await stageFiles.get(reach.h)).get(Number(reach.id)) || { why: 2, stages: PERIODS.map(() => NaN) };
}

/* ---------------------------------------------------------------- lines */
/** Distance; long lines in pieces of at most a fifth of a degree. */
function metres(a, b) {
  const n = Math.ceil(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) / 0.2) || 1, X = (b[0] - a[0]) / n, Y = (b[1] - a[1]) / n; let s = 0;
  for (let i = 0; i < n; i++) { const [x, y] = degreeAt(a[1] + Y * (i + 0.5)); s += Math.hypot(X * x, Y * y); } return s;
}
/** Area inside a ring (m2): the sum over its sides of longitude times the area of a square degree, Simpson along each side. */
function areaInside(ring) {
  const square = (lat) => { const [x, y] = degreeAt(lat); return x * y; }; let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[j][0] - ring[0][0], b = ring[i][0] - ring[0][0], u = ring[j][1], v = ring[i][1]; s += (v - u) / 6 * (a * square(u) + 2 * (a + b) * square((u + v) / 2) + b * square(v)); }
  return Math.abs(s);
}
const moved = ([lo, la], east, north) => { const la2 = la + north / degreeAt(la)[1], [x, y] = degreeAt((la + la2) / 2); return [lo + east / x, la + north / y]; };
function along(a, b, spacing) {
  const n = Math.max(2, Math.min(3000, Math.ceil(metres(a, b) / spacing) + 1));
  return Array.from({ length: n }, (_, i) => [a[0] + (b[0] - a[0]) * i / (n - 1), a[1] + (b[1] - a[1]) * i / (n - 1)]);
}

/* ---------------------------------------------------------------- ground */
// Uncompressed 32-bit float TIFF, strips or tiles, as the 3DEP service writes it.
function readFloatTiff(buf) {
  const d = new DataView(buf), le = d.getUint16(0) === 0x4949;
  const u16 = (o) => d.getUint16(o, le), u32 = (o) => d.getUint32(o, le);
  if (u16(2) !== 42) throw new Error('not a TIFF');
  const ifd = u32(4), tag = {};
  for (let i = 0; i < u16(ifd); i++) {
    const o = ifd + 2 + 12 * i, type = u16(o + 2), n = u32(o + 4), size = { 3: 2, 4: 4, 12: 8 }[type];
    if (!size) continue;
    const at = n * size > 4 ? u32(o + 8) : o + 8;
    tag[u16(o)] = Array.from({ length: n }, (_, k) => (type === 3 ? u16(at + 2 * k) : type === 4 ? u32(at + 4 * k) : d.getFloat64(at + 8 * k, le)));
  }
  const W = tag[256][0], H = tag[257][0];
  if ((tag[259]?.[0] ?? 1) !== 1 || tag[258][0] !== 32 || tag[339]?.[0] !== 3) throw new Error('unexpected elevation format');
  const tiled = !!tag[322], bw = tiled ? tag[322][0] : W, bh = tiled ? tag[323][0] : (tag[278]?.[0] ?? H);
  const offs = tag[tiled ? 324 : 273], across = Math.ceil(W / bw), z = new Float32Array(W * H);
  offs.forEach((off, k) => {
    const x0 = (k % across) * bw, y0 = Math.floor(k / across) * bh;
    for (let y = 0; y < bh && y0 + y < H; y++) for (let x = 0; x < bw && x0 + x < W; x++) z[(y0 + y) * W + x0 + x] = d.getFloat32(off + 4 * (y * bw + x), le);
  });
  // where the picture really lies: the service widens the box it was asked for when cells are not square
  const [dx, dy] = tag[33550], tie = tag[33922];
  return { W, H, z, dx, dy, x0: tie[3] - tie[0] * dx, y0: tie[4] + tie[1] * dy };
}
function bilinear(g, px, py, ok) {
  const at = (x, y) => { const v = g.z[Math.min(g.H - 1, Math.max(0, y)) * g.W + Math.min(g.W - 1, Math.max(0, x))]; return ok(v) ? v : NaN; };
  const x = (px - g.x0) / g.dx - 0.5, y = (g.y0 - py) / g.dy - 0.5, i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
}
const R_EARTH = 6378137;
const mercator = ([lo, la]) => [R_EARTH * lo * Math.PI / 180, R_EARTH * Math.asinh(Math.tan(la * Math.PI / 180))];

const groundCache = new Map();
/** Ground height (m, NAVD88) at each point, from pictures of 1 m cells around pieces of the line. */
async function ground(pts) {
  const q = pts.map(mercator), k = Math.cos(pts[0][1] * Math.PI / 180), pad = 6 / k; // a Mercator metre is k metres of ground
  const cell = Math.max(1, metres(pts[0], pts[pts.length - 1]) / 4000) / k;
  // a slanting line is cut into pieces, or most of the picture would be of land beside it
  const area = Math.abs(q[0][0] - q.at(-1)[0]) * Math.abs(q[0][1] - q.at(-1)[1]) / cell ** 2;
  const pieces = Math.max(1, Math.min(8, Math.ceil(area / 1.2e6))), z = new Array(pts.length);
  await Promise.all(Array.from({ length: pieces }, async (_, i) => {
    const from = Math.floor(i * pts.length / pieces), part = q.slice(from, Math.floor((i + 1) * pts.length / pieces));
    const xs = part.map((p) => p[0]), ys = part.map((p) => p[1]), w = Math.min(...xs) - pad, n = Math.max(...ys) + pad;
    const size = [Math.ceil((Math.max(...xs) + pad - w) / cell), Math.ceil((n - Math.min(...ys) + pad) / cell)];
    const box = [w, n - size[1] * cell, w + size[0] * cell, n].map((v) => v.toFixed(2));
    const url = `${DEP}/exportImage?bbox=${box}&bboxSR=3857&imageSR=3857&size=${size}&format=tiff&pixelType=F32&interpolation=RSP_BilinearInterpolation&f=image`;
    if (!groundCache.has(url)) {
      const p = askKept(url).then(readFloatTiff);
      groundCache.set(url, p); p.catch(() => groundCache.delete(url));
      if (groundCache.size > 40) groundCache.delete(groundCache.keys().next().value);
    }
    const g = await groundCache.get(url);
    part.forEach(([px, py], j) => { z[from + j] = bilinear(g, px, py, (v) => v > -1000 && v < 9000); });
  }));
  return { z, step: cell * k };
}
/** What the ground at a point was measured with: cell size (m), survey dates, project. */
async function groundSource(p) {
  const g = encodeURIComponent(JSON.stringify({ points: [p], spatialReference: { wkid: 4326 } }));
  const d = await ask(`${DEP}/getSamples?geometry=${g}&geometryType=esriGeometryMultipoint&returnFirstValueOnly=true&outFields=*&f=json`, (r) => r.json());
  const s = d.samples?.[0], a = s?.attributes || {};
  if (!s) throw new Error('no answer about the ground data');
  const day = (v) => (/^\d{8}$/.test(String(v || '')) ? `${String(v).slice(0, 4)}-${String(v).slice(4, 6)}-${String(v).slice(6)}` : null);
  const res = s.resolution < 0.01 ? s.resolution * degreeAt(40)[1] : s.resolution;
  return { res, from: day(a.StartDate) || (a.AcquisitionDate ? new Date(a.AcquisitionDate).toISOString().slice(0, 10) : null), to: day(a.EndDate), project: a.Name || a.title || '' };
}
/** Quick, coarse ground from the tiles that also shade the map; only to show something while USGS works. */
const roughTiles = new Map();
async function roughGround(pts) {
  const Z = 14, n = 256 * 2 ** Z, px = pts.map((p) => { const [x, y] = mercator(p); return [(x / (2 * Math.PI * R_EARTH) + 0.5) * n, (0.5 - y / (2 * Math.PI * R_EARTH)) * n]; });
  const tile = (x, y) => {
    const k = `${x}/${y}`;
    if (!roughTiles.has(k)) roughTiles.set(k, (async () => {
      const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`, { signal: AbortSignal.timeout(15000) });
      const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const c = new OffscreenCanvas(256, 256).getContext('2d', { willReadFrequently: true });
      c.drawImage(bmp, 0, 0); return c.getImageData(0, 0, 256, 256).data;
    })());
    return roughTiles.get(k);
  };
  return Promise.all(px.map(async ([x, y]) => {
    const d = await tile(x >> 8, y >> 8), i = ((y & 255) * 256 + (x & 255)) * 4;
    return d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768;
  }));
}

/* ---------------------------------------------------------------- floods and streams on the line */
async function maskAt(pts) {
  const n = 256 * 2 ** 14, tiles = new Map();
  const cell = pts.map(([lo, la]) => {
    const s = Math.sin(la * Math.PI / 180);
    return [Math.floor((lo + 180) / 360 * n), Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)];
  });
  for (const [x, y] of cell) { const k = `${x >> 8}/${y >> 8}`; if (!tiles.has(k)) tiles.set(k, tileValues(14, x >> 8, y >> 8)); }
  for (const [k, p] of tiles) tiles.set(k, await p);
  return cell.map(([x, y]) => tiles.get(`${x >> 8}/${y >> 8}`)?.[(y & 255) * 256 + (x & 255)] ?? 0);
}

const partsOf = (g) => (g.type === 'LineString' ? [g.coordinates] : g.coordinates);
const reachOf = (p) => ({ id: p.id, n: p.n || '', h: p.h, o: p.o });
/** Largest stream that the line crosses, from the tiles on screen: { t (0 at a, 1 at b), east, north, reach }. */
function crossing(a, b) {
  const [k, m] = degreeAt((a[1] + b[1]) / 2), X = (b[0] - a[0]) * k, Y = (b[1] - a[1]) * m;
  let best = null;
  for (const f of map.querySourceFeatures('streams', { sourceLayer: 'streams' })) for (const l of partsOf(f.geometry)) for (let i = 1; i < l.length; i++) {
    const px = (l[i - 1][0] - a[0]) * k, py = (l[i - 1][1] - a[1]) * m, dx = (l[i][0] - l[i - 1][0]) * k, dy = (l[i][1] - l[i - 1][1]) * m;
    const D = X * dy - Y * dx; if (!D) continue;
    const t = (px * dy - py * dx) / D, u = (px * Y - py * X) / D;
    if (t < 0 || t > 1 || u < 0 || u > 1) continue;
    if (!best || f.properties.o > best.o || (f.properties.o === best.o && Math.abs(t - 0.5) < Math.abs(best.t - 0.5))) best = { t, east: dx, north: dy, o: f.properties.o, reach: reachOf(f.properties) };
  }
  return best;
}
/** Runs a..b from the left bank to the right one for someone looking downstream? NWM reaches are drawn downstream. */
const leftFirst = (a, b, east, north) => (b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180) * north - (b[1] - a[1]) * east > 0;

/** Ends of a line at right angles to a reach, long enough to leave the largest mapped flood on both sides. */
async function squareTo(lngLat, feature) {
  const [k, m] = degreeAt(lngLat.lat), at = (q) => [(q[0] - lngLat.lng) * k, (q[1] - lngLat.lat) * m];
  let best = null;
  for (const l of partsOf(feature.geometry)) for (let i = 1; i < l.length; i++) {
    const [ax, ay] = at(l[i - 1]), [bx, by] = at(l[i]), dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1))), p = [ax + t * dx, ay + t * dy], d = Math.hypot(...p);
    if (!best || d < best.d) best = { d, l, i, p };
  }
  // direction between points about 100 m up and down the stream, so one kink does not turn the section
  const walk = (i, step) => { let q = best.p; for (; best.l[i]; i += step) { q = at(best.l[i]); if (Math.hypot(q[0] - best.p[0], q[1] - best.p[1]) >= 100) break; } return q; };
  const u = walk(best.i - 1, -1), v = walk(best.i, 1), L = Math.hypot(v[0] - u[0], v[1] - u[1]) || 1;
  const east = (v[0] - u[0]) / L, north = (v[1] - u[1]) / L, c = moved([lngLat.lng, lngLat.lat], ...best.p);
  const reachOut = async (side) => { // stop after 150 m of dry ground, at most 3 km
    const w = await maskAt(along(c, moved(c, -north * side * 3000, east * side * 3000), 10));
    let last = 0; for (let i = 0; i < w.length; i++) { if (w[i]) last = i; else if (i - last > 15) break; }
    return Math.max(60, Math.min(3000, last * 10 + 100));
  };
  const [left, right] = await Promise.all([reachOut(1), reachOut(-1)]);
  return { a: moved(c, -north * left, east * left), b: moved(c, north * right, -east * right), at: left / (left + right), reach: reachOf(feature.properties) };
}

/* ---------------------------------------------------------------- FEMA */
// FEMA's length unit is feet nearly everywhere; "Miles" belongs to the stream station, not to the level
const inMetres = (unit) => /^\s*(m|met(er|re)s?)\s*$/i.test(unit || '');
const femaCache = new Map();
/** FEMA's zone, map panel and nearest regulatory levels at the stream (or the middle of the line). */
async function femaAt(s) {
  const t = (s.stream ?? s.st.at(-1) / 2) / s.st.at(-1), c = [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
  const key = `${c.map((v) => v.toFixed(4))} ${s.a.map((v) => v.toFixed(4))}`;
  if (femaCache.has(key)) return femaCache.get(key);
  const p = readFema(s, c); femaCache.set(key, p); p.catch(() => femaCache.delete(key));
  return p;
}
async function readFema(s, c) {
  const q = (layer, geometry, type, fields, shape) => ask(`${NFHL}/${layer}/query?geometry=${geometry}&geometryType=${type}&inSR=4326&outSR=4326&outFields=${fields}&returnGeometry=${shape}&f=json`, (r) => r.json(), { timeout: 25000, tries: 2 });
  const point = c.map((v) => v.toFixed(6)), w = moved(c, -1000, -1000), e = moved(c, 1000, 1000);
  const [zones, panels, letters, cuts] = await Promise.all([
    q(28, point, 'esriGeometryPoint', 'FLD_ZONE,ZONE_SUBTY,STATIC_BFE,V_DATUM,LEN_UNIT', false),
    q(3, point, 'esriGeometryPoint', 'FIRM_PAN,EFF_DATE,PANEL_TYP', false),
    q(1, point, 'esriGeometryPoint', 'CASE_NO,EFF_DATE', false),
    q(14, [...w, ...e].map((v) => v.toFixed(6)), 'esriGeometryEnvelope', 'WTR_NM,XS_LTR,STREAM_STN,WSEL_REG,LEN_UNIT,V_DATUM', true),
  ]);
  const day = (v) => (v > 0 && v < 4e12 ? new Date(v).toISOString().slice(0, 10) : null);
  const z = zones.features?.[0]?.attributes, pan = panels.features?.[0]?.attributes;
  const out = {
    zone: z ? { code: z.FLD_ZONE, sub: z.ZONE_SUBTY || '', level: z.STATIC_BFE > -1000 ? z.STATIC_BFE * (inMetres(z.LEN_UNIT) ? 1 : 0.3048) : null, datum: z.V_DATUM || '' } : null,
    panel: pan ? { id: pan.FIRM_PAN, date: day(pan.EFF_DATE) } : null,
    letter: (letters.features || []).map((f) => ({ id: f.attributes.CASE_NO, date: day(f.attributes.EFF_DATE) })).sort((x, y) => String(y.date).localeCompare(String(x.date)))[0] || null,
    link: `https://msc.fema.gov/portal/search?AddressQuery=${encodeURIComponent(`${c[0].toFixed(5)}, ${c[1].toFixed(5)}`)}`, near: [],
  };
  // nearest point of each of FEMA's section lines to the stream here, as metres east and north
  const [k, m] = degreeAt(c[1]), at = (p) => [(p[0] - c[0]) * k, (p[1] - c[1]) * m];
  const cutsHere = (cuts.features || []).filter((f) => f.attributes.WSEL_REG > -1000 && f.geometry?.paths).map((f) => {
    let best = null;
    for (const l of f.geometry.paths) for (let i = 1; i < l.length; i++) {
      const [ax, ay] = at(l[i - 1]), [bx, by] = at(l[i]), dx = bx - ax, dy = by - ay, u = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      const p = [ax + u * dx, ay + u * dy], d = Math.hypot(...p); if (!best || d < best.d) best = { d, p };
    }
    const a = f.attributes, name = (a.WTR_NM || '').trim();
    return { name, letter: (a.XS_LTR || '').trim(), level: a.WSEL_REG * (inMetres(a.LEN_UNIT) ? 1 : 0.3048), datum: (a.V_DATUM || '').trim(), d: best.d, p: best.p, line: f.geometry.paths[0] };
  }).sort((x, y) => x.d - y.d);
  if (!cutsHere.length) return out;
  const same = cutsHere.filter((f) => f.name.toUpperCase() === cutsHere[0].name.toUpperCase());
  if (same[0].d < 15) { out.near = [{ ...same[0], where: 'here' }]; return out; }
  if (!s.flow) { out.near = [{ ...same[0], where: '' }]; return out; }
  // downstream is square to the line: to the right bank's side turned by 90 degrees
  const X = (s.b[0] - s.a[0]) * k * s.flow, Y = (s.b[1] - s.a[1]) * m * s.flow, down = (p) => p[0] * -Y + p[1] * X > 0;
  const below = same.find((f) => down(f.p)), up = same.find((f) => !down(f.p));
  if (up && below && up.level < below.level - 0.03) out.near = [{ ...same[0], where: '' }]; // a bend can fool the test; then name only the nearest
  else out.near = [up && { ...up, where: 'upstream' }, below && { ...below, where: 'downstream' }].filter(Boolean);
  return out;
}

/* ---------------------------------------------------------------- state plane coordinates */
let zonesPromise = null;
/** State plane zone (feet) of a point; UTM in US survey feet where there is none. */
async function planeZone([lon, lat]) {
  zonesPromise ??= loadJSON('data/spcs83.json').catch((e) => { zonesPromise = null; throw e; });
  const inside = (ring) => {
    let x = 0, y = 0, odd = false; const X = lon * 1000, Y = lat * 1000, pts = [];
    for (let i = 0; i < ring.length; i += 2) pts.push([x += ring[i], y += ring[i + 1]]);
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if ((pts[i][1] > Y) !== (pts[j][1] > Y) && X < (pts[j][0] - pts[i][0]) * (Y - pts[i][1]) / (pts[j][1] - pts[i][1]) + pts[i][0]) odd = !odd;
    return odd;
  };
  const z = (await zonesPromise).zones.find((q) => lon >= q.b[0] - 0.02 && lon <= q.b[2] + 0.02 && lat >= q.b[1] - 0.02 && lat <= q.b[3] + 0.02 && q.rings.some(inside));
  if (z) return { name: `NAD83 state plane, ${z.name} zone (${z.fips}), ${z.foot === 'US survey' ? 'US survey' : 'international'} feet`, short: `${z.name}, ${z.fips}`, zone: z.fips, crs: z.crs, p: z.p, k: z.foot === 'US survey' ? USFT : FT };
  const n = Math.floor((lon + 180) / 6) + 1;
  return { name: `NAD83 UTM zone ${n}N, in US survey feet`, short: `UTM ${n}N`, zone: String(n), crs: `EPSG:${26900 + n} in US survey feet`, p: [2, 0, n * 6 - 183, 0.9996, 0, 500000, 0], k: USFT };
}
function toPlane(core, plane, pts) {
  const out = withArrays(core, [plane.p, pts.flat()], pts.length * 2, (p, q, o) => core.projected(p, q, pts.length, o));
  return pts.map((_, i) => [out[2 * i] * plane.k, out[2 * i + 1] * plane.k]);
}
