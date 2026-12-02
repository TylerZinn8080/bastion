'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { providerFor, _internal: d } = require('../engine/dns');
const { _internal: s } = require('../engine/scan');

test('providerFor wording follows rule 5', () => {
  assert.equal(providerFor(['1.1.1.1'], '192.168.1.1'), 'Cloudflare');
  assert.equal(providerFor(['2606:4700:4700::1111'], null), 'Cloudflare');
  assert.equal(providerFor(['192.168.1.1'], '192.168.1.1'), 'Your router or a local resolver at 192.168.1.1');
  assert.equal(providerFor(['10.0.0.53'], '192.168.1.1'), 'Your router or a local resolver at 10.0.0.53');
  assert.equal(providerFor(['fd00::53'], null), 'Your router or a local resolver at fd00::53');
  assert.equal(providerFor(['203.0.113.7'], '192.168.1.1'), 'An unlisted resolver at 203.0.113.7');
  assert.equal(providerFor([], null), null);
  for (const v of [providerFor(['203.0.113.7'], null), providerFor(['192.168.1.1'], null)]) {
    assert.doesNotMatch(v, /probably|your provider/i);
  }
});

test('Windows: DoH read failure means encrypted null with an error', () => {
  const r = d.classifyWinDns({ v4: ['192.168.1.1'], doh: [], perIf: [], autoDoh: null, dohErr: ['DohInterfaceSettings\\Doh: Access is denied'] });
  assert.equal(r.encrypted, null);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /could not be read/);
});

test('Windows: all settings read, none applies -> false', () => {
  const r = d.classifyWinDns({ v4: ['192.168.1.1'], doh: [], perIf: [], autoDoh: null, dohErr: [] });
  assert.equal(r.encrypted, false);
  assert.deepEqual(r.errors, []);
});

test('Windows: per-interface DoH entry -> true even if another read failed', () => {
  const r = d.classifyWinDns({ v4: '1.1.1.1', perIf: { ip: '1.1.1.1', flags: 1, template: '' }, dohErr: ['x'] });
  assert.equal(r.encrypted, true);
});

test('Windows: automatic DoH for a known server -> true', () => {
  const r = d.classifyWinDns({ v4: ['8.8.8.8'], doh: [{ ip: '8.8.8.8', auto: true }], perIf: [], autoDoh: 2 });
  assert.equal(r.encrypted, true);
});

test('Windows: no servers -> encrypted null', () => {
  assert.equal(d.classifyWinDns({ v4: null, v6: null }).encrypted, null);
});

const dnsCtx = (over) => ({ dns: { servers: ['192.168.1.1'], gatewayIsResolver: true, encrypted: null, provider: 'Your router or a local resolver at 192.168.1.1', note: null, ...over } });

test('dns check: null encrypted is unknown, never risk', () => {
  const r = s.checkDns(dnsCtx({ encrypted: null }));
  assert.equal(r.status, 'unknown');
  const r2 = s.checkDns(dnsCtx({ encrypted: undefined, gatewayIsResolver: false }));
  assert.equal(r2.status, 'unknown');
});

test('dns check: false with local resolver is risk, without "your provider sees"', () => {
  const r = s.checkDns(dnsCtx({ encrypted: false }));
  assert.equal(r.status, 'risk');
  assert.match(r.evidence, /your router or a local resolver/i);
  assert.doesNotMatch(r.title, /provider/i);
  assert.doesNotMatch(r.evidence, /\(your router, which forwards to your provider\)/);
});

test('dns check: false with public resolver is warn; true is ok; no servers is unknown', () => {
  assert.equal(s.checkDns(dnsCtx({ encrypted: false, gatewayIsResolver: false, servers: ['203.0.113.7'] })).status, 'warn');
  assert.equal(s.checkDns(dnsCtx({ encrypted: true })).status, 'ok');
  assert.equal(s.checkDns(dnsCtx({ servers: [] })).status, 'unknown');
  assert.equal(s.checkDns({ dns: null }).status, 'unknown');
});
