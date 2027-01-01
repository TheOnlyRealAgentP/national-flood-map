/* Cross sections, part 2: the tool. Draw a line or click a stream; keep, name, move and turn
 * sections; the panel with the profile. What is shown, in order of how sure it is: the flooded
 * widths of this map, FEMA's regulatory level, then our own estimate, and that only when the
 * rules in core/ let it pass. Numbers: section-data.js. Files: section-export.js.
 */
'use strict';

const section = { mode: false, from: null, list: [], cur: null, get unit() { return isUS() ? 'ft' : 'm'; }, flood: 100, view: 'line', stretch: 'fit', nextId: 1 };
const unitK = () => (section.unit === 'ft' ? FT : 1);
const num = (v, d = 1) => (Number.isFinite(v) ? fmt(v * unitK(), d) : '–');
const femaColor = () => (isDark() ? '#b9a5ff' : '#6b2fb3');
const pitColor = () => (isDark() ? '#e0a33e' : '#a65f00');

/* ---------------------------------------------------------------- making and keeping sections */
function addSection(a, b, more = {}) {
  const s = { id: section.nextId++, a, b, flow: 0, at: null, stream: null, reach: null, name: '', ...more }; // at: where the stream is, 0 at a, 1 at b
  section.list.push(s);
  if (!s.name) s.name = s.reach?.n || (s.reach ? `Reach ${s.reach.id}` : `Section ${section.list.length}`);
  openSection(s); window.nfmNewSection?.(s);
  return s;
}

/** Fill in everything that depends on where the line is. */
async function measure(s) {
  const turn = s.turn = (s.turn || 0) + 1, stale = () => s.turn !== turn;
  Object.assign(s, { state: 'busy', problem: null, fema: null, source: null, rough: false, stage: null });
  const pts = along(s.a, s.b, 2);
  try {
    const core = await corePromise;
    const st = stationsOf(core, pts);
    s.stream = s.at == null ? null : s.at * st.at(-1);
    const blank = pts.map(() => NaN);
    const fill = (z) => Object.assign(s, { pts, st, z, ...analyse(core, st, z, s.mask, s.stream, s.reach?.o, s.stage?.stages) });
    const stage = stagesOf(s.reach).catch((e) => { console.warn(e); return { failed: true, stages: null }; });
    s.mask = await maskAt(pts).catch(() => { throw new Error('The flood map tiles did not load.'); });
    if (stale()) return;
    fill(blank);
    const real = ground(pts);
    // something to look at while USGS answers, clearly marked, without levels
    roughGround(pts).then((z) => { if (!stale() && s.state === 'busy') { Object.assign(s, { z, rough: true }); refreshSection(s); } }).catch(() => {});
    try {
      const g = await real; s.stage = await stage;
      if (stale()) return;
      if (!g.z.some(Number.isFinite)) throw new Error('USGS has no ground data on this line.');
      s.rough = false; s.step = g.step; fill(g.z); s.state = 'ready';
    } catch (e) {
      if (stale()) return;
      console.warn(e);
      s.state = 'failed'; s.problem = /no ground/.test(e.message) ? e.message : 'The USGS elevation service did not answer.';
    }
    refreshSection(s);
    const middle = pts[Math.round((s.stream ?? st.at(-1) / 2) / st.at(-1) * (pts.length - 1))];
    if (s.state === 'ready') groundSource(middle).then((d) => { if (!stale()) { s.source = d; refreshSection(s); } }).catch(() => {});
    femaAt(s).then((f) => { if (!stale()) { s.fema = f; refreshSection(s); } }).catch((e) => { console.warn(e); if (!stale()) { s.fema = { failed: true }; refreshSection(s); } });
  } catch (e) {
    if (stale()) return;
    console.warn(e); s.state = 'failed'; s.problem = e.message; refreshSection(s);
  }
}
const forget = (s) => Object.assign(s, { st: null, levels: null, low: null, plot: null, point: null }); // the line has changed
function placeStream(s) {
  const x = crossing(s.a, s.b);
  if (!x) { s.at = null; s.flow = 0; s.reach = null; return; }
  s.at = x.t; s.reach = x.reach; s.flow = leftFirst(s.a, s.b, x.east, x.north) ? 1 : -1;
  if (s.flow < 0) turnRound(s); // left to right looking downstream, as HEC-RAS wants it
}
function turnRound(s) {
  [s.a, s.b] = [s.b, s.a]; s.flow = -s.flow;
  if (s.at != null) s.at = 1 - s.at;
}
function saveSections() {
  const rows = section.list.map((s) => [...s.a.map((v) => v.toFixed(6)), ...s.b.map((v) => v.toFixed(6)), s.flow, s.at == null ? '' : s.at.toFixed(5), s.reach?.id ?? '', s.reach?.h ?? '', s.reach?.o ?? '', encodeURIComponent(s.name)].join(','));
  setHashParam('xs', rows.length ? rows.join(';') : null);
  store.set('sections', rows);
}
function loadSections() {
  const rows = getHashParam('xs')?.split(';') || store.get('sections', []);
  for (const r of rows) {
    const [a0, a1, b0, b1, flow, at, id, h, o, name] = r.split(',');
    const q = [a0, a1, b0, b1].map(Number);
    if (q.some((v) => !Number.isFinite(v)) || Math.abs(q[0]) > 180 || Math.abs(q[2]) > 180 || Math.abs(q[1]) > 85 || Math.abs(q[3]) > 85 || metres(q.slice(0, 2), q.slice(2)) > 17000) continue;
    let title = ''; try { title = decodeURIComponent(name || ''); } catch { /* damaged link */ }
    section.list.push({ id: section.nextId++, a: q.slice(0, 2), b: q.slice(2), flow: Math.sign(Number(flow)) || 0, at: at && Number(at) >= 0 && Number(at) <= 1 ? Number(at) : null,
      reach: id ? { id: Number(id), h, o: Number(o) || null, n: '' } : null, name: title.slice(0, 60) || `Section ${section.list.length + 1}` });
  }
}

