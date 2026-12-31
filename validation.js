'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n0 = (v) => Number(v).toLocaleString('en-US');
const STATES = { AL: 'Alabama', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };

// Ratio on a doubling scale from 1/8 to 8: half and double are equally far from "equal"
const X = (r) => 8 + 224 * (Math.log2(Math.max(1 / 8, Math.min(8, r))) + 3) / 6;
function strip(s) {
  const says = `middle ${s.median}, middle half ${s.q1} to ${s.q3} times the gauge`;
  return `<svg viewBox="0 0 240 26" role="img" aria-label="${says}"><title>${says}</title>${[0.25, 0.5, 2, 4].map((r) => `<line x1="${X(r)}" x2="${X(r)}" y1="0" y2="26" stroke="var(--border)"/>`).join('')}
    <line x1="${X(1)}" x2="${X(1)}" y1="0" y2="26" stroke="var(--text-2)" stroke-width="1.5"/>
    <rect x="${X(s.q1)}" width="${Math.max(2, X(s.q3) - X(s.q1))}" y="10" height="6" rx="3" fill="var(--accent)" fill-opacity=".35"/>
    <circle cx="${X(s.median)}" cy="13" r="5" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/></svg>`;
}
const scale = `<svg viewBox="0 0 240 14" style="height:14px;width:240px;display:block;stroke:none">${[[0.25, '¼'], [0.5, '½'], [1, 'equal'], [2, '2×'], [4, '4×']].map(([r, t]) => `<text x="${X(r)}" y="11" text-anchor="middle" font-size="11" fill="var(--muted)">${t}</text>`).join('')}</svg>`;
function table(first, rows) {
  return `<div class="scroll"><table class="cmp"><thead><tr><th>${first}</th><th>Gauges</th><th>Map ÷ gauge${scale}</th><th>Middle<br>value</th><th>Within a<br>factor of 2</th><th>Below<br>half</th><th>Above<br>double</th></tr></thead><tbody>${
    rows.filter(([, s]) => s).map(([k, s]) => `<tr><td>${esc(k)}</td><td>${n0(s.n)}</td><td class="plot">${strip(s)}</td><td>${s.median.toFixed(2)}</td><td>${s.within2}%</td><td>${s.below}%</td><td>${s.above}%</td></tr>`).join('')}</tbody></table></div>`;
}
const get = (f) => fetch(f).then((r) => { if (!r.ok) throw new Error(f); return r.json(); });

