// Bastion renderer entry: app shell, in-memory routing, shared ctx, toasts, live watch loop.

import api, { isMock } from './api.js';
import { store } from './store.js';
import { mountAmbient } from './ambient.js';
import { readPrefs } from './views/settings.js';
import { countStatuses } from './honest.js';

const VIEWS = [
  { id: 'home', label: 'Home', icon: '<path d="M3.5 10.5L12 3.5l8.5 7"/><path d="M5.5 9v11h13V9"/><path d="M10 20v-6h4v6"/>' },
  { id: 'shield', label: 'Shield', icon: '<path d="M12 2.5l8 3.2v5.6c0 5-3.4 9.1-8 10.7-4.6-1.6-8-5.7-8-10.7V5.7z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>' },
  { id: 'speed', label: 'Speed & Wi-Fi', icon: '<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.5a9.5 9.5 0 0 1 13 0"/><path d="M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r="1"/>' },
  { id: 'devices', label: 'Devices', icon: '<rect x="3" y="4" width="13" height="10" rx="1"/><path d="M7 18h5"/><rect x="17.5" y="9" width="4" height="11" rx="1"/>' },
  { id: 'agents', label: 'Agents', icon: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>' },
  { id: 'settings', label: 'Settings', icon: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>' },
  { id: 'support', label: 'Feedback', icon: '<path d="M4.5 5.5h15v10h-8l-4.5 3.5v-3.5h-2.5z"/>' },
];

const $ = (sel, root = document) => root.querySelector(sel);
const errMsg = (err) => String((err && err.message) || err || 'Unknown error');

/* ------------------------------------------------------------------ toasts */

const MAX_TOASTS = 4;

function toast(message, kind = 'info', opts = {}) {
  const host = $('#toasts');
  if (!host || !message) return () => {};
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  const dot = document.createElement('span');
  dot.className = `dot dot--${kind}`;
  const text = document.createElement('div');
  text.textContent = String(message);
  const close = document.createElement('button');
  close.className = 'toast__close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = 'x';
  el.append(dot, text, close);
  host.append(el);

  while (host.children.length > MAX_TOASTS) host.firstElementChild.remove();

  let timer = null;
  const dismiss = () => {
    clearTimeout(timer);
    if (!el.isConnected || el.classList.contains('is-leaving')) return;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 260);
  };
  const ttl = opts.ttl ?? (kind === 'risk' ? 8000 : 4500);
  const arm = () => { if (ttl > 0) timer = setTimeout(dismiss, ttl); };
  close.addEventListener('click', dismiss);
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', arm);
  arm();
  return dismiss;
}

/* ------------------------------------------------------------------ data loading */

const ARRAY_KEYS = new Set(['devices', 'connections', 'providers']);
const loaders = {
  overview: () => api.network.overview(),
  wifi: () => api.wifi.info(),
  survey: () => api.wifi.survey(),
  dns: () => api.dns.status(),
  devices: () => api.network.devices(),
  connections: () => api.network.connections(),
  providers: () => api.agents.providers(),
};
const lastLoaded = {};
const inflight = {};

// Store convention: undefined = not loaded yet, null = load failed (unknown), otherwise data.
function load(key) {
  if (inflight[key]) return inflight[key];
  inflight[key] = (async () => {
    try {
      let value = await loaders[key]();
      if (ARRAY_KEYS.has(key) && !Array.isArray(value)) {
        console.warn(`[bastion] ${key} returned no list`, value);
        value = null;
      }
      store.set(key, value);
      lastLoaded[key] = Date.now();
      return value;
    } catch (err) {
      console.warn(`[bastion] loading ${key} failed`, err);
      if (store.get(key) === undefined) store.set(key, null);
      return null;
    } finally {
      delete inflight[key];
    }
  })();
  return inflight[key];
}

function refresh(keys = Object.keys(loaders)) {
  return Promise.all(keys.filter((k) => loaders[k]).map(load)).then(() => undefined);
}

/* ------------------------------------------------------------------ scan + speed */

let scanPromise = null;

function runScan() {
  if (scanPromise) return scanPromise;
  store.set('scanProgress', { running: true, index: 0, total: 0, id: null, title: 'Starting scan', seen: {}, startedAt: Date.now() });
  scanPromise = (async () => {
    try {
      const report = await api.network.scan();
      // An empty check list means the engine failed (guard() fallback), never "all clear".
      if (!report || !Array.isArray(report.checks) || report.checks.length === 0) {
        throw new Error((report && (report.error || (report.errors || [])[0])) || 'The scan returned no results.');
      }
      store.patch('scanProgress', { running: false, finishedAt: Date.now() });
      store.set('scan', report);
      const c = countStatuses(report.checks);
      const unknownNote = c.unknown ? ` ${c.unknown} ${c.unknown === 1 ? 'check' : 'checks'} could not be measured.` : '';
      if (c.risk) toast(`Scan finished: ${c.risk} open ${c.risk === 1 ? 'door' : 'doors'} found.${unknownNote}`, 'risk');
      else if (c.unknown) toast(`Scan finished: no open doors found.${unknownNote}`, 'info');
      else toast('Scan finished: no open doors found.', 'ok');
      return report;
    } catch (err) {
      store.patch('scanProgress', { running: false, finishedAt: Date.now(), error: errMsg(err) });
      toast(`Scan failed: ${errMsg(err)}`, 'risk');
      throw err;
    } finally {
      scanPromise = null;
    }
  })();
  return scanPromise;
}

let speedPromise = null;

function runSpeed() {
  if (speedPromise) return speedPromise;
  store.set('speedProgress', { running: true, phase: 'ping', progress: 0, pingMs: null, mbps: null, downMbps: null, upMbps: null });
  speedPromise = (async () => {
    try {
      const result = await api.speed.run();
      const errs = result && Array.isArray(result.errors) ? result.errors.filter(Boolean) : [];
      // SpeedResult numbers are number | null (null = not measured, never 0). `notes` are caveats
      // on a valid result, not errors (docs/CONTRACT.md).
      const cancelled = !!result && (result.cancelled === true || errs.some((e) => /^Speed test cancelled/i.test(String(e))));
      if (cancelled) {
        store.patch('speedProgress', { running: false, phase: 'done', progress: 1 });
        toast('Speed test cancelled.', 'info');
        return result;
      }
      if (!result || speedMeasuredNothing(result)) {
        throw new Error((result && (result.error || errs[0])) || 'The speed test returned no result.');
      }
      store.patch('speedProgress', { running: false, phase: 'done', progress: 1 });
      store.set('speed', result);
      const summary = `${fmtMbps(result.downMbps)} down, ${fmtMbps(result.upMbps)} up`;
      if (errs.length) toast(`Speed test finished with problems (${summary}): ${errs[0]}`, 'warn');
      else toast(`Speed test: ${summary}.`, 'ok');
      return result;
    } catch (err) {
      store.patch('speedProgress', { running: false, phase: 'done', error: errMsg(err) });
      toast(`Speed test failed: ${errMsg(err)}`, 'risk');
      throw err;
    } finally {
      speedPromise = null;
    }
  })();
  return speedPromise;
}

// A result failed only when no number at all was measured.
function speedMeasuredNothing(r) {
  return ['pingMs', 'jitterMs', 'downMbps', 'upMbps'].every((k) => typeof r[k] !== 'number' || !Number.isFinite(r[k]));
}

// Lists from the engine may carry errors (kept across IPC by renderer/js/ipc-envelope.js).
function listErrors(list) {
  return Array.isArray(list) && Array.isArray(list.errors) ? list.errors.filter((e) => typeof e === 'string' && e) : [];
}
function listFailed(list) {
  return Array.isArray(list) && list.length === 0 && listErrors(list).length > 0;
}

function fmtMbps(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'not measured';
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} Mbps`;
}

function wireProgressEvents() {
  api.network.onScanProgress((p) => {
    // A progress event can arrive after the scan result (separate IPC messages); without a scan in
    // flight it would flip scanProgress back to running and leave every view stuck on "Scanning".
    if (!p || !scanPromise) return;
    const prev = store.get('scanProgress') || {};
    const seen = { ...(prev.seen || {}), [p.id]: p.status || 'checking' };
    store.set('scanProgress', { ...prev, ...p, running: true, seen });
  });
  api.speed.onProgress((p) => {
    if (!p || !speedPromise) return;
    const prev = store.get('speedProgress') || {};
    const next = { ...prev, ...p, running: p.phase !== 'done' ? true : prev.running };
    if (p.phase === 'download' && typeof p.mbps === 'number') next.downMbps = p.mbps;
    if (p.phase === 'upload' && typeof p.mbps === 'number') next.upMbps = p.mbps;
    store.set('speedProgress', next);
  });
}

/* ------------------------------------------------------------------ agent snapshot */

// Compact, JSON-serialisable picture of what the app knows. Sent to AI providers with every question.
function snapshot() {
  const ov = store.get('overview');
  const scan = store.get('scan');
  const wifi = store.get('wifi');
  const survey = store.get('survey');
  const dns = store.get('dns');
  const speed = store.get('speed');
  const devices = store.get('devices');
  const connections = store.get('connections');

  const byRemote = new Map();
  if (Array.isArray(connections)) {
    for (const c of connections) {
      const k = `${c.process || 'unknown'}|${c.remoteIp}|${c.remotePort}|${c.protocol}`;
      const row = byRemote.get(k) || { process: c.process || null, remoteIp: c.remoteIp, remotePort: c.remotePort, protocol: c.protocol, count: 0 };
      row.count += 1;
      byRemote.set(k, row);
    }
  }

  return {
    takenAt: new Date().toISOString(),
    platform: api.platform,
    sampleData: isMock,
    overview: ov ? { hostname: ov.hostname, local: ov.local, gateway: ov.gateway, publicIp: ov.publicIp } : null,
    scan: scan ? {
      finishedAt: scan.finishedAt,
      score: scan.score,
      scoreNote: scan.scoreNote ?? null,
      coverage: scan.coverage || null,
      checks: (scan.checks || []).map((c) => ({ id: c.id, title: c.title, status: c.status, severity: c.severity, evidence: c.evidence, fix: c.fix ? c.fix.label : null })),
      upnpMappings: scan.upnpMappings || [],
      openPorts: scan.openPorts || [],
    } : null,
    wifi: wifi && wifi.supported !== false ? {
      ssid: wifi.ssid, band: wifi.band, channel: wifi.channel, widthMHz: wifi.widthMHz, rssi: wifi.rssi, rssiSource: wifi.rssiSource ?? null,
      signalPct: wifi.signalPct, rxMbps: wifi.rxMbps, txMbps: wifi.txMbps, security: wifi.security, nomap: wifi.nomap,
    } : (wifi ? { supported: false } : null),
    survey: survey && survey.supported !== false ? {
      current: survey.current,
      recommendation: survey.recommendation,
      networksInRange: (survey.networks || []).length,
      congestion: (survey.congestion || []).slice(0, 12),
    } : null,
    dns: dns ? { servers: dns.servers, provider: dns.provider, encrypted: dns.encrypted, gatewayIsResolver: dns.gatewayIsResolver } : null,
    speed: speed ? { downMbps: speed.downMbps, upMbps: speed.upMbps, pingMs: speed.pingMs, jitterMs: speed.jitterMs, server: speed.server, at: speed.at } : null,
    devices: Array.isArray(devices) ? {
      // An empty list that came with errors is "unknown", not zero devices.
      count: listFailed(devices) ? null : devices.length,
      errors: listErrors(devices),
      sweepNote: typeof devices.sweepNote === 'string' ? devices.sweepNote : null,
      list: devices.slice(0, 80).map((d) => ({
        ip: d.ip, mac: d.mac, vendor: d.vendor, hostname: d.hostname,
        randomizedMac: d.randomizedMac, isGateway: d.isGateway, isThisComputer: d.isThisComputer,
      })),
    } : null,
    connections: Array.isArray(connections) ? {
      count: listFailed(connections) ? null : connections.length,
      errors: listErrors(connections),
      top: [...byRemote.values()].sort((a, b) => b.count - a.count).slice(0, 40),
    } : null,
  };
}

/* ------------------------------------------------------------------ routing */

const viewCache = new Map();
let current = null; // { id, el, instance }
let navToken = 0;

function navigate(id) {
  const def = VIEWS.find((v) => v.id === id);
  if (!def || (current && current.id === id)) return;
  const token = ++navToken;
  if (ambient) ambient.setView(id);

  for (const btn of document.querySelectorAll('.tabbar__item')) {
    if (btn.dataset.view === id) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
  moveThumb();
  document.title = id === 'home' ? 'Bastion' : `${def.label} - Bastion`;

  const stage = $('#stage');
  const el = document.createElement('section');
  el.className = 'view';
  el.dataset.view = id;
  el.setAttribute('aria-label', def.label);
  stage.append(el);

  const prev = current;
  current = { id, el, instance: null };

  if (prev) {
    prev.el.classList.remove('is-in');
    prev.el.classList.add('is-out');
    setTimeout(() => {
      try { prev.instance && prev.instance.unmount && prev.instance.unmount(); } catch (err) { console.error(err); }
      prev.el.remove();
    }, 380);
  }

  loadView(id).then((mod) => {
    if (token !== navToken) return;
    try {
      current.instance = mod.mount(el, ctx) || null;
    } catch (err) {
      console.error(`[bastion] mount ${id} failed`, err);
      renderViewError(el, def, err);
    }
  }).catch((err) => {
    if (token !== navToken) return;
    console.error(`[bastion] loading view ${id} failed`, err);
    renderViewError(el, def, err);
  }).finally(() => {
    if (token !== navToken) return;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('is-in')));
  });
}

function loadView(id) {
  if (!viewCache.has(id)) {
    const p = import(`./views/${id}.js`);
    p.catch(() => viewCache.delete(id));
    viewCache.set(id, p);
  }
  return viewCache.get(id);
}

function renderViewError(el, def, err) {
  el.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'view-pad';
  wrap.innerHTML = `<div class="empty-state"><span class="empty-state__title"></span><p></p></div>`;
  wrap.querySelector('.empty-state__title').textContent = `${def.label} could not open`;
  wrap.querySelector('p').textContent = errMsg(err);
  el.append(wrap);
}

/* ------------------------------------------------------------------ shell */

// Floating pill tab bar centred in the title bar. Every tab carries data-view="<id>".
function buildRail() {
  const nav = $('#railNav');
  nav.innerHTML = '';
  const mod = api.platform === 'darwin' ? 'Cmd' : 'Ctrl';
  VIEWS.forEach((v, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tabbar__item';
    btn.dataset.view = v.id;
    btn.setAttribute('aria-label', v.label);
    btn.title = `${v.label} (${mod}+${i + 1})`;
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${v.icon}</svg>`
      + '<span class="tabbar__label" aria-hidden="true"></span><span class="tabbar__badge" hidden></span>';
    btn.querySelector('.tabbar__label').textContent = v.label;
    btn.addEventListener('click', () => navigate(v.id));
    nav.append(btn);
  });
  const brand = $('#brand');
  if (brand) brand.title = `Bastion v${api.version}`;
  const keys = $('#keysBtn');
  if (keys) keys.addEventListener('click', () => navigate('settings'));

  // Keep the glass thumb under the active tab when the bar reflows (resize, fonts, badge).
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => moveThumb(true)).observe(nav);
  else window.addEventListener('resize', () => moveThumb(true));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => moveThumb(true));
}