/* ---------------------------------------------------------------- the profile */
function niceTicks(a, b, n) { // steps of 1, 2 or 5
  const raw = (b - a) / n, e = 10 ** Math.floor(Math.log10(raw)); let o = [];
  for (const m of [5, 2, 1, 0.5, 0.2].filter((q) => q * e <= raw * 2.01)) { // the widest step that still gives three
    const st = m * e; o = [];
    for (let i = Math.ceil(a / st - 1e-6); i * st <= b + st * 1e-6; i++) o.push(i ? i * st : 0);
    if (o.length >= Math.max(3, n * 0.7)) break;
  }
  return o;
}
const mappedFloods = (s) => s.levels.filter((l) => l.verdict !== V.DRY || l.p !== 500 || BY_HUC.get(s.reach?.h)?.p?.includes(500));
const COASTAL = new Set(['01', '02', '03', '08', '12', '13', '17', '18']);
/** Our own levels at a section: { from: 'stages' | 'edges' | null, rows: [{ p, level (m, NaN when withheld), text }], notes: [] }.
 *  From the model's stages where the line crosses a stream; else, or when those cannot be read, from the flood's edges. */
function ourLevels(s) {
  const u = section.unit, d = (v) => `${num(v)} ${u}`, floods = mappedFloods(s), g = s.stage, notes = [];
  const flow = s.reach ? flowCheck(s.reach.id) : null;
  if (flow && flow.fit !== 'ok') notes.push(`The flow behind these levels is ${flow.fit === 'low' ? 'under half of' : 'more than twice'} what the gauge gives, so they are probably too ${flow.fit === 'low' ? 'low' : 'high'}.`);
  const near = Number.isFinite(s.river) ? s.river : NaN;
  if (near < 3 && COASTAL.has((s.reach?.h || '').slice(0, 2))) notes.push('Close to sea level: tides and storm surge can stand higher. This map has river floods only.');
  if (g && !g.failed) {
    const none = NO_STAGE[g.why]
      || (!Number.isFinite(s.bed) ? 'The flood has too few clear edges on this line to read a level from.' : s.spread > RULES.scatter ? `The edges of the floods contradict each other here: they put the river bed ${d(s.spread)} apart. No level is given.` : null);
    return { from: 'stages', why: none, notes: none ? [none] : notes, rows: floods.map((l) => {
      const t = g.stages[PERIODS.indexOf(l.p)], level = none || l.verdict === V.DRY || !Number.isFinite(t) ? NaN : s.bed + t;
      return { p: l.p, level, stage: t, text: Number.isFinite(level) ? `about ${d(level)}` : none ? 'no level' : l.verdict === V.DRY ? 'not flooded at the stream' : g.odd && l.p === 500 ? 'no level: the 500-year flow cannot be right' : g.falls?.includes(l.p) ? 'no level: the map’s numbers put it below a smaller flood' : 'no level: flow beyond NOAA’s table' };
    }) };
  }
  if (g?.failed) notes.push('The model’s stages could not be read. These levels come from the ground at the flood’s edges alone.');
  return { from: 'edges', why: null, notes, rows: floods.map((l) => ({ p: l.p, level: l.verdict === V.GIVEN ? l.level : NaN, left: l.left, right: l.right, text: {
    [V.GIVEN]: `about ${d(l.level)}`, [V.DRY]: s.stream == null || !l.total ? 'not flooded' : 'not flooded at the stream', [V.OPEN]: 'no level: the line ends inside the flood', [V.BANKS]: `no level: the banks differ by ${d(Math.abs(l.left - l.right))}`,
    [V.ABOVE]: 'no level: much of the wet ground is higher than the banks', [V.PIT]: 'no level: the flood fills a pit or hollow',
    [V.CONTRADICTS]: 'no level: it contradicts another flood', [V.SAME]: `about the same as the ${l.same}-year` }[l.verdict] })) };
}
const ourLevel = (s, p) => (s.state === 'ready' ? ourLevels(s).rows.find((r) => r.p === p)?.level ?? NaN : NaN);

