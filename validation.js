'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n0 = (v) => Number(v).toLocaleString('en-US');
const cap = (t) => t[0].toUpperCase() + t.slice(1);
const STATES = { AL: 'Alabama', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
const signed = (v) => (v == null ? '–' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`);

/* ---------------------------------------------------------------- tables
 * One builder for all of them. On a computer: a table with the same column widths everywhere, so the charts
 * stand under each other. On a phone: each row is a block with its name, the chart and the labeled numbers.
 * col: { kind: 'name' | 'plot' | undefined, head, short (label on a phone), text(row), html(row), sort(row), width (%) }
 */
function build(where, cols, rows, { order = null, axis = '', apart = null, few = 12 } = {}) {
  const host = $(where), long = rows.length > 20, plot = cols.some((c) => c.kind === 'plot'); let sort = order, all = false;
  const draw = () => {
    const main = rows.filter((r) => !apart || !apart.test(r)), rest = apart ? rows.filter((r) => apart.test(r)) : [];
    const sorted = (list) => { if (!sort) return list; const c = cols[sort.col], v = c.sort || c.text; return [...list].sort((a, b) => { const x = v(a), y = v(b); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.dir; }); };
    const line = (r, more = '') => (r.group ? `<tr class="group"><th colspan="${cols.length}" scope="colgroup">${esc(r.group)}</th></tr>` : `<tr class="${more}">${cols.map((c) => `<td class="${c.kind || ''}" ${c.kind ? '' : `data-l="${esc(c.short || c.head)}"`}>${c.html ? c.html(r) : esc(c.text(r))}</td>`).join('')}</tr>`);
    const head = (c, i) => `<th class="${c.kind || ''}" scope="col" ${sort?.col === i ? `aria-sort="${sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}>${long && c.kind !== 'plot' ? `<button data-sort="${i}">${esc(c.head)}<i>${sort?.col === i ? (sort.dir > 0 ? '▲' : '▼') : ''}</i></button>` : esc(c.head)}${c.kind === 'plot' ? axis : ''}</th>`;
    const shown = sorted(main), hide = (i) => (long && !all && i >= few ? 'more' : ''), count = shown.length + rest.length;
    host.innerHTML = `${long ? `<label class="sorter">Sort by <select aria-label="Sort by">${cols.map((c, i) => (c.kind === 'plot' ? '' : `<option value="${i}" ${sort?.col === i ? 'selected' : ''}>${esc(c.short || c.head)}</option>`)).join('')}</select><button data-turn>${cols[sort?.col ?? 0].kind === 'name' ? (sort?.dir < 0 ? 'Z to A' : 'A to Z') : sort?.dir < 0 ? 'high first' : 'low first'}</button></label>` : ''}
      <table class="cmp ${plot ? 'with-plot' : ''}"><colgroup>${cols.map((c) => `<col style="width:${c.width}%">`).join('')}</colgroup><thead><tr>${cols.map(head).join('')}</tr></thead>
      <tbody>${shown.map((r, i) => line(r, hide(i))).join('')}${rest.length ? `<tr class="group ${hide(shown.length)}"><th colspan="${cols.length}" scope="colgroup">${esc(apart.name)}</th></tr>${sorted(rest).map((r, i) => line(r, `quiet ${hide(shown.length + i)}`)).join('')}` : ''}</tbody></table>
      ${long && !all && count > few ? `<button class="all" data-all>Show all ${count}</button>` : ''}`;
    $$('[data-sort]', host).forEach((b) => b.addEventListener('click', () => { const col = Number(b.dataset.sort); sort = { col, dir: sort?.col === col ? -sort.dir : cols[col].kind === 'name' ? 1 : -1 }; draw(); $(`[data-sort="${col}"]`, host).focus(); }));
    $('select', host)?.addEventListener('change', (e) => { const col = Number(e.target.value); sort = { col, dir: cols[col].kind === 'name' ? 1 : -1 }; draw(); });
    $('[data-turn]', host)?.addEventListener('click', () => { sort = { col: sort?.col ?? 0, dir: -(sort?.dir ?? 1) }; draw(); });
    $('[data-all]', host)?.addEventListener('click', () => { all = true; draw(); });
  };
  draw();
}
/** A small chart in percent of its own width, so it fits a table cell and a phone alike. */
const strip = (at, marks, one, s, says) => `<div class="strip" role="img" aria-label="${esc(says)}" title="${esc(says)}">${marks.map((m) => `<i class="mark" style="left:${at(m).toFixed(2)}%"></i>`).join('')}<i class="one" style="left:${at(one).toFixed(2)}%"></i><i class="bar" style="left:${at(s.q1).toFixed(2)}%;width:${Math.max(1, at(s.q3) - at(s.q1)).toFixed(2)}%"></i><i class="dot" style="left:${at(s.median).toFixed(2)}%"></i></div>`;
const scale = (at, labels) => `<div class="axis" aria-hidden="true">${labels.map(([v, t]) => `<span style="left:${at(v).toFixed(2)}%">${t}</span>`).join('')}</div>`;

// Ratio on a doubling scale from about 1/6 to 6: half and double are equally far from "equal"
const ratioAt = (r) => 3 + 94 * (Math.max(-2.5, Math.min(2.5, Math.log2(r))) + 2.5) / 5;
const ratioAxis = scale(ratioAt, [[0.25, '¼'], [0.5, '½'], [1, 'equal'], [2, '2×'], [4, '4×']]);
const flowCols = (first) => [
  { kind: 'name', head: first, text: (r) => r.k, width: 24 },
  { head: 'Gauges', text: (r) => n0(r.s.n), sort: (r) => r.s.n, width: 11 },
  { kind: 'plot', head: 'Map ÷ gauge', html: (r) => strip(ratioAt, [0.25, 0.5, 2, 4], 1, r.s, `Middle value ${r.s.median}, middle half ${r.s.q1} to ${r.s.q3} times the gauge`), width: 30 },
  { head: 'Middle value', short: 'Middle', text: (r) => r.s.median.toFixed(2), sort: (r) => r.s.median, width: 8.5 },
  { head: 'Within a factor of 2', short: 'Within 2×', text: (r) => `${r.s.within2}%`, sort: (r) => r.s.within2, width: 10 },
  { head: 'Below half', text: (r) => `${r.s.below}%`, sort: (r) => r.s.below, width: 8 },
  { head: 'Above double', short: 'Above 2×', text: (r) => `${r.s.above}%`, sort: (r) => r.s.above, width: 8.5 },
];
const get = (f) => fetch(f).then((r) => { if (!r.ok) throw new Error(f); return r.json(); });

get('data/validation.json').then((d) => {
  const h = d.periods.find((p) => p.p === 100), g = d.gauges, rows = (list, name = cap) => list.filter((a) => a.p100).map((a) => ({ k: name(a.k), s: a.p100 }));
  const states = rows(d.state, (k) => STATES[k]), many = states.filter((r) => r.s.n >= 20).sort((a, b) => b.s.within2 - a.s.within2);
  $('#short').textContent = `At ${n0(h.n)} USGS gauges, the map’s 100-year flow is within a factor of 2 of the gauge’s at ${h.within2}%. It is less than half at ${h.below}% and more than double at ${h.above}%. Among states with at least 20 gauges it fits best in ${many[0].k} (${many[0].s.within2}%) and worst in ${many.at(-1).k} (${many.at(-1).s.within2}%).`;
  const without = g.compared - h.n;
  $('#how-many').textContent = `Of ${n0(g.on_reaches)} gauges on the map’s streams, USGS publishes peak-flow statistics for ${n0(g.with_statistics)}. At ${n0(g.compared)} of them the stream is clearly the same${without ? ` (${n0(h.n)} with a 100-year flow, ${without} only with other floods)` : ''}. For ${n0(g.by_name)} of these that rests on the name, because the drainage areas differ or are not given.`;
  build('#t-periods', flowCols('Return period'), d.periods.filter((p) => p.n).map((p) => ({ k: `${p.p}-year`, s: p })), { axis: ratioAxis });
  build('#t-area', flowCols('Drainage area'), rows(d.area, (k) => `${cap(k)} mi²`), { axis: ratioAxis });
  const length = ['under 20 years', '20 to 50 years', '50 years or more'].map((k) => d.record.find((a) => a.k === k)).filter(Boolean);
  build('#t-kind', flowCols('Gauge'), [{ group: 'Regulated by dams' }, ...rows(d.regulated), { group: 'How we know it is the same stream' }, ...rows(d.match), { group: 'Length of the record' }, ...rows(length)], { axis: ratioAxis });
  build('#t-state', flowCols('State'), states, { axis: ratioAxis, order: { col: 4, dir: -1 }, apart: { name: 'Fewer than 20 gauges: too few to rank', test: (r) => r.s.n < 20 } });
  const num = (head, k, width, short) => ({ head, short, text: (r) => n0(r[k]), sort: (r) => r[k], width });
  build('#t-left', [{ kind: 'name', head: 'State', text: (r) => STATES[r.k], width: 25 }, num('Gauges on the map’s streams', 'gauges', 16, 'On our streams'), num('No USGS peak statistics', 'no_statistics', 16, 'No statistics'), num('No area, and another name', 'no_area', 15, 'No area or name'), num('Another drainage area', 'other_area', 14, 'Other area'), num('Compared', 'compared', 14)], d.left_out.filter((r) => STATES[r.k]), { order: { col: 0, dir: 1 } });
  const r = d.reaches, pct = (v, of) => `${(100 * v / of).toFixed(v / of < 0.1 ? 1 : 0)}%`;
  $('#reaches').textContent = `Carried along their rivers, the gauges can check ${n0(r.checked)} of the map’s ${n0(r.all)} stream reaches, ${pct(r.checked, r.all)}. These are mostly the larger rivers. At ${n0(r.below)} of them the 100-year flow is under half of the gauge’s, at ${n0(r.above)} it is more than double. The map marks both kinds. For every other reach it says that there is no gauge nearby to check against.`;
  $('#made').textContent = `Gauge comparison made ${d.made}.`;
}).catch((e) => { console.error(e); $('#short').textContent = 'The comparison could not be read. Reload the page to try again.'; });

get('data/flow-regions.json').then((d) => {
  const rows = Object.values(d.regions), part = (y) => ({ head: `${y}-year`, text: (r) => (r.by_year[y] == null ? '–' : r.by_year[y].toFixed(2)), sort: (r) => r.by_year[y] ?? 99, width: 10 });
  build('#t-two', [{ kind: 'name', head: 'River region; map ÷ gauge, middle value', text: (r) => r.name, width: 34 }, { head: 'Watersheds', text: (r) => r.watersheds, width: 13 }, { head: 'Gauges', text: (r) => r.gauges, width: 11 }, part(2), part(10), part(100), part(500)],
    rows.sort((a, b) => (a.to100 ?? 9) - (b.to100 ?? 9)), { apart: { name: 'Fewer than 7 gauges: too few to say', test: (r) => r.gauges < 7 } });
}).catch(() => { $('#t-two').innerHTML = '<p class="note">The numbers by river region could not be read.</p>'; });

/* ---------------------------------------------------------------- the map of gauges */
// NAD83 Conus Albers (EPSG:5070) in km, y down, as in data/us-states.json
const albers = (() => {
  const a = 6378.137, e2 = 0.00669438002290, e = Math.sqrt(e2), R = Math.PI / 180;
  const q = (f) => { const s = Math.sin(f); return (1 - e2) * (s / (1 - e2 * s * s) - Math.log((1 - e * s) / (1 + e * s)) / (2 * e)); }, m = (f) => Math.cos(f) / Math.sqrt(1 - e2 * Math.sin(f) ** 2);
  const f1 = 29.5 * R, f2 = 45.5 * R, n = (m(f1) ** 2 - m(f2) ** 2) / (q(f2) - q(f1)), C = m(f1) ** 2 + n * q(f1), rho = (f) => a * Math.sqrt(C - n * q(f)) / n, r0 = rho(23 * R);
  return (lon, lat) => { const t = n * (lon + 96) * R, r = rho(lat * R); return [r * Math.sin(t), -(r0 - r * Math.cos(t))]; };
})();
Promise.all([get('data/us-states.json'), get('data/gauges.json')]).then(([us, g]) => {
  const at = Object.fromEntries(g.cols.map((c, i) => [c, i])), order = { ok: 0, high: 1, low: 2 };
  const marks = g.rows.filter((r) => r[at.fit] && r[at.u][5] && r[at.o][5]).map((r) => {
    const k = r[at.o][5] / r[at.u][5]; return { r, k, fit: k <= 0.5 ? 'low' : k >= 2 ? 'high' : 'ok', p: albers(r[at.x], r[at.y]) };
  }).sort((a, b) => order[a.fit] - order[b.fit]);
  const draw = () => { // on a narrow screen the marks grow, or they could not be seen or touched
    const z = Math.max(1, Math.min(1.3, 820 / $('#usa').clientWidth)), a = Math.round(20 * z), b = Math.round(17 * z), c = Math.round(9 * z);
    const shape = { ok: (x, y) => `<circle class="ok" cx="${x}" cy="${y}" r="${c}"/>`, low: (x, y) => `<path class="low" d="M${x - a} ${y - b}h${2 * a}l${-a} ${2 * b}z"/>`, high: (x, y) => `<path class="high" d="M${x - a} ${y + b}h${2 * a}l${-a} ${-2 * b}z"/>` };
    $('#usa').innerHTML = `<svg class="map" viewBox="${us.box[0] - 20} ${us.box[1] - 20} ${us.box[2] + 40} ${us.box[3] + 40}" role="img" aria-label="Map of the lower 48 states with ${marks.length} gauges, marked by how the map’s 100-year flow compares">`
      + us.states.map(([, d]) => `<path class="st" d="${d}"/>`).join('')
      + marks.map(({ r, k, fit, p }) => `<a href="./#map=12.5/${r[at.y]}/${r[at.x]}" ${fit === 'ok' ? 'tabindex="-1"' : ''}><title>${esc(r[at.n])} (${esc(r[at.g])}): map ${k < 1 ? `${Math.round(k * 100)}% of` : `${k.toFixed(1)} times`} the gauge</title>${shape[fit](Math.round(p[0]), Math.round(p[1]))}</a>`).join('') + '</svg>';
  };
  draw(); let w = innerWidth, t; addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { if (innerWidth !== w) { w = innerWidth; draw(); } }, 200); });
}).catch(() => { $('#usa').innerHTML = '<p class="note">The picture could not be read.</p>'; });

