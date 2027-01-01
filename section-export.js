/* Cross sections, part 3: files. CSV, SVG, PNG, DXF (plan in state plane feet, and the profile)
 * and a HEC-RAS package. Every file carries its source, date and limits.
 */
'use strict';

const RAS_POINTS = 500; // HEC-RAS takes at most this many station-elevation points in a section
const fileName = (s) => (s.name.normalize('NFKD').replace(/[^\w -]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'section');
const ready = () => section.list.filter((s) => s.state === 'ready');
const siteLine = () => 'National Flood Map, https://nationalfloodmap.com';

function fileMenu(s, button) {
  const m = $('#xs-menu'), many = section.list.length > 1;
  m.innerHTML = `<div class="menu-title">This section</div>
    <button data-get="csv">Table (CSV)<small>Station, ground, coordinates, floods</small></button>
    <button data-get="svg">Picture (SVG)<small>For reports and drawing programs</small></button>
    <button data-get="png">Picture (PNG)<small>Ready to paste</small></button>
    <button data-get="dxfp">Profile (DXF)<small>Station and elevation in feet, not stretched</small></button>
    <div class="menu-title">${many ? `All ${section.list.length} sections` : 'For CAD and HEC-RAS'}</div>
    <button data-get="dxf">Lines on the ground (DXF)<small>3D, in state plane feet</small></button>
    <button data-get="ras">HEC-RAS package (ZIP)<small>GIS import file, table, read-me</small></button>`;
  m.hidden = !m.hidden; button.setAttribute('aria-expanded', String(!m.hidden));
  if (!m.hidden) m.querySelector('button').focus();
  $$('[data-get]', m).forEach((b) => b.addEventListener('click', () => {
    m.hidden = true; button.setAttribute('aria-expanded', 'false');
    getFile(b.dataset.get, s).catch((e) => { console.error(e); toast(`The file could not be made: ${e.message}`, 6000); });
  }));
}
document.addEventListener('click', () => { const m = $('#xs-menu'); if (m) m.hidden = true; });

async function getFile(kind, s) {
  await loadFlows().catch(() => {}); // the files say how the flow compares with a gauge
  const name = fileName(s);
  if (kind === 'csv') return downloadBlob(`${name}.csv`, await sectionCsv(s));
  if (kind === 'svg') return downloadBlob(`${name}.svg`, sectionSvgFile(s), 'image/svg+xml');
  if (kind === 'png') return saveBlob(`${name}.png`, await sectionPng(s));
  if (kind === 'dxfp') return downloadBlob(`${name}-profile.dxf`, profileDxf(s), 'image/vnd.dxf');
  // all sections: measure those that were never opened
  const todo = section.list.filter((q) => q.state !== 'ready');
  if (todo.length) { toast(`Reading the ground of ${todo.length} more section${todo.length > 1 ? 's' : ''}…`, 60000); for (const q of todo) await measure(q); $('#toast').hidden = true; }
  const all = ready(), lost = section.list.length - all.length;
  if (!all.length) throw new Error('no ground data from USGS');
  if (lost) toast(`${lost} section${lost > 1 ? 's are' : ' is'} left out: USGS did not answer.`, 7000);
  if (kind === 'dxf') return downloadBlob('sections-plan.dxf', await planDxf(all), 'image/vnd.dxf');
  return saveBlob('sections-hec-ras.zip', zip(await rasFiles(all)));
}
function saveBlob(name, blob) {
  const url = URL.createObjectURL(blob), a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
}
const plain = (t) => String(t).replace(/[’‘]/g, "'").replace(/[×]/g, 'x').normalize('NFKD').replace(/[^\x20-\x7e]/g, '');
const facingText = (s) => (s.flow > 0 ? 'Left to right looking downstream.' : s.flow < 0 ? 'Left to right looking UPSTREAM.' : 'Direction of flow not known.');

/* ---------------------------------------------------------------- CSV */
async function sectionCsv(s) {
  const core = await corePromise, k = unitK(), u = section.unit, floods = mappedFloods(s);
  const plane = await planeZone(s.pts[s.pts.length >> 1]), xy = toPlane(core, plane, s.pts);
  const notes = [`${s.name}. ${siteLine()}`, facingText(s), ...sectionNotes(s), `Easting and northing: ${plane.name} (${plane.crs}). Longitude and latitude are taken as NAD83.`,
    ...(s.fema?.near || []).map((f) => `FEMA section ${f.letter}, ${f.name}: 1% level ${num(f.level, 2)} ${u} ${f.datum}, ${f.where === 'here' ? 'at this line' : `${num(f.d, 0)} ${u} ${f.where || 'away'}`}`),
    ...ourLevels(s).rows.map((r, i) => `${r.p}-year: flooded width ${num(floods[i].total, 0)} ${u}; our level: ${r.text}${Number.isFinite(r.level) ? ' NAVD88, estimated' : ''}`)];
  const head = [`station_${u}`, `ground_navd88_${u}`, 'longitude', 'latitude', 'easting_ft', 'northing_ft', ...floods.map((l) => `flooded_${l.p}yr`), 'pit_or_hollow'];
  return notes.map((n) => `# ${plain(n)}\n`).join('') + csv(head, s.st.map((v, i) => [(v * k).toFixed(2), Number.isFinite(s.z[i]) ? (s.z[i] * k).toFixed(2) : '', s.pts[i][0].toFixed(7), s.pts[i][1].toFixed(7), xy[i][0].toFixed(2), xy[i][1].toFixed(2),
    ...floods.map((l) => s.mask[i] >> PERIODS.indexOf(l.p) & 1), Number(s.low[i])]));
}

/* ---------------------------------------------------------------- pictures */
function wrap(t, n) { const out = ['']; for (const w of t.split(' ')) { if (out.at(-1).length + w.length + 1 > n) out.push(''); out[out.length - 1] += (out.at(-1) ? ' ' : '') + w; } return out; }
function sectionSvgFile(s) {
  const W = 1100, H = 470, p = profileSvg(s, { W, H, forFile: true }), key = profileKey(s, true);
  const lines = sectionNotes(s).flatMap((n) => wrap(n, 190)), ours = ourLevels(s).rows, given = ours.filter((r) => Number.isFinite(r.level));
  if (given.length) lines.unshift(...wrap(`Levels estimated from this map: ${given.map((l) => `${l.p}-year about ${num(l.level)} ${section.unit}`).join(', ')}${given.length < ours.length ? '. No level for the other floods.' : '.'}`, 190));
  let x = 54, y = 74; const keys = key.map(([kind, c, t]) => { const w = 34 + t.length * 6.1; if (x + w > W - 20) { x = 54; y += 17; } const o = `<line x1="${x}" x2="${x + 20}" y1="${y - 4}" y2="${y - 4}" stroke="${c}" stroke-width="${kind === 'thick' ? 4 : 1.8}" ${kind === 'dash' ? 'stroke-dasharray="5 3"' : ''}/><text x="${x + 26}" y="${y}">${esc(t)}</text>`; x += w; return o; });
  const top = y + 8, total = top + H + lines.length * 13 + 34;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${total}" width="${W}" height="${total}" font-family="Inter, Arial, sans-serif" font-size="11" fill="#1a1a19">
<title>${esc(s.name)}</title><desc>${esc(p.says)}</desc><rect width="${W}" height="${total}" fill="#ffffff"/>
<text x="54" y="30" font-size="18" font-weight="700">${esc(s.name)}</text>
<text x="54" y="50" fill="#52514e">Cross section, ${num(s.st.at(-1), 0)} ${section.unit} long. ${facingText(s)} Elevation in ${section.unit === 'ft' ? 'feet' : 'meters'}, NAVD88. Heights stretched ${fmt(p.exaggeration, 1)}×.</text>
${keys.join('\n')}
<g transform="translate(0 ${top})">${p.svg}</g>
<g font-size="9.5" fill="#52514e">${lines.map((t, i) => `<text x="54" y="${top + H + 16 + i * 13}">${esc(t)}</text>`).join('')}
<text x="54" y="${total - 10}">${siteLine()} · ends ${[s.a, s.b].map((q) => `${q[1].toFixed(6)}, ${q[0].toFixed(6)}`).join(' and ')}</text></g></svg>`;
}
async function sectionPng(s) {
  const text = sectionSvgFile(s), [, w, h] = text.match(/<svg[^>]* width="([\d.]+)" height="([\d.]+)"/).map(Number), img = new Image();
  img.src = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  await img.decode();
  const c = Object.assign(document.createElement('canvas'), { width: w * 2, height: h * 2 });
  c.getContext('2d').drawImage(img, 0, 0, w * 2, h * 2); URL.revokeObjectURL(img.src);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('picture'))), 'image/png'));
}

/* ---------------------------------------------------------------- DXF, release 12: every CAD program reads it */
function dxf(layers, entities, notes, box) {
  const g = (...a) => a.map((v, i) => (i % 2 ? v : String(v).padStart(3))).join('\r\n');
  return [...notes.map((n) => g(999, plain(n))), g(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$EXTMIN', 10, box[0], 20, box[1], 30, box[2], 9, '$EXTMAX', 10, box[3], 20, box[4], 30, box[5], 0, 'ENDSEC'),
    g(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LTYPE', 70, 1, 0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, '0.0', 0, 'ENDTAB', 0, 'TABLE', 2, 'LAYER', 70, layers.length),
    ...layers.map(([n, c]) => g(0, 'LAYER', 2, n, 70, 0, 62, c, 6, 'CONTINUOUS')), g(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES'), ...entities.map((e) => g(...e)), g(0, 'ENDSEC', 0, 'EOF'), ''].join('\r\n');
}
const f3 = (v) => v.toFixed(3);
const dxfText = (layer, x, y, z, size, t, turn = 0) => ['0', 'TEXT', 8, layer, 10, f3(x), 20, f3(y), 30, f3(z), 40, f3(size), 1, plain(t), 50, f3(turn)];
const dxfLine = (layer, pts, flat) => [0, 'POLYLINE', 8, layer, 66, 1, 70, flat ? 0 : 8, 10, '0.0', 20, '0.0', 30, '0.0', ...pts.flatMap((p) => [0, 'VERTEX', 8, layer, 10, f3(p[0]), 20, f3(p[1]), 30, f3(p[2] || 0), 70, flat ? 0 : 32]), 0, 'SEQEND', 8, layer];
const boxOf = (pts) => [0, 1, 2].map((i) => f3(Math.min(...pts.map((p) => p[i] || 0)))).concat([0, 1, 2].map((i) => f3(Math.max(...pts.map((p) => p[i] || 0)))));
const stretchesOf = (s, bit) => { const o = []; let a = -1; for (let i = 0; i <= s.mask.length; i++) { const on = i < s.mask.length && s.mask[i] >> bit & 1 && Number.isFinite(s.z[i]); if (on && a < 0) a = i; if (!on && a >= 0) { if (i - a > 1) o.push([a, i - 1]); a = -1; } } return o; };
// color numbers that read on a dark and on a white drawing sheet
const COLORS = { 2: 150, 5: 150, 10: 140, 25: 140, 50: 130, 100: 130, 500: 120 };

/** Sections as 3D lines at their true place, in feet. */
async function planDxf(all) {
  const core = await corePromise, plane = await planeZone(all[0].pts[all[0].pts.length >> 1]), every = [], ents = [], used = new Set();
  for (const [n, s] of all.entries()) {
    const xy = toPlane(core, plane, s.pts), pts = xy.map((p, i) => [...p, s.z[i] * plane.k]), good = pts.filter((p) => Number.isFinite(p[2]));
    every.push(...good); ents.push(dxfLine('XS_GROUND', good));
    const [a, b] = [good[0], good.at(-1)], turn = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
    ents.push(dxfText('XS_NAME', a[0], a[1], a[2], 20, `${n + 1} ${s.name}${s.flow > 0 ? ' (left bank)' : ''}`, turn));
    for (const l of mappedFloods(s)) for (const [i, j] of stretchesOf(s, PERIODS.indexOf(l.p))) { used.add(l.p); ents.push(dxfLine(`FLOODED_${String(l.p).padStart(3, '0')}YR`, pts.slice(i, j + 1))); }
  }
  const notes = [siteLine(), `Coordinates: ${plane.name} (${plane.crs}). Heights: NAVD88, in the same feet.`, 'Web map coordinates are taken as NAD83; expect a shift of up to about 3 to 6 ft against survey control.', ...all.flatMap((s, i) => [`Section ${i + 1}: ${s.name}. ${facingText(s)}`]), ...sectionNotes(all[0]).map((n) => n.replace(/^Ground:/, 'Ground (first section):'))];
  const [x0, y0, , x1] = boxOf(every).map(Number), size = Math.max(8, (x1 - x0) / 120);
  notes.forEach((t, i) => wrap(t, 150).forEach((w, j) => ents.push(dxfText('NOTES', x0, y0 - size * 3 - (notes.slice(0, i).reduce((m, q) => m + wrap(q, 150).length, 0) + j) * size * 1.7, 0, size, w))));
  return dxf([['0', 7], ['XS_GROUND', 7], ['XS_NAME', 7], ['NOTES', 8], ...[...used].sort((a, b) => a - b).map((p) => [`FLOODED_${String(p).padStart(3, '0')}YR`, COLORS[p]])], ents, notes, boxOf(every));
}
/** One section as a drawing: station across, elevation up, both in feet and at the same scale. */
function profileDxf(s) {
  const pts = s.st.map((v, i) => [v * USFT, s.z[i] * USFT]).filter((p) => Number.isFinite(p[1])), ents = [dxfLine('XS_GROUND', pts, true)], low = Math.min(...pts.map((p) => p[1])), size = Math.max(2, pts.at(-1)[0] / 250), floods = mappedFloods(s);
  const labels = [], level = (layer, a, b, h, t) => { ents.push(dxfLine(layer, [[a, h], [b, h]], true)); labels.push([layer, h, t]); };
  for (const f of (s.fema?.near || []).filter((q) => q.datum === 'NAVD88')) level('LEVEL_FEMA_1PCT', 0, pts.at(-1)[0], f.level * USFT, `FEMA 1% ${f.letter} ${(f.level * USFT).toFixed(1)}${f.where === 'here' ? '' : `, ${(f.d * USFT).toFixed(0)} ft ${f.where || 'away'}`}`);
  ourLevels(s).rows.forEach((r, i) => { if (Number.isFinite(r.level)) level('LEVEL_ESTIMATED', s.st[floods[i].first] * USFT, s.st[floods[i].last] * USFT, r.level * USFT, `${r.p}-yr about ${(r.level * USFT).toFixed(1)} EST`); });
  // labels right of the profile, at their height but never on top of each other, each with a line to its level
  let y = -Infinity;
  for (const [layer, h, t] of labels.sort((p, q) => p[1] - q[1])) {
    y = Math.max(h, y + size * 1.7);
    ents.push(dxfLine(layer, [[pts.at(-1)[0] + size, h], [pts.at(-1)[0] + size * 5, y]], true), dxfText(layer, pts.at(-1)[0] + size * 5.5, y - size / 2, 0, size, t));
  }
  floods.forEach((l, n) => { const h = low - size * (3 + 2 * n), layer = `FLOODED_${String(l.p).padStart(3, '0')}YR`; ents.push(dxfText(layer, -size * 9, h - size / 2, 0, size, `${l.p}-yr`)); for (const [i, j] of stretchesOf(s, PERIODS.indexOf(l.p))) ents.push(dxfLine(layer, [[s.st[i] * USFT, h], [s.st[j] * USFT, h]], true)); });
  const at = riverAt(s);
  if (at) ents.push(dxfLine('STREAM', [[at.station * USFT, low - size], [at.station * USFT, low + size * 6]], true));
  const notes = [`${s.name}. ${siteLine()}`, `Station (x) and elevation (y) in US survey feet, NAVD88, same scale. ${facingText(s)}`, ...sectionNotes(s)]; let row = 0;
  for (const t of notes) for (const w of wrap(t, 150)) ents.push(dxfText('NOTES', 0, low - size * (6 + 2 * floods.length + 1.8 * row++), 0, size, w));
  return dxf([['0', 7], ['XS_GROUND', 7], ['STREAM', 150], ['LEVEL_FEMA_1PCT', 6], ['LEVEL_ESTIMATED', 130], ['NOTES', 8], ...floods.map((l) => [`FLOODED_${String(l.p).padStart(3, '0')}YR`, COLORS[l.p]])], ents, notes, boxOf(pts));
}

/* ---------------------------------------------------------------- HEC-RAS */
/** Files in the two formats HEC documents: RASImport.sdf (GIS import) and the CSV table. */
async function rasFiles(all) {
  const core = await corePromise, plane = await planeZone(all[0].pts[all[0].pts.length >> 1]);
  const river = (s) => plain(s.reach?.n || 'River').replace(/[,:]/g, ' ').slice(0, 16).trim() || 'River';
  // One river per name; in it the section with the highest river surface is upstream. River stations are places to fill in.
  const groups = new Map();
  for (const q of all) {
    const s = q.flow < 0 ? turnedCopy(q) : q, { keep, error } = thinOut(core, s.st, s.z, RAS_POINTS), xy = toPlane(core, plane, s.pts), last = s.pts.length - 1;
    const mid = s.at ?? s.st[s.z.indexOf(Math.min(...s.z.filter(Number.isFinite)))] / s.st.at(-1);
    const row = { s, error, keep, xy, height: Number.isFinite(s.river) ? s.river : Math.min(...s.z.filter(Number.isFinite)), axis: [0, 1].map((i) => xy[0][i] + (xy[last][i] - xy[0][i]) * mid) };
    groups.set(river(s), [...(groups.get(river(s)) || []), row]);
  }
  const n = (v) => v.toFixed(3), sdf = [], table = [['River', 'Reach', 'River Station', 'Station', 'Elevation']], ends = [], reaches = [], cuts = [], said = [], every = [];
  let id = 1;
  for (const [name, rows] of groups) {
    rows.sort((a, b) => b.height - a.height);
    // a straight stick from 100 ft above the first section to 100 ft below the last, square to the end sections
    const down = ({ xy }) => { const X = xy.at(-1)[0] - xy[0][0], Y = xy.at(-1)[1] - xy[0][1], L = Math.hypot(X, Y); return [-Y / L, X / L]; };
    const a = down(rows[0]), b = down(rows.at(-1)), first = rows[0].axis.map((v, i) => v - a[i] * 100), stop = rows.at(-1).axis.map((v, i) => v + b[i] * 100), line = [first, ...rows.map((r) => r.axis), stop];
    ends.push(`ENDPOINT: ${n(first[0])}, ${n(first[1])}, NULL, ${id}`, `ENDPOINT: ${n(stop[0])}, ${n(stop[1])}, NULL, ${id + 1}`);
    reaches.push('REACH:', ` STREAM ID: ${name}`, ' REACH ID: Main', ` FROM POINT: ${id}`, ` TO POINT: ${id + 1}`, ' CENTERLINE:', ...line.map((p) => `  ${n(p[0])}, ${n(p[1])}, NULL`), 'END:');
    id += 2;
    rows.forEach((r, i) => {
      const rs = (rows.length - i) * 100, pts = r.keep.map((q) => [...r.xy[q], r.s.z[q] * plane.k]); every.push(...pts);
      cuts.push('CROSS-SECTION:', ` STREAM ID: ${name}`, ' REACH ID: Main', ` STATION: ${rs}`, ` NODE NAME: ${plain(r.s.name).replace(/[,:]/g, ' ').slice(0, 40)}`, ' CUT LINE:', ...[pts[0], pts.at(-1)].map((p) => `  ${n(p[0])}, ${n(p[1])}`), ' SURFACE LINE:', ...pts.map((p) => `  ${p.map(n).join(', ')}`), 'END:');
      for (const q of r.keep) table.push([name, 'Main', rs, (r.s.st[q] * plane.k).toFixed(2), (r.s.z[q] * plane.k).toFixed(2)]);
      said.push(`${name}, river station ${rs}: ${plain(r.s.name)}, ${(r.s.st.at(-1) * USFT).toFixed(0)} ft, ${r.keep.length} points${r.error > 0.0005 ? ` of ${r.s.st.length}; largest height error of thinning ${(r.error * USFT).toFixed(2)} ft` : ''}.${r.s.flow ? '' : ' DIRECTION OF FLOW NOT KNOWN: check that left is left looking downstream.'}`,
        ...(r.s.reach ? [`   Flow check: ${plain(flowText(r.s.reach.id))}`] : []),
        ...(Number.isFinite(ourLevel(r.s, 100)) ? [`   Our 100-year level: about ${(ourLevel(r.s, 100) * USFT).toFixed(1)} ft NAVD88, estimated`] : []),
        ...(r.s.fema?.near || []).map((f) => `   FEMA 1% level at its section ${f.letter}: ${(f.level * USFT).toFixed(1)} ft ${f.datum}, ${(f.d * USFT).toFixed(0)} ft ${f.where === 'here' ? '(at this line)' : f.where || 'away'}`));
    });
  }
  const box = boxOf(every);
  sdf.push('# Cross sections from the National Flood Map, https://nationalfloodmap.com', `# Made ${new Date().toISOString().slice(0, 10)}. Ground: USGS 3DEP. No river bed below water. See README.txt for sources and limits.`,
    'BEGIN HEADER:', ' UNITS: US CUSTOMARY', ' DTM TYPE: GRID', ' DTM: USGS 3DEP', ' STREAM LAYER: sticks through the sections', ` NUMBER OF REACHES: ${groups.size}`, ' CROSS-SECTION LAYER: nationalfloodmap.com', ` NUMBER OF CROSS-SECTIONS: ${all.length}`,
    ` MAP PROJECTION: ${plane.zone.length === 4 ? 'STATEPLANE' : 'UTM'}`, ` PROJECTION ZONE: ${plane.zone}`, ' DATUM: NAD83', ' VERTICAL DATUM: NAVD88', ' BEGIN SPATIAL EXTENT:', `  XMIN: ${box[0]}`, `  YMIN: ${box[1]}`, `  XMAX: ${box[3]}`, `  YMAX: ${box[4]}`, ' END SPATIAL EXTENT:', 'END HEADER:', '',
    'BEGIN STREAM NETWORK:', ...ends, ...reaches, 'END STREAM NETWORK:', '', 'BEGIN CROSS-SECTIONS:', ...cuts, 'END CROSS-SECTIONS:', '');
  const readme = ['CROSS SECTIONS FOR HEC-RAS', siteLine(), `Made ${new Date().toISOString().slice(0, 10)}`, '',
    'FILES', 'sections.RASImport.sdf   for Geometric Data > File > Import Geometry Data > GIS Format. Has true coordinates.', '                         A file made this way was read by HEC-RAS 7.0.1 with every station and elevation right (2026-12-31).', 'sections.csv             for Geometric Data > File > Import Geometry Data > CSV. Columns: River, Reach, River Station, Station, Elevation.', '                         Follows the layout in the HEC-RAS User\'s Manual; not yet tried in the program itself.', '',
    'SECTIONS', ...said, '', 'UNITS AND COORDINATES', `Feet. ${plane.name} (${plane.crs}). Elevation NAVD88. Stations run from left to right looking downstream.`, 'In the table, stations are distances on the ground. From the SDF file HEC-RAS counts them on the map grid, which can differ by about 1 ft in 10,000.', '',
    'WHAT YOU MUST ADD BEFORE A MODEL CAN RUN',
    '- River bed: lidar sees the water surface, not the bed below it. The channel is too shallow wherever water stood during the survey.',
    '- River stations: 100, 200, ... are placeholders, ordered by the height of the river at each section. Set the real ones.',
    '- Reach lengths, bank stations, Manning n, bridges, culverts, levees, ineffective areas. None are given here, on purpose.',
    '- The stream line in the SDF file is a straight stick through the sections, not the river.', '',
    'SOURCES AND LIMITS', ...sectionNotes(all[0]).flatMap((t) => wrap(plain(t), 100)), ''];
  return [['sections.RASImport.sdf', sdf.join('\r\n')], ['sections.csv', table.map((r) => r.join(',')).join('\r\n') + '\r\n'], ['README.txt', readme.join('\r\n')]];
}
/** HEC-RAS counts stations from the left bank looking downstream, however the section is shown. */
function turnedCopy(s) {
  const total = s.st.at(-1);
  return { ...s, a: s.b, b: s.a, flow: -s.flow, at: s.at == null ? null : 1 - s.at, st: s.st.map((v) => total - v).reverse(), z: [...s.z].reverse(), pts: [...s.pts].reverse(), mask: [...s.mask].reverse() };
}

/* ---------------------------------------------------------------- ZIP, stored without packing */
function crc32(b) { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; }
function zip(files) {
  const enc = new TextEncoder(), parts = [], dir = [], now = new Date(); let at = 0;
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1, date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
  const rec = (sizes) => { const b = new Uint8Array(sizes.reduce((s, [n]) => s + n, 0)), d = new DataView(b.buffer); let o = 0; for (const [n, v] of sizes) { if (n === 2) d.setUint16(o, v, true); else d.setUint32(o, v, true); o += n; } return b; };
  for (const [name, content] of files) {
    const n = enc.encode(name), data = typeof content === 'string' ? enc.encode(content) : content, same = [[2, 0x800], [2, 0], [2, time], [2, date], [4, crc32(data)], [4, data.length], [4, data.length], [2, n.length], [2, 0]];
    parts.push(rec([[4, 0x04034b50], [2, 20], ...same]), n, data);
    dir.push(rec([[4, 0x02014b50], [2, 20], [2, 20], ...same, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), n);
    at += 30 + n.length + data.length;
  }
  const size = dir.reduce((s, b) => s + b.length, 0);
  return new Blob([...parts, ...dir, rec([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0]])], { type: 'application/zip' });
}