let thumbReady = false;

function moveThumb(instant = false) {
  const thumb = $('#tabThumb');
  const active = document.querySelector('.tabbar__item[aria-current="page"]');
  if (!thumb) return;
  if (!active || !active.offsetWidth) {
    thumb.style.opacity = '0';
    return;
  }
  const bar = $('#tabbar');
  if (instant || !thumbReady) bar.classList.add('is-instant');
  thumb.style.opacity = '1';
  thumb.style.width = `${active.offsetWidth}px`;
  thumb.style.transform = `translateX(${active.offsetLeft}px)`;
  if (instant || !thumbReady) {
    void thumb.offsetWidth;
    requestAnimationFrame(() => bar.classList.remove('is-instant'));
    thumbReady = true;
  }
}

function openDoors() {
  const scan = store.get('scan');
  return scan && Array.isArray(scan.checks) ? scan.checks.filter((c) => c.status === 'risk').length : 0;
}

function updateRailStatus() {
  const dot = $('#railDot');
  const text = $('#railLiveText');
  const live = $('#railLive');
  const ov = store.get('overview');
  const sp = store.get('scanProgress');
  const risks = openDoors();
  let kind = 'ok';
  let label = 'Watching';
  if (!navigator.onLine) {
    kind = 'risk';
    label = 'Offline';
  } else if (sp && sp.running) {
    kind = 'info';
    label = sp.total ? `Scanning ${Math.min(sp.index + 1, sp.total)}/${sp.total}` : 'Scanning';
  } else if (risks) {
    kind = 'risk';
    label = `${risks} ${risks === 1 ? 'door' : 'doors'} open`;
  } else if (ov === null || (ov && !ov.gateway?.ip)) {
    kind = 'warn';
    label = 'No router found';
  } else if (ov === undefined) {
    kind = 'info';
    label = 'Connecting';
  } else {
    // Green only after a scan in which every check returned a result.
    const scan = store.get('scan');
    const unknown = scan && Array.isArray(scan.checks) ? countStatuses(scan.checks).unknown : null;
    if (unknown === null) { kind = 'info'; label = 'Not scanned'; }
    else if (unknown > 0) { kind = 'info'; label = `Watching · ${unknown} unknown`; }
  }
  dot.className = `dot dot--${kind} blink`;
  live.className = `live live--${kind}`;
  text.textContent = label;
  // Addresses are shown by the pill's hover/focus card (CSS ::after) and read via aria-label.
  const addr = addressParts();
  if (addr.length) live.dataset.addr = addr.join('\n');
  else delete live.dataset.addr;
  live.setAttribute('aria-label', ['Network status: ' + label, ...addr].join('. '));
  // Announce state changes only, never the per-step scan counter.
  const announce = $('#railAnnounce');
  const spoken = sp && sp.running && navigator.onLine ? 'Scanning' : label;
  if (announce && announce.textContent !== spoken) announce.textContent = spoken;

  const btn = document.querySelector('.tabbar__item[data-view="shield"]');
  const badge = btn && btn.querySelector('.tabbar__badge');
  if (badge) {
    const was = badge.hidden;
    badge.hidden = !risks;
    badge.textContent = String(risks);
    btn.setAttribute('aria-label', risks ? `Shield, ${risks} open ${risks === 1 ? 'door' : 'doors'}` : 'Shield');
    if (was !== badge.hidden) moveThumb(true);
  }
}

