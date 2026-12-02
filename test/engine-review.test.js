'use strict';

// Regression tests for the engine review pass. Loopback-only HTTP servers; nothing leaves the machine.

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const util = require('../engine/util');
const { _internal: u } = require('../engine/upnp');
const scan = require('../engine/scan');
const { _internal: dev } = require('../engine/devices');

const GW = '192.168.1.1';

function rawServer(reply) {
  return new Promise((resolve) => {
    const srv = net.createServer((sock) => {
      sock.on('error', () => {});
      sock.once('data', () => reply(sock));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}/` }));
  });
}

test('xml scanner keeps offsets with non-ASCII case mappings (Turkish İ)', () => {
  const xml = '<root><device><friendlyName>MODEM İSTANBUL İİİ</friendlyName><serviceList>' +
    '<service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service>' +
    '</serviceList></device></root>';
  assert.equal(util.xmlTag(xml, 'friendlyName'), 'MODEM İSTANBUL İİİ');
  assert.deepEqual(util.xmlBlocks(xml, 'service'), ['<serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL>']);
  assert.deepEqual(u.findWanServices(xml, 'http://192.168.1.1/d.xml'), [
    { type: 'urn:schemas-upnp-org:service:WANIPConnection:1', controlUrl: 'http://192.168.1.1/ctl/IPConn' },
  ]);
  assert.equal(util.xmlTag('<a>İ</a><b>x</b>', 'b'), 'x');
});

test('crashed check keeps its normal weight, so the score coverage shows the gap', () => {
  const crashed = scan._internal.failedCheck('tr069', new Error('boom'));
  assert.equal(crashed.status, 'unknown');
  assert.equal(crashed.severity, 'critical');
  assert.match(crashed.evidence, /boom/);
  for (const def of scan.CHECKS) assert.ok(scan.WEIGHTS[def.severity] > 0, def.id);
  const r = scan.scoreOf([{ id: 'ssh', title: 'ssh', status: 'ok', severity: 'low' }, crashed]);
  assert.equal(r.score, null);
  assert.equal(r.coverage.measuredWeightPct, 9);
});

test('unknown-devices: incomplete sweep with no devices is unknown, not ok', () => {
  const empty = [];
  empty.errors = ['The device sweep could not run.'];
  empty.sweepNote = 'The device sweep could not run.';
  const r = scan._internal.checkUnknownDevices({ devices: empty });
  assert.equal(r.status, 'unknown');
  assert.equal(r.severity, 'low');
  assert.match(r.evidence, /could not run/);
});

test('unknown-devices: sweepPlan note flows into the check evidence', () => {
  const note = dev.sweepPlan('10.0.5.7', 16).note;
  const list = [{ ip: '10.0.5.9', vendor: null, randomizedMac: true, isGateway: false, isThisComputer: false }];
  list.errors = [note];
  list.sweepNote = note;
  const r = scan._internal.checkUnknownDevices({ devices: list });
  assert.equal(r.status, 'warn');
  assert.ok(r.evidence.endsWith(note));
  const empty = [];
  empty.errors = [note];
  empty.sweepNote = note;
  assert.equal(scan._internal.checkUnknownDevices({ devices: empty }).status, 'unknown');
});

test('UPnP IGD on a device that is not the router is a warn about that device, not "your router"', () => {
  const r = scan._internal.checkUpnp({
    gw: GW,
    upnp: {
      found: true, igdIsRouter: false, igdHost: '192.168.1.50', manufacturer: 'Mesh', modelName: 'Node',
      location: 'http://192.168.1.50/d.xml', mappings: [], mappingsReadable: true, routerReason: 'it answered the UPnP search and offers no port-opening service.',
    },
  });
  assert.equal(r.status, 'warn');
  assert.match(r.evidence, /^A device at 192\.168\.1\.50 \(Mesh Node\)/);
  assert.match(r.evidence, /not your router/);
  assert.match(r.evidence, /For the router itself \(192\.168\.1\.1\)/);
  assert.doesNotMatch(r.title, /your router/i);
});

test('UPnP incomplete mapping list is mentioned', () => {
  const r = scan._internal.checkUpnp({
    gw: GW,
    upnp: { found: true, igdIsRouter: true, location: 'http://192.168.1.1/d.xml', mappings: [], mappingsReadable: true, mappingsIncomplete: true },
  });
  assert.match(r.evidence, /may be incomplete/);
});

test('locationAllowed: only the answering device may be fetched', () => {
  const ok = (loc, from) => u.locationAllowed(loc, { gatewayIp: GW, from }).ok;
  assert.equal(ok('http://192.168.1.1/d.xml', '192.168.1.1'), true);
  assert.equal(ok('http://192.168.1.1/d.xml', '192.168.1.66'), false); // a LAN host pointing at the router
  assert.equal(ok('http://192.168.1.66/d.xml', '192.168.1.66'), true);
  assert.equal(ok('http://192.168.1.66/d.xml', null), false);
  assert.equal(ok('http://10.0.0.1/d.xml', '192.168.1.1'), false);
});

test('httpRequest: lenient retry only for a strict parse error from a LAN host', async () => {
  const { srv, url } = await rawServer((s) => s.end('HTTP/1.1 200 OK\r\nX-Bad: a\x01b\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'));
  try {
    const strict = await util._internal.httpOnce(url, {}, false);
    assert.equal(strict.status, 0);
    assert.equal(strict.parseError, true);
    const lenient = await util._internal.httpOnce(url, {}, true);
    assert.equal(lenient.status, 200);
    assert.equal(lenient.body, 'ok');
    // 127.0.0.1 is not a LAN host, so httpRequest does not retry leniently.
    assert.equal(strict.lanHost, false);
    assert.equal((await util.httpRequest(url, {})).status, 0);
  } finally {
    srv.close();
  }
  assert.equal(util._internal.wantsLenientRetry({ parseError: true, lanHost: true }), true);
  assert.equal(util._internal.wantsLenientRetry({ parseError: true, lanHost: true }, { allowLenient: false }), false);
  assert.equal(util._internal.wantsLenientRetry({ parseError: true, lanHost: false }), false);
  assert.equal(util._internal.wantsLenientRetry({ parseError: false, lanHost: true }), false);
});

test('httpRequest: body over maxBytes is cut and marked truncated', async () => {
  const big = 'x'.repeat(300 * 1024);
  const { srv, url } = await rawServer((s) => s.end(`HTTP/1.1 200 OK\r\nContent-Length: ${big.length}\r\nConnection: close\r\n\r\n${big}`));
  try {
    const r = await util.httpRequest(url, { maxBytes: u.MAX_BODY });
    assert.equal(r.status, 200);
    assert.equal(r.truncated, true);
    assert.equal(r.body.length, u.MAX_BODY);
  } finally {
    srv.close();
  }
});

test('httpRequest: privateOnly refuses non-LAN hosts without connecting', async () => {
  for (const url of ['http://127.0.0.1/', 'http://169.254.169.254/', 'http://8.8.8.8/']) {
    const r = await util.httpRequest(url, { privateOnly: true });
    assert.equal(r.status, 0);
    assert.match(r.error, /Refused/);
  }
});
