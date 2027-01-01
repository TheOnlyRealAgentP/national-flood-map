/* The 500-year flood hatched in watersheds where its flow is not to be relied on: on over 10% of their reaches it is more than
 * 5 times the 100-year flow (data/unsure500.json, build/odd500.py). Mostly the 100-year flow is then too small and the
 * 500-year flow too large, so the flood is neither left out nor drawn like the others. Switch: CONFIG.hatch500 in app.js.
 */
'use strict';

const unsure = { list: null, tiles: new Map(), pm: null };
const unsureList = () => (unsure.list ??= loadJSON('data/unsure500.json').then((d) => new Set(d.hucs)).catch((e) => { console.warn(e); unsure.list = null; return new Set(); }));
if (CONFIG.hatch500) unsureList().then((s) => { window.nfmUnsureHere = (h) => s.has(h); });
/** Which cells of a flood tile lie in such a watershed: bytes, or null where there is nothing to hatch. */
window.nfmUnsure = async (vals, z, x, y) => {
  if (!vals.some((v) => v & 64 && !(v & 63))) return null; // no cell that only the 500-year flood reaches
  const list = await unsureList(); if (!list.size) return null;
  unsure.pm ??= new pmtiles.PMTiles(new URL('data/huc8.pmtiles', CONFIG.site).href);
  const Z = Math.min(z, 10), k = 2 ** (z - Z), key = `${Z}/${Math.floor(x / k)}/${Math.floor(y / k)}`;
  if (!unsure.tiles.has(key)) unsure.tiles.set(key, unsure.pm.getZxy(Z, Math.floor(x / k), Math.floor(y / k)).then((t) => (t?.data ? readTile(t.data).filter((f) => list.has(String(f.properties.h))) : [])).catch(() => []));
  const sheds = await unsure.tiles.get(key); if (unsure.tiles.size > 300) unsure.tiles.delete(unsure.tiles.keys().next().value);
  if (!sheds.length) return null;
  const n = Math.round(Math.sqrt(vals.length)), c = new OffscreenCanvas(n, n).getContext('2d', { willReadFrequently: true }), ox = (x / k) % 1, oy = (y / k) % 1;
  c.beginPath(); for (const f of sheds) for (const ring of f.lines) { ring.forEach(([u, v], i) => c[i ? 'lineTo' : 'moveTo']((u - ox) * k * n, (v - oy) * k * n)); c.closePath(); } c.fill('evenodd');
  const a = c.getImageData(0, 0, n, n).data, mask = new Uint8Array(n * n); let any = false; for (let i = 0; i < mask.length; i++) if (a[4 * i + 3] > 127) { mask[i] = 1; any = true; }
  return any ? mask : null;
};
/** A tile with the unsure cells hatched. Close up it is drawn finer than the cells, so that the strokes stay thin. */
async function hatchedTile(vals, n, lut, mask, z) {
  const s = z >= 14 ? 4 : z >= 13 ? 2 : 1, N = n * s, img = new ImageData(N, N), out = img.data;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = Math.floor(y / s) * n + Math.floor(x / s), v = vals[i], k = v * 4; if (!v || !lut[k + 3]) continue;
    const j = 4 * (y * N + x), only = mask[i] && v & 64 && !(v & 63); out[j] = lut[k]; out[j + 1] = lut[k + 1]; out[j + 2] = lut[k + 2]; out[j + 3] = only ? ((x + y) % 8 < 2 ? 255 : 34) : 255;
  }
  const c = new OffscreenCanvas(N, N); c.getContext('2d').putImageData(img, 0, 0); return (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
}
