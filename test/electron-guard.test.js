'use strict';

// electron/guard.js (IPC sender check, external URL allow-list) and the GitHub feedback link
// built by electron/support.js. Electron itself is stubbed: nothing here starts an app.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const guard = require('../electron/guard.js');

const { isOwnPage, isTrustedSender, isAllowedExternalUrl, wrapIpcResult, RENDERER_INDEX_URL } = guard;
const OWN = RENDERER_INDEX_URL;

test('isOwnPage accepts only renderer/index.html (query and hash ignored)', () => {
  assert.equal(isOwnPage(OWN), true);
  assert.equal(isOwnPage(OWN + '?x=1#top'), true);
  assert.equal(isOwnPage(OWN.replace(/index\.html$/, 'kit.html')), false);
  assert.equal(isOwnPage(OWN.replace(/index\.html$/, 'hero-demo.html')), false);
  assert.equal(isOwnPage(OWN + '.evil.html'), false);
  assert.equal(isOwnPage(pathToFileURL(path.join(__dirname, '..', 'electron', 'main.js')).href), false);
  assert.equal(isOwnPage('https://github.com/TylerZinn8080/bastion'), false);
  assert.equal(isOwnPage('file:///etc/passwd'), false);
  assert.equal(isOwnPage(null), false);
});

test('isOwnPage is case-insensitive on Windows only', () => {
  const indexUrl = 'file:///C:/Program%20Files/Bastion/resources/app.asar/renderer/index.html';
  assert.equal(isOwnPage('file:///c:/program%20files/bastion/resources/app.asar/renderer/index.html', { indexUrl, platform: 'win32' }), true);
  assert.equal(isOwnPage('file:///c:/program%20files/bastion/resources/app.asar/renderer/index.html', { indexUrl, platform: 'darwin' }), false);
  assert.equal(isOwnPage('file:///c:/program%20files/bastion/resources/app.asar/renderer/kit.html', { indexUrl, platform: 'win32' }), false);
});

test('isTrustedSender requires the own page in the top frame', () => {
  assert.equal(isTrustedSender({ senderFrame: { url: OWN, parent: null } }), true);
  assert.equal(isTrustedSender({ senderFrame: { url: OWN, parent: { url: OWN } } }), false, 'iframe');
  assert.equal(isTrustedSender({ senderFrame: { url: 'https://evil.example/', parent: null } }), false);
  assert.equal(isTrustedSender({ senderFrame: null }), false, 'destroyed frame');
  assert.equal(isTrustedSender({}), false);
  assert.equal(isTrustedSender(null), false);
  const throwing = { get senderFrame() { throw new Error('gone'); } };
  assert.equal(isTrustedSender(throwing), false);
});

test('isAllowedExternalUrl allows the links the app actually opens', () => {
  for (const url of [
    'https://github.com/TylerZinn8080/bastion',
    'https://github.com/TylerZinn8080/bastion/issues',
    'https://github.com/TylerZinn8080/bastion/issues/new?title=Bug%3A%20x&body=y',
    'https://console.anthropic.com/settings/keys',
    'https://platform.openai.com/api-keys',
    'https://console.x.ai',
    'https://code.claude.com/docs/en/setup',
    'https://developers.openai.com/codex/cli',
  ]) assert.equal(isAllowedExternalUrl(url), true, url);
});

test('isAllowedExternalUrl rejects everything else', () => {
  for (const url of [
    'http://github.com/TylerZinn8080/bastion',
    'https://github.com/TylerZinn8080/bastion-evil',
    'https://github.com/someone-else/bastion',
    'https://github.com.evil.example/TylerZinn8080/bastion',
    'https://evil@github.com/TylerZinn8080/bastion',
    'https://github.com:8443/TylerZinn8080/bastion',
    'https://beyond-media.ai/tips?creator=beyond-apps',
    'https://checkout.stripe.com/c/pay/x',
    'https://platform.openai.com/somewhere-else',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'mailto:someone@example.com',
    'not a url',
    '',
    null,
    42,
    'https://github.com/TylerZinn8080/bastion/' + 'a'.repeat(9000),
  ]) assert.equal(isAllowedExternalUrl(url), false, String(url).slice(0, 80));
});

/* ---------------------------------------------------------------- support.js with a stub electron */

function loadSupport() {
  const original = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') {
      return { app: { getVersion: () => '9.9.9' }, shell: { openExternal: async () => {} }, clipboard: { writeText: () => {} } };
    }
    return original.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve('../electron/support.js')];
    return require('../electron/support.js');
  } finally {
    Module._load = original;
  }
}

test('support.js has no tipping left and registers only feedback channels', () => {
  const support = loadSupport();
  const channels = [];
  support.register({ handle: (ch) => channels.push(ch) });
  assert.deepEqual(channels.sort(), ['support:open-issues', 'support:send-feedback', 'support:system-info']);
});

test('support IPC rejects senders that are not the own top frame', async () => {
  const support = loadSupport();
  const handlers = {};
  support.register({ handle: (ch, fn) => { handlers[ch] = fn; } });
  const res = await handlers['support:system-info']({ senderFrame: { url: 'https://evil.example/', parent: null } });
  assert.equal(res.ok, false);
  const ok = await handlers['support:system-info']({ senderFrame: { url: OWN, parent: null } });
  assert.equal(ok.ok, true);
  assert.equal(ok.system.appVersion, '9.9.9');
});

