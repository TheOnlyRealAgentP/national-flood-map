/* Cross sections (prototype): draw a line, or click a stream for one at right angles.
 *
 * Ground: USGS 3DEP, read as one small image around the line. Flooded widths: the bit masks of
 * flood.pmtiles at zoom 14 (9.55 m cells). Levels are ESTIMATED from the ground at the edges of
 * the flooded area on both banks, by core/ (Rust, lib/nfm_core.wasm), and withheld when the
 * banks do not agree. Classic script: shares map, tileValues, openDetails... with app.js.
 */
'use strict';

const FT = 1 / 0.3048;
const DEP = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage';
const VERDICT = ['estimated', 'not flooded here', 'no level: the line ends inside the flood', 'no level: the banks do not agree', 'no level: much of the wet ground is higher than the banks'];
// gap bridged (m), largest bank difference (m), largest share of wet ground above, edge window (m)
const LIMITS = [30, 0.61, 0.1, 6]; // the core takes the stream's station as a fifth number
const section = { mode: null, from: null, list: [], unit: 'ft' };

/* ---------------------------------------------------------------- Rust core */
const corePromise = fetch('lib/nfm_core.wasm').then((r) => r.arrayBuffer()).then((b) => WebAssembly.instantiate(b, {})).then((m) => m.instance.exports);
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
function levelOf(core, st, z, mask, bit, stream = NaN) {
  const [v, first, last, left, right, level, width, total, stretches, above] =
    withArrays(core, [st, z, mask, [...LIMITS, stream]], 10, (a, b, c, l, o) => core.section_level(a, b, c, st.length, bit, l, o));
  return { verdict: v, first, last, left, right, level, width, total, stretches, above };
}

/* ---------------------------------------------------------------- ground and flood along a line */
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

const demCache = new Map();
async function ground(pts) {
  const R = 6378137, merc = ([lo, la]) => [R * lo * Math.PI / 180, R * Math.asinh(Math.tan(la * Math.PI / 180))];
  const q = pts.map(merc), k = Math.cos(pts[0][1] * Math.PI / 180), pad = 20 / k; // Web Mercator metres are 1/k ground metres
  const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
  const w = Math.min(...xs) - pad, e = Math.max(...xs) + pad, s = Math.min(...ys) - pad, n = Math.max(...ys) + pad;
  const cell = Math.max(1 / k, Math.max(e - w, n - s) / 1600), size = [Math.ceil((e - w) / cell), Math.ceil((n - s) / cell)];
  const box = [w, n - size[1] * cell, w + size[0] * cell, n].map((v) => v.toFixed(2));
  const url = `${DEP}?bbox=${box}&bboxSR=3857&imageSR=3857&size=${size}&format=tiff&pixelType=F32&interpolation=RSP_BilinearInterpolation&f=image`;
  if (!demCache.has(url)) {
    const p = fetch(url, { signal: AbortSignal.timeout(60000) }).then((r) => { if (!r.ok) throw new Error(`3DEP ${r.status}`); return r.arrayBuffer(); }).then(readFloatTiff);
    demCache.set(url, p); p.catch(() => demCache.delete(url));
  }
  const g = await demCache.get(url);
  const at = (x, y) => { const v = g.z[Math.min(g.H - 1, Math.max(0, y)) * g.W + Math.min(g.W - 1, Math.max(0, x))]; return v > -1000 && v < 9000 ? v : NaN; };
  return { step: cell * k, z: q.map(([px, py]) => {
    const x = (px - g.x0) / g.dx - 0.5, y = (g.y0 - py) / g.dy - 0.5, i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
  }) };
}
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

const move = ([lo, la], east, north) => [lo + east / (111320 * Math.cos(la * Math.PI / 180)), la + north / 110950];
function along(a, b, spacing) {
  const len = Math.hypot((b[0] - a[0]) * 111320 * Math.cos(a[1] * Math.PI / 180), (b[1] - a[1]) * 110950);
  const n = Math.max(2, Math.min(3000, Math.ceil(len / spacing) + 1));
  return Array.from({ length: n }, (_, i) => [a[0] + (b[0] - a[0]) * i / (n - 1), a[1] + (b[1] - a[1]) * i / (n - 1)]);
}

/* ---------------------------------------------------------------- one section */
async function makeSection(a, b, name, stream = NaN) {
  toast('Reading the ground from USGS…', 20000);
  const core = await corePromise;
  const pts = along(a, b, 2), st = stationsOf(core, pts);
  const [g, mask] = await Promise.all([ground(pts), maskAt(pts)]);
  const levels = PERIODS.map((p, bit) => ({ p, ...levelOf(core, st, g.z, mask, bit, stream) }));
  const s = { name, a, b, stream, pts, st, z: g.z, mask, levels, step: g.step };
  section.list.push(s);
  $('#toast').hidden = true;
  showSection(s); drawLines();
  return s;
}

