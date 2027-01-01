/* Every state plane zone: the words in the .prj file against the values the page calculates with.
 *   node tests/zones_check.js | python tests/zones_check.py
 */
const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
const text = fs.readFileSync(path.join(root, 'download.js'), 'utf8'), from = text.indexOf('function planeWkt('), code = text.slice(from, text.indexOf('\n}\n', from) + 3);
const FT = 1 / 0.3048, USFT = 3937 / 1200, planeWkt = new Function('USFT', `${code}; return planeWkt;`)(USFT);
console.log(JSON.stringify(JSON.parse(fs.readFileSync(path.join(root, 'data/spcs83.json'))).zones.map((z) => ({ name: z.name, crs: z.crs, at: [(z.b[0] + z.b[2]) / 2, (z.b[1] + z.b[3]) / 2],
  wkt: planeWkt({ short: `${z.name}, ${z.fips}`, p: z.p, k: z.foot === 'US survey' ? USFT : FT }) }))));
