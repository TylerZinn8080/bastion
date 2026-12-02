'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { _internal: u } = require('../engine/upnp');
const { _internal: scanInternal } = require('../engine/scan');

const GW = '192.168.1.1';

test('classify: socket failure is unknown, never ok', () => {
  const r = u.classifyUpnp({ socketFailed: true, gatewayIp: GW, sendErrors: ['bind EACCES'] });
  assert.equal(r.outcome, 'unknown');
  assert.match(r.reason, /socket/);
  assert.match(r.reason, /EACCES/);
});

test('classify: no reply at all is unknown with possible causes', () => {
  const r = u.classifyUpnp({ responses: [], gatewayIp: GW });
  assert.equal(r.outcome, 'unknown');
  assert.match(r.reason, /Nothing on your network answered/);
  assert.match(r.reason, /multicast/);
  assert.match(r.reason, /client isolation/);
  assert.match(r.reason, /firewall/);
});

test('classify: other devices answered but not the router is unknown', () => {
  const r = u.classifyUpnp({ responses: [{ from: '192.168.1.20', st: 'upnp:rootdevice', usn: '' }], gatewayIp: GW });
  assert.equal(r.outcome, 'unknown');
  assert.match(r.reason, /1 other device/);
});

test('classify: router answered, no IGD advertised, descriptions read -> no-igd (ok)', () => {
  const r = u.classifyUpnp({
    responses: [{ from: GW, st: 'upnp:rootdevice', usn: 'uuid:x::upnp:rootdevice' }],
    gatewayIp: GW,
    gatewayDescriptions: { read: 1, failed: 0 },
  });
  assert.equal(r.outcome, 'no-igd');
});

test('classify: router advertised IGD but description unreadable is unknown', () => {
  const r = u.classifyUpnp({
    responses: [{ from: GW, st: 'urn:schemas-upnp-org:device:InternetGatewayDevice:1', usn: '' }],
    gatewayIp: GW,
    gatewayDescriptions: { read: 0, failed: 1 },
  });
  assert.equal(r.outcome, 'unknown');
});

test('classify: router answered but its description failed is unknown', () => {
  const r = u.classifyUpnp({
    responses: [{ from: GW, st: 'upnp:rootdevice', usn: '' }],
    gatewayIp: GW,
    gatewayDescriptions: { read: 0, failed: 1 },
  });
  assert.equal(r.outcome, 'unknown');
});

test('classify: unknown gateway is unknown', () => {
  assert.equal(u.classifyUpnp({ responses: [{ from: GW, st: '', usn: '' }], gatewayIp: null }).outcome, 'unknown');
});

test('classify: IGD found wins', () => {
  assert.equal(u.classifyUpnp({ igdFound: true }).outcome, 'igd');
});

test('LOCATION allow-list', () => {
  const ok = (loc, from = GW) => u.locationAllowed(loc, { gatewayIp: GW, from }).ok;
  assert.equal(ok('http://192.168.1.1:5000/rootDesc.xml'), true);
  assert.equal(ok('http://192.168.1.20/desc.xml', '192.168.1.20'), true); // the responder itself
  assert.equal(ok('http://192.168.1.1/desc.xml', '192.168.1.20'), false); // responder pointing at the router
  assert.equal(ok('http://192.168.1.30/desc.xml', '192.168.1.20'), false); // third host
  assert.equal(ok('https://192.168.1.1/desc.xml'), false);
  assert.equal(ok('http://169.254.169.254/latest/meta-data', '169.254.169.254'), false);
  assert.equal(ok('http://8.8.8.8/x', '8.8.8.8'), false);
  assert.equal(ok('http://example.com/x'), false);
  assert.equal(ok('http://user:pw@192.168.1.1/x'), false);
  assert.equal(ok('ftp://192.168.1.1/x'), false);
  assert.equal(ok('not a url'), false);
  assert.equal(ok('http://127.0.0.1/x', '127.0.0.1'), false);
  assert.equal(u.locationAllowed('http://[fd00::1]/d.xml', { gatewayIp: GW, from: 'fd00::1' }).ok, true);
  assert.equal(u.locationAllowed('http://[fe80::1]/d.xml', { gatewayIp: GW, from: 'fe80::1' }).ok, false);
});

test('SOAP service type validation', () => {
  assert.equal(u.isValidServiceType('urn:schemas-upnp-org:service:WANIPConnection:1'), true);
  assert.equal(u.isValidServiceType('urn:schemas-upnp-org:service:WANPPPConnection:1'), true);
  assert.equal(u.isValidServiceType('urn:x"><evil/>'), false);
  assert.equal(u.isValidServiceType('urn:a\r\nX-Injected: 1'), false);
  assert.equal(u.isValidServiceType('urn:a b'), false);
  assert.equal(u.isValidServiceType('http://x'), false);
  assert.equal(u.isValidServiceType(''), false);
  assert.equal(u.isValidServiceType(null), false);
});

test('findWanServices drops injected types and off-host control URLs', () => {
  const xml = `<root><device><serviceList>
    <service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service>
    <service><serviceType>urn:schemas-upnp-org:service:WANPPPConnection:1"&gt;x</serviceType><controlURL>/ctl/PPP</controlURL></service>
    <service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:2</serviceType><controlURL>http://10.0.0.9/ctl</controlURL></service>
  </serviceList></device></root>`;
  const out = u.findWanServices(xml, 'http://192.168.1.1:5000/rootDesc.xml');
  assert.deepEqual(out, [{ type: 'urn:schemas-upnp-org:service:WANIPConnection:1', controlUrl: 'http://192.168.1.1:5000/ctl/IPConn' }]);
});

test('disabled mappings are parsed as enabled:false', () => {
  assert.equal(u.mappingFromEntry('<NewExternalPort>80</NewExternalPort><NewEnabled>0</NewEnabled>').enabled, false);
  assert.equal(u.mappingFromEntry('<NewExternalPort>80</NewExternalPort><NewEnabled>false</NewEnabled>').enabled, false);
  assert.equal(u.mappingFromEntry('<NewExternalPort>80</NewExternalPort><NewEnabled>1</NewEnabled>').enabled, true);
});

const base = { found: true, manufacturer: 'Acme', modelName: 'R1', location: 'http://192.168.1.1/d.xml', mappingsReadable: true, mappingsProblem: null };
const map = (port, enabled) => ({ protocol: 'TCP', externalPort: port, internalClient: '192.168.1.5', internalPort: port, description: '', enabled });

test('upnp check: disabled mappings are not counted as open', () => {
  const r = scanInternal.checkUpnp({ gw: GW, upnp: { ...base, mappings: [map(80, false)] } });
  assert.equal(r.status, 'warn');
  assert.equal(r.severity, 'medium');
  assert.match(r.evidence, /No ports are open/);
  assert.match(r.evidence, /switched off/);
  const r2 = scanInternal.checkUpnp({ gw: GW, upnp: { ...base, mappings: [map(80, false), map(443, true)] } });
  assert.match(r2.evidence, /currently has 1 port opened/);
});

test('upnp check: ok only on no-igd, unknown otherwise', () => {
  assert.equal(scanInternal.checkUpnp({ gw: GW, upnp: { found: false, outcome: 'no-igd', mappings: [] } }).status, 'ok');
  const r = scanInternal.checkUpnp({ gw: GW, upnp: { found: false, outcome: 'unknown', unknownReason: 'Nothing answered.', mappings: [] } });
  assert.equal(r.status, 'unknown');
  assert.equal(r.evidence, 'Nothing answered.');
  assert.equal(scanInternal.checkUpnp({ gw: GW, upnp: null }).status, 'unknown');
});
