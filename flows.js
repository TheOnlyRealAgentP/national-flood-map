/* Flow check: how the map's 100-year flow compares with a USGS gauge on the same river.
 * data/gauges.json and data/flow-check.json come from build/gauges.py. Shared by the map
 * (hatched streams), the stream panel, the cross sections and the downloads.
 */
'use strict';

const FLOW = { gauges: null, byReach: null, promise: null, failed: false };
function loadFlows() {
  FLOW.promise ??= Promise.all([loadJSON('data/gauges.json'), loadJSON('data/flow-check.json'), loadJSON('data/flow-regions.json')]).then(([g, c, r]) => {
    FLOW.regions = r.regions;
    FLOW.gauges = g.rows.map((r) => Object.fromEntries(g.cols.map((k, i) => [k, r[i]])));
    FLOW.byReach = new Map(); let id = 0;
    c.id.forEach((step, i) => { id += step; FLOW.byReach.set(id, [c.g[i], c.d[i]]); });
    FLOW.byNumber = new Map(FLOW.gauges.map((q) => [q.g, q]));
    FLOW.failed = false;
  }).catch((e) => { FLOW.promise = null; FLOW.failed = true; throw e; });
  return FLOW.promise;
}
const HUNDRED = PERIODS.indexOf(100);
/** { gauge, miles (above zero: this reach is upstream of the gauge), ratio, fit: 'low' | 'high' | 'ok' }, or null when no gauge can check this reach. */
function flowCheck(id) {
  const hit = FLOW.byReach?.get(Number(id)); if (!hit) return null;
  const gauge = FLOW.gauges[hit[0]], ratio = gauge.o[HUNDRED] / gauge.u[HUNDRED];
  return { gauge, miles: hit[1], ratio, fit: ratio <= 0.5 ? 'low' : ratio >= 2 ? 'high' : 'ok' };
}
const NO_GAUGE = 'No gauge nearby to check against: no USGS gauge with flood statistics sits on this river at a similar drainage area.';
/** One or two sentences about the flow at a reach, for the screen and for files. */
function flowText(id, number) {
  if (FLOW.failed) return 'The gauge comparison could not be read.';
  if (!FLOW.byReach) return 'Looking for a gauge…';
  const c = flowCheck(id), own = FLOW.byNumber.get(String(number || ''));
  if (!c) return number && !own?.fit ? `The gauge on this reach, ${number}, cannot be used: ${!own ? 'USGS publishes no flood statistics for it in the service we read' : own.a ? 'it drains a clearly different area than the reach' : 'neither its name nor a drainage area shows that it is this stream'}. ${NO_GAUGE.replace('No gauge nearby', 'There is no other gauge nearby')}` : NO_GAUGE;
  const g = c.gauge, dist = Math.abs(c.miles), far = state.unit === 'm' ? `${fmt(dist * 1.609)} km` : `${fmt(dist)} mi`;
  const where = dist ? `${far} ${c.miles > 0 ? 'downstream' : 'upstream'} on the same river` : 'here';
  const much = c.ratio > 0.8 && c.ratio < 1.25 ? `close to the gauge’s (${fmt(c.ratio * 100)}%)` : c.ratio < 1 ? `${fmt(c.ratio * 100)}% of the gauge’s` : `${fmt(c.ratio, 1)} times the gauge’s`;
  return `At USGS gauge ${g.g}, ${where} (${g.n}), the map’s 100-year flow is ${much}: ${uFlow(g.o[HUNDRED] / CFS)} against ${uFlow(g.u[HUNDRED] / CFS)}${g.yr ? `, from ${fmt(g.yr)} years of record` : ''}.`
    + (g.fit === 2 ? ` The names match, but ${g.a ? `USGS counts ${uArea(g.a / 0.386102)} of drainage area there and the map ${uArea(g.b / 0.386102)}` : 'USGS gives no drainage area to compare'}.` : '')
    + (c.fit === 'ok' ? '' : ` The flood shown for this stretch is probably too ${c.fit === 'low' ? 'small' : 'large'}.`);
}

