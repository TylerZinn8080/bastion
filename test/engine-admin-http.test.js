'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyAdminHttp, probeAdminHttp } = require('../engine/ports');
const { _internal } = require('../engine/scan');

const GW = '192.0.2.1';
const ports = (r) => ({ open: [], results: r, errors: [] });
const run = (r, adminHttp) => _internal.checkWebAdmin({ gw: GW, ports: ports(r), adminHttp });

test('classifies a 302 to https as a redirect', () => {
  assert.equal(classifyAdminHttp({ status: 302, headers: { location: 'https://192.0.2.1/' }, body: '' }).kind, 'https-redirect');
  assert.equal(classifyAdminHttp({ status: 302, headers: { location: '/login.html' }, body: '' }).kind, 'unclear');
});

test('classifies meta-refresh / script redirects to https', () => {
  assert.equal(classifyAdminHttp({ status: 200, headers: {}, body: '<meta http-equiv="refresh" content="0;url=https://192.0.2.1/">' }).kind, 'https-redirect');
  assert.equal(classifyAdminHttp({ status: 200, headers: {}, body: '<script>window.location.href="https://192.0.2.1/"</script>' }).kind, 'https-redirect');
});

test('classifies login forms and basic auth', () => {
  assert.equal(classifyAdminHttp({ status: 200, headers: {}, body: '<input TYPE="password" name=p>' }).kind, 'login');
  assert.equal(classifyAdminHttp({ status: 401, headers: { 'www-authenticate': 'Basic realm="x"' }, body: '' }).kind, 'basic-auth');
  assert.equal(classifyAdminHttp({ status: 200, headers: {}, body: '<div id=app></div><a href="https://example.com">docs</a>' }).kind, 'page');
});

test('errors and odd statuses are unclear, never ok', () => {
  assert.equal(classifyAdminHttp({ status: 0, error: 'timed out' }).kind, 'unclear');
  assert.equal(classifyAdminHttp(null).kind, 'unclear');
  assert.equal(classifyAdminHttp({ status: 500, headers: {}, body: '' }).kind, 'unclear');
});

test('probe sends one GET to / on the LAN with no credentials', async () => {
  const calls = [];
  const fake = async (url, opts) => { calls.push({ url, opts }); return { status: 302, headers: { location: 'https://x/' }, body: '' }; };
  const r = await probeAdminHttp(GW, fake);
  assert.equal(r.kind, 'https-redirect');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://192.0.2.1/');
  assert.equal(calls[0].opts.privateOnly, true);
  assert.equal(calls[0].opts.method, undefined);
  assert.equal(calls[0].opts.headers, undefined);
  assert.equal(calls[0].opts.body, undefined);
  assert.equal(await probeAdminHttp('not-an-ip', fake), null);
});

test('80+443 open with http login page is a warning, not ok', () => {
  const c = run({ 80: 'open', 443: 'open' }, { kind: 'login', status: 200 });
  assert.equal(c.status, 'warn');
  assert.ok(c.fix);
});

test('80+443 open with redirect is ok', () => {
  assert.equal(run({ 80: 'open', 443: 'open' }, { kind: 'https-redirect', status: 301 }).status, 'ok');
});

test('80+443 open and unreadable page is unknown (no guessing)', () => {
  assert.equal(run({ 80: 'open', 443: 'open' }, { kind: 'unclear', status: 0 }).status, 'unknown');
  assert.equal(run({ 80: 'open', 443: 'open' }, null).status, 'unknown');
  assert.equal(run({ 80: 'open', 443: 'open' }, { kind: 'page', status: 200 }).status, 'unknown');
});

test('only 80 open is a warning; only 443 open is ok', () => {
  assert.equal(run({ 80: 'open', 443: 'closed' }, { kind: 'unclear', status: 0 }).status, 'warn');
  assert.equal(run({ 80: 'closed', 443: 'open' }, null).status, 'ok');
});

test('follows same-host http redirects, max 3 hops, never another host', async () => {
  const seen = [];
  const pages = {
    'http://192.0.2.1/': { status: 302, headers: { location: '/cgi-bin/home.ha' }, body: '' },
    'http://192.0.2.1/cgi-bin/home.ha': { status: 200, headers: {}, body: '<input type="password">' },
  };
  const r = await probeAdminHttp(GW, async (u) => { seen.push(u); return pages[u]; });
  assert.equal(r.kind, 'login');
  assert.deepEqual(seen, ['http://192.0.2.1/', 'http://192.0.2.1/cgi-bin/home.ha']);

  const off = [];
  const r2 = await probeAdminHttp(GW, async (u) => { off.push(u); return { status: 302, headers: { location: 'http://evil.example/' }, body: '' }; });
  assert.equal(off.length, 1);
  assert.equal(r2.kind, 'unclear');

  let n = 0;
  const r3 = await probeAdminHttp(GW, async () => { n++; return { status: 302, headers: { location: `/p${n}` }, body: '' }; });
  assert.equal(n, 4);
  assert.equal(r3.kind, 'unclear');
});