test('feedback becomes an allow-listed GitHub new-issue URL; email is never included', () => {
  const { _internal } = loadSupport();
  const fb = _internal.validateFeedback({ kind: 'bug', message: 'Score shows 0\nsecond line', rating: 2, email: 'a@b.co', includeSystemInfo: true });
  assert.equal('email' in fb, false);
  const { url, truncated } = _internal.issueParts(fb, { platform: 'darwin', osVersion: 'X', arch: 'arm64', appVersion: '1.0.0' });
  assert.equal(truncated, false);
  assert.equal(isAllowedExternalUrl(url), true);
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://github.com/TylerZinn8080/bastion/issues/new');
  assert.equal(u.searchParams.get('title'), 'Bug: Score shows 0');
  const body = u.searchParams.get('body');
  assert.match(body, /^Score shows 0\nsecond line/);
  assert.match(body, /Rating: 2\/5/);
  assert.match(body, /App: Bastion 1\.0\.0/);
  assert.doesNotMatch(url, /a%40b\.co|a@b\.co/);
});

test('system info is left out unless the switch is on, and long messages are shortened', () => {
  const { _internal } = loadSupport();
  const fb = _internal.validateFeedback({ kind: 'idea', message: 'ü'.repeat(2000), rating: null, includeSystemInfo: false });
  const { url, truncated } = _internal.issueParts(fb, { platform: 'win32', osVersion: 'X', arch: 'x64', appVersion: '1' });
  assert.equal(truncated, true);
  assert.equal(isAllowedExternalUrl(url), true);
  assert.doesNotMatch(new URL(url).searchParams.get('body'), /App: Bastion/);
});

test('validateFeedback rejects bad input', () => {
  const { _internal } = loadSupport();
  assert.throws(() => _internal.validateFeedback(null));
  assert.throws(() => _internal.validateFeedback({ kind: 'tip', message: 'hello' }));
  assert.throws(() => _internal.validateFeedback({ kind: 'idea', message: 'hi' }));
  assert.throws(() => _internal.validateFeedback({ kind: 'idea', message: 'x'.repeat(2001) }));
  assert.throws(() => _internal.validateFeedback({ kind: 'idea', message: 'hello', rating: 6 }));
});

/* ---------------------------------------------------------------- IPC list envelope */

async function loadUnwrap() {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/js/ipc-envelope.js'), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
}

test('wrap -> JSON round trip -> unwrap keeps errors and sweepNote on lists', async () => {
  const { unwrapIpcResult } = await loadUnwrap();
  const devices = [{ ip: '192.168.1.2' }];
  devices.errors = ['arp failed'];
  devices.sweepNote = 'Only the first 254 addresses were swept.';
  const wire = JSON.parse(JSON.stringify(wrapIpcResult(devices))); // contextBridge keeps plain objects
  assert.equal(Array.isArray(wire), false);
  const back = unwrapIpcResult(wire);
  assert.equal(Array.isArray(back), true);
  assert.deepEqual([...back], devices.slice());
  assert.deepEqual(back.errors, ['arp failed']);
  assert.equal(back.sweepNote, 'Only the first 254 addresses were swept.');

  const failed = [];
  failed.errors = ['netstat timed out'];
  const back2 = unwrapIpcResult(JSON.parse(JSON.stringify(wrapIpcResult(failed))));
  assert.equal(back2.length, 0);
  assert.deepEqual(back2.errors, ['netstat timed out']);
});

test('plain values pass through wrap and unwrap unchanged', async () => {
  const { unwrapIpcResult } = await loadUnwrap();
  const plain = [{ a: 1 }];
  assert.equal(wrapIpcResult(plain), plain);
  const obj = { ok: true, errors: [] };
  assert.equal(wrapIpcResult(obj), obj);
  assert.equal(unwrapIpcResult(obj), obj);
  assert.equal(unwrapIpcResult(plain), plain); // the browser mock returns arrays directly
  assert.equal(unwrapIpcResult(null), null);
  assert.equal(unwrapIpcResult('x'), 'x');
});

test('array fields of an object result are wrapped one level deep; non-JSON extras are dropped', async () => {
  const { unwrapIpcResult } = await loadUnwrap();
  const networks = [{ ssid: 'x' }];
  networks.errors = ['scan partial'];
  networks.fn = () => 1;
  const survey = { supported: true, networks, errors: [] };
  const wire = JSON.parse(JSON.stringify(wrapIpcResult(survey)));
  const back = unwrapIpcResult(wire);
  assert.deepEqual(back.networks.errors, ['scan partial']);
  assert.equal('fn' in back.networks, false);
  assert.equal(survey.networks, networks, 'input not mutated');
});

test('withUnwrappedResults unwraps promise results and keeps other members', async () => {
  const { withUnwrappedResults } = await loadUnwrap();
  const list = [];
  list.errors = ['boom'];
  const api = withUnwrappedResults({
    platform: 'darwin',
    network: { devices: async () => wrapIpcResult(list), onScanProgress: () => () => 'off' },
  });
  assert.equal(api.platform, 'darwin');
  const got = await api.network.devices();
  assert.deepEqual(got.errors, ['boom']);
  assert.equal(api.network.onScanProgress()(), 'off');
});
