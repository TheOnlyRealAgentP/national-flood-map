/* ZIP files, compressed where the browser can. Shared by the page and download-worker.js. */
'use strict';

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => { let c = i; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (c & 1 ? 0xedb88320 : 0); return c; });
function crc32(b) { let c = ~0; for (let i = 0; i < b.length; i++) c = c >>> 8 ^ CRC_TABLE[(c ^ b[i]) & 255]; return ~c >>> 0; }

async function deflated(data) {
  if (typeof CompressionStream === 'undefined' || data.length < 200) return null;
  try {
    const out = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    return out.length < data.length ? out : null;
  } catch { return null; } // browsers before 2023 know gzip only: the file is stored as it is
}

/** files: [[name, text or bytes]]. Returns a Blob. */
async function zip(files) {
  const enc = new TextEncoder(), parts = [], dir = [], now = new Date(); let at = 0;
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1, date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
  const rec = (sizes) => { const b = new Uint8Array(sizes.reduce((s, [n]) => s + n, 0)), d = new DataView(b.buffer); let o = 0; for (const [n, v] of sizes) { if (n === 2) d.setUint16(o, v, true); else d.setUint32(o, v, true); o += n; } return b; };
  for (const [name, content] of files) {
    const n = enc.encode(name), data = typeof content === 'string' ? enc.encode(content) : content, small = await deflated(data), body = small || data;
    const same = [[2, 0x800], [2, small ? 8 : 0], [2, time], [2, date], [4, crc32(data)], [4, body.length], [4, data.length], [2, n.length], [2, 0]];
    parts.push(rec([[4, 0x04034b50], [2, 20], ...same]), n, body);
    dir.push(rec([[4, 0x02014b50], [2, 20], [2, 20], ...same, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), n);
    at += 30 + n.length + body.length;
  }
  const size = dir.reduce((s, b) => s + b.length, 0);
  return new Blob([...parts, ...dir, rec([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0]])], { type: 'application/zip' });
}