/* ---------------------------------------------------------------- levels against FEMA */
const feetAt = (v) => 3 + 94 * (Math.max(-20, Math.min(20, v)) + 20) / 40;
const feetAxis = scale(feetAt, [[-20, '−20'], [-10, '−10'], [0, 'FEMA'], [10, '+10'], [20, '+20']]);
const levelCols = (first) => [
  { kind: 'name', head: first, text: (r) => r.k, width: 24 },
  { head: 'Sections', text: (r) => n0(r.s.n), sort: (r) => r.s.n, width: 11 },
  { kind: 'plot', head: 'Map − FEMA, ft', html: (r) => (r.s.median == null ? '<span class="none">too few levels</span>' : strip(feetAt, [-20, -10, 10, 20], 0, r.s, `Middle value ${r.s.median} ft, middle half ${r.s.q1} to ${r.s.q3} ft`)), width: 30 },
  { head: 'With a level', text: (r) => `${Math.round(100 * r.s.levels / r.s.n)}%`, sort: (r) => r.s.levels / r.s.n, width: 7.5 },
  { head: 'Middle value', short: 'Middle, ft', text: (r) => signed(r.s.median), sort: (r) => r.s.median ?? 99, width: 7.5 },
  { head: 'Typical miss', short: 'Miss, ft', text: (r) => (r.s.typical == null ? '–' : r.s.typical.toFixed(1)), sort: (r) => r.s.typical ?? 99, width: 7.5 },
  { head: '90% lie between', short: '90% between', html: (r) => (r.s.p5 == null ? '–' : `<span class="pair">${signed(r.s.p5)} to</span> <span class="pair">${signed(r.s.p95)}</span>`), sort: (r) => (r.s.p95 ?? 99) - (r.s.p5 ?? 0), width: 12.5 },
];
get('data/levels-check.json').then((d) => {
  const at = Object.fromEntries(d.cols.map((c, i) => [c, i])), a = d.all, R = d.rows, have = R.filter((r) => r[at.map_ft] != null), diff = (r) => r[at.map_ft] - r[at.fema_ft];
  const states = new Set(R.map((r) => r[at.state])).size;
  $('#lv-short').textContent = `At ${n0(a.n)} of FEMA’s cross sections in ${d.watersheds} watersheds and ${states} states, chosen before we saw any result, a level was possible at ${n0(a.levels)} (${Math.round(100 * a.levels / a.n)}%). Its typical miss against FEMA’s 1% level is ${a.typical.toFixed(1)} ft, and half of the levels lie between ${signed(a.q1)} and ${signed(a.q3)} ft from it. 90% lie between ${signed(a.p5)} and ${signed(a.p95)} ft. ${a.within2}% are within 2 ft.`;
  const bins = Array.from({ length: 22 }, () => 0); have.forEach((r) => { const v = diff(r); bins[v < -20 ? 0 : v >= 20 ? 21 : 1 + Math.floor((v + 20) / 2)]++; });
  const max = Math.max(...bins), name = (i) => (i === 0 ? 'more than 20 ft below FEMA' : i === 21 ? 'more than 20 ft above FEMA' : `${signed(-20 + 2 * (i - 1))} to ${signed(-20 + 2 * i)} ft`);
  $('#lv-hist').innerHTML = `<div class="hist" role="img" aria-label="How far the map’s 100-year levels lie from FEMA’s: most within 4 ft, more of them below than above"><div class="bins">${bins.map((v, i) => `<div title="${name(i)}: ${v} sections"><i style="height:${(100 * v / max).toFixed(1)}%"></i><b style="margin-bottom:calc((100% - 16px) * ${(v / max).toFixed(3)})">${v || ''}</b></div>`).join('')}<u></u></div>
    <div class="axis">${[-20, -10, 0, 10, 20].map((t) => `<span style="left:${(100 * (1 + (t + 20) / 2) / 22).toFixed(2)}%">${t ? `${t > 0 ? '+' : '−'}${Math.abs(t)} ft` : 'FEMA’s level'}</span>`).join('')}</div><p><span>← map below FEMA</span><span>map above FEMA →</span></p></div>`;
  const rows = (list, f = cap) => list.map((s) => ({ k: f(s.k), s }));
  build('#lv-flow', levelCols('Flow'), rows(d.flow), { axis: feetAxis });
  build('#lv-order', levelCols('Stream'), rows(['small', 'middle', 'rivers'].map((w) => d.order.find((r) => r.k.startsWith(w)))), { axis: feetAxis });
  build('#lv-state', levelCols('State'), rows(d.state, (k) => STATES[k] || k), { axis: feetAxis, order: { col: 0, dir: 1 } });
  build('#lv-why', [{ kind: 'name', head: 'Reason', text: (r) => cap(r[0]), width: 60 }, { head: 'Sections', text: (r) => n0(r[1]), width: 20 }, { head: 'Share of all', text: (r) => `${(100 * r[1] / a.n).toFixed(1)}%`, width: 20 }], d.why);
  build('#lv-worst', [
    { kind: 'name', head: 'Stream and FEMA section', text: (r) => r[at.river], html: (r) => `<a href="./#map=14/${r[at.lat]}/${r[at.lon]}">${esc(r[at.river] || 'No name')}${r[at.section] ? `, ${esc(r[at.section])}` : ''}</a> <small>${r[at.state]}</small>`, width: 40 },
    { head: 'FEMA, ft', text: (r) => r[at.fema_ft].toFixed(1), width: 14 }, { head: 'Map, ft', text: (r) => r[at.map_ft].toFixed(1), width: 14 }, { head: 'Difference, ft', short: 'Difference', text: (r) => signed(diff(r)), width: 16 },
    { head: 'Flow against gauge', short: 'Flow', text: (r) => (r[at.flow_ratio] == null ? 'no gauge' : `${Math.round(100 * r[at.flow_ratio])}%`), width: 16 }], [...have].sort((p, q) => Math.abs(diff(q)) - Math.abs(diff(p))).slice(0, 20));
  const t = d.cover.reduce((s, r) => s.map((v, i) => v + r[i + 1]), Array(7).fill(0)), pc = (v, of) => (v ? `${(100 * v / of).toFixed(v / of < 0.01 ? 2 : 1)}%` : '0');
  $('#lv-cover-text').textContent = `${pc(t[1], t[0])} of the map’s ${n0(t[0])} reaches have a height above the bed. A table is never extended: where the 100-year flow is larger than NOAA’s table goes, there is none.`;
  const share = (head, i, short, width = 13) => ({ head, short, text: (r) => pc(r[i], r[1]), sort: (r) => r[i] / r[1], width });
  build('#lv-cover', [{ kind: 'name', head: 'State', text: (r) => STATES[r[0]] || r[0], width: 23 }, { head: 'Reaches', text: (r) => n0(r[1]), sort: (r) => r[1], width: 13 }, share('With a height', 2), share('Lake or reservoir', 5, 'Lake'), share('Flow beyond the table', 6, 'Beyond table', 14), share('Not in the table', 4, 'Not in table'), share('No flow', 3, 'No flow', 11)], d.cover, { order: { col: 0, dir: 1 } });
}).catch((e) => { console.error(e); $('#lv-short').textContent = 'The level comparison could not be read.'; });
