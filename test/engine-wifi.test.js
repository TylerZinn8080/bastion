'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { _internal: w } = require('../engine/wifi');
const { _internal: dev } = require('../engine/devices');
const { _internal: s } = require('../engine/scan');
const engine = require('../engine');

test('signalReading: real dBm is measured, percentage is estimated, nothing is null', () => {
  assert.deepEqual(w.signalReading(-61, 80), { rssi: -61, rssiSource: 'measured' });
  assert.deepEqual(w.signalReading(null, 80), { rssi: -60, rssiSource: 'estimated' });
  assert.deepEqual(w.signalReading(null, null), { rssi: null, rssiSource: null });
  assert.deepEqual(w.signalReading(0, null), { rssi: null, rssiSource: null });
});

test('Windows netsh block: percentage gives an estimated rssi', () => {
  const info = w.infoFromWinBlock({ ssid: 'Home', signal: '90%', channel: '36', auth: 'WPA2-Personal' });
  assert.equal(info.signalPct, 90);
  assert.equal(info.rssi, -55);
  assert.equal(info.rssiSource, 'estimated');
});

test('Windows netsh block: an Rssi line is measured', () => {
  const info = w.infoFromWinBlock({ ssid: 'Home', signal: '90%', rssi: '-48', channel: '36' });
  assert.equal(info.rssi, -48);
  assert.equal(info.rssiSource, 'measured');
});

test('Windows netsh block: not connected -> rssi and rssiSource null', () => {
  const info = w.infoFromWinBlock({ signal: '90%' });
  assert.equal(info.rssi, null);
  assert.equal(info.rssiSource, null);
});

test('Windows survey networks carry rssiSource estimated', () => {
  const text = [
    'SSID 1 : Neighbour',
    '    Network type            : Infrastructure',
    '    Authentication          : WPA2-Personal',
    '    BSSID 1                 : aa:bb:cc:dd:ee:ff',
    '         Signal             : 70%',
    '         Band               : 2.4 GHz',
    '         Channel            : 6',
  ].join('\r\n');
  const nets = w.parseWinNetworks(text);
  assert.equal(nets.length, 1);
  assert.equal(nets[0].rssiSource, 'estimated');
  assert.equal(nets[0].rssi, -65);
});

test('empty Wi-Fi info from index.js has rssiSource null', () => {
  assert.equal(engine._internal.emptyWifiInfo([]).rssiSource, null);
});

test('sweepPlan notes a partial sweep', () => {
  assert.equal(dev.sweepPlan('192.168.1.4', 24).note, null);
  assert.equal(dev.sweepPlan('192.168.1.4', 28).note, null);
  assert.match(dev.sweepPlan('10.0.5.7', 16).note, /10\.0\.0\.0\/16.*only the 254 in 10\.0\.5\.0\/24/);
  assert.match(dev.sweepPlan('192.168.1.4', null).note, /could not be read.*192\.168\.1\.0\/24/);
});

test('unknown-devices check mentions a partial sweep', () => {
  const list = [{ ip: '10.0.5.9', vendor: 'Apple', randomizedMac: false, isGateway: false, isThisComputer: false }];
  list.errors = [];
  list.sweepNote = 'Only part of the network was checked.';
  const r = s.checkUnknownDevices({ devices: list });
  assert.equal(r.status, 'ok');
  assert.match(r.evidence, /Only part of the network was checked/);
});

test('mac-privacy: adapter read failure is unknown with the reason', () => {
  const r = s.checkMacPrivacy({ wifiAdapter: { connected: false, mac: null, randomized: null, errors: ['PowerShell timed out'] } });
  assert.equal(r.status, 'unknown');
  assert.match(r.evidence, /PowerShell timed out/);
});