function addressParts() {
  const ov = store.get('overview');
  const parts = [];
  if (ov && ov.gateway && ov.gateway.ip) parts.push(`Router ${ov.gateway.ip}`);
  if (ov && ov.local && ov.local.ip) parts.push(`This computer ${ov.local.ip}`);
  if (ov && ov.publicIp) parts.push(`Public ${ov.publicIp}`);
  return parts;
}

function updateTitleStatus() {
  const badge = $('#sampleBadge');
  if (badge) badge.hidden = !isMock;
  updateRailStatus();
}

// Provider logos from the user's installed apps (store key 'providerIcons': { claude, openai, grok }
// -> dataURL | null). Loaded here once, and again when the set of saved keys changes, because a
// provider with a key may fall back to its site icon. Views read the same store key.
const LOGO_RE = /^data:image\/(png|jpeg|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;
let iconKeySig = null;
let iconSub = false;
let iconRetried = false;
// One more try 20 s later when the lookup failed or found nothing (a cold PowerShell start can
// time out); the engine does not keep a failed lookup either.
function retryProviderIcons() {
  if (iconRetried) return;
  iconRetried = true;
  setTimeout(() => { iconKeySig = null; loadProviderIcons(store.get('providers')); }, 20000);
}
function loadProviderIcons(list) {
  if (!iconSub) { iconSub = true; store.on('providerIcons', updateKeys); }
  if (!api.icons || typeof api.icons.providers !== 'function') return;
  const sig = Array.isArray(list) ? list.filter((p) => p && p.hasKey).map((p) => p.id).sort().join(',') : '?';
  if (sig === iconKeySig || (sig === '?' && iconKeySig !== null)) return;
  iconKeySig = sig;
  Promise.resolve(api.icons.providers())
    .then((m) => {
      if (!m || typeof m !== 'object' || m.ok === false) throw new Error('no icons');
      const out = {};
      for (const id of ['claude', 'openai', 'grok']) {
        const v = m[id];
        out[id] = typeof v === 'string' && LOGO_RE.test(v) ? v : null;
      }
      store.set('providerIcons', out);
      if (!isMock && !Object.values(out).some(Boolean)) retryProviderIcons();
    })
    .catch(() => {
      iconKeySig = null;
      if (store.get('providerIcons') === undefined) store.set('providerIcons', { claude: null, openai: null, grok: null });
      retryProviderIcons();
    });
}

// The provider's monogram, same recipe as Settings / Agents / Home: a deep tile in the provider
// colour with a white letter, so it reads as one set with the real app icons.
function monoTile(color) {
  return `background:linear-gradient(160deg,color-mix(in srgb,${color} 54%,#1b1633),color-mix(in srgb,${color} 34%,#0d0b1c));`
    + 'color:#fff;font:700 9.5px/16px var(--nf-d, var(--f-display, inherit));text-align:center;letter-spacing:-.01em;';
}

// One 16 px mark per AI provider: the provider's app icon in full colour, or its monogram tile.
// Without a key a mark sits back at 55 % opacity; a saved key brings it forward and adds a small
// mint status dot. The brand is never desaturated.
function updateKeys() {
  const btn = $('#keysBtn');
  if (!btn) return;
  const list = store.get('providers');
  loadProviderIcons(list);
  const icons = store.get('providerIcons') || {};
  const byId = new Map(Array.isArray(list) ? list.map((p) => [p.id, p]) : []);
  const dots = $('#keysDots');
  if (dots) dots.style.gap = '6px';
  let n = 0;
  for (const i of btn.querySelectorAll('[data-prov]')) {
    const id = i.dataset.prov;
    const p = byId.get(id);
    const on = !!(p && p.hasKey);
    if (on) n += 1;
    i.classList.toggle('is-on', on);
    const src = icons[id];
    const base = 'position:relative;display:block;flex:none;width:16px;height:16px;border-radius:4.5px;border:0;font-style:normal;'
      + 'box-shadow:inset 0 0 0 .5px rgba(255,255,255,.22),0 1px 2px rgba(0,0,0,.45);transition:opacity .3s;'
      + `opacity:${on ? 1 : 0.55};`;
    i.style.cssText = base + (src
      ? `background:center/cover no-repeat url("${src}");`
      : monoTile(`var(--prov-${id}, var(--lavender))`));
    const letter = src ? '' : String((p && p.name) || { claude: 'Claude', openai: 'ChatGPT', grok: 'Grok' }[id] || id).charAt(0).toUpperCase();
    i.textContent = letter;
    if (on) {
      const dot = document.createElement('b');
      dot.style.cssText = 'position:absolute;right:-2px;bottom:-2px;width:6px;height:6px;border-radius:50%;'
        + 'background:var(--mint);box-shadow:0 0 0 1.5px #15122a,0 0 6px rgba(158,240,196,.55)';
      i.append(dot);
    }
  }
  const text = $('#keysText');
  let label;
  if (list === undefined) label = 'Keys';
  else if (!Array.isArray(list)) label = 'Keys unknown';
  else label = n ? `${n} ${n === 1 ? 'key' : 'keys'}` : 'No keys';
  text.textContent = label;
  const names = Array.isArray(list) ? list.filter((p) => p.hasKey && p.kind !== 'cli').map((p) => p.name) : [];
  const desc = names.length ? `AI keys stored: ${names.join(', ')}` : (Array.isArray(list) ? 'No AI keys stored yet' : 'AI keys');
  btn.title = `${desc}. Open Settings to manage them.`;
  btn.setAttribute('aria-label', `${desc}. Open Settings`);
}

function wireKeyboard() {
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    const m = /^Digit([1-7])$/.exec(e.code) || /^([1-7])$/.exec(e.key);
    if (!m) return;
    e.preventDefault();
    navigate(VIEWS[Number(m[1]) - 1].id);
  });
}

