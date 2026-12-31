'use strict';
// node tests/units_check.js: which of FEMA's length units mean meters
const fs = require('fs'), vm = require('vm'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'section-data.js'), 'utf8').match(/const inMetres = .*/)[0];
const inMetres = vm.runInNewContext(src + '; inMetres');
const bad = [['Feet', false], ['Miles', false], ['Inches', false], ['US Survey Feet', false], ['', false], [null, false], ['Meters', true], ['M', true], ['metres', true]].filter(([u, want]) => inMetres(u) !== want);
console.log(bad.length ? 'FAIL ' + JSON.stringify(bad) : 'PASS units of FEMA levels'); process.exit(bad.length ? 1 : 0);
