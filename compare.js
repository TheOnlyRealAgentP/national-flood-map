/* Side by side: a second map lies over the first and a bar moves the border between them. Left is the map as it is set,
 * right is what one chooses: FEMA's zones alone, one flood alone, or the satellite picture. */
'use strict';

const beside = { map: null, right: 'fema', at: 0.5, sync: null };
/** The style of the right side: the same builder with other settings for a moment. */
function besideStyle() {
  const was = { base: state.base, fema: state.fema, flowCheck: state.flowCheck }, year = Number(beside.right) || 0;
  Object.assign(state, { fema: beside.right === 'fema', flowCheck: false, base: beside.right === 'satellite' ? 'satellite' : state.base });
  let s; try { s = structuredClone(buildStyle()); } finally { Object.assign(state, was); }
  const flood = s.layers.find((l) => l.id === 'flood');
  if (beside.right === 'fema') flood.layout = { ...flood.layout, visibility: 'none' };
  if (year) s.sources.flood.tiles = [`flood://v${floodVersion}p${year}/{z}/{x}/{y}`];
  return s;
}
const SIDES = () => [['fema', 'FEMA’s zones'], ...PERIODS.map((p) => [String(p), `${p}-year flood`]), ['satellite', 'Satellite with floods']];
function placeBar() {
  const w = map.getContainer().clientWidth, x = Math.round(w * beside.at), bar = $('#beside-bar'); $('#map-right').style.clipPath = `inset(0 0 0 ${x}px)`; bar.style.left = `${x}px`; bar.setAttribute('aria-valuenow', String(Math.round(beside.at * 100)));
}
function openBeside() {
  if (beside.map) return;
  const box = Object.assign(document.createElement('div'), { id: 'map-right' }), bar = Object.assign(document.createElement('div'), { id: 'beside-bar', tabIndex: 0 }), top = Object.assign(document.createElement('div'), { id: 'beside-top' });
  map.getCanvas().after(box); map.getContainer().append(bar, top); beside.at = innerWidth > 760 ? 0.5 + (parseInt(getComputedStyle(document.documentElement).getPropertyValue('--left-w'), 10) || 0) / 2 / innerWidth : 0.5;
  for (const [k, v] of Object.entries({ role: 'slider', 'aria-label': 'Border between the two maps', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-orientation': 'horizontal' })) bar.setAttribute(k, v);
  bar.innerHTML = '<i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/></svg></i>';
  top.innerHTML = `<span>Left: this map</span><label>Right: <select aria-label="What the right side shows">${SIDES().map(([v, t]) => `<option value="${v}" ${v === beside.right ? 'selected' : ''}>${t}</option>`).join('')}</select></label><button class="icon-btn" aria-label="Close side by side" title="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button><p role="status" hidden></p>`;
  const again = () => beside.map?.setStyle(besideStyle(), { diff: true });
  $('select', top).onchange = (e) => { beside.right = e.target.value; again(); besideNote(); }; $('button', top).onclick = closeBeside;
  for (const el of [bar, top]) for (const n of ['click', 'dblclick', 'mousedown', 'touchstart', 'wheel']) el.addEventListener(n, (e) => e.stopPropagation()); // the map below must not feel it
  const where = () => ({ center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
  beside.map = new maplibregl.Map({ container: box, style: besideStyle(), ...where(), interactive: false, attributionControl: false, minZoom: 1.5, maxZoom: 17 });
  beside.map.on('error', (e) => { console.warn('map on the right:', e?.error?.message || e); besideNote(); });
  beside.sync = () => beside.map.jumpTo(where()); map.on('move', beside.sync); map.on('moveend', besideNote); map.on('resize', placeBar);
  const set = (v) => { beside.at = Math.max(0.03, Math.min(0.97, v)); placeBar(); };
  bar.addEventListener('pointerdown', (e) => {
    e.preventDefault(); bar.focus(); bar.setPointerCapture(e.pointerId); const r = map.getContainer().getBoundingClientRect(), go = (q) => set((q.clientX - r.left) / r.width), end = () => bar.removeEventListener('pointermove', go);
    bar.addEventListener('pointermove', go); bar.addEventListener('pointerup', end, { once: true }); bar.addEventListener('pointercancel', end, { once: true });
  });
  bar.addEventListener('keydown', (e) => { const d = { ArrowLeft: -0.03, ArrowRight: 0.03 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); set(beside.at + d); } });
  document.body.classList.add('beside'); $('#btn-beside').setAttribute('aria-pressed', 'true'); placeBar(); besideNote();
}
function besideNote() {
  const p = $('#beside-top p'); if (!p) return;
  const t = beside.right === 'fema' ? (map.getZoom() < FEMA_ZOOM ? 'Zoom in closer to see FEMA’s zones.' : fema.failed ? 'FEMA’s map service does not answer right now. Zones are missing. Move the map to try again.' : fema.slow ? 'Waiting for FEMA’s map service…' : 'FEMA NFHL. No purple does not mean safe.') : beside.right === '500' ? 'The 500-year flood exists in 171 watersheds only.' : beside.right === 'satellite' ? 'Picture: USGS The National Map.' : '';
  p.textContent = t; p.hidden = !t;
}
function closeBeside() {
  if (!beside.map) return;
  map.off('move', beside.sync); map.off('moveend', besideNote); map.off('resize', placeBar); beside.map.remove(); beside.map = null;
  for (const id of ['#map-right', '#beside-bar', '#beside-top']) $(id)?.remove();
  document.body.classList.remove('beside'); $('#btn-beside').setAttribute('aria-pressed', 'false');
}
window.nfmBesideNote = besideNote;
window.nfmRestyled = () => beside.map?.setStyle(besideStyle(), { diff: true });

/* the two buttons under the zoom buttons */
window.nfmToolsReady = () => map.addControl({
  onAdd() {
    const d = document.createElement('div'); d.className = 'maplibregl-ctrl maplibregl-ctrl-group tool-group';
    d.innerHTML = `<button id="btn-ruler" type="button" aria-pressed="false" title="Measure a length or an area" aria-label="Measure a length or an area"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 16L16 3l5 5L8 21zM7 12l2 2M10 9l2 2M13 6l2 2"/></svg></button>
      <button id="btn-beside" type="button" aria-pressed="false" title="Side by side: compare with FEMA or another flood" aria-label="Side by side: compare with FEMA or another flood"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4zM12 3v18M15 9h3M15 13h3"/></svg></button>`;
    d.querySelector('#btn-ruler').onclick = () => setRuler(!ruler.on); d.querySelector('#btn-beside').onclick = () => (beside.map ? closeBeside() : openBeside()); this.d = d; return d;
  },
  onRemove() { this.d.remove(); },
}, 'top-right');
window.__nfmTools = { ruler, beside, setRuler, openBeside, closeBeside };