/** The profile as SVG. Returns the picture and the scales, so that pointing can be turned into stations. */
function profileSvg(s, { W, H, flood = section.flood, forFile = false }) {
  const k = unitK(), u = section.unit, floods = mappedFloods(s), ramp = RAMP[forFile ? 'light' : themeKey()], F = PERIODS.indexOf(flood), water = ourLevel(s, flood);
  const ink = forFile ? '#1a1a19' : 'var(--text)', soft = forFile ? '#6b6a64' : 'var(--muted)', grid = forFile ? '#dedcd6' : 'var(--border)', blue = forFile ? '#1c5cab' : 'var(--accent)';
  const fema = forFile ? '#6b2fb3' : femaColor(), pit = forFile ? '#a65f00' : pitColor();
  const L = 54, R = 62, T = 22, band = 14, B = floods.length * band + (W < 480 ? 54 : 40), plotW = W - L - R, plotH = Math.max(60, H - T - B);
  const total = s.st.at(-1);
  let i0 = 0, i1 = s.st.length - 1;
  if (section.view === 'flood' && s.mask.some(Boolean)) {
    const wet = s.mask.map((m, i) => (m ? i : -1)).filter((i) => i >= 0), pad = Math.max(10, Math.round((wet.at(-1) - wet[0]) * 0.12));
    i0 = Math.max(0, wet[0] - pad); i1 = Math.min(i1, wet.at(-1) + pad);
  }
  const zs = s.z.slice(i0, i1 + 1).filter(Number.isFinite), pick = s.levels[F];
  if (!zs.length) return { svg: `<div class="xs-wait" style="height:${H}px">${s.state === 'busy' ? 'Reading the ground from USGS…' : esc(s.problem || 'No ground data.')}</div>` };
  let lo = Math.min(...zs), hi = Math.max(...zs, Number.isFinite(water) ? Math.min(water, Math.max(...zs) + 3) : -Infinity);
  const near = (s.fema?.near || []).filter((f) => f.datum === 'NAVD88');
  for (const f of near) if (f.level > lo && f.level < hi + Math.max(2, (hi - lo) * 0.25)) hi = Math.max(hi, f.level);
  const span = Math.max(hi - lo, 0.5); lo -= span * 0.05; hi += span * 0.12; // room above the highest line
  let sx = plotW / (s.st[i1] - s.st[i0]), sy = plotH / (hi - lo);
  if (section.stretch !== 'fit') { const v = Number(section.stretch); if (sy / sx > v) sy = sx * v; else sx = sy / v; } // as large as fits at the chosen ratio
  else if (sy / sx > 100) { sy = sx * 100; const more = (plotH / sy - (hi - lo)) / 2; lo -= more; hi += more; } // nearly flat ground stays nearly flat
  const x0 = s.st[i0], x = (v) => L + (v - x0) * sx, y = (v) => T + plotH - (v - lo) * sy, right = x(s.st[i1]);
  const path = (from, to, f = (i) => s.z[i]) => { let d = '', pen = false; for (let i = from; i <= to; i++) { const v = f(i); if (Number.isFinite(v)) { d += `${pen ? 'L' : 'M'}${x(s.st[i]).toFixed(1)},${y(v).toFixed(1)}`; pen = true; } else pen = false; } return d; };
  const runs = (test) => { const o = []; let a = -1; for (let i = i0; i <= i1 + 1; i++) { const on = i <= i1 && test(i); if (on && a < 0) a = i; if (!on && a >= 0) { o.push([a, i - 1]); a = -1; } } return o; };
  const half = (total / (s.st.length - 1)) / 2, text = (tx, ty, t, more = '') => `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" ${more}>${t}</text>`;
  const out = [];
  for (const v of niceTicks(lo * k, hi * k, Math.max(3, plotH / 34))) out.push(`<line x1="${L}" x2="${right.toFixed(1)}" y1="${y(v / k).toFixed(1)}" y2="${y(v / k).toFixed(1)}" stroke="${grid}"/>`, text(L - 7, y(v / k) + 4, fmt(v, v % 1 ? 1 : 0), `text-anchor="end" fill="${soft}"`));
  const base = T + plotH;
  for (const v of niceTicks(x0 * k, s.st[i1] * k, Math.max(2, (right - L) / 90))) out.push(`<line x1="${x(v / k).toFixed(1)}" x2="${x(v / k).toFixed(1)}" y1="${T}" y2="${base + floods.length * band + 6}" stroke="${grid}"/>`, text(x(v / k), base + floods.length * band + 19, fmt(v), `text-anchor="middle" fill="${soft}"`));
  const flat = section.stretch === 'fit' && sy / sx > 40 ? ', this ground is nearly flat' : '';
  const dir = s.flow > 0 ? 'left to right, looking downstream' : s.flow < 0 ? 'left to right, looking UPSTREAM' : 'direction of flow not known';
  const tall = `heights drawn ${fmt(sy / sx, sy / sx < 10 ? 1 : 0)}× larger than lengths${flat}`, lead = W < 480 ? dir[0].toUpperCase() + dir.slice(1) : `Station, ${u}: ${dir}`;
  if (W < 480) out.push(text(L - 40, base + floods.length * band + 35, `${lead}.`, `fill="${soft}"`), text(L - 40, base + floods.length * band + 49, `${tall[0].toUpperCase() + tall.slice(1)}.`, `fill="${soft}"`));
  else { // one line, the longest wording that fits
    const up = (t) => `${t[0].toUpperCase()}${t.slice(1)}.`, says = [`${lead}. ${up(tall)}`, `${up(dir)} ${up(tall)}`, `${lead}. ${up(tall.replace(flat, ''))}`, `${up(dir)} ${up(tall.replace(flat, ''))}`];
    out.push(text(L, base + floods.length * band + 35, says.find((t) => t.length * 5.8 < W - L - 8) || says.at(-1), `fill="${soft}"`));
  }
  // water of the chosen flood, only where a level is given
  if (Number.isFinite(water) && !s.rough) {
    for (const [a, b] of runs((i) => i >= pick.first && i <= pick.last && s.z[i] < water)) out.push(`<path d="${path(a, b)}L${x(s.st[b]).toFixed(1)},${y(water).toFixed(1)}L${x(s.st[a]).toFixed(1)},${y(water).toFixed(1)}Z" fill="${blue}" fill-opacity=".22" stroke="none"/>`);
    out.push(`<line x1="${x(s.st[pick.first]).toFixed(1)}" x2="${x(s.st[pick.last]).toFixed(1)}" y1="${y(water).toFixed(1)}" y2="${y(water).toFixed(1)}" stroke="${blue}" stroke-width="1.6" stroke-dasharray="5 3"/>`);
  }
  if (near.length === 2 && near.every((f) => f.level >= lo && f.level <= hi)) out.push(`<rect x="${L}" width="${(right - L).toFixed(1)}" y="${y(Math.max(near[0].level, near[1].level)).toFixed(1)}" height="${Math.abs(y(near[0].level) - y(near[1].level)).toFixed(1)}" fill="${fema}" fill-opacity=".1"/>`);
  for (const f of near) if (f.level >= lo && f.level <= hi) out.push(`<line x1="${L}" x2="${right.toFixed(1)}" y1="${y(f.level).toFixed(1)}" y2="${y(f.level).toFixed(1)}" stroke="${fema}" stroke-width="1.4"/>`);
  out.push(`<path d="${path(i0, i1)}" fill="none" stroke="${ink}" stroke-width="1.8" ${s.rough ? 'stroke-dasharray="2 4"' : ''}/>`);
  for (const [a, b] of runs((i) => s.low?.[i])) out.push(`<path d="${path(a, b)}" fill="none" stroke="${pit}" stroke-width="4"/>`);
  const at = riverAt(s);
  if (at && at.station >= x0 && at.station <= s.st[i1]) {
    const rx = x(at.station), late = rx > right - 60;
    out.push(`<g><title>${esc(at.text)}</title><rect x="${(rx - 12).toFixed(1)}" y="0" width="70" height="${T}" fill="transparent"/><path d="M${(rx - 5).toFixed(1)},${T - 9}h10l-5,7z" fill="${blue}"/>${text(rx + (late ? -9 : 9), T - 2, 'river', `fill="${blue}" ${late ? 'text-anchor="end"' : ''}`)}</g>`, `<line x1="${rx.toFixed(1)}" x2="${rx.toFixed(1)}" y1="${T}" y2="${base}" stroke="${blue}" stroke-opacity=".4"/>`);
  }
  floods.forEach((l, n) => {
    const bit = PERIODS.indexOf(l.p), yy = base + 5 + n * band;
    for (const [a, b] of runs((i) => s.mask[i] >> bit & 1)) out.push(`<rect x="${Math.max(L, x(s.st[a] - half)).toFixed(1)}" y="${yy}" width="${Math.max(1, x(Math.min(total, s.st[b] + half)) - x(Math.max(0, s.st[a] - half))).toFixed(1)}" height="${band - 5}" rx="1" fill="${ramp[bit]}"/>`);
    out.push(text(L - 7, yy + 8.5, `${l.p}-yr`, `text-anchor="end" fill="${soft}"`), text(right + 7, yy + 8.5, l.total ? `${num(l.total, 0)} ${u}` : 'dry', `fill="${soft}"`));
  });
  const says = `${s.name}: ground from ${num(Math.min(...zs))} to ${num(Math.max(...zs))} ${u}, NAVD88. Flooded widths: ${floods.map((l) => `${l.p}-year ${l.total ? `${num(l.total, 0)} ${u}` : 'dry'}`).join(', ')}.`;
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-size="11" font-family="Inter, Arial, sans-serif" stroke-linejoin="round" ${forFile ? '' : 'tabindex="0" role="img"'} aria-label="${esc(says)}">${out.join('')}${forFile ? '' : `<g class="xs-cursor" hidden><line y1="${T}" y2="${base + floods.length * band + 4}" stroke="var(--highlight)"/><circle r="4" fill="var(--highlight)"/></g>`}</svg>`,
    x, y, i0, i1, lo, hi, exaggeration: sy / sx, says };
}

/** Where the river runs on this section: the lowest ground in its stretch. The map's stream line can lie beside it. */
function riverAt(s) {
  if (s.stream == null) return null;
  let best = -1; if (Number.isFinite(s.river)) s.z.forEach((z, i) => { if (Math.abs(z - s.river) < 0.005 && (best < 0 || Math.abs(s.st[i] - s.stream) < Math.abs(s.st[best] - s.stream))) best = i; });
  if (best < 0 || s.rough) return { station: s.stream, text: 'Where the stream line of the map crosses this section' };
  const off = s.stream - s.st[best], d = Math.abs(off);
  return { station: s.st[best], text: `Lowest ground of the river on this section: ${num(s.river)} ${section.unit}.${d > 6 ? ` The stream line of the map crosses ${num(d, 0)} ${section.unit} to the ${off > 0 ? 'right' : 'left'} of it.` : ''}` };
}
/** What the colors and lines of the picture mean, as [kind, color, text]. */
function profileKey(s, file = false, plot = file ? null : s.plot) { // plot: the scales of the picture the key belongs to
  const u = section.unit, water = ourLevel(s, section.flood), out = [];
  const blue = file ? '#1c5cab' : 'var(--accent)';
  out.push(['line', file ? '#1a1a19' : 'var(--text)', s.rough ? 'Ground, ROUGH preview' : 'Ground, USGS 3DEP']);
  for (const f of (s.fema?.near || []).filter((q) => q.datum === 'NAVD88')) {
    const where = !plot?.y ? '' : f.level > plot.hi ? ', above the drawing' : f.level < plot.lo ? ', below the drawing' : '';
    out.push([where ? 'none' : 'line', file ? '#6b2fb3' : femaColor(), `FEMA 1% at ${f.letter || 'a section'}: ${num(f.level)} ${u}${where}`]);
  }
  if (Number.isFinite(water) && !s.rough) out.push(['dash', blue, `${section.flood}-year, our estimate: about ${num(water)} ${u}`]);
  if (s.low?.some(Boolean)) out.push(['thick', file ? '#a65f00' : pitColor(), 'Likely a pit or hollow']);
  return out;
}

/** How the edges of our 100-year flood stand to FEMA's 1% level: { text, far } or null. */
function againstFema(s) {
  const near = (s.fema?.near || []).filter((f) => f.datum === 'NAVD88').map((f) => f.level), l = s.levels?.[PERIODS.indexOf(100)], u = section.unit;
  if (!near.length || s.state !== 'ready' || !l || l.verdict === V.PIT) return null;
  const lo = Math.min(...near), hi = Math.max(...near), edges = [l.left, l.right].filter(Number.isFinite), d = (v) => num(v);
  if (l.verdict === V.DRY) return { far: true, text: 'This map shows no 100-year flood at the stream here, but FEMA has a level.' };
  if (!edges.length && !Number.isFinite(ourLevel(s, 100))) return null;
  const ours = ourLevels(s), level = ours.rows.find((q) => q.p === 100)?.level;
  if (ours.from === 'stages' && Number.isFinite(level)) {
    const off = level < lo ? level - lo : level > hi ? level - hi : 0;
    if (Math.abs(off) > 0.3) return { far: Math.abs(off) > 0.9, text: `This map’s 100-year level is ${d(Math.abs(off))} ${u} ${off < 0 ? 'below' : 'above'} FEMA’s here. Go by FEMA.` };
    return { far: false, text: hi - lo > 1 ? `This map’s 100-year level lies between FEMA’s two levels. Those are ${d(hi - lo)} ${u} apart here, so this says little.` : 'This map’s 100-year level fits FEMA’s levels nearby.' };
  }
  const under = lo - Math.max(...edges), over = Math.min(...edges) - hi;
  if (under > 0.3) return { far: under > 0.9, text: `This map’s 100-year flood is smaller than FEMA’s here. Its edges lie at least ${d(under)} ${u} below FEMA’s level. Go by FEMA.` };
  if (over > 0.3) return { far: over > 0.9, text: `This map’s 100-year flood is larger than FEMA’s here. Its edges lie at least ${d(over)} ${u} above FEMA’s level. Go by FEMA.` };
  if (hi - lo > 1) return { far: false, text: `The edges of this map’s 100-year flood lie between FEMA’s two levels. Those are ${d(hi - lo)} ${u} apart here, so this says little.` };
  return { far: false, text: 'The edges of this map’s 100-year flood at the river fit FEMA’s levels nearby.' };
}

/* ---------------------------------------------------------------- texts used on screen and in every file */
const PIT_NOTE = 'Part of the wet ground is a pit or hollow, lower than the river or far deeper than a 2-year flood. The method behind the map (HAND) marks everything below the stream as flooded, at any flow and even without a connection. Gravel pits and other hollows can be shown flooded for that reason alone.';
const LEVEL_CHECK = 'Tested at 1,131 FEMA sections in 116 watersheds chosen beforehand: the typical miss was 2.1 ft (4.0 ft on larger rivers), and 90% of the levels lay between 7.6 ft below and 5.1 ft above FEMA’s. Where the map’s flow is wrong, so is the level.';
const EDGE_CHECK = 'Tested at 400 FEMA sections in five watersheds: a level was possible at 43%, the typical miss was 2.7 ft, and 1 in 10 missed by more than 12 ft. Agreeing banks do not prove a level right.';
function sectionNotes(s) {
  const g = s.source, floods = mappedFloods(s), k = Math.cos(s.a[1] * Math.PI / 180);
  const out = [
    `Ground: USGS 3D Elevation Program (3DEP), NAVD88${g ? `, ${g.res < 5 ? `${fmt(g.res)} m` : `about ${fmt(g.res)} m`} cells${g.project ? `, ${g.project}` : ''}${g.from ? `, surveyed ${g.from}${g.to && g.to !== g.from ? ` to ${g.to}` : ''}` : ''}` : ''}. Read on ${new Date().toISOString().slice(0, 10)}, every ${num(s.st.at(-1) / (s.st.length - 1))} ${section.unit}. Where a river held water during the survey, this is the water surface, not the bed.`,
    `Flooded widths: National Flood Map ${META?.version || ''}, ${floods.map((l) => l.p).join('-, ')}-year extents (HAND method, NOAA National Water Model flows${BY_HUC.get(s.reach?.h) ? `, ${{ Hybrid: '2 to 100 years from CIROH and 500 years from our own fit', 'LP-III': 'from our own fit' }[BY_HUC.get(s.reach.h).m] || `${BY_HUC.get(s.reach.h).m} return periods`}` : ''}), in cells of about ${num(9.554 * k, 0)} ${section.unit}.`,
  ];
  if (s.fema?.near?.length) out.push(`FEMA levels: 1% annual chance (100-year) regulatory elevations at FEMA's own cross sections, from the National Flood Hazard Layer${s.fema.panel ? `, map panel ${s.fema.panel.id}${s.fema.panel.date ? `, effective ${s.fema.panel.date}` : ''}` : ''}${s.fema.letter ? `; changed by letter ${s.fema.letter.id}${s.fema.letter.date ? ` of ${s.fema.letter.date}` : ''}` : ''}.`);
  const versus = againstFema(s); if (versus) out.push(`Against FEMA: ${versus.text}`);
  if (s.reach) out.push(`Flow check: ${flowText(s.reach.id)}`, ...[regionText(s.reach, PERIODS, s.stage), oddText(s.stage)].filter(Boolean));
  const ours = s.state === 'ready' ? ourLevels(s) : null;
  if (ours?.from === 'stages') out.push(`Our levels are estimates, NAVD88. NOAA’s HAND tables (release 4.9.9.0) give the height of the water above the model’s river bed for the map’s flow. The bed is read from the ground at the edges of all floods on both banks${Number.isFinite(s.bed) ? ` (${s.readings} readings, the middle half within ${num(s.spread)} ${section.unit})` : ''}. ${LEVEL_CHECK}`);
  else out.push(`Our levels are estimates, NAVD88, read from the ground at the two edges of each flood, and only when these agree within 2 ft. ${EDGE_CHECK}`);
  if (ours) out.push(...ours.notes);
  if (s.low?.some(Boolean)) out.push(PIT_NOTE);
  out.push('Limits: research product. Not a FEMA regulatory map, not for insurance, permits or design without checking. Bridges, culverts, dams and local studies are not represented, and levees only in part.');
  return out;
}

