'use strict';

// macOS Location access: the main-process gate (electron/location.js) and the Wi-Fi view state
// (renderer/js/location-access.js, an ES module loaded from a data: URL).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const location = require('../electron/location');
const { openFix } = require('../engine/fixes');

async function loadView() {
  const src = fs.readFileSync(path.join(ROOT, 'renderer/js/location-access.js'), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
}

test('geolocation is allowed only for own page, armed, on macOS', () => {
  const { allowGeolocation } = location;
  assert.equal(allowGeolocation({ own: true, armed: true, platform: 'darwin' }), true);
  assert.equal(allowGeolocation({ own: false, armed: true, platform: 'darwin' }), false);
  assert.equal(allowGeolocation({ own: true, armed: false, platform: 'darwin' }), false);
  assert.equal(allowGeolocation({ own: true, armed: true, platform: 'win32' }), false);
  assert.equal(allowGeolocation({ own: 'yes', armed: 1, platform: 'darwin' }), false);
});

test('only the geolocation permissions are routed to the gate', () => {
  assert.equal(location.isGeolocationPermission('geolocation'), true);
  assert.equal(location.isGeolocationPermission('geolocation-approximate'), true);
  assert.equal(location.isGeolocationPermission('media'), false);
  assert.equal(location.isGeolocationPermission('notifications'), false);
});

test('gate is closed until armed, closes after its window and on disarm', () => {
  let t = 1000;
  const g = location.createLocationGate({ now: () => t, windowMs: 500 });
  assert.equal(g.isArmed(), false);
  assert.equal(g.arm(), 500);
  assert.equal(g.isArmed(), true);
  t = 1499;
  assert.equal(g.isArmed(), true);
  t = 1500;
  assert.equal(g.isArmed(), false);
  g.arm();
  g.disarm();
  assert.equal(g.isArmed(), false);
});

test('arming is refused off macOS and never opens the gate there', () => {
  const g = location.createLocationGate();
  assert.equal(location.armResult('win32', g).ok, false);
  assert.equal(g.isArmed(), false);
  assert.equal(location.armResult('darwin', g).ok, true);
  assert.equal(g.isArmed(), true);
});

test('location IPC rejects other senders and does not arm', async () => {
  const handlers = {};
  const g = location.createLocationGate();
  location.register({ handle: (ch, fn) => { handlers[ch] = fn; } }, { platform: 'darwin', g });
  const foreign = { senderFrame: { parent: null, url: 'https://example.invalid/' } };
  const r = await handlers['location:arm'](foreign);
  assert.equal(r.ok, false);
  assert.equal(g.isArmed(), false);
  const own = { senderFrame: { parent: null, url: require('../electron/guard').RENDERER_INDEX_URL } };
  assert.equal((await handlers['location:arm'](own)).ok, true);
  assert.equal(g.isArmed(), true);
  assert.equal((await handlers['location:disarm'](own)).ok, true);
  assert.equal(g.isArmed(), false);
});

test('location-settings opens the Location Services pane (macOS) or privacy page (Windows)', async (t) => {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return t.skip('desktop only');
  const opened = [];
  const r = await openFix('location-settings', { openExternal: async (u) => { opened.push(u); } });
  assert.equal(r.ok, true);
  const want = process.platform === 'darwin'
    ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices'
    : 'ms-settings:privacy-location';
  assert.deepEqual(opened, [want]);
});

test('the button shows only on macOS, connected, with the name hidden', async () => {
  const { needsLocationAccess } = await loadView();
  const hidden = { supported: true, ssid: null, channel: 36, rssi: -55, errors: [] };
  assert.equal(needsLocationAccess('darwin', hidden), true);
  assert.equal(needsLocationAccess('darwin', hidden, false), false); // no api (browser preview)
  assert.equal(needsLocationAccess('win32', hidden), false);
  assert.equal(needsLocationAccess('darwin', { ...hidden, ssid: 'Example' }), false);
  assert.equal(needsLocationAccess('darwin', { supported: true, ssid: null, channel: null, rssi: null }), false); // not connected
  assert.equal(needsLocationAccess('darwin', { ...hidden, supported: false }), false);
  assert.equal(needsLocationAccess('darwin', null), false);
});

test('panel states: idle asks, denied points at System Settings, busy disables', async () => {
  const { locationPanel } = await loadView();
  const idle = locationPanel({ phase: 'idle' });
  assert.equal(idle.ask, 'Allow Location access');
  assert.equal(idle.openSettings, false);
  assert.match(idle.fine, /never uses, stores or sends your location/);
  assert.equal(locationPanel({ phase: 'asking' }).busy, true);
  const denied = locationPanel({ phase: 'done', outcome: 'denied' });
  assert.equal(denied.ask, null);
  assert.equal(denied.openSettings, true);
  assert.match(denied.body, /Privacy & Security > Location Services/);
  const still = locationPanel({ phase: 'done', outcome: 'answered' });
  assert.equal(still.openSettings, true);
  assert.ok(still.ask);
});

test('askMacLocation discards the position and always disarms', async () => {
  const { askMacLocation } = await loadView();
  const calls = [];
  const api = { location: { arm: async () => { calls.push('arm'); return { ok: true }; }, disarm: async () => { calls.push('disarm'); return { ok: true }; } } };
  let opts;
  const geo = { getCurrentPosition: (ok, _err, o) => { opts = o; ok({ coords: { latitude: 1, longitude: 2 } }); } };
  assert.equal(await askMacLocation(api, geo), 'answered');
  assert.deepEqual(calls, ['arm', 'disarm']);
  assert.equal(opts.enableHighAccuracy, false);
  assert.equal(opts.maximumAge, Infinity);

  calls.length = 0;
  const denyGeo = { getCurrentPosition: (_ok, err) => err({ code: 1 }) };
  assert.equal(await askMacLocation(api, denyGeo), 'denied');
  assert.deepEqual(calls, ['arm', 'disarm']);

  const throwGeo = { getCurrentPosition: () => { throw new Error('boom'); } };
  calls.length = 0;
  assert.equal(await askMacLocation(api, throwGeo), 'error');
  assert.deepEqual(calls, ['arm', 'disarm']);
});

test('askMacLocation does not call geolocation when arming fails or no api', async () => {
  const { askMacLocation } = await loadView();
  let asked = false;
  const geo = { getCurrentPosition: () => { asked = true; } };
  assert.equal(await askMacLocation({ location: { arm: async () => ({ ok: false }), disarm: async () => ({}) } }, geo), 'error');
  assert.equal(await askMacLocation({}, geo), 'unsupported');
  assert.equal(asked, false);
});

test('permission handlers grant geolocation only to the armed top frame of own page on macOS', () => {
  const { setupPermissions } = require('../electron/voice');
  const { RENDERER_INDEX_URL } = require('../electron/guard');
  let req; let chk;
  setupPermissions({ setPermissionRequestHandler: (h) => { req = h; }, setPermissionCheckHandler: (h) => { chk = h; } });
  const real = process.platform;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  try {
    const ask = (details) => { let r; req(null, 'geolocation', (v) => { r = v; }, details); return r; };
    const own = { requestingUrl: RENDERER_INDEX_URL, isMainFrame: true };
    assert.equal(ask(own), false, 'closed gate');
    location.gate.arm();
    assert.equal(ask(own), true);
    assert.equal(chk(null, 'geolocation', 'file:///', own), true);
    assert.equal(ask({ requestingUrl: RENDERER_INDEX_URL, isMainFrame: false }), false, 'iframe');
    assert.equal(chk(null, 'geolocation', 'file:///', { requestingUrl: RENDERER_INDEX_URL, isMainFrame: false }), false);
    assert.equal(ask({ requestingUrl: 'https://evil.example/', isMainFrame: true }), false);
    assert.equal(ask({ requestingUrl: RENDERER_INDEX_URL }), false, 'unknown frame');
    // the microphone rule is unchanged
    let mic; req(null, 'media', (v) => { mic = v; }, { requestingUrl: RENDERER_INDEX_URL, mediaTypes: ['audio'] });
    assert.equal(mic, true);
  } finally {
    location.gate.disarm();
    Object.defineProperty(process, 'platform', { value: real });
  }
});

test('location-settings opens only on macOS', async () => {
  const real = process.platform;
  const opened = [];
  const shell = { openExternal: async (u) => { opened.push(u); } };
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    assert.equal((await openFix('location-settings', shell)).ok, false);
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    assert.equal((await openFix('location-settings', shell)).ok, true);
    assert.equal((await openFix('https://evil.example', shell)).ok, false);
  } finally {
    Object.defineProperty(process, 'platform', { value: real });
  }
  assert.equal(opened.length, 1);
  assert.match(opened[0], /^x-apple\.systempreferences:/);
});
