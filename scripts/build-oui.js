'use strict';

// Rebuilds engine/oui.txt from the IEEE MA-L registry (public listing of 24-bit MAC prefixes).
//
//   1. Download https://standards-oui.ieee.org/oui/oui.csv into an empty folder.
//   2. node scripts/build-oui.js /path/to/oui.csv
//
// Output: one line per organisation, "<name>\t<PREFIX> <PREFIX> ...", sorted by name. The file is
// read once by engine/vendors.js on the first lookup. Names are external text, so they are cleaned
// (control characters, angle brackets, length) here and rendered escaped in the UI.

const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, '..', 'engine', 'oui.txt');
const MAX_NAME = 60;

// Minimal RFC 4180 reader: quoted fields, doubled quotes, commas and newlines inside quotes.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const SUFFIX = /[\s,.]+(inc|incorporated|corp|corporation|co|company|ltd|limited|llc|l\.l\.c|gmbh|ag|s\.?a|s\.?p\.?a|b\.?v|oy|ab|as|a\/s|plc|pty|pte|kg|sas|srl|s\.r\.l|co\.,?\s*ltd|technology|technologies)\.?$/i;

function cleanName(raw) {
  let s = String(raw || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < 4; i++) {
    const next = s.replace(SUFFIX, '').replace(/[\s,.(]+$/, '').trim();
    if (next === s || next.length < 2) break;
    s = next;
  }
  if (s.length > MAX_NAME) s = s.slice(0, MAX_NAME).trim();
  return s;
}

function build(csvText) {
  const rows = parseCsv(csvText);
  const header = rows.shift() || [];
  if (header[0] !== 'Registry' || header[1] !== 'Assignment') throw new Error('Unexpected CSV header: ' + header.join(','));
  const byName = new Map();
  let count = 0;
  for (const r of rows) {
    if (r[0] !== 'MA-L') continue;
    const prefix = String(r[1] || '').toUpperCase();
    if (!/^[0-9A-F]{6}$/.test(prefix)) continue;
    const name = cleanName(r[2]);
    // "Private" registrations hide the owner: no maker to show.
    if (!name || /^private$/i.test(name)) continue;
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(prefix);
    count++;
  }
  const lines = [...byName.keys()].sort((a, b) => a.localeCompare(b, 'en')).map((n) => `${n}\t${byName.get(n).sort().join(' ')}`);
  return { text: lines.join('\n') + '\n', prefixes: count, organisations: byName.size };
}

if (require.main === module) {
  const src = process.argv[2];
  if (!src) {
    console.error('usage: node scripts/build-oui.js /path/to/oui.csv');
    process.exit(2);
  }
  const { text, prefixes, organisations } = build(fs.readFileSync(src, 'utf8'));
  if (prefixes < 20000) throw new Error(`Only ${prefixes} prefixes parsed; refusing to write a truncated list.`);
  fs.writeFileSync(OUT, text);
  console.log(`wrote ${path.relative(process.cwd(), OUT)}: ${prefixes} prefixes, ${organisations} organisations, ${text.length} bytes`);
}

module.exports = { build, cleanName, parseCsv };
