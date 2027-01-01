/* Makes the download files away from the page, so that the map stays usable.
 *
 * In:  { do: 'start', grid: { url } | { left, top, width, height, ring, holesAbove }, floods: [[bit, years]] }
 *      { do: 'band', cells }        whole rows, from the top down (only without a url)
 *      { do: 'trace' }              -> { traced: [{ years, cells, area, polygons, points }] }
 *      { do: 'write', formats: [[number, [endings], plane, words]], base, texts: [[name, text]] } -> { blob, files }
 * The grid is the map's own: Web Mercator at zoom 14, 4,194,304 cells around the world. Outlines: core/src/job.rs.
 */
'use strict';
importScripts('zip.js');

const WORLD = 256 * 2 ** 14, EARTH = 2 * Math.PI * 6378137;
let core = null, job = null, chain = Promise.resolve();

async function engine() {
  if (!core) { const r = await fetch('lib/nfm_core.wasm'); if (!r.ok) throw new Error('nfm_core.wasm'); core = (await WebAssembly.instantiate(await r.arrayBuffer(), {})).instance.exports; }
  return core;
}
function withNumbers(list, use) { const p = core.alloc(list.length); new Float64Array(core.memory.buffer, p, list.length).set(list); try { return use(p); } finally { core.release(p, list.length); } }
function withBytes(b, use) { const p = core.bytes(b.length); new Uint8Array(core.memory.buffer, p, b.length).set(b); try { return use(p); } finally { core.release_bytes(p, b.length); } }

/** Cells outside the drawn area become dry: per row, everything that is not between two crossings of its edge. */
function clip(cells, row) {
  const { width, left, ring } = job; if (!ring) return;
  for (let r = 0; r * width < cells.length; r++) {
    const y = row + r + 0.5, cuts = [], line = cells.subarray(r * width, (r + 1) * width);
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [ax, ay] = ring[j], [bx, by] = ring[i]; if ((ay > y) !== (by > y)) cuts.push(ax + (y - ay) * (bx - ax) / (by - ay)); }
    cuts.sort((a, b) => a - b);
    let dry = 0; // a cell belongs to the area when its middle does
    for (let i = 0; i + 1 < cuts.length; i += 2) { const a = Math.max(0, Math.ceil(cuts[i] - left - 0.5)), b = Math.min(width, Math.ceil(cuts[i + 1] - left - 0.5)); if (a > dry) line.fill(0, dry, a); dry = Math.max(dry, b); }
    line.fill(0, Math.min(dry, width));
  }
}
function rows(cells) { clip(cells, job.row); withBytes(cells, (p) => core.job_rows(p, cells.length)); job.row += cells.length / job.width; }

async function start(m) {
  await engine(); core.job_end(); job = null;
  if (m.grid.url) return wholeWatershed(m);
  const { left, top, width, ring } = m.grid; begin(width, left, top, m.floods, ring);
}
function begin(width, left, top, floods, ring) { job = { width, left, row: top, ring, floods }; withNumbers(floods.flat(), (p) => core.job_start(width, left, top, p, floods.length)); }

/* The published GeoTIFF of a watershed: 512-cell tiles, deflate, one byte a cell. */
async function wholeWatershed(m) {
  const r = await fetch(m.grid.url); if (!r.ok) throw new Error(`the watershed’s file answered ${r.status}`);
  const total = Number(r.headers.get('content-length')) || 0, parts = []; let have = 0;
  for (const read = r.body.getReader(); ;) { const { done, value } = await read.read(); if (done) break; parts.push(value); have += value.length; if (total) postMessage({ progress: 0.5 * have / total }); }
  const file = new Uint8Array(await new Blob(parts).arrayBuffer()), d = new DataView(file.buffer), tag = {};
  if (d.getUint32(0) !== 0x49492a00) throw new Error('the watershed’s file is not the GeoTIFF we expect');
  const SIZE = { 2: 1, 3: 2, 4: 4, 12: 8 }, GET = { 2: 'getUint8', 3: 'getUint16', 4: 'getUint32', 12: 'getFloat64' };
  for (let at = d.getUint32(4, true), n = d.getUint16(at, true), i = 0; i < n; i++) {
    const e = at + 2 + 12 * i, type = d.getUint16(e + 2, true), count = d.getUint32(e + 4, true); if (!SIZE[type]) continue;
    const from = SIZE[type] * count > 4 ? d.getUint32(e + 8, true) : e + 8; tag[d.getUint16(e, true)] = Array.from({ length: count }, (_, k) => d[GET[type]](from + k * SIZE[type], true));
  }
  const [W, H, T] = [tag[256][0], tag[257][0], tag[322][0]], across = Math.ceil(W / T), cell = EARTH / WORLD;
  if (tag[259][0] !== 8 || tag[317]?.[0] > 1 || tag[323][0] !== T || Math.abs(tag[33550][0] / cell - 1) > 1e-6) throw new Error('the watershed’s file is packed in a way we do not read');
  const left = Math.round((tag[33922][3] + EARTH / 2) / cell), top = Math.round((EARTH / 2 - tag[33922][4]) / cell);
  begin(W, left, top, m.floods, null);
  for (let ty = 0; ty * T < H; ty++) {
    const high = Math.min(T, H - ty * T), band = new Uint8Array(W * high);
    await Promise.all(Array.from({ length: across }, async (_, tx) => {
      const k = ty * across + tx, size = tag[325][k]; if (!size) return; // an empty tile is not in the file
      const tile = new Uint8Array(await new Response(new Blob([file.subarray(tag[324][k], tag[324][k] + size)]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
      const wide = Math.min(T, W - tx * T); for (let y = 0; y < high; y++) band.set(tile.subarray(y * T, y * T + wide), y * W + tx * T);
    }));
    rows(band); postMessage({ progress: 0.5 + 0.4 * (ty + 1) * T / H });
  }
}

function trace() {
  const n = job.floods.length, p = core.alloc(4 * n); core.job_finish(p);
  const o = Array.from(new Float64Array(core.memory.buffer, p, 4 * n)); core.release(p, 4 * n);
  postMessage({ traced: job.floods.map(([, years], i) => ({ years, cells: o[4 * i], area: o[4 * i + 1], polygons: o[4 * i + 2], points: o[4 * i + 3] })) });
}

async function write(m) {
  const files = [];
  for (const [format, endings, plane, words] of m.formats) {
    const text = new TextEncoder().encode(words.join('\x1f')), n = withNumbers(plane, (q) => withBytes(text, (p) => core.job_write(format, q, p, text.length)));
    for (let i = 0; i < n; i++) files.push([`${m.base}${endings[i]}`, new Uint8Array(core.memory.buffer, core.job_file(i), core.job_file_size(i)).slice()]);
  }
  const all = [...files, ...m.texts]; postMessage({ progress: 0.95 });
  postMessage({ blob: await zip(all), files: all.map(([name, c]) => [name, c.length]) });
}

onmessage = ({ data: m }) => {
  chain = chain.then(async () => {
    if (m.do === 'start') await start(m); else if (m.do === 'band') rows(m.cells); else if (m.do === 'trace') trace(); else if (m.do === 'write') await write(m);
  }).catch((e) => { job = null; postMessage({ failed: e.message || String(e) }); });
};
