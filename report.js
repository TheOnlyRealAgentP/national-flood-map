/* Site report: one letter page about the section that is open. Place, map, FEMA first, section, flows with the gauge
 * check, limits and sources. It is a document of its own in a frame; the browser prints it or saves it as a PDF.
 */
'use strict';

const PAPER = { w: 7.6, h: 10.1 }; // inches inside the margins of a letter page
const report = { s: null, html: '', picture: null, turn: 0 };

/* ---------------------------------------------------------------- the map picture */
/** The map around a section in the light colors, with FEMA's zones on top. Puts the map back as it was. */
async function mapPicture(s, aspect) {
  const canvas = map.getCanvas(), was = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(), theme: state.theme, fema: state.fema, terrain: state.terrain };
  const cw = canvas.clientWidth, ch = canvas.clientHeight, W = Math.min(cw, ch * aspect), H = W / aspect, mid = [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2], cos = Math.cos(mid[1] * Math.PI / 180);
  const [mx, my] = degreeAt(mid[1]), dx = Math.abs(s.a[0] - s.b[0]) * mx, dy = Math.abs(s.a[1] - s.b[1]) * my, each = Math.max(dx / (0.4 * W), dy / (0.62 * H), 0.8); // metres in a pixel
  const zoom = Math.max(FEMA_ZOOM, Math.min(16.5, Math.log2(cos * 40075016.7 / (512 * each))));
  try {
    Object.assign(state, { theme: 'light', fema: true }); if (was.terrain) map.setTerrain(null);
    refreshFlood(); restyle(); map.jumpTo({ center: mid, zoom, bearing: 0, pitch: 0 });
    // Only after the map has drawn itself twice in the new place has it asked for its tiles; then wait until all are there.
    // Twice in a row, because one answer can lead to the next question.
    const drawn = () => new Promise((go) => { const late = setTimeout(go, 20000); map.once('render', () => { clearTimeout(late); go(); }); map.triggerRepaint(); });
    await drawn(); await drawn();
    for (let i = 0, good = 0; i < 150 && good < 2; i++) {
      good = map.isStyleLoaded() && map.areTilesLoaded() && map.isSourceLoaded('flood') && (fema.failed || (map.isSourceLoaded('fema') && !fema.open)) ? good + 1 : 0;
      await new Promise((go) => setTimeout(go, 400));
    }
    const all = map.areTilesLoaded() && map.isSourceLoaded('flood');
    // Is there any of FEMA's purple? The key must not promise zones that the picture does not show. FEMA's section lines are purple too: without them.
    const lines = (v) => ['xs-fema', 'xs-fema-label'].forEach((id) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', v)), r = canvas.width / cw, x0 = (cw - W) / 2, y0 = (ch - H) / 2;
    lines('none'); await drawn(); const t = Object.assign(document.createElement('canvas'), { width: 600, height: Math.round(600 / aspect) }), look = t.getContext('2d'); look.drawImage(canvas, x0 * r, y0 * r, W * r, H * r, 0, 0, t.width, t.height);
    const dots = look.getImageData(0, 0, t.width, t.height).data; let purple = 0; for (let i = 0; i < dots.length; i += 4) if (dots[i + 2] > dots[i] + 25 && dots[i] > dots[i + 1] + 12) purple++;
    lines('visible'); await drawn();
    const out = Object.assign(document.createElement('canvas'), { width: Math.round(W * r), height: Math.round(H * r) }), c = out.getContext('2d');
    c.drawImage(canvas, x0 * r, y0 * r, W * r, H * r, 0, 0, out.width, out.height);
    c.scale(r, r);
    const unit = W / 760; // the picture is printed 7.6 inches wide whatever the screen
    for (const [p, t] of [[s.a, s.flow ? 'L' : 'A'], [s.b, s.flow ? 'R' : 'B']]) {
      const q = map.project(p), x = q.x - x0, y = q.y - y0; c.beginPath(); c.arc(x, y, 9 * unit, 0, 7); c.fillStyle = '#e8590c'; c.fill(); c.lineWidth = 2 * unit; c.strokeStyle = '#fff'; c.stroke();
      c.fillStyle = '#fff'; c.font = `700 ${10 * unit}px Arial, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(t, x, y + 0.5 * unit);
    }
    // scale and north
    const per = cos * 40075016.7 / (512 * 2 ** zoom), us = isUS(), most = 150 * unit * per * (us ? FT : 1), long = us && most > 5280, steps = [1, 2, 5].flatMap((m) => [1, 10, 100, 1000, 10000].map((t) => m * t)).sort((a, b) => a - b);
    const size = long ? [0.25, 0.5, 1, 2, 5, 10].filter((v) => v * 5280 <= most).at(-1) * 5280 : steps.filter((v) => v <= most).at(-1), px = size / (us ? FT : 1) / per, y = H - 14 * unit, x = W - 14 * unit - px;
    c.fillStyle = 'rgba(255,255,255,.88)'; c.fillRect(x - 8 * unit, y - 20 * unit, px + 16 * unit, 28 * unit); c.strokeStyle = '#1a1a19'; c.lineWidth = 1.6 * unit; c.beginPath(); c.moveTo(x, y - 5 * unit); c.lineTo(x, y); c.lineTo(x + px, y); c.lineTo(x + px, y - 5 * unit); c.stroke();
    c.fillStyle = '#1a1a19'; c.font = `600 ${10 * unit}px Arial, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.fillText(long ? `${size / 5280} mi` : `${fmt(size)} ${us ? 'ft' : 'm'}`, x + px / 2, y - 8 * unit);
    const nx = W - 22 * unit, ny = 26 * unit; c.fillStyle = 'rgba(255,255,255,.88)'; c.beginPath(); c.arc(nx, ny, 17 * unit, 0, 7); c.fill(); c.fillStyle = '#1a1a19'; c.beginPath(); c.moveTo(nx, ny - 13 * unit); c.lineTo(nx + 5 * unit, ny + 1 * unit); c.lineTo(nx - 5 * unit, ny + 1 * unit); c.fill(); c.fillText('N', nx, ny + 12 * unit);
    const url = out.toDataURL('image/jpeg', 0.9);
    return { url, all, fema: fema.failed || fema.open ? 'failed' : purple > 20 ? 'zones' : 'none' };
  } finally {
    Object.assign(state, { theme: was.theme, fema: was.fema }); if (was.terrain) applyTerrain(false);
    refreshFlood(); restyle(); map.jumpTo({ center: was.center, zoom: was.zoom, bearing: was.bearing, pitch: was.pitch });
  }
}

/* ---------------------------------------------------------------- the page */
/** The stream at a section with its flows; the section itself knows only its number. */
async function reachThere(s) {
  if (!s.reach) return null;
  const t = s.at ?? 0.5, c = [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
  for (const d of [200, 1500]) { const [w, e] = [moved(c, -d, -d), moved(c, d, d)], hit = (await streamsInside([[w[0], e[1]], e, [e[0], w[1]], w])).find((p) => Number(p.id) === Number(s.reach.id)); if (hit) return hit; }
  return null;
}
const STYLE = `@page{size:letter;margin:.45in}*{box-sizing:border-box}html{background:#fff}body{margin:0 auto;width:${PAPER.w}in;font:var(--f,8.6pt)/1.34 Inter,Arial,Helvetica,sans-serif;color:#1a1a19;-webkit-print-color-adjust:exact;print-color-adjust:exact}
header{display:flex;gap:10px;align-items:center;border-bottom:1.5px solid #1a1a19;padding-bottom:6px}header svg{width:34px;height:34px;flex:none}header div{flex:1;min-width:0}h1{font-size:15pt;line-height:1.15;margin:0;overflow-wrap:anywhere}header p{margin:1px 0 0;color:#52514e}header .r{flex:none;text-align:right;color:#52514e}
h2{font-size:1.1em;margin:0 0 2px}p{margin:0 0 3px}.not{margin:6px 0;padding:4px 8px;border:1px solid #b45309;border-radius:4px;background:#fdf3e7}.warn{padding:3px 6px;border-left:3px solid #b45309;background:#fdf3e7}
figure{margin:6px 0 0}img{display:block;width:100%;border:1px solid #c9c7c0;border-radius:3px}.key{display:flex;flex-wrap:wrap;gap:1px 12px;margin:3px 0 0;color:#3b3a37;font-size:.92em}.key span{white-space:nowrap}.key i{display:inline-block;width:16px;height:9px;margin-right:4px;vertical-align:-1px;border-radius:2px}.key svg{width:22px;height:10px;margin-right:4px;vertical-align:-1px;fill:none;stroke:#6b2fb3;stroke-width:1.2}
figure.pro>svg{display:block;width:100%;height:auto;font-family:Inter,Arial,sans-serif;font-size:12px}.cols{display:grid;grid-template-columns:1fr 1.32fr;gap:16px;margin-top:6px}table{width:100%;border-collapse:collapse;margin:2px 0 4px;font-variant-numeric:tabular-nums}th{font-weight:600;color:#52514e;text-align:right;vertical-align:bottom;padding:1px 0 2px 6px;border-bottom:1px solid #8d8b84}td{text-align:right;padding:1.5px 0 1.5px 6px;border-bottom:1px solid #e3e1db}th:first-child,td:first-child{text-align:left;padding-left:0;white-space:nowrap}
.fema h2{color:#6b2fb3}.small{font-size:1em;line-height:1.28;color:#3b3a37;margin-top:6px;border-top:1px solid #c9c7c0;padding-top:4px}.small p{margin:0 0 2px}a{color:inherit}@media screen{html{background:#fff}body{padding:.45in 0}}`;

function reportHtml(s, { title, note, picture, reach, logo }) {
  const u = section.unit, f = s.fema, us = isUS(), c = BY_HUC.get(s.reach?.h) || null, t = s.at ?? 0.5, at = [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t], day = new Date().toISOString().slice(0, 10);
  const mine = ourLevels(s), gauge = reach?.g ? FLOW.byNumber?.get(String(reach.g)) : null, floods = mappedFloods(s), edges = mine.from === 'edges', flow = s.reach ? flowCheck(s.reach.id) : null;
  const profile = profileSvg(s, { W: 1000, H: 290, forFile: true }), key = profileKey(s, true, profile);
  const hatch = (d, dash) => `<svg viewBox="0 0 22 10"><rect x=".6" y=".6" width="20.8" height="8.8" ${dash ? 'stroke-dasharray="3 2"' : ''}/><path d="${d}"/></svg>`;
  const arrow = { upstream: 'upstream', downstream: 'downstream', here: 'at this line' };
  const fema = !f || f.failed ? '<p>FEMA’s map service did not answer. That says nothing about whether there is a level here. See msc.fema.gov.</p>'
    : `<p>Zone <b>${esc(f.zone ? f.zone.code : 'not mapped')}</b>${f.zone?.sub ? ` (${esc(f.zone.sub.toLowerCase())})` : ''}${f.panel ? `, panel ${esc(f.panel.id)}, effective ${f.panel.date || 'date not given'}` : ''}${f.letter ? `, revised by ${esc(f.letter.id)}` : ''}.</p>`
      + (f.near.length ? `<table><tr><th>FEMA section</th><th>Where</th><th>1% level</th></tr>${f.near.map((q) => `<tr><td>${esc(q.letter || 'no letter')}</td><td>${q.where === 'here' ? arrow.here : `${num(q.d, 0)} ${u} ${arrow[q.where] || 'away'}`}</td><td><b>${num(q.level)} ${u}</b> ${esc(q.datum || 'datum not given')}</td></tr>`).join('')}</table>` : `<p>${zoneOnly(f) ? '<b>FEMA has a flood zone here, but no level.</b> ' : ''}No FEMA cross section with a level within ${us ? '3,300 ft' : '1 km'}${f.zone?.level != null ? `; the zone has one level, <b>${num(f.zone.level)} ${u}</b> ${esc(f.zone.datum)}` : ''}.</p>`)
      + (f.near.length === 2 ? '<p>The level at this line lies between the two. FEMA’s flood profile gives it.</p>' : '') + (againstFema(s) ? `<p class="${againstFema(s).far ? 'warn' : ''}">${esc(againstFema(s).text)}</p>` : '');
  const q = (p) => (reach?.[`q${p}`] == null ? '–' : fmtSig(flowIn(reach[`q${p}`]))), g = (p) => { const v = gauge?.u[PERIODS.indexOf(p)]; return v == null ? '–' : fmtSig(flowIn(v / CFS)); };
  const rows = floods.map((l) => { const r = mine.rows.find((m) => m.p === l.p); return `<tr><td>${l.p}-year (${CHANCE[l.p]})</td><td>${q(l.p)}</td>${gauge ? `<td>${g(l.p)}</td>` : ''}<td>${l.total ? `${num(l.total, 0)}` : 'dry'}</td>${edges ? '' : `<td>${num(r?.stage)}</td>`}<td>${Number.isFinite(r?.level) ? num(r.level) : '–'}</td></tr>`; }).join('');
  const withheld = [...new Set(mine.rows.filter((r) => !Number.isFinite(r.level) && /^no level:/.test(r.text)).map((r) => `${r.p}-year: ${r.text}`))];
  const warn = [regionText(s.reach, PERIODS, s.stage), oddText(s.stage), reach?.q500 < reach?.q100 ? 'The 500-year flow is smaller than the 100-year flow. That cannot be right. Do not use the 500-year flood here.' : '', s.low?.some(Boolean) ? PIT_NOTE : ''].filter(Boolean);
  const shown = PERIODS.filter((p) => floods.some((l) => l.p === p)), src = sectionNotes(s);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(`Site report ${title}`)}</title><style>${STYLE}</style></head><body>
<header>${logo}<div><h1>${esc(title)}</h1><p>${[c ? `${esc(c.n)} watershed (${c.h}), ${esc(c.st.replace(/,/g, ', '))}` : '', `${at[1].toFixed(5)}, ${at[0].toFixed(5)}`, reach?.da != null ? `drains ${uArea(reach.da, reach.da < 26 ? 1 : 0)}` : ''].filter(Boolean).join(' · ')}</p>${note ? `<p>${esc(note)}</p>` : ''}</div><div class="r"><b>Site report</b><br>National Flood Map<br>${day}</div></header>
<p class="not"><b>Not a regulatory map.</b> For a first look. Not for insurance, permits or design without checking. FEMA’s map comes first: msc.fema.gov</p>
<figure><img src="${picture.url}" alt="Map of the site"><p class="key">${picture.fema === 'zones' ? `<span>${hatch('M1 1l9 8M6 1l9 8M11 1l9 8')}FEMA 1% zone</span><span>${hatch('M1 1l9 8M8 1l9 8M10 1l-9 8M17 1l-9 8')}FEMA floodway</span><span>${hatch('', true)}FEMA 0.2% zone</span>` : picture.fema === 'none' ? '<span>No FEMA flood zone in this picture, or no digital map there.</span>' : '<span><b>FEMA’s zones could not be read and are missing here.</b></span>'}${picture.all ? '' : '<span><b>Some map tiles did not load.</b></span>'}<span>This map, by year: ${shown.map((p) => `<i style="background:${RAMP.light[PERIODS.indexOf(p)]};margin:0 3px 0 6px"></i>${p}`).join('')}</span></p></figure>
<figure class="pro"><p class="key" style="margin:0 0 2px"><b>Section, ${num(s.st.at(-1), 0)} ${u} long.</b> ${key.map(([kind, color, text]) => `<span>${kind === 'none' ? '' : `<svg viewBox="0 0 22 10" style="stroke:${color};stroke-width:${kind === 'thick' ? 4 : 2}"><path d="M1 5h20" ${kind === 'dash' ? 'stroke-dasharray="5 3"' : ''}/></svg>`}${esc(text)}</span>`).join('')}</p>${profile.svg.replace(/ width="1000" height="290"/, '')}</figure>
<div class="cols"><div><div class="fema"><h2>1. FEMA’s regulatory map</h2>${fema}</div><h2 style="margin-top:5px">3. Are the flows right?</h2><p class="${flow && flow.fit !== 'ok' ? 'warn' : ''}">${esc(s.reach ? flowText(s.reach.id, reach?.g) : 'No stream of the map crosses this line, so there is no flow to check.')}</p></div>
<div><h2>2. This map’s floods, flows and levels</h2><table><tr><th>Flood</th><th>Flow, ${flowUnit()}</th>${gauge ? '<th>USGS gauge</th>' : ''}<th>Flooded width, ${u}</th>${edges ? '' : `<th>Above bed, ${u}</th>`}<th>Level about, ${u} NAVD88</th></tr>${rows}</table>${mine.notes.map((n) => `<p>${esc(n)}</p>`).join('')}${withheld.length && !mine.why ? `<p>${esc(withheld.slice(0, 3).join('. '))}.</p>` : ''}${warn.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}</div></div>
<div class="small"><p><b>Limits.</b> Levees, dams, bridges and culverts are not represented, or only in part. The bed below water is not in the ground data. Each piece of stream floods only its own strip of land. Dry here does not mean safe. Our levels are estimates.</p>
<p><b>Sources.</b> ${esc(src.slice(0, 2).join(' '))} FEMA: National Flood Hazard Layer, read ${day}. Gauges: USGS StreamStats. Background: © OpenStreetMap contributors, OpenFreeMap${state.base === 'satellite' ? '; USGS imagery' : ''}. How good is this map? nationalfloodmap.com/validation.html</p>
<p><b>Method and citation.</b> Aristizabal et al. (2023), doi.org/10.1029/2022WR032039. On how certain such maps are: Smemoe, Nelson, Zundel &amp; Miller (2007), doi.org/10.1111/j.1752-1688.2007.00028.x. Data: ${esc(META?.citation || 'National Flood Map, https://nationalfloodmap.com')}</p></div></body></html>`;
}

/* ---------------------------------------------------------------- the window with the page */
const onIphone = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function reportWindow() {
  let d = $('#dlg-report'); if (d) return d;
  d = Object.assign(document.createElement('dialog'), { id: 'dlg-report', className: 'report' });
  d.innerHTML = `<div class="report-bar"><h2>Site report</h2><label>Title <input id="report-title" maxlength="90" autocomplete="off"></label><label>Note <input id="report-note" maxlength="140" placeholder="Project, prepared by (optional, not stored)" autocomplete="off"></label>
    <button class="btn primary" data-print disabled>Print or save as PDF</button><button class="icon-btn" data-shut aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
    <div class="report-page"><p class="report-wait" role="status"></p><iframe title="Site report, one page" hidden></iframe></div>`;
  document.body.append(d);
  d.addEventListener('close', () => { report.turn++; });
  $('[data-shut]', d).onclick = () => d.close();
  let t = null; for (const id of ['#report-title', '#report-note']) $(id, d).addEventListener('input', () => { clearTimeout(t); t = setTimeout(showReport, 400); });
  $('[data-print]', d).onclick = printReport;
  addEventListener('resize', () => d.open && fitPreview());
  return d;
}
/** Everything on one page: smaller letters first, then a lower map. */
function fitPage(doc) {
  const wide = doc.querySelectorAll('figure.pro>svg')[0], high = () => doc.body.getBoundingClientRect().height / 96 - 0.9 + 0.04, // without the margins, and a hair to spare
     img = doc.querySelector('img');
  for (const size of [8.6, 8.2, 7.8, 7.4, 7]) { doc.body.style.setProperty('--f', `${size}pt`); if (high() <= PAPER.h) return high(); }
  // still too long: make both pictures narrower, so that nothing of them is cut off
  for (let w = 96; w >= 60 && high() > PAPER.h; w -= 4) for (const e of [img, wide]) Object.assign(e.style, { width: `${w}%`, margin: '0 auto' });
  return high();
}
function fitPreview() { const f = $('#dlg-report iframe'), box = $('#dlg-report .report-page'), k = Math.min(1, (box.clientWidth - 16) / 816); f.style.transform = `scale(${k})`; f.style.marginBottom = `${-1056 * (1 - k)}px`; f.style.marginRight = `${-816 * (1 - k)}px`; }
async function showReport() {
  const d = reportWindow(), f = $('iframe', d); if (!report.picture) return;
  report.html = reportHtml(report.s, { title: $('#report-title').value.trim() || report.s.name, note: $('#report-note').value.trim(), picture: report.picture, reach: report.reach, logo: report.logo });
  await new Promise((go) => { f.onload = go; f.srcdoc = report.html; }); f.hidden = false;
  await f.contentDocument.querySelector('img').decode().catch(() => {});
  report.high = fitPage(f.contentDocument); report.html = `<!DOCTYPE html>${f.contentDocument.documentElement.outerHTML}`;
  fitPreview(); $('.report-wait', d).hidden = true; $('[data-print]', d).disabled = false;
}
function printReport() {
  const name = document.title, f = $('#dlg-report iframe');
  if (onIphone()) { // there a frame prints the whole site: open the page by itself
    const url = URL.createObjectURL(new Blob([report.html.replace('</body>', '<script>addEventListener("load",()=>setTimeout(print,400))</scr' + 'ipt></body>')], { type: 'text/html' }));
    open(url, '_blank'); setTimeout(() => URL.revokeObjectURL(url), 60000); return;
  }
  document.title = `site-report-${fileName({ name: $('#report-title').value || report.s.name })}`; // browsers take it as the name of the PDF
  f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => { document.title = name; }, 1500);
}
async function openReport(s = section.cur) {
  if (!s) { toast('A site report is about a cross section. Click the stream where you want it.', 9000); report.waiting = true; setSectionMode(true); return; }
  const d = reportWindow(), turn = ++report.turn, say = (t) => { $('.report-wait', d).textContent = t; }, here = () => turn === report.turn && d.open;
  Object.assign(report, { s, picture: null, reach: null }); $('iframe', d).hidden = true; $('.report-wait', d).hidden = false; $('[data-print]', d).disabled = true; $('#report-title').value = s.name; $('#report-note').value = '';
  if (!d.open) d.showModal(); say('Waiting for the ground from USGS and the levels from FEMA…');
  for (let i = 0; i < 240 && here() && !(s.state === 'ready' && s.fema) && s.state !== 'failed'; i++) await new Promise((go) => setTimeout(go, 500));
  if (!here()) return;
  if (s.state !== 'ready') { say('USGS did not give the ground for this section, so there is no report. Close this and try the section again.'); return; }
  try {
    say('Drawing the map…');
    const [reach, logo] = await Promise.all([reachThere(s).catch(() => null), fetch('icons/icon.svg').then((r) => r.text()).catch(() => ''), loadFlows().catch(() => {})]);
    const picture = await mapPicture(s, 760 / 214); if (!here()) return;
    Object.assign(report, { reach, logo: logo.replace(/^[\s\S]*?<svg/, '<svg'), picture }); await showReport();
  } catch (e) { console.error(e); if (here()) say(`The report could not be made: ${e.message}. Close this and try again.`); }
}
// a section made because somebody asked for a report opens it
window.nfmNewSection = (s) => { if (report.waiting) { report.waiting = false; openReport(s); } };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') report.waiting = false; });
$('#btn-section').addEventListener('click', () => { report.waiting = false; });
window.nfmReport = openReport;
window.__nfmReport = { report, openReport };
