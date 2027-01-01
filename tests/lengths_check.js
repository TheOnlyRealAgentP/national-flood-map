/* Distances, moves and areas of the page (section-data.js) and the stations of a section (lib/nfm_core.wasm).
 *   node tests/lengths_check.js | python tests/lengths_check.py
 */
const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..'), text = fs.readFileSync(path.join(root, 'section-data.js'), 'utf8');
const part = (from, to) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));
const { metres, moved, along, areaInside } = new Function(`${part('const degreeAt', '\n')}\n${part('function metres', '\nconst moved')}\n${part('const moved', '\n')}\n${part('function along', '\n}\n')}\n}\nreturn { metres, moved, along, areaInside };`)();
const PLACES = { 'Fargo': [-96.785, 46.858], 'Houston': [-95.37, 29.76], 'Florida Keys, far south': [-81.75, 24.56], 'Lake of the Woods, far north': [-95.0, 49.3], 'north of Maine': [-69.2, 47.4], 'Anchorage, outside the map': [-149.9, 61.2] };
(async () => {
  const c = (await WebAssembly.instantiate(fs.readFileSync(path.join(root, 'lib/nfm_core.wasm')), {})).instance.exports, rows = [], rings = [];
  const stations = (p) => { const q = c.alloc(2 * p.length), o = c.alloc(p.length); new Float64Array(c.memory.buffer, q, 2 * p.length).set(p.flat()); c.stations(q, p.length, o); const r = Array.from(new Float64Array(c.memory.buffer, o, p.length)); c.release(q, 2 * p.length); c.release(o, p.length); return r; };
  for (const [name, at] of Object.entries(PLACES)) {
    for (const turn of [0, 37, 90, 143, 180, 217, 270, 323]) for (const long of [100, 360, 3000, 16000, 80000]) {
      const b = moved(at, long * Math.sin(turn * Math.PI / 180), long * Math.cos(turn * Math.PI / 180)), p = long <= 16000 ? along(at, b, 2) : null, st = p && stations(p), back = p && stations(along(b, at, 2));
      rows.push({ name, turn, long, a: at, b, metres: metres(at, b), station: st?.at(-1) ?? null, back: back?.at(-1) ?? null, rising: !st || st.every((v, i) => !i || v > st[i - 1]) });
    }
    for (const size of [200, 5000, 40000]) { const q = (x, y) => moved(at, x * size, y * size), ring = [q(0, 0), q(1, 0.1), q(0.6, 0.5), q(1.1, 1), q(0.1, 0.9)]; rings.push({ name, size, ring, area: areaInside(ring), turned: areaInside([...ring].reverse()) }); }
  }
  console.log(JSON.stringify({ rows, rings }));
})();