// A line at right angles to the stream, long enough to leave the largest mapped flood on both sides.
async function sectionAt(lngLat, reach) {
  const lines = reach.geometry.type === 'LineString' ? [reach.geometry.coordinates] : reach.geometry.coordinates;
  const k = Math.cos(lngLat.lat * Math.PI / 180) * 111320, m = 110950;
  let best = null;
  for (const l of lines) for (let i = 1; i < l.length; i++) {
    const ax = (l[i - 1][0] - lngLat.lng) * k, ay = (l[i - 1][1] - lngLat.lat) * m, bx = (l[i][0] - lngLat.lng) * k, by = (l[i][1] - lngLat.lat) * m;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (!best || d < best.d) best = { d, l, i, at: [ax + t * dx, ay + t * dy] };
  }
  // direction from vertices about 100 m up and down the line, so one kink does not turn the section
  const walk = (dir) => { let i = dir < 0 ? best.i - 1 : best.i, p; do { p = [(best.l[i][0] - lngLat.lng) * k, (best.l[i][1] - lngLat.lat) * m]; i += dir; } while (best.l[i] && Math.hypot(p[0] - best.at[0], p[1] - best.at[1]) < 100); return p; };
  const u = walk(-1), v = walk(1), L = Math.hypot(v[0] - u[0], v[1] - u[1]) || 1, nx = -(v[1] - u[1]) / L, ny = (v[0] - u[0]) / L;
  const c = move([lngLat.lng, lngLat.lat], best.at[0], best.at[1]);
  const reachOut = async (sign) => { // stop after 150 m of dry ground, at most 3 km
    const p = along(c, move(c, nx * sign * 3000, ny * sign * 3000), 10), w = await maskAt(p);
    let last = 0; for (let i = 0; i < w.length; i++) { if (w[i]) last = i; else if (i - last > 15) break; }
    return Math.max(60, Math.min(3000, last * 10 + 100));
  };
  // left bank first, looking downstream (NWM reaches are digitized downstream)
  const left = await reachOut(1), right = await reachOut(-1);
  return makeSection(move(c, nx * left, ny * left), move(c, -nx * right, -ny * right), reach.properties.n || `Reach ${reach.properties.id}`, left);
}

