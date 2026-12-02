'use strict';

// Pure security checks for the main process (no Electron imports, so they are unit-tested in
// test/electron-guard.test.js):
// - isTrustedSender: an IPC call must come from Bastion's own page, in the window's top frame.
// - isAllowedExternalUrl: the browser is opened only for https links on a short allow-list.

const path = require('node:path');
const { pathToFileURL } = require('node:url');

// The one page Bastion loads (win.loadFile in electron/main.js).
const RENDERER_INDEX_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'index.html')).href;

/**
 * Every https destination the app opens. host must match exactly; path must equal a prefix or
 * continue it with "/" (so "/TylerZinn8080/bastion-evil" is not accepted).
 */
const EXTERNAL_ALLOW = [
  { host: 'github.com', paths: ['/tylerzinn8080/bastion'] },          // issues, feedback, releases
  { host: 'console.anthropic.com', paths: ['/settings/keys'] },       // Settings: get a Claude key
  { host: 'platform.openai.com', paths: ['/api-keys'] },              // Settings: get an OpenAI key
  { host: 'console.x.ai', paths: ['/'] },                             // Settings: get a Grok key
  { host: 'code.claude.com', paths: ['/docs'] },                      // Settings: Claude Code setup docs
  { host: 'developers.openai.com', paths: ['/codex'] },               // Settings: Codex CLI docs
];

/**
 * True only for Bastion's own renderer/index.html (query and hash ignored; case-insensitive on
 * Windows). Any other file, even inside renderer/ (kit.html, hero-demo.html), is not trusted.
 */
function isOwnPage(url, { indexUrl = RENDERER_INDEX_URL, platform = process.platform } = {}) {
  if (typeof url !== 'string' || !url.startsWith('file://')) return false;
  const bare = url.replace(/[?#].*$/s, '');
  return platform === 'win32' ? bare.toLowerCase() === indexUrl.toLowerCase() : bare === indexUrl;
}

/**
 * The IPC event came from Bastion's own page in the top frame (not an iframe, not another page).
 * `event.senderFrame` is null when the frame navigated away or was destroyed: rejected.
 */
function isTrustedSender(event, opts) {
  try {
    const frame = event && event.senderFrame;
    if (!frame) return false;
    if (frame.parent) return false; // only the top frame
    return isOwnPage(String(frame.url || ''), opts);
  } catch {
    return false;
  }
}

function pathAllowed(pathname, prefixes) {
  const p = pathname.toLowerCase();
  return prefixes.some((pre) => pre === '/' || p === pre || p === pre + '/' || p.startsWith(pre + '/'));
}

/** https only, no credentials, default port, host + path on EXTERNAL_ALLOW. */
function isAllowedExternalUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 8192) return false;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  if (u.port && u.port !== '443') return false;
  const host = u.hostname.toLowerCase();
  const rule = EXTERNAL_ALLOW.find((r) => r.host === host);
  return !!rule && pathAllowed(u.pathname, rule.paths);
}

/* ------------------------------------------------------------------ IPC list envelope */

// contextBridge copies arrays by index, so properties the engine sets on a list (errors,
// sweepNote) would be lost. Such arrays cross the bridge as { __bastionList: true, items, ...extras }
// and renderer/js/ipc-envelope.js turns them back into arrays with the same properties.
const ENVELOPE_KEY = '__bastionList';

function jsonSafe(v) {
  if (v === undefined || typeof v === 'function' || typeof v === 'symbol') return undefined;
  try {
    const text = JSON.stringify(v);
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

function listExtras(arr) {
  const extras = {};
  for (const key of Object.keys(arr)) {
    if (/^(0|[1-9]\d*)$/.test(key) || key === ENVELOPE_KEY || key === 'items') continue;
    const v = jsonSafe(arr[key]);
    if (v !== undefined) extras[key] = v;
  }
  return extras;
}

function wrapList(arr) {
  const extras = listExtras(arr);
  if (!Object.keys(extras).length) return arr;
  return { [ENVELOPE_KEY]: true, items: Array.from(arr), ...extras };
}

/** Wraps an array result (or the array fields of an object result, one level deep). */
function wrapIpcResult(value) {
  if (Array.isArray(value)) return wrapList(value);
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  let out = null;
  for (const [k, v] of Object.entries(value)) {
    if (!Array.isArray(v)) continue;
    const w = wrapList(v);
    if (w !== v) { out = out || { ...value }; out[k] = w; }
  }
  return out || value;
}

module.exports = { isOwnPage, isTrustedSender, isAllowedExternalUrl, wrapIpcResult, EXTERNAL_ALLOW, RENDERER_INDEX_URL, ENVELOPE_KEY };