/* ---------------------------------------------------------------- panel */
function dock() {
  let d = $('#dock');
  if (d) return d;
  d = document.createElement('section');
  d.id = 'dock'; d.className = 'dock'; d.hidden = true; d.setAttribute('aria-label', 'Cross sections');
  $('.layout').append(d);
  new ResizeObserver(() => { clearTimeout(dock.t); dock.t = setTimeout(() => section.cur && !d.hidden && drawProfile(section.cur), 80); }).observe(d);
  return d;
}
function openSection(s) {
  section.cur = s;
  document.body.classList.add('has-dock');
  if (innerWidth <= 1200 && innerWidth > 760 && !state.leftCollapsed) { section.reopen = true; setLeftCollapsed(true); }
  $('#panel-left').classList.remove('open');
  if (innerWidth <= 1200) $('#panel-right').hidden = true;
  dock().hidden = false; $('#toast').hidden = true;
  $('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'); // its (i) button opens it again
  if (!s.st) measure(s);
  if (!FLOW.byReach) loadFlows().then(() => refreshSection(s), () => refreshSection(s));
  renderDock(); syncMap(); keepInView(s); saveSections();
}
function closeDock() {
  dock().hidden = true; document.body.classList.remove('has-dock'); section.cur = null; setSectionMode(false);
  if (section.reopen) { section.reopen = false; setLeftCollapsed(false); }
  syncMap();
}
function removeSection(s) {
  const i = section.list.indexOf(s); section.list.splice(i, 1);
  s.turn = -1; saveSections();
  const next = section.list[Math.min(i, section.list.length - 1)];
  if (next) openSection(next); else closeDock();
}
function refreshSection(s) { if (s === section.cur) { renderDock(); syncMap(); } }