/* ---------------------------------------------------------------- panel */
function showSection(s) {
  const k = section.unit === 'ft' ? FT : 1, u = section.unit;
  const W = 640, H = 300, L = 52, R = 10, T = 12, B = 74, zs = s.z.filter(Number.isFinite), len = s.st[s.st.length - 1];
  if (!zs.length) { openDetails('<h2>Cross section</h2><p class="msg">USGS 3DEP has no ground data on this line.</p>'); return; }
  const lo = Math.min(...zs), hi0 = Math.max(...zs), hi = hi0 + (hi0 - lo || 1) * 0.05;
  const x = (v) => L + (W - L - R) * v / len, y = (v) => T + (H - T - B) * (hi - v) / (hi - lo || 1);
  const ticks = (a, b, n) => { const st = niceMax((b - a) / n), o = []; for (let v = Math.ceil(a / st) * st; v <= b + 1e-9; v += st) o.push(v); return o; };
  const shown = s.levels.filter((l) => l.p !== 500 || l.verdict !== 1), ramp = RAMP[themeKey()];
  const line = s.st.map((v, i) => (Number.isFinite(s.z[i]) ? `${x(v).toFixed(1)},${y(s.z[i]).toFixed(1)}` : '')).filter(Boolean).join(' ');
  const big = [...shown].reverse().find((l) => l.verdict === 0);
  const ve = ((H - T - B) / (hi - lo || 1)) / ((W - L - R) / len);
  const bands = shown.map((l, i) => {
    const yy = H - B + 18 + i * 7; let out = '', start = -1;
    for (let j = 0; j <= s.mask.length; j++) { const w = s.mask[j] >> PERIODS.indexOf(l.p) & 1; if (w && start < 0) start = j; if (!w && start >= 0) { out += `<rect x="${x(s.st[start]).toFixed(1)}" y="${yy}" width="${Math.max(1, x(s.st[j - 1]) - x(s.st[start])).toFixed(1)}" height="5" fill="${ramp[PERIODS.indexOf(l.p)]}"/>`; start = -1; } }
    return out + `<text x="${L - 6}" y="${yy + 5}" text-anchor="end" style="font-size:7px">${l.p}-yr</text>`;
  }).join('');
  const f1 = (v) => (Number.isFinite(v) ? fmt(v * k, 1) : '–');
  openDetails(`<div class="kicker">Cross section ${section.list.indexOf(s) + 1}</div><h2>${esc(s.name)}</h2>
    <p class="subtitle">${fmt(len * k)} ${u} long, from left to right as drawn · vertical exaggeration ${fmt(ve, 1)}×</p>
    <div class="chart xs"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Ground profile with the flooded width of each return period">
      <g class="grid">${ticks(lo * k, hi * k, 5).map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v / k)}" y2="${y(v / k)}"/>`).join('')}</g>
      <g class="axis">${ticks(lo * k, hi * k, 5).map((v) => `<text x="${L - 6}" y="${y(v / k) + 4}" text-anchor="end">${fmt(v, 0)}</text>`).join('')}
        ${ticks(0, len * k, 6).map((v) => `<text x="${x(v / k)}" y="${H - B + 13}" text-anchor="middle">${fmt(v)}</text>`).join('')}${bands}</g>
      ${big ? `<line class="wl" x1="${x(s.st[big.first])}" x2="${x(s.st[big.last])}" y1="${y(big.level)}" y2="${y(big.level)}"/><text class="wlt" x="${x(s.st[big.last]) - 4}" y="${y(big.level) - 5}" text-anchor="end">${big.p}-yr, estimated ${f1(big.level)} ${u}</text>` : ''}
      ${Number.isFinite(s.stream) ? `<line class="str" x1="${x(s.stream)}" x2="${x(s.stream)}" y1="${T}" y2="${H - B}"/><text class="wlt" x="${x(s.stream) + 4}" y="${T + 8}">stream line</text>` : ''}<polyline class="ground" points="${line}"/></svg></div>
    ${table(['Flood', `Width, ${u}`, `Left bank, ${u}`, `Right bank, ${u}`, `Difference, ${u}`, 'Water level'], shown.map((l) => [`${l.p}-year`, l.verdict === 1 ? '–' : fmt(l.width * k), f1(l.left), f1(l.right), f1(Math.abs(l.left - l.right)), l.verdict === 0 ? `about ${f1(l.level)}, estimated` : VERDICT[l.verdict]]))}
    <p class="note">Elevations in ${u === 'ft' ? 'feet' : 'meters'}, NAVD88. Ground: USGS 3DEP, read every ${fmt(Math.max(1, s.step) * k, 1)} ${u}. It shows the water surface, not the bed, where a river held water during the survey.
    Flooded widths: this map's extents, in cells of about ${fmt(9.554 * Math.cos(s.a[1] * Math.PI / 180) * k)} ${u}. The map has no depths: a level is estimated from the ground at the edges of the flood. Not for design or permits without checking.</p>
    <div class="actions-row"><button class="btn" data-xs-unit>Show in ${u === 'ft' ? 'meters' : 'feet'}</button><button class="btn" data-xs-csv>CSV</button></div>`);
  $('[data-xs-unit]').addEventListener('click', () => { section.unit = u === 'ft' ? 'm' : 'ft'; showSection(s); });
  $('[data-xs-csv]').addEventListener('click', () => downloadBlob('cross-section.csv', csv([`station_${u}`, `ground_navd88_${u}`, 'longitude', 'latitude', ...shown.map((l) => `flooded_${l.p}yr`)],
    s.st.map((v, i) => [(v * k).toFixed(2), Number.isFinite(s.z[i]) ? (s.z[i] * k).toFixed(2) : '', s.pts[i][0].toFixed(7), s.pts[i][1].toFixed(7), ...shown.map((l) => s.mask[i] >> PERIODS.indexOf(l.p) & 1)]))));
}

function drawLines() {
  const data = { type: 'FeatureCollection', features: section.list.map((s, i) => ({ type: 'Feature', properties: { n: String(i + 1) }, geometry: { type: 'LineString', coordinates: [s.a, s.b] } })) };
  if (map.getSource('xs')) { map.getSource('xs').setData(data); return; }
  map.addSource('xs', { type: 'geojson', data });
  map.addLayer({ id: 'xs', type: 'line', source: 'xs', paint: { 'line-color': '#eb6834', 'line-width': 3 } });
}

/* ---------------------------------------------------------------- tool */
function setSectionMode(on) {
  section.mode = on ? 'pick' : null; section.from = null;
  $('#btn-section').setAttribute('aria-pressed', String(on));
  map.getCanvas().style.cursor = on ? 'crosshair' : '';
  if (on) toast('Click a stream for a section at right angles, or click two points.', 5000);
}
// app.js asks this first on every map click; true means the click was used here
window.nfmTool = (e) => {
  if (!section.mode) return false;
  const fail = (err) => { console.warn(err); toast('The USGS elevation service did not answer. Try again in a minute.', 6000); };
  if (!section.from) {
    const reach = pickReach(e.point);
    if (reach) { setSectionMode(false); sectionAt(e.lngLat, reach).catch(fail); return true; }
    section.from = [e.lngLat.lng, e.lngLat.lat]; toast('Now click the other end.', 5000); return true;
  }
  const a = section.from; setSectionMode(false);
  makeSection(a, [e.lngLat.lng, e.lngLat.lat], 'Drawn section').catch(fail);
  return true;
};
$('#btn-section').addEventListener('click', () => setSectionMode(section.mode == null));
window.__nfmSection = { section, makeSection, sectionAt, readFloatTiff };
