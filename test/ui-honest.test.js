'use strict';

// renderer/js/honest.js: score / coverage / signal / UPnP / device-icon wording, and the
// mock-loading rule in renderer/js/api.js. The renderer files are ES modules; they are imported
// from a data: URL so this CommonJS test needs no build step.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

async function loadHonest() {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/honest.js'), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
}

const check = (id, status) => ({ id, status, severity: 'high', title: id, evidence: '' });

test('null score shows a dash, no level word, and the engine note', async () => {
  const { scoreView, DASH } = await loadHonest();
  const v = scoreView({
    checks: [check('a', 'ok'), check('b', 'unknown'), check('c', 'unknown')],
    score: null,
    scoreNote: 'Most checks could not be measured.',
    coverage: { measured: 1, unknown: 2, total: 3, measuredWeightPct: 20 },
  });
  assert.equal(v.score, null);
  assert.equal(v.text, DASH);
  assert.equal(v.level, 'none');
  assert.doesNotMatch(v.word, /Exposed|sealed|attention/i);
  assert.equal(v.note, 'Most checks could not be measured.');
  assert.equal(v.coverage, 'Based on 1 of 3 checks');
  assert.doesNotMatch(v.note + v.aria, /not counted as safe/);
});

test('a real 0 is shown as 0; a missing score is never 0', async () => {
  const { scoreView } = await loadHonest();
  const zero = scoreView({ checks: [check('a', 'risk')], score: 0, scoreNote: null, coverage: { measured: 1, unknown: 0, total: 1, measuredWeightPct: 100 } });
  assert.equal(zero.text, '0');
  assert.equal(zero.level, 'risk');
  for (const score of [undefined, null, NaN, '0', '']) {
    const v = scoreView({ checks: [check('a', 'unknown')], score });
    assert.equal(v.score, null, String(score));
    assert.notEqual(v.text, '0');
  }
});

test('partial coverage explains what the score covers', async () => {
  const { scoreView } = await loadHonest();
  const v = scoreView({ checks: [check('a', 'ok'), check('b', 'warn'), check('c', 'unknown')], score: 75, scoreNote: null });
  assert.equal(v.text, '75');
  assert.equal(v.coverage, 'Based on 2 of 3 checks');
  assert.match(v.note, /covers only the 2 checks/);
  assert.match(v.note, /1 check is unknown/);
});

test('no report: no scan yet; scanning: no level', async () => {
  const { scoreView } = await loadHonest();
  assert.equal(scoreView(null).word, 'No scan yet');
  assert.equal(scoreView({ checks: [check('a', 'ok')], score: 100 }, { scanning: true }).level, 'none');
});

test('riskSummary never goes green while anything is unknown', async () => {
  const { riskSummary } = await loadHonest();
  assert.deepEqual(riskSummary([check('a', 'ok'), check('b', 'unknown'), check('c', 'unknown'), check('d', 'unknown')]), { text: 'No risks found · 3 unknown', tone: 'unknown' });
  assert.deepEqual(riskSummary([check('a', 'ok')]), { text: 'No risks', tone: 'ok' });
  assert.equal(riskSummary([check('a', 'risk'), check('b', 'unknown')]).tone, 'risk');
  assert.equal(riskSummary([check('a', 'ok'), { id: 'x', status: 'weird' }]).tone, 'unknown');
});

test('signalText shows dBm only when measured', async () => {
  const { signalText, DASH } = await loadHonest();
  assert.equal(signalText({ rssi: -61, signalPct: 78, rssiSource: 'measured' }), '-61 dBm (78%)');
  assert.equal(signalText({ rssi: -61, signalPct: null, rssiSource: 'measured' }), '-61 dBm');
  assert.equal(signalText({ rssi: -61, signalPct: 78, rssiSource: 'estimated' }), '78% (≈ -61 dBm, estimated)');
  // Older engine without rssiSource: treated as an estimate, never a bare dBm.
  assert.equal(signalText({ rssi: -61, signalPct: 78 }), '78% (≈ -61 dBm, estimated)');
  assert.equal(signalText({ rssi: -61, signalPct: null }), '≈ -61 dBm (estimated)');
  assert.equal(signalText({ rssi: null, signalPct: 50, rssiSource: null }), '50%');
  assert.equal(signalText({ rssi: null, signalPct: null }), DASH);
  assert.equal(signalText(null), DASH);
});

