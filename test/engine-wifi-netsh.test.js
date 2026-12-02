'use strict';

// Localized netsh output. Fixtures in test/fixtures/netsh hold fake data only (ExampleNet,
// 02:00:00:xx:xx:xx locally administered MACs). Label sets: en, de, fr, es, it, ja, zh-CN follow
// real published Windows output; ru and tr come from existing parsers; pt-BR, nl, pl and ko labels
// are best-effort and exist to prove that the structural pass works without known labels.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const netsh = require('../engine/wifi-netsh');
const { decodeConsole, decodeCodePage, _internal: cpi } = require('../engine/codepage');

const DIR = path.join(__dirname, 'fixtures', 'netsh');
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'nl', 'pl', 'ru', 'tr', 'ja', 'zh-CN', 'ko'];
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');

for (const lang of LANGS) {
  test(`netsh interfaces (${lang}): every field is read, no language note`, () => {
    const { info, error } = netsh.interfaceInfo(read(`${lang}-interfaces.txt`));
    assert.equal(error, undefined);
    assert.equal(info.ssid, 'ExampleNet');
    assert.equal(info.bssid, '02:00:00:00:01:01');
    assert.equal(info.channel, 36);
    assert.equal(info.band, '5');
    assert.equal(info.signalPct, 82);
    assert.equal(info.rssi, -59);
    assert.equal(info.rssiSource, 'estimated');
    assert.equal(info.rxMbps, 866.7);
    assert.equal(info.txMbps, 433);
    assert.match(info.security, /^WPA2.*\(CCMP\)$/);
    assert.deepEqual(info.errors, []);
  });

  test(`netsh networks (${lang}): every access point with channel, band, signal`, () => {
    const { networks, skipped } = netsh.parseWinNetworksDetailed(read(`${lang}-networks.txt`));
    assert.equal(skipped, 0);
    assert.equal(networks.length, 4);
    const by = Object.fromEntries(networks.map((n) => [n.bssid, n]));
    assert.deepEqual(
      networks.map((n) => [n.ssid, n.bssid, n.channel, n.band, n.signalPct]),
      [
        ['ExampleNet', '02:00:00:00:01:01', 36, '5', 82],
        ['ExampleNet', '02:00:00:00:01:02', 6, '2.4', 64],
        ['Neighbour-A', '02:00:00:00:02:01', 11, '2.4', 40],
        ['Neighbour-B', '02:00:00:00:03:01', 149, '5', 25],
      ],
    );
    assert.match(by['02:00:00:00:01:01'].security, /^WPA2.*\(CCMP\)$/);
    assert.match(by['02:00:00:00:02:01'].security, /^WPA3/);
    assert.match(by['02:00:00:00:03:01'].security, /^Open \(/);
    assert.equal(by['02:00:00:00:03:01'].rssiSource, 'estimated');
  });
}

test('unknown language with the usual layout: structure still reads every field', () => {
  const text = [
    '',
    'Qqq 1 qqq:',
    '',
    '    Aaa        : Wi-Fi',
    '    Bbb        : Example Adapter',
    '    Ccc        : 00000000-0000-4000-8000-000000000001',
    '    Ddd        : 02:00:00:00:00:aa',
    '    Eee        : zzz',
    '    SSID       : ExampleNet',
    '    BSSID      : 02:00:00:00:01:01',
    '    Fff        : zzz',
    '    Ggg        : 802.11ac',
    '    Hhh        : WPA2-Zzz',
    '    Iii        : CCMP',
    '    Jjj        : zzz',
    '    Kkk        : 11',
    '    Lll (Mbps) : 144,4',
    '    Mmm (Mbps) : 72',
    '    Nnn        : 70 %',
    '    Ooo        : ExampleNet',
  ].join('\r\n');
  const { info } = netsh.interfaceInfo(text);
  assert.equal(info.channel, 11);
  assert.equal(info.band, '2.4');
  assert.equal(info.signalPct, 70);
  assert.equal(info.rxMbps, 144.4);
  assert.equal(info.txMbps, 72);
  assert.equal(info.security, 'WPA2-Zzz (CCMP)');
  assert.deepEqual(info.errors, []);
});

test('unknown language and unusual layout: nulls and a note, never a wrong value', () => {
  const text = [
    '    Aaa        : Wi-Fi',
    '    Ccc        : 00000000-0000-4000-8000-000000000001',
    '    Ddd        : 02:00:00:00:00:aa',
    '    SSID       : ExampleNet',
    '    Ppp        : 7 pct',
    '    Kkk        : 36 / 80',
    '    Hhh        : 802-11-zz',
  ].join('\r\n');
  const { info } = netsh.interfaceInfo(text);
  assert.equal(info.ssid, 'ExampleNet');
  assert.equal(info.channel, null);
  assert.equal(info.band, null);
  assert.equal(info.signalPct, null);
  assert.equal(info.rssi, null);
  assert.equal(info.rssiSource, null);
  assert.equal(info.security, null);
  assert.equal(info.rxMbps, null);
  assert.equal(info.errors.length, 1);
  assert.match(info.errors[0], /isn't fully supported.*channel, signal, security type, link speed/);
});

test('unknown language networks: unreadable channel is skipped and counted, not guessed', () => {
  const text = [
    'SSID 1 : ExampleNet',
    '    Xxx                     : zzz',
    '    Yyy                     : WPA2-Zzz',
    '    Zzz                     : CCMP',
    '    BSSID 1                 : 02:00:00:00:01:01',
    '         Qqq                : 50%',
    '         Rrr                : 802.11n',
    '         Sss                : ch. 6',
  ].join('\r\n');
  const { networks, skipped } = netsh.parseWinNetworksDetailed(text);
  assert.equal(networks.length, 0);
  assert.equal(skipped, 1);
  assert.match(netsh.skippedNote(skipped), /isn't fully supported.*1 access point was left out/);
  assert.equal(netsh.skippedNote(0), null);
});

test('a channel that contradicts the band is rejected', () => {
  const info = netsh.infoFromWinBlock({ ssid: 'ExampleNet', band: '2.4 GHz', channel: '36', signal: '50%', auth: 'WPA2-Personal', rx: '1', tx: '1' });
  assert.equal(info.channel, null);
  assert.equal(info.band, '2.4');
  assert.match(info.errors[0], /channel/);
});

test('Turkish-style "%85" and French-style "85 %" are both a percentage', () => {
  assert.equal(netsh._internal.pctValue('%85'), 85);
  assert.equal(netsh._internal.pctValue('85 %'), 85);
  assert.equal(netsh._internal.pctValue('85 %'), 85);
  assert.equal(netsh._internal.pctValue('850%'), null);
  assert.equal(netsh._internal.pctValue('85'), null);
});

test('localized "open" becomes Open; unknown words stay as reported', () => {
  assert.equal(netsh._internal.normalizeAuth('Offen'), 'Open');
  assert.equal(netsh._internal.normalizeAuth('WPA2-パーソナル'), 'WPA2-パーソナル');
  assert.equal(netsh._internal.normalizeAuth('Zzz'), 'Zzz');
});

test('no interface block: the error quotes what netsh said', () => {
  const r = netsh.interfaceInfo('Auf dem System ist keine Drahtlosschnittstelle vorhanden.\r\n');
  assert.equal(r.info, undefined);
  assert.match(r.error, /did not list a Wi-Fi interface.*keine Drahtlosschnittstelle/);
});

// ---------- OEM code pages ----------

for (const [file, cp] of [
  ['de-interfaces.cp850.bin', 850],
  ['pl-interfaces.cp852.bin', 852],
  ['tr-interfaces.cp857.bin', 857],
  ['ru-interfaces.cp866.bin', 866],
  ['ja-interfaces.cp932.bin', 932],
  ['zh-CN-interfaces.cp936.bin', 936],
]) {
  test(`OEM decoding: ${file} decodes with code page ${cp}`, () => {
    const buf = fs.readFileSync(path.join(DIR, file));
    const utf8Name = file.replace(/\.cp\d+\.bin$/, '.txt');
    assert.equal(decodeConsole(buf, cp), read(utf8Name));
    assert.equal(netsh.interfaceInfo(decodeConsole(buf, cp)).info.channel, 36);
  });
}

test('OEM decoding: UTF-8 wins when valid; unknown code page falls back to a guess', () => {
  assert.equal(decodeConsole(Buffer.from('Übertragungsrate', 'utf8'), 850), 'Übertragungsrate');
  assert.equal(decodeCodePage(Buffer.from([0x41]), 12345), null);
  // Without a known code page, Cyrillic cp866 bytes still read as Russian.
  const ru = fs.readFileSync(path.join(DIR, 'ru-interfaces.cp866.bin'));
  assert.match(decodeConsole(ru, null), /Сигнал/);
});

test('OEMCP is read from reg query output', () => {
  const out = '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage\r\n    OEMCP    REG_SZ    850\r\n';
  assert.equal(cpi.parseOemCp(out), 850);
  assert.equal(cpi.parseOemCp('garbage'), null);
});

// ---------- honesty: layouts where a structural guess would be wrong ----------

const iface = (lines) => ['    Aaa : Wi-Fi', '    Ccc : 00000000-0000-4000-8000-000000000001', '    Ddd : 02:00:00:00:00:aa', '    SSID : ExampleNet', ...lines].join('\r\n');

test('one rate missing: channel and the remaining rate are not mistaken for rx/tx', () => {
  const { info } = netsh.interfaceInfo(iface(['    Kkk : 36', '    Lll : 433', '    Nnn : 82%']));
  assert.equal(info.rxMbps, null);
  assert.equal(info.txMbps, null);
  assert.equal(info.channel, null);
  assert.match(info.errors[0], /link speed/);
});

test('an unknown numeric field between the rates and the signal leaves rates null', () => {
  const { info } = netsh.interfaceInfo(iface(['    Kkk : 36', '    Lll : 866.7', '    Mmm : 433', '    Xxx : 3', '    Nnn : 82%']));
  assert.equal(info.rxMbps, null);
  assert.equal(info.txMbps, null);
});

test('Windows 11 24H2 style extra text fields do not disturb a labelled read', () => {
  const text = iface([
    '    BSSID : 02:00:00:00:01:01', '    Band : 6 GHz', '    Channel : 5', '    Radio type : 802.11be',
    '    Authentication : WPA3-Personal', '    Cipher : CCMP', '    Connection mode : Auto Connect',
    '    Receive rate (Mbps) : 2402', '    Transmit rate (Mbps) : 1201', '    Signal : 90%',
    '    Profile : ExampleNet', '    QoS MSCS Configured : 0', '    QoS Map Configured : 0',
    '', '    Hosted network status : Not available',
  ]);
  const { info } = netsh.interfaceInfo(text);
  assert.deepEqual([info.band, info.channel, info.rxMbps, info.txMbps, info.signalPct], ['6', 5, 2402, 1201, 90]);
  assert.equal(info.security, 'WPA3-Personal (CCMP)');
});

test('disconnected adapter and multiple interfaces: the connected one wins, nothing leaks across', () => {
  const idle = ['    Aaa : Wi-Fi 2', '    Ccc : 00000000-0000-4000-8000-000000000002', '    Ddd : 02:00:00:00:00:ab', '    Eee : disconnected'].join('\r\n');
  const up = iface(['    BSSID : 02:00:00:00:01:01', '    Band : 5 GHz', '    Channel : 36', '    Signal : 70%']);
  const r = netsh.interfaceInfo(`${idle}\r\n\r\n${up}\r\n`);
  assert.equal(r.info.ssid, 'ExampleNet');
  assert.equal(r.info.channel, 36);
  const none = netsh.interfaceInfo(idle).info;
  assert.equal(none.ssid, null);
  assert.equal(none.channel, null);
  assert.equal(none.bssid, null);
});

test('security lines after the radio type need both lines; one stray line is not security', () => {
  const { info } = netsh.interfaceInfo(iface(['    Ggg : 802.11ax', '    Hhh : Auto Connect']));
  assert.equal(info.security, null);
});

test('no band line on an ax radio: a channel that is also a 6 GHz number gives band null', () => {
  const ax = netsh.infoFromWinBlock({ ssid: 'ExampleNet', channel: '149', radio: '802.11ax', signal: '50%', auth: 'WPA2-Personal', rx: '1', tx: '1' });
  assert.equal(ax.channel, 149);
  assert.equal(ax.band, null);
  const ac = netsh.infoFromWinBlock({ ssid: 'ExampleNet', channel: '149', radio: '802.11ac', signal: '50%', auth: 'WPA2-Personal', rx: '1', tx: '1' });
  assert.equal(ac.band, '5');
});

test('networks: extra direct integer lines or a four-line header are not guessed', () => {
  const text = [
    'SSID 1 : ExampleNet',
    '    Xxx : Infrastructure', '    Yyy : WPA2-Zzz', '    Zzz : CCMP', '    Www : Extra',
    '    BSSID 1 : 02:00:00:00:01:01',
    '         Qqq : 50%', '         Rrr : 802.11n', '         Sss : 3', '         Ttt : 6',
    '    BSSID 2 : 02:00:00:00:01:02',
    '         Qqq : 50%', '         Rrr : 802.11n', '         Sss : 6',
    'SSID 2 : ',
    '    Xxx : Infrastructure', '    Yyy : Open', '    Zzz : None',
    '    BSSID 1 : 02:00:00:00:02:01',
    '         Qqq : 20%',
  ].join('\r\n');
  const { networks, skipped } = netsh.parseWinNetworksDetailed(text);
  assert.equal(skipped, 2); // ambiguous channel; and a BSSID with no channel at all
  assert.equal(networks.length, 1);
  assert.equal(networks[0].channel, 6);
  assert.equal(networks[0].security, null);
});

test('hostile input is capped: huge or whitespace-heavy output parses quickly', () => {
  const t0 = Date.now();
  for (const text of [' '.repeat(2e5) + 'x', '  x' + ' '.repeat(2e5) + 'y', 'a '.repeat(1e5), 'SSID 1' + ' '.repeat(1e5) + 'x', ('    Aaa : 1\r\n').repeat(5e5)]) {
    netsh.interfaceInfo(text);
    netsh.parseWinNetworksDetailed(text);
  }
  assert.ok(Date.now() - t0 < 2000);
});