const REGION_GAUGES = 7; // with fewer gauges a river region's middle value says little
const times = (v) => (v >= 1.5 ? `about ${fmt(v, v < 5 ? 1 : 0)} times` : v >= 0.4 && v <= 0.57 ? 'about half of' : `about ${fmt(Math.round(v * 10) * 10)}% of`);
/** What the gauges of the river region say about the flows of a watershed that takes them from two sources ("Hybrid":
 *  2 to 100 years from CIROH, 500 years from our own fit). Left out where the reach has a gauge check of its own. */
function regionText(reach, floods = PERIODS, stage = null) {
  if (stage?.odd) floods = floods.filter((p) => p !== 500); // oddText says more about it
  if (!reach || BY_HUC.get(reach.h)?.m !== 'Hybrid') return '';
  const r = FLOW.regions?.[reach.h.slice(0, 4)], out = []; if (!r) return '';
  if (r.gauges >= REGION_GAUGES && r.to100 <= 0.7 && !flowCheck(reach.id) && floods.some((p) => p <= 100)) out.push(`The 2- to 100-year flows in this river region (${r.name}) are ${times(r.to100)} what ${r.gauges} USGS gauges show. The floods are probably too small.`);
  const v = r.by_year[500];
  if (r.gauges500 >= REGION_GAUGES && (v <= 0.5 || v >= 2) && floods.includes(500)) out.push(`The 500-year flow in this river region is ${times(v)} what ${r.gauges500} USGS gauges show. That flood is probably too ${v < 1 ? 'small' : 'large'}.`);
  return out.join(' ');
}

/** For a reach whose 500-year flow is more than 5 times the 100-year flow (stage: from stagesOf). At the 86 gauges where the
 *  map has such a jump, the middle 100-year flow is 0.32 of the gauge's and the middle 500-year flow 2.79 times. */
const oddText = (stage) => (stage?.odd ? `The 500-year flow here is ${fmt(stage.odd)} times the 100-year flow. At USGS gauges it is hardly ever more than 5 times. Where the map has such a jump, the 100-year flow is mostly too small and the 500-year flow mostly too large. Do not rely on the 500-year flood here.` : '');

/* ---------------------------------------------------------------- marks on the map */
const flowInk = () => (isDark() ? { low: '#cf8a24', high: '#17a894' } : { low: '#b45309', high: '#00897b' });
window.nfmFlowLayers = () => {
  const ink = flowInk(), wide = ['interpolate', ['linear'], ['zoom'], 7, 6, 11, 11, 14, 18, 17, 26];
  const layer = (id, n, dash) => ({ id, type: 'line', source: 'streams', 'source-layer': 'streams', minzoom: 7, layout: { visibility: state.flowCheck ? 'visible' : 'none' },
    paint: { 'line-color': ink[id.slice(5)], 'line-width': wide, 'line-dasharray': dash, 'line-opacity': ['case', ['==', ['feature-state', 'off'], n], 0.85, 0] } });
  // short strokes across the river: far apart where the flow is too small, close together where it is too large
  return [layer('flow-low', -1, [0.1, 0.9]), layer('flow-high', 1, [0.1, 0.34])];
};
const marked = new Set();
function markFlows() {
  if (!state.flowCheck || !map || map.getZoom() < 7 || !map.getSource('streams')) return;
  loadFlows().then(() => {
    for (const f of map.querySourceFeatures('streams', { sourceLayer: 'streams' })) {
      const id = f.properties.id; if (marked.has(id)) continue;
      const c = flowCheck(id); if (!c || c.fit === 'ok') continue;
      marked.add(id); map.setFeatureState({ source: 'streams', sourceLayer: 'streams', id }, { off: c.fit === 'low' ? -1 : 1 });
    }
  }).catch(() => {});
}
window.nfmFlowsReady = () => {
  let t; const soon = () => { clearTimeout(t); t = setTimeout(markFlows, 250); };
  map.on('moveend', soon); map.on('sourcedata', (e) => { if (e.sourceId === 'streams' && e.tile) soon(); });
};
