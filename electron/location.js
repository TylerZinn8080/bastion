'use strict';

// macOS Location access, asked for only so macOS reveals the Wi-Fi network name (SSID/BSSID).
//
// How the prompt is triggered: the Wi-Fi view calls navigator.geolocation.getCurrentPosition()
// once, right after the user clicks "Allow Location access". Electron 45 on macOS installs
// Chromium's SystemGeolocationSourceApple (shell/browser/electron_browser_main_parts_mac.mm), and
// Chromium's macOS provider (CoreLocationProvider) calls -[CLLocationManager startUpdatingLocation],
// which makes macOS show its Location prompt for this app while the status is "not determined".
// The position (if any) is ignored in the renderer: never read, stored, logged or sent.
//
// Chromium's permission for 'geolocation' is granted only to Bastion's own page, only on macOS,
// and only during a short window opened by the user's click (this gate). Everything is pure apart
// from register(), so the predicate is unit-tested (test/electron-location.test.js).

const { isTrustedSender } = require('./guard');

// Long enough for the user to read and answer the macOS prompt.
const ARM_WINDOW_MS = 90 * 1000;

// Chromium on macOS falls back to Google's network location service in some cases (Wi-Fi off).
// This keeps it on the system provider only, so nothing leaves the computer for this request.
const PLATFORM_ONLY_FEATURE = 'LocationProviderManager:LocationProviderManagerMode/PlatformOnly';

function isGeolocationPermission(permission) {
  return permission === 'geolocation' || permission === 'geolocation-approximate';
}

/** The request comes from the window's top frame (an iframe, even of index.html, is refused). */
function isMainFrameRequest(details) {
  return !!details && details.isMainFrame === true;
}

/** Grant geolocation only to Bastion's own page, only on macOS, only while armed by a click. */
function allowGeolocation({ own, armed, platform }) {
  return own === true && armed === true && platform === 'darwin';
}

function createLocationGate({ now = () => Date.now(), windowMs = ARM_WINDOW_MS } = {}) {
  let until = 0;
  return {
    arm() { until = now() + windowMs; return windowMs; },
    disarm() { until = 0; },
    isArmed() { return now() < until; },
  };
}

// One gate for the app (shared by the permission handlers in electron/voice.js and the IPC below).
const gate = createLocationGate();

/** The result of location:arm for a platform. */
function armResult(platform, g = gate) {
  if (platform !== 'darwin') {
    return { ok: false, error: 'Location access is only needed on macOS.' };
  }
  return { ok: true, windowMs: g.arm() };
}

function register(ipcMain, { platform = process.platform, g = gate } = {}) {
  ipcMain.handle('location:arm', (event) => {
    if (!isTrustedSender(event)) return { ok: false, error: "Blocked: not Bastion's own window." };
    return armResult(platform, g);
  });
  ipcMain.handle('location:disarm', (event) => {
    if (!isTrustedSender(event)) return { ok: false, error: "Blocked: not Bastion's own window." };
    g.disarm();
    return { ok: true };
  });
}

module.exports = {
  ARM_WINDOW_MS,
  PLATFORM_ONLY_FEATURE,
  isGeolocationPermission,
  allowGeolocation,
  isMainFrameRequest,
  createLocationGate,
  armResult,
  register,
  gate,
};