// Keeps the live picture fresh while the window is visible. Intervals are per data source.
const WATCH_MS = { wifi: 15000, connections: 20000, devices: 90000, overview: 120000, dns: 120000, survey: 300000 };

function startWatch() {
  setInterval(() => {
    if (document.hidden) return;
    const watch = store.get('watch');
    if (watch && watch.on === false) return;
    const now = Date.now();
    for (const [key, ms] of Object.entries(WATCH_MS)) {
      if (lastLoaded[key] && now - lastLoaded[key] >= ms) load(key);
    }
  }, 5000);
  window.addEventListener('online', () => { updateRailStatus(); refresh(['overview', 'wifi', 'dns']); });
  window.addEventListener('offline', updateRailStatus);
}

/* ------------------------------------------------------------------ boot */

const ctx = {
  api,
  store,
  isMock,
  navigate,
  toast,
  runScan,
  runSpeed,
  refresh,
  snapshot,
};

// App-wide ambient background (js/ambient.js): mounted once, mood follows the view and the store.
let ambient = null;

function boot() {
  store.set('agentLog', []);
  try { ambient = mountAmbient(store); } catch (err) { console.warn('[bastion] ambient background failed', err); }
  buildRail();
  wireKeyboard();
  wireProgressEvents();

  ['overview', 'scanProgress', 'scan'].forEach((k) => store.on(k, updateRailStatus));
  store.on('providers', updateKeys);
  updateTitleStatus();
  updateKeys();

  navigate('home');

  refresh();
  // "Run a scan when Bastion opens" (Settings) is honoured here.
  // Default off: a fresh install never probes the router until the user asks (stored value must be true).
  if (readPrefs().scanOnOpen === true) {
    load('overview').then(() => {
      runScan().catch(() => {});
    });
  }
  startWatch();

  if (isMock) {
    toast('Browser preview: all data is sample data. Run the desktop app to see your real network.', 'warn', { ttl: 7000 });
  }
}

try {
  boot();
} catch (err) {
  console.error(err);
  const box = document.createElement('div');
  box.className = 'boot-error';
  box.innerHTML = '<p class="eyebrow">Bastion could not start</p><pre></pre>';
  box.querySelector('pre').textContent = String((err && err.stack) || err);
  ($('#stage') || document.body).append(box);
}