test('disabled UPnP mappings are listed but never counted as open', async () => {
  const { splitMappings, mappingsMeta } = await loadHonest();
  const maps = [
    { protocol: 'tcp', externalPort: 1, enabled: true },
    { protocol: 'udp', externalPort: 2, enabled: false },
    { protocol: 'tcp', externalPort: 3 },
  ];
  const s = splitMappings(maps);
  assert.equal(s.open.length, 2);
  assert.equal(s.disabled.length, 1);
  assert.equal(s.all.length, 3);
  assert.equal(mappingsMeta(maps), '2 open · 1 disabled');
  assert.equal(mappingsMeta([{ enabled: false }]), '0 open · 1 disabled');
  assert.equal(mappingsMeta(null), '');
});

test('a randomized MAC never becomes a phone', async () => {
  const { deviceKind } = await loadHonest();
  assert.equal(deviceKind({ randomizedMac: true }), 'unknown');
  assert.equal(deviceKind({ randomizedMac: true, isThisComputer: true }), 'computer');
  assert.equal(deviceKind({ isGateway: true }), 'router');
  for (const file of ['renderer/js/views/devices.js', 'renderer/js/views/home.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(src, /randomizedMac \? 'phone'/, file);
  }
});

test('api.js loads the mock only on a local http(s) preview', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/api.js'), 'utf8');
  const m = src.match(/const PREVIEW_HOSTS[\s\S]*?\n}\n/);
  assert.ok(m, 'isLocalPreview not found');
  const mod = await import('data:text/javascript;base64,' + Buffer.from(m[0]).toString('base64'));
  const { isLocalPreview } = mod;
  assert.equal(isLocalPreview({ protocol: 'http:', hostname: '127.0.0.1' }), true);
  assert.equal(isLocalPreview({ protocol: 'http:', hostname: 'localhost' }), true);
  assert.equal(isLocalPreview({ protocol: 'file:', hostname: '' }), false);
  assert.equal(isLocalPreview({ protocol: 'https:', hostname: 'example.com' }), false);
  assert.equal(isLocalPreview(null), false);
});

test('packaged builds exclude the mock and demo pages; no tip jar host remains', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const f of ['!renderer/js/mock-api.js', '!renderer/kit.html', '!renderer/hero-demo.html']) {
    assert.ok(pkg.build.files.includes(f), f);
  }
  for (const file of ['electron/main.js', 'electron/preload.js', 'electron/support.js', 'renderer/js/views/support.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(src, /beyond-media\.ai|tipsProfile|startTip/, file);
  }
});

test('CSP keeps the importmap hash and blocks base, forms and plugins', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  for (const d of ["base-uri 'none'", "form-action 'none'", "object-src 'none'"]) assert.ok(csp.includes(d), d);
  const inline = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1];
  const hash = require('node:crypto').createHash('sha256').update(inline).digest('base64');
  assert.ok(csp.includes(`'sha256-${hash}'`), 'importmap hash must match the CSP');
});

test('no decorative scan-depth control or "Shield active" wording remains', () => {
  for (const file of ['renderer/js/views/settings.js', 'renderer/js/views/shield.js', 'renderer/js/app.js', 'renderer/js/views/home.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(src, /scanDepth: '|Scan depth|data-pref="depth"|Shield active/, file);
  }
});

test('a fresh install does not scan on open', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/views/settings.js'), 'utf8');
  assert.match(src, /scanOnOpen: false/);
  const app = fs.readFileSync(path.join(ROOT, 'renderer/js/app.js'), 'utf8');
  assert.match(app, /readPrefs\(\)\.scanOnOpen === true/);
});

test('envelope unwrap ignores length, index and prototype keys', async () => {
  const { unwrapIpcResult } = await import('../renderer/js/ipc-envelope.js');
  const env = JSON.parse('{"__bastionList":true,"items":[1,2,3],"length":0,"0":"x","__proto__":{"polluted":1},"errors":["e"]}');
  const out = unwrapIpcResult(env);
  assert.deepEqual([...out], [1, 2, 3]);
  assert.deepEqual(out.errors, ['e']);
  assert.equal({}.polluted, undefined);
});
