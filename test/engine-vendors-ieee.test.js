'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { vendorFor, _internal } = require('../engine/vendors');
const { build, cleanName, parseCsv } = require('../scripts/build-oui');

test('curated names win over the IEEE registry', () => {
  assert.equal(vendorFor('00:03:93:12:34:56'), 'Apple');
});

test('IEEE registry covers makers outside the curated table', () => {
  // 00:00:0C is Cisco's first OUI; 00:1A:11 is Google in the IEEE list.
  assert.ok(vendorFor('00:00:0c:00:00:01'));
  const ieee = _internal.loadIeee();
  assert.ok(ieee.size > 20000, `expected a full registry, got ${ieee.size}`);
  assert.equal(ieee.get('001A11'), 'Google');
});

test('randomized and malformed MACs never get a maker', () => {
  assert.equal(vendorFor('02:00:00:00:00:01'), null);
  assert.equal(vendorFor('0a:00:00:00:00:02'), null);
  assert.equal(vendorFor('not a mac'), null);
});

test('missing or hostile data file fails to null, never throws', () => {
  assert.equal(_internal.loadIeee(path.join(os.tmpdir(), 'bastion-no-such-oui.txt')).size, 0);
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oui-')), 'oui.txt');
  fs.writeFileSync(f, '<script>x</script> Corp\tAABBCC\n\tDDEEFF\nNoTab\nBad\tZZZZZZ 12345\n');
  const m = _internal.loadIeee(f);
  assert.equal(m.size, 1);
  assert.ok(!/[<>]/.test(m.get('AABBCC')));
});

test('builder parses quoted CSV, keeps MA-L only, drops Private, cleans names', () => {
  const csv = 'Registry,Assignment,Organization Name,Organization Address\n' +
    'MA-L,AABBCC,"Example Networks Co., Ltd.","1 Road\nCity"\n' +
    'MA-L,DDEEFF,Private,\n' +
    'MA-M,112233A,Other Inc,x\n' +
    'MA-L,123456,"Quote ""Q"" Systems, Inc.",y\n';
  const { text, prefixes } = build(csv);
  assert.equal(prefixes, 2);
  assert.match(text, /^Example Networks\tAABBCC$/m);
  assert.match(text, /^Quote "Q" Systems\t123456$/m);
  assert.doesNotMatch(text, /DDEEFF|112233/);
  assert.equal(parseCsv('a,"b,c"\n').at(0).length, 2);
  assert.equal(cleanName('  ACME\u0007 <b>Corp</b>  '), 'ACME b Corp /b');
});
