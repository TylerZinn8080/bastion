'use strict';

const net = require('node:net');
const { isIPv4, mapLimit } = require('./util');

// TCP ports probed on the router. UDP services (UPnP SSDP on 1900) are covered by upnp.js.
const GATEWAY_PORTS = [
  { port: 21, service: 'FTP' },
  { port: 22, service: 'SSH' },
  { port: 23, service: 'Telnet' },
  { port: 53, service: 'DNS' },
  { port: 80, service: 'HTTP (admin page)' },
  { port: 443, service: 'HTTPS (admin page)' },
  { port: 4567, service: 'TR-069 (provider management, alternate)' },
  { port: 5000, service: 'UPnP / web service' },
  { port: 7547, service: 'TR-069 / CWMP (provider remote management)' },
  { port: 8080, service: 'HTTP (alternate admin)' },
  { port: 8291, service: 'MikroTik Winbox' },
  { port: 8443, service: 'HTTPS (alternate admin)' },
  { port: 9000, service: 'Web service' },
  { port: 30005, service: 'TR-069 (provider management, alternate)' },
  { port: 49152, service: 'UPnP control' },
  { port: 52869, service: 'UPnP (Realtek SDK)' },
];

// Resolves 'open' | 'closed' | 'filtered'.
function probe(host, port, timeout = 900) {
  return new Promise((resolve) => {
    let done = false;
    const sock = new net.Socket();
    const finish = (state) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(state);
    };
    sock.setTimeout(timeout);
    sock.once('connect', () => finish('open'));
    sock.once('timeout', () => finish('filtered'));
    sock.once('error', (err) => finish(err && err.code === 'ECONNREFUSED' ? 'closed' : 'filtered'));
    try {
      sock.connect(port, host);
    } catch {
      finish('filtered');
    }
  });
}

// { open: [{ port, service }], results: { [port]: state }, errors }
async function probeGateway(host, list = GATEWAY_PORTS) {
  if (!isIPv4(host)) return { open: [], results: {}, errors: ['No gateway address, so router ports were not probed.'] };
  const results = {};
  await mapLimit(list, 16, async ({ port }) => {
    results[port] = await probe(host, port);
  });
  const open = list.filter(({ port }) => results[port] === 'open').map(({ port, service }) => ({ port, service }));
  return { open, results, errors: [] };
}

// What the router serves on plain http://<gw>/. One unauthenticated GET of "/", no credentials,
// no form posts, no other paths: it only reads the landing page, the same thing a browser shows.
// Body is capped at 64 KB and only scanned with linear indexOf checks, never shown or forwarded.
const ADMIN_BODY_MAX = 64 * 1024;

// kind: 'https-redirect' | 'login' | 'basic-auth' | 'page' | 'unclear'
function classifyAdminHttp(res) {
  if (!res || res.error || !res.status) return { kind: 'unclear', status: (res && res.status) || 0 };
  const status = res.status;
  const headers = res.headers || {};
  const location = typeof headers.location === 'string' ? headers.location.trim().toLowerCase() : '';
  if (status >= 300 && status < 400) {
    return { kind: location.startsWith('https://') ? 'https-redirect' : 'unclear', status };
  }
  if (status === 401) {
    const auth = typeof headers['www-authenticate'] === 'string' ? headers['www-authenticate'].toLowerCase() : '';
    return { kind: auth.startsWith('basic') || auth.startsWith('digest') ? 'basic-auth' : 'unclear', status };
  }
  if (status !== 200) return { kind: 'unclear', status };
  const body = String(res.body || '').slice(0, ADMIN_BODY_MAX).toLowerCase();
  // A page that immediately sends the browser to https:// (meta refresh or a script redirect).
  const httpsAt = body.indexOf('https://');
  if (httpsAt !== -1) {
    const before = body.slice(Math.max(0, httpsAt - 120), httpsAt);
    if (before.includes('http-equiv') || before.includes('location.href') || before.includes('location.replace') || before.includes('location =') || before.includes('location=')) {
      return { kind: 'https-redirect', status };
    }
  }
  if (body.includes('type="password"') || body.includes("type='password'") || body.includes('type=password')) return { kind: 'login', status };
  return { kind: 'page', status };
}

const ADMIN_MAX_HOPS = 3;
// Some ISP gateways take ~10 s to render their CGI landing page.
const ADMIN_TIMEOUT_MS = 12000;

// Next plain-HTTP URL on the same router for a redirect, or null (https, other host, odd scheme).
function sameHostHttpRedirect(res, current, host) {
  if (!res || !(res.status >= 300 && res.status < 400)) return null;
  const loc = res.headers && typeof res.headers.location === 'string' ? res.headers.location.trim() : '';
  if (!loc || loc.length > 512) return null;
  let next;
  try {
    next = new URL(loc, current);
  } catch {
    return null;
  }
  if (next.protocol !== 'http:' || next.hostname !== host || (next.port && next.port !== '80')) return null;
  return `http://${host}${next.pathname}${next.search}`;
}

// Follows at most ADMIN_MAX_HOPS same-router plain-HTTP redirects (e.g. "/" -> "/cgi-bin/home.ha"),
// GET only, no cookies sent back, never another host. A redirect to https:// ends the walk as "safe".
async function probeAdminHttp(host, request = require('./util').httpRequest) {
  if (!isIPv4(host)) return null;
  let url = `http://${host}/`;
  for (let hop = 0; hop <= ADMIN_MAX_HOPS; hop++) {
    const res = await request(url, { timeout: ADMIN_TIMEOUT_MS, maxBytes: ADMIN_BODY_MAX, privateOnly: true });
    const next = hop < ADMIN_MAX_HOPS ? sameHostHttpRedirect(res, url, host) : null;
    if (!next || next === url) return { ...classifyAdminHttp(res), hops: hop };
    url = next;
  }
  return { kind: 'unclear', status: 0, hops: ADMIN_MAX_HOPS };
}

module.exports = { probe, probeGateway, probeAdminHttp, classifyAdminHttp, GATEWAY_PORTS };