function renderDock() {
  const s = section.cur, d = dock(); if (!s) return;
  const typing = document.activeElement?.id === 'xs-name', caret = typing ? document.activeElement.selectionStart : 0, u = section.unit;
  const choosing = s.state === 'ready' && $('#xs-menu', d)?.hidden === false; // FEMA's answer may come while somebody looks at the menu
  const facing = s.flow > 0 ? 'Looking downstream' : s.flow < 0 ? 'Looking upstream' : 'Direction of flow not known';
  d.innerHTML = `<div class="dock-head">
      <div class="xs-tabs" role="group" aria-label="Sections">${section.list.map((q, i) => (q === s ? `<label class="on" title="Click to rename"><b>${i + 1}</b><input id="xs-name" value="${esc(q.name)}" size="${Math.max(5, Math.min(26, q.name.length))}" maxlength="60" aria-label="Name of this section"></label>` : `<button data-id="${q.id}"><b>${i + 1}</b> ${esc(q.name)}</button>`)).join('')}
        <button class="xs-new" data-new title="Add a section" aria-label="Add a section">+<span> New</span></button></div>
      <div class="dock-tools">
        <div class="menu-wrap"><button class="btn" data-files aria-label="Download" aria-haspopup="true" aria-expanded="false" ${s.state === 'ready' ? '' : 'disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0-5-5m5 5 5-5M4 17v3h16v-3"/></svg><span>Download</span></button><div class="menu up" id="xs-menu" hidden></div></div>
        <button class="btn" data-unit title="Switch units">${u === 'ft' ? 'ft' : 'm'}</button>
        <button class="icon-btn" data-remove title="Delete this section" aria-label="Delete this section"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg></button>
        <button class="icon-btn" data-close-dock title="Close" aria-label="Close the sections panel"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </div></div>
    <div class="dock-body"><div class="xs-left">
      <div class="xs-bar"><span class="xs-facing">${facing}</span>
        <button class="link" data-flip>Flip</button>
        <span class="xs-picks"><select id="xs-view" aria-label="What to show"><option value="line">Whole line</option><option value="flood">Flooded part</option></select>
        <select id="xs-stretch" aria-label="How tall the heights are drawn">${['fit', 1, 2, 5, 10, 20, 50].map((v) => `<option value="${v}">${v === 'fit' ? 'Heights: fit' : v === 1 ? 'Heights: true' : `Heights: ${v}×`}</option>`).join('')}</select></span></div>
      <div class="xs-key"></div><div class="xs-chart"></div><div class="xs-at" aria-live="polite"></div></div>
      <div class="xs-side">${sideHtml(s)}</div></div>`;
  $('#xs-view').value = section.view; $('#xs-stretch').value = section.stretch;
  drawProfile(s);
  if (typing) { $('#xs-name').focus(); $('#xs-name').setSelectionRange(caret, caret); }
  const on = (sel, ev, fn) => $$(sel, d).forEach((el) => el.addEventListener(ev, fn));
  on('[data-id]', 'click', (e) => openSection(section.list.find((q) => q.id === Number(e.currentTarget.dataset.id))));
  on('[data-new]', 'click', (e) => setSectionMode(true, e.detail === 0));
  on('[data-remove]', 'click', () => removeSection(s));
  on('[data-close-dock]', 'click', closeDock);
  on('[data-unit]', 'click', () => setUnits(u === 'ft' ? 'm' : 'ft'));
  on('[data-flip]', 'click', () => { turnRound(s); forget(s); openSection(s); });
  on('[data-again]', 'click', () => { measure(s); renderDock(); });
  on('[data-flood]', 'change', (e) => { section.flood = Number(e.target.value); drawProfile(s); });
  on('#xs-view', 'change', (e) => { section.view = e.target.value; drawProfile(s); });
  on('#xs-stretch', 'change', (e) => { section.stretch = e.target.value; drawProfile(s); });
  on('#xs-name', 'input', (e) => { s.name = e.target.value; e.target.size = Math.max(5, Math.min(26, s.name.length)); saveSections(); syncMap(); });
  on('#xs-name', 'keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  on('[data-files]', 'click', (e) => { e.stopPropagation(); fileMenu(s, e.currentTarget); });
  if (choosing) fileMenu(s, $('[data-files]', d));
}

/** Zone A or V without any level: FEMA has drawn the flood, but not computed how high it stands. */
const zoneOnly = (f) => /^(A|V)$/.test(f.zone?.code || '') && f.zone.level == null && !f.near.length;
function sideHtml(s) {
  const u = section.unit, f = s.fema, flow = s.reach ? flowCheck(s.reach.id) : null;
  if (s.state === 'failed') return `<div class="xs-box warn"><strong>${esc(s.problem)}</strong><p>${s.rough ? 'The dotted ground is a coarse preview, good for finding the valley and nothing else.' : ''} Levels and downloads need the USGS data.</p><button class="btn" data-again>Try again</button></div>`;
  let fema;
  if (!f) fema = '<p class="sub">Asking FEMA…</p>';
  else if (f.failed) fema = '<p class="sub">FEMA’s map service did not answer. That says nothing about whether there is a level here.</p>';
  else {
    const proper = (t) => t.toLowerCase().replace(/\b[a-z]/g, (m) => m.toUpperCase()).replace(/ (Of|The|At|In|And|To) /g, (m) => m.toLowerCase()).replace(/ (Of|The|At|In|And|To) /g, (m) => m.toLowerCase());
    const arrow = { upstream: '↑', downstream: '↓' }, name = f.near[0]?.name;
    const rows = f.near.map((q) => `<tr><td>${esc(q.letter || 'No letter')}</td><td>${q.where === 'here' ? 'at this line' : `${num(q.d, 0)} ${u} ${arrow[q.where] ? `<span title="${q.where}" aria-label="${q.where}">${arrow[q.where]}</span>` : 'away'}`}</td><td><b>${num(q.level)} ${u}</b>${q.datum === 'NAVD88' ? '' : `<br><span class="sub">${esc(q.datum || 'datum not given')}, not drawn</span>`}</td></tr>`).join('');
    const z = f.zone, versus = againstFema(s);
    fema = (rows ? `<p class="sub">FEMA’s sections nearby${name ? ` on ${esc(proper(name))}` : ''}${f.near.some((q) => arrow[q.where]) ? ' (↑ upstream, ↓ downstream)' : ''}</p><table class="tbl xs-near">${rows}</table>` : `<p>${zoneOnly(f) ? '<b>FEMA has a flood zone here, but no level.</b> ' : ''}No FEMA cross section with a level within ${u === 'ft' ? '3,300 ft' : '1 km'}${z?.level != null ? `; the zone has one level: <b>${num(z.level)} ${u}</b> ${esc(z.datum)}` : ''}.</p>`)
      + (f.near.length === 2 ? '<p class="sub">The level at this line lies between the two. FEMA’s flood profile gives it.</p>' : '')
      + (versus ? `<p class="${versus.far ? 'xs-box warn' : ''}">${esc(versus.text)}</p>` : '')
      + `<p class="sub">Zone ${esc(z ? z.code : 'not mapped')}${z?.sub ? ` (${esc(z.sub.toLowerCase())})` : ''}${f.panel ? ` · panel ${esc(f.panel.id)}, effective ${f.panel.date || 'date not given'}` : ''}${f.letter ? ` · revised by ${esc(f.letter.id)}` : ''} · <a href="${f.link}" target="_blank" rel="noopener">FEMA map center</a></p>`;
  }
    const mine = s.state === 'ready' ? ourLevels(s) : null, edges = mine?.from === 'edges', bad = flow && flow.fit !== 'ok';
  const ours = !mine ? '<p class="sub">Waiting for the ground…</p>'
    : mine.notes.map((t, i) => `<p class="${bad && i === 0 && !mine.why ? 'xs-box warn' : 'sub'}">${esc(t)}</p>`).join('')
      + (mine.why ? '' : `<table class="tbl ${edges ? 'xs-ours' : 'xs-stage'}"><thead><tr><th>Flood</th>${edges ? '<th>Left bank</th><th>Right bank</th>' : `<th>Above the model’s bed, ${u}</th>`}<th>Level, ${u} NAVD88</th></tr></thead><tbody>${mine.rows.map((l) => `<tr><td><label><input type="radio" name="xs-flood" data-flood value="${l.p}" ${l.p === section.flood ? 'checked' : ''}> ${l.p}-year</label></td>${edges ? `<td>${num(l.left)}</td><td>${num(l.right)}</td>` : `<td>${num(l.stage)}</td>`}<td class="${Number.isFinite(l.level) ? '' : 'why'}">${l.text}</td></tr>`).join('')}</tbody></table>`)
      + (!edges && !mine.why ? `<p class="sub">Bed read from ${s.readings} flood edges; the middle half agree within ${num(s.spread)} ${u}.</p>` : '');
  return `${s.low?.some(Boolean) ? `<div class="xs-box warn"><p>${PIT_NOTE}</p></div>` : ''}
    <h3 style="--c:${femaColor()}">FEMA’s regulatory level <span class="sub">1% (100-year), NAVD88</span></h3>${fema}
    <h3>Our flow <span class="sub">checked at a gauge</span></h3><p class="${flow && flow.fit !== 'ok' ? 'xs-box warn' : 'sub'}" data-flow>${esc(s.reach ? flowText(s.reach.id) : 'No stream of the map crosses this line, so there is no flow to check.')}</p>${regionText(s.reach, PERIODS, s.stage) ? `<p class="xs-box warn" data-region>${esc(regionText(s.reach, PERIODS, s.stage))}</p>` : ''}${s.stage?.odd ? `<p class="xs-box warn" data-odd>${esc(oddText(s.stage))}</p>` : ''}
    <h3>Our estimate <span class="sub">${edges ? 'from the flood’s edges; often not possible' : 'from the model’s stages'}</span></h3>${ours}
    <details><summary>Sources and limits</summary>${s.levels ? sectionNotes(s).map((t) => `<p class="note">${esc(t)}</p>`).join('') : ''}</details>`;
}

function drawProfile(s) {
  const box = $('.xs-chart'); if (!box || !s.st) { if (box) box.innerHTML = '<div class="xs-wait">Reading the flood map…</div>'; return; }
  // The key decides how much height is left, and the picture which lines are in it. So: picture, key, picture.
  if (s.z.some(Number.isFinite)) s.plot = profileSvg(s, { W: 600, H: 300 });
  $('.xs-key').innerHTML = s.plot?.x ? profileKey(s).map(([kind, c, t]) => `<span><i class="${kind}" style="--c:${c}"></i>${esc(t)}</span>`).join('') : '';
  const W = Math.max(280, box.clientWidth), H = innerWidth <= 760 ? 330 : Math.max(150, box.clientHeight);
  const p = s.plot = profileSvg(s, { W, H });
  box.innerHTML = p.svg;
  const svg = $('svg', box); if (!svg) return;
  const stationAt = (e) => { const r = svg.getBoundingClientRect(); return s.st[p.i0] + ((e.clientX - r.left) * W / r.width - p.x(s.st[p.i0])) / ((p.x(s.st[p.i1]) - p.x(s.st[p.i0])) / (s.st[p.i1] - s.st[p.i0])); };
  const toIndex = (v) => Math.max(p.i0, Math.min(p.i1, Math.round(v / s.st.at(-1) * (s.st.length - 1))));
  svg.addEventListener('pointermove', (e) => s.st && pointAt(s, toIndex(stationAt(e))));
  svg.addEventListener('pointerleave', () => pointAt(s, null));
  svg.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!step) return;
    e.preventDefault(); if (s.st) pointAt(s, Math.max(p.i0, Math.min(p.i1, (s.point ?? toIndex(s.stream ?? s.st.at(-1) / 2)) + step * (e.shiftKey ? 10 : 1))));
  });
}
/** One place on the line, shown in the profile, in words and on the map. */
function pointAt(s, i) {
  if (s !== section.cur || !s.st) return;
  s.point = i;
  const g = $('.xs-cursor'), at = $('.xs-at'); if (!g || !at) return;
  g.toggleAttribute('hidden', i == null);
  map.getSource('xs-dot')?.setData(i == null ? NONE : { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: s.pts[i] } });
  if (i == null) { at.textContent = ''; return; }
  const px = s.plot.x(s.st[i]), dot = $('circle', g), l = $('line', g);
  l.setAttribute('x1', px); l.setAttribute('x2', px); dot.setAttribute('cx', px); dot.setAttribute('cy', Number.isFinite(s.z[i]) ? s.plot.y(s.z[i]) : -9);
  const first = PERIODS.find((_, b) => s.mask[i] >> b & 1);
  at.textContent = `Station ${num(s.st[i], 0)} ${section.unit} · ground ${num(s.z[i])} ${section.unit}${s.rough ? ' (rough)' : ''} · ${first ? `flooded from the ${first}-year flood up` : 'not flooded'}${s.low?.[i] ? ', but likely a pit or hollow' : ''} · ${s.pts[i][1].toFixed(5)}, ${s.pts[i][0].toFixed(5)}`;
}