get('data/validation.json').then((d) => {
  const h = d.periods.find((p) => p.p === 100), g = d.gauges, states = d.state.filter((s) => s.p100).sort((a, b) => b.p100.within2 - a.p100.within2), many = states.filter((s) => s.p100.n >= 20);
  $('#short').textContent = `At ${n0(h.n)} USGS gauges, the map’s 100-year flow is within a factor of 2 of the gauge’s at ${h.within2}%. It is less than half at ${h.below}% and more than double at ${h.above}%. Among states with at least 20 gauges it fits best in ${STATES[many[0].k]} (${many[0].p100.within2}%) and worst in ${STATES[many.at(-1).k]} (${many.at(-1).p100.within2}%).`;
  $('#how-many').textContent = `Of ${n0(g.on_reaches)} gauges on the map’s streams, USGS publishes peak-flow statistics for ${n0(g.with_statistics)}; at ${n0(g.compared)} of them the stream is clearly the same, and the flows are compared here. For ${n0(g.by_name)} of these that rests on the name, because the drainage areas differ or are not given.`;
  $('#t-periods').innerHTML = table('Return period', d.periods.filter((p) => p.n).map((p) => [`${p.p}-year`, p]));
  $('#t-area').innerHTML = table('Drainage area, mi²', d.area.map((a) => [a.k, a.p100]));
  $('#t-kind').innerHTML = table('Gauge', [...d.regulated.map((a) => [a.k[0].toUpperCase() + a.k.slice(1), a.p100]), ...d.match.map((a) => [a.k[0].toUpperCase() + a.k.slice(1), a.p100]), ...d.record.filter((a) => a.k !== 'no length given').map((a) => [`Record ${a.k}`, a.p100])]);
  $('#t-state').innerHTML = table('State', states.map((s) => [STATES[s.k], s.p100]));
  $('#t-left').innerHTML = `<div class="scroll"><table class="cmp"><thead><tr><th>State</th><th>Gauges on<br>the map’s streams</th><th>No USGS peak<br>statistics</th><th>No area,<br>other name</th><th>Another<br>drainage area</th><th>Compared</th></tr></thead><tbody>${
    [...d.left_out].sort((a, b) => (STATES[a.k] || a.k).localeCompare(STATES[b.k] || b.k)).filter((r) => STATES[r.k]).map((r) => `<tr><td>${STATES[r.k]}</td>${[r.gauges, r.no_statistics, r.no_area, r.other_area, r.compared].map((v) => `<td>${n0(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const r = d.reaches, pct = (v, of) => `${(100 * v / of).toFixed(v / of < 0.1 ? 1 : 0)}%`;
  $('#reaches').textContent = `Carried along their rivers, the gauges can check ${n0(r.checked)} of the map’s ${n0(r.all)} stream reaches, ${pct(r.checked, r.all)}. These are mostly the larger rivers. At ${n0(r.below)} of them the 100-year flow is under half of the gauge’s, at ${n0(r.above)} it is more than double. The map marks both kinds. For every other reach it says that there is no gauge nearby to check against.`;
  $('#made').textContent = `Gauge comparison made ${d.made}.`;
}).catch(() => { $('#short').textContent = 'The comparison could not be read. Reload the page to try again.'; });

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
  const shape = { ok: (x, y) => `<circle class="ok" cx="${x}" cy="${y}" r="9"/>`, low: (x, y) => `<path class="low" d="M${x - 20} ${y - 16}h40l-20 34z"/>`, high: (x, y) => `<path class="high" d="M${x - 20} ${y + 16}h40l-20-34z"/>` };
  $('#usa').innerHTML = `<svg class="map" viewBox="${us.box[0] - 20} ${us.box[1] - 20} ${us.box[2] + 40} ${us.box[3] + 40}" role="img" aria-label="Map of the lower 48 states with ${marks.length} gauges, marked by how the map’s 100-year flow compares">`
    + us.states.map(([, d]) => `<path class="st" d="${d}"/>`).join('')
    + marks.map(({ r, k, fit, p }) => `<a href="./#map=12.5/${r[at.y]}/${r[at.x]}" ${fit === 'ok' ? 'tabindex="-1"' : ''}><title>${esc(r[at.n])} (${esc(r[at.g])}): map ${k < 1 ? `${Math.round(k * 100)}% of` : `${k.toFixed(1)} times`} the gauge</title>${shape[fit](Math.round(p[0]), Math.round(p[1]))}</a>`).join('') + '</svg>';
}).catch(() => { $('#usa').innerHTML = '<p class="note">The picture could not be read.</p>'; });

get('data/levels-check.json').then((d) => {
  const f = (v) => (v == null ? '–' : Math.abs(v) < 0.05 ? '0.0' : v.toFixed(1)), side = (v) => (Math.abs(v) < 0.5 ? 'about even' : `${Math.abs(v).toFixed(1)} ft ${v < 0 ? 'low' : 'high'}`);
  $('#t-levels').innerHTML = `<div class="scroll"><table class="cmp"><thead><tr><th>Watershed</th><th>Sections</th><th>Map’s level against FEMA</th><th>Typical<br>miss, ft</th><th>1 in 10<br>over, ft</th><th>Read from the<br>edges: possible</th><th>Typical<br>miss, ft</th></tr></thead><tbody>${
    d.rows.map((r) => `<tr><td class="wrap">${esc(r.name)}</td><td>${r.n}</td><td>${side(r.median)}</td><td>${f(r.typical)}</td><td>${f(r.p90)}</td><td>${r.edge_pct}%</td><td>${f(r.edge_typical)}</td></tr>`).join('')}</tbody></table></div>`;
}).catch(() => { $('#t-levels').innerHTML = '<p class="note">The level comparison could not be read.</p>'; });
