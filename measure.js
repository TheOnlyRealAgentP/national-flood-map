/* Measuring on the map: click along a line; from three points on also the area inside. Nothing is kept. */
'use strict';

const ruler = { on: false, pts: [] };
/** Metres in a degree of longitude and of latitude at a latitude, on the ellipsoid (GRS 80). */
const degreeAt = (lat) => { const f = lat * Math.PI / 180, w = 1 - 0.00669438002 * Math.sin(f) ** 2, k = 6378137 * Math.PI / 180; return [k * Math.cos(f) / Math.sqrt(w), k * (1 - 0.00669438002) / w ** 1.5]; };
/** Good to 0.01% up to about 50 miles; longer lines are cut into pieces. */
function spanOf(a, b) { const n = Math.ceil(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) / 0.5) || 1; let s = 0; for (let i = 0; i < n; i++) { const [x, y] = degreeAt(a[1] + (b[1] - a[1]) * (i + 0.5) / n); s += Math.hypot((b[0] - a[0]) / n * x, (b[1] - a[1]) / n * y); } return s; }
function areaInside(p) { const la = p.reduce((s, q) => s + q[1], 0) / p.length, [x, y] = degreeAt(la); let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += (p[j][0] - p[0][0]) * (p[i][1] - p[0][1]) - (p[i][0] - p[0][0]) * (p[j][1] - p[0][1]); return Math.abs(s / 2) * x * y; }
const rulerShape = () => {
  const p = ruler.pts, f = (geometry, properties = {}) => ({ type: 'Feature', properties, geometry });
  return { type: 'FeatureCollection', features: [...(p.length > 2 ? [f({ type: 'Polygon', coordinates: [[...p, p[0]]] })] : []), ...(p.length > 1 ? [f({ type: 'LineString', coordinates: p }, { line: true })] : []),
    ...p.map((q) => f({ type: 'Point', coordinates: q }, { dot: true })), ...p.slice(1).map((q, i) => f({ type: 'Point', coordinates: [(q[0] + p[i][0]) / 2, (q[1] + p[i][1]) / 2] }, { text: lengthText(spanOf(p[i], q)) }))] }; // each length stands in the middle of its piece
};
const lengthText = (m) => (isUS() ? (m * FT < 5280 ? `${fmt(m * FT)} ft` : `${fmt(m / 1609.344, 2)} mi`) : m < 1000 ? `${fmt(m, m < 10 ? 1 : 0)} m` : `${fmt(m / 1000, 2)} km`);
function drawRuler() {
  map.getSource('ruler')?.setData(rulerShape()); if (!ruler.on) return;
  const bar = $('#draw-bar'), p = ruler.pts, all = p.slice(1).reduce((s, q, i) => s + spanOf(p[i], q), 0); bar.hidden = false;
  bar.innerHTML = `<p aria-live="polite">${p.length < 2 ? (p.length ? 'Click the next point' : 'Click where to start measuring') : `<b>${lengthText(all)}</b>${p.length > 2 ? (crossed(p) ? ', the area crosses itself' : `, area ${areaText(areaInside(p))}`) : ''}`}</p>
    <button class="btn" data-back ${p.length ? '' : 'disabled'}>Undo</button><button class="btn" data-again ${p.length ? '' : 'disabled'}>Start over</button><button class="btn primary" data-end>Close</button>`;
  $('[data-back]', bar).onclick = () => { ruler.pts.pop(); drawRuler(); }; $('[data-again]', bar).onclick = () => { ruler.pts = []; drawRuler(); }; $('[data-end]', bar).onclick = () => setRuler(false);
}
function setRuler(on) {
  if (on && section.mode) setSectionMode(false);
  if (on && get.drawing) endDrawing(false);
  ruler.on = on; ruler.pts = []; document.body.classList.toggle('picking', on); document.body.classList.toggle('drawing', on); $('#btn-ruler')?.setAttribute('aria-pressed', String(on));
  if (on) $('#panel-left').classList.remove('open'); else $('#draw-bar').hidden = true;
  drawRuler(); if (on) map.getCanvas().focus();
}
{ // the map's style and clicks go through the tools one after the other
  const style = window.nfmStyle, tool = window.nfmTool;
  window.nfmStyle = {
    sources: () => ({ ...style.sources(), ruler: { type: 'geojson', data: rulerShape() } }),
    layers: () => {
      const c = isDark() ? '#ffd166' : '#111111', halo = isDark() ? '#121314' : '#ffffff';
      return [...style.layers(), { id: 'ruler-fill', type: 'fill', source: 'ruler', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': c, 'fill-opacity': 0.08 } },
        { id: 'ruler-case', type: 'line', source: 'ruler', filter: ['has', 'line'], paint: { 'line-color': halo, 'line-width': 5 } }, { id: 'ruler-line', type: 'line', source: 'ruler', filter: ['has', 'line'], paint: { 'line-color': c, 'line-width': 2 } },
        { id: 'ruler-dot', type: 'circle', source: 'ruler', filter: ['has', 'dot'], paint: { 'circle-radius': 4.5, 'circle-color': c, 'circle-stroke-color': halo, 'circle-stroke-width': 2 } },
        { id: 'ruler-text', type: 'symbol', source: 'ruler', filter: ['has', 'text'], layout: { 'text-field': ['get', 'text'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': c, 'text-halo-color': halo, 'text-halo-width': 2.5 } }];
    },
  };
  window.nfmTool = (e) => { if (!ruler.on) return tool?.(e); ruler.pts.push([e.lngLat.lng, e.lngLat.lat]); drawRuler(); return true; };
}
document.addEventListener('keydown', (e) => {
  if (!ruler.on) return;
  if (e.key === 'Escape') setRuler(false); if (e.key === 'Backspace' && ruler.pts.length) { e.preventDefault(); ruler.pts.pop(); drawRuler(); }
  if (e.key === 'Enter' && document.activeElement === map.getCanvas()) { e.preventDefault(); const c = map.getCenter(); ruler.pts.push([c.lng, c.lat]); drawRuler(); }
});
$('#btn-section').addEventListener('click', () => ruler.on && setRuler(false), true);