/* ---------------------------------------------------------------- map */
const NONE = { type: 'FeatureCollection', features: [] };
function sectionShapes() {
  return { type: 'FeatureCollection', features: section.list.flatMap((s, i) => {
    const on = s === section.cur, out = [{ type: 'Feature', properties: { id: s.id, on, label: `${i + 1} ${s.name}` }, geometry: { type: 'LineString', coordinates: [s.a, s.b] } }];
    if (on) for (const f of s.fema?.near || []) out.push({ type: 'Feature', properties: { fema: true, label: `FEMA ${f.letter}` }, geometry: { type: 'LineString', coordinates: f.line } });
    return out;
  }) };
}
// app.js puts these into its style, so they survive a change of basemap or theme
window.nfmStyle = {
  sources: () => ({ xs: { type: 'geojson', data: sectionShapes() }, 'xs-dot': { type: 'geojson', data: NONE } }),
  layers: () => {
    const c = isDark() ? '#f08a5d' : '#d9480f', halo = isDark() ? '#121314' : '#ffffff', label = (id, filter, color) => ({ id, type: 'symbol', source: 'xs', filter, layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'symbol-placement': 'line-center', 'text-offset': [0, -0.9] }, paint: { 'text-color': color, 'text-halo-color': halo, 'text-halo-width': 1.6 } });
    return [
      { id: 'xs-fema', type: 'line', source: 'xs', filter: ['has', 'fema'], paint: { 'line-color': femaColor(), 'line-width': 2, 'line-dasharray': [3, 2] } },
      { id: 'xs-case', type: 'line', source: 'xs', filter: ['has', 'id'], paint: { 'line-color': halo, 'line-width': ['case', ['get', 'on'], 7, 4] } },
      { id: 'xs', type: 'line', source: 'xs', filter: ['has', 'id'], paint: { 'line-color': c, 'line-width': ['case', ['get', 'on'], 3.5, 2] } },
      label('xs-fema-label', ['has', 'fema'], femaColor()), label('xs-label', ['has', 'id'], c),
      { id: 'xs-dot', type: 'circle', source: 'xs-dot', paint: { 'circle-radius': 6, 'circle-color': c, 'circle-stroke-color': halo, 'circle-stroke-width': 2 } },
    ];
  },
};
let handles = [];
function syncMap() {
  map.getSource('xs')?.setData(sectionShapes());
  if (!section.cur) map.getSource('xs-dot')?.setData(NONE);
  const s = section.cur;
  handles.forEach((h) => h.remove()); handles = [];
  if (!s) return;
  for (const end of ['a', 'b']) {
    const el = document.createElement('div');
    el.className = 'xs-end'; el.title = 'Drag to move this end';
    el.textContent = s.flow ? ((end === 'a') === (s.flow > 0) ? 'L' : 'R') : '';
    const h = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(s[end]).addTo(map);
    h.on('drag', () => { const p = h.getLngLat(); s[end] = [p.lng, p.lat]; map.getSource('xs')?.setData(sectionShapes()); });
    h.on('dragend', () => {
      if (metres(s.a, s.b) > 16100) { const o = s[end === 'a' ? 'b' : 'a'], t = 16000 / metres(s.a, s.b); s[end] = [o[0] + (s[end][0] - o[0]) * t, o[1] + (s[end][1] - o[1]) * t]; toast('A section can be up to 10 miles long.'); }
      placeStream(s); forget(s); openSection(s);
    });
    handles.push(h);
  }
}
/** Keep the line in the part of the map that no panel covers. */
function keepInView(s) {
  requestAnimationFrame(() => {
    const m = $('#map').getBoundingClientRect(), d = $('#dock').getBoundingClientRect(), phone = innerWidth <= 760;
    const pad = { top: 50, bottom: m.bottom - d.top + 40, left: phone || state.leftCollapsed ? 40 : 370, right: 70 };
    const inside = [s.a, s.b].map((p) => map.project(p)).every((p) => p.x > pad.left + 10 && p.x < m.width - pad.right + 40 && p.y > pad.top - 30 && p.y < m.height - pad.bottom + 20);
    const wide = Math.hypot(map.project(s.a).x - map.project(s.b).x, map.project(s.a).y - map.project(s.b).y) > 60;
    if (inside && wide) return;
    map.fitBounds([[Math.min(s.a[0], s.b[0]), Math.min(s.a[1], s.b[1])], [Math.max(s.a[0], s.b[0]), Math.max(s.a[1], s.b[1])]], { padding: pad, maxZoom: 15.5, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600 });
  });
}

/* ---------------------------------------------------------------- picking on the map */
function setSectionMode(on, byKeys = false) {
  section.mode = on; section.from = null;
  $('#btn-section').setAttribute('aria-pressed', String(on));
  document.body.classList.toggle('picking', on); document.body.classList.toggle('by-keys', on && byKeys);
  if (on) { if (innerWidth <= 760) $('#panel-left').classList.remove('open'); toast(byKeys ? 'Move the map with the arrow keys and press Enter on a stream, or at each end of a line. Esc stops.' : 'Click a stream for a section at right angles, or click two points. Esc stops.', 7000); if (byKeys) map.getCanvas().focus(); }
}
function pickedPoint(lngLat, point) {
  if (map.getZoom() < 9) { toast('Zoom in closer first, so that the streams show.', 4000); return; }
  const p = [lngLat.lng, lngLat.lat];
  if (!section.from) {
    const reach = state.streams && pickReach(point);
    if (reach) {
      setSectionMode(false);
      squareTo(lngLat, reach).then(({ a, b, at, reach: r }) => addSection(a, b, { at, reach: r, flow: 1 })).catch((e) => { console.warn(e); toast('The flood map tiles did not load. Try again.', 5000); });
      return;
    }
    section.from = p; toast('Now the other end.', 6000); map.getSource('xs-dot')?.setData({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } });
    return;
  }
  const a = section.from, long = metres(a, p);
  if (long < 10) { toast('The two ends are the same place. Click the other end.', 4000); return; }
  if (long > 16100) { toast('A section can be up to 10 miles long.', 4000); return; }
  setSectionMode(false);
  addLine(a, p);
}
function addLine(a, b) { const s = { a, b, flow: 0, at: null, reach: null }; placeStream(s); return addSection(s.a, s.b, { flow: s.flow, at: s.at, reach: s.reach }); }
// app.js asks this first on every map click; true means the click was used here
window.nfmTool = (e) => {
  if (section.mode) { pickedPoint(e.lngLat, e.point); return true; }
  const hit = map.getLayer('xs') && map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: ['xs'] })[0];
  const s = hit && section.list.find((q) => q.id === hit.properties.id);
  if (!s || s === section.cur) return !!s;
  openSection(s); return true;
};
/** Is a place on screen so close to a section that a box there would cover its line or name? */
window.nfmNearSection = (at) => section.list.some((s) => {
  const p = map.project(s.a), q = map.project(s.b), dx = q.x - p.x, dy = q.y - p.y, t = Math.max(0, Math.min(1, ((at.x - p.x) * dx + (at.y - p.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x + t * dx - at.x, p.y + t * dy - at.y) < 90;
});
// app.js calls this once the map exists
window.nfmReady = () => {
  loadSections();
  map.once('load', () => { syncMap(); if (section.list.length && getHashParam('xs')) openSection(section.list[0]); });
  map.on('mousemove', (e) => {
    const s = section.cur; if (!s?.st || !s.plot?.x) return;
    const p = map.project(s.a), q = map.project(s.b), dx = q.x - p.x, dy = q.y - p.y, t = ((e.point.x - p.x) * dx + (e.point.y - p.y) * dy) / (dx * dx + dy * dy || 1);
    const near = t >= 0 && t <= 1 && Math.hypot(p.x + t * dx - e.point.x, p.y + t * dy - e.point.y) < 14;
    if (near) { section.overMap = true; pointAt(s, Math.round(t * (s.st.length - 1))); } else if (section.overMap) { section.overMap = false; pointAt(s, null); }
  });
};
document.addEventListener('keydown', (e) => {
  if (!section.mode) return;
  if (e.key === 'Escape') { setSectionMode(false); map.getSource('xs-dot')?.setData(NONE); $('#toast').hidden = true; }
  if (e.key === 'Enter' && document.activeElement === map.getCanvas()) { e.preventDefault(); const c = map.getCenter(); pickedPoint(c, map.project(c)); }
});
window.nfmUnits = () => section.cur && refreshSection(section.cur);
// colors in the picture follow the theme
const recolor = () => section.cur && refreshSection(section.cur);
new MutationObserver(recolor).observe(document.documentElement, { attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolor);
$('#btn-section').addEventListener('click', (e) => (section.mode ? setSectionMode(false) : section.list.length && !section.cur ? openSection(section.list[0]) : setSectionMode(true, e.detail === 0)));
window.__nfmSection = { section, addSection, addLine, openSection, crossing, RULES };
