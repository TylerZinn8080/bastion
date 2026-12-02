'use strict';

// AI payload redaction (docs/CONTRACT.md "AI payload rules (binding)").
// Pure functions only: nothing here touches the network or an AI provider.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const prompt = require('../agents/prompt');

const SNAPSHOT = {
  takenAt: '2026-12-02T10:00:00.000Z',
  platform: 'darwin',
  overview: {
    hostname: 'LEV-PERSONAL-PC.local',
    local: { ip: '192.168.1.23', iface: 'en0', macRandomized: false },
    gateway: { ip: '192.168.1.1', vendor: 'TP-Link' },
    publicIp: '203.0.113.77',
    errors: [],
  },
  devices: {
    count: 4,
    list: [
      { ip: '192.168.1.1', mac: '00:11:22:33:44:55', vendor: 'TP-Link', randomizedMac: false, isGateway: true, isThisComputer: false, hostname: 'router.lan' },
      { ip: '192.168.1.40', mac: 'a4:83:e7:12:34:56', vendor: 'Apple', randomizedMac: false, isGateway: false, isThisComputer: false, hostname: "Lev's-iPhone" },
      { ip: '192.168.1.41', mac: '3a:11:22:33:44:66', vendor: null, randomizedMac: true, isGateway: false, isThisComputer: false, hostname: 'Ana' },
      { ip: '192.168.1.42', mac: '3a:11:22:33:44:77', vendor: null, randomizedMac: true, isGateway: false, isThisComputer: false, hostname: 'iPhone' },
    ],
  },
  wifi: { supported: true, ssid: 'Café Ünïcode', bssid: 'f0:9f:c2:aa:bb:cc', band: '5', channel: 36, errors: [] },
  survey: {
    supported: true,
    networks: [
      { ssid: 'Bob', bssid: '10:20:30:40:50:60', channel: 1, band: '2.4' },
      { ssid: 'NeighbourNet', bssid: null, channel: 6, band: '2.4' },
    ],
    congestion: [],
    current: { channel: 36, band: '5' },
    recommendation: null,
    errors: [],
  },
  scan: {
    score: 70,
    checks: [
      { id: 'upnp', title: 'UPnP', status: 'warn', severity: 'medium', evidence: 'Mapping for lev-personal-pc at fe80::a8bb:ccff:fedd:eeff from 203.000.113.077', fix: null },
    ],
    upnpMappings: [
      { protocol: 'TCP', externalPort: 443, internalClient: '192.168.1.40', internalPort: 443, description: 'NAS aabb.ccdd.eeff on 2001:db8:abcd:12:a8bb:ccff:fedd:eeff' },
    ],
    openPorts: [],
    errors: [],
  },
};

const redact = prompt.makeRedactor(SNAPSHOT);
const bare = prompt.makeRedactor(null);

describe('MAC addresses in every notation', () => {
  const cases = [
    ['colon', 'seen aa:bb:cc:dd:ee:ff today'],
    ['upper-case colon', 'seen AA:BB:CC:DD:EE:FF today'],
    ['dash', 'seen aa-bb-cc-dd-ee-ff today'],
    ['Cisco dotted', 'seen aabb.ccdd.eeff today'],
    ['HP dashed quads', 'seen aabb-ccdd-eeff today'],
    ['bare 12 hex', 'seen aabbccddeeff today'],
    ['bare 12 hex upper', 'seen AABBCCDDEEFF today'],
    ['bare 12 digits', 'seen 001122334455 today'],
    ['macOS arp without leading zeros', 'seen 0:11:2:33:4:5 today'],
    ['inside a hostname', 'seen esp-aabbccddeeff today'],
  ];
  for (const [name, input] of cases) {
    test(name, () => {
      const out = bare(input);
      assert.match(out, /^seen (esp-)?\[mac\] today$/, `got ${out}`);
      assert.match(out, /\[mac\]/);
      assert.doesNotMatch(out, /aa.?bb|AA.?BB|0011|0:11/);
    });
  }

  const untouched = [
    ['clock time', 'The scan ran at 12:30:45 and again at 10:00.'],
    ['version numbers', 'Firmware 1.2.3.4 and v10.15.7 are installed.'],
    ['hex colour in prose', 'The accent colour is #aabbcc on dark #112233.'],
    ['11-digit number', 'Ticket 12345678901 is open.'],
    ['13-digit timestamp', 'At 1733140000000 ms.'],
    ['git sha', 'Commit 3f2a9c1d4e5b6a7f8091a2b3c4d5e6f708192a3b built it.'],
    ['ordinary words', 'Decade-old facade, deaf beef cafe added.'],
    ['ratio', 'Mix it 1:2:3.'],
  ];
  for (const [name, input] of untouched) {
    test(`leaves ${name} alone`, () => assert.equal(bare(input), input));
  }
});

describe('IPv6 is cut to its /48', () => {
  test('EUI-64 link-local loses the interface identifier', () => {
    const out = bare('gateway fe80::a8bb:ccff:fedd:eeff%en0 answered');
    assert.equal(out, 'gateway fe80::/48 answered');
  });
  test('global address', () => {
    assert.equal(bare('dns 2001:db8:abcd:12:a8bb:ccff:fedd:eeff'), 'dns 2001:db8:abcd::/48');
  });
  test('compressed address keeps the right groups', () => {
    assert.equal(bare('host 2001:db8::abcd:1 ok'), 'host 2001:db8::/48 ok');
  });
  test('bracketed with port', () => {
    assert.equal(bare('http://[2001:db8:1:2::5]:8080/'), 'http://[2001:db8:1::/48]:8080/');
  });
  test('prefix notation', () => {
    assert.equal(bare('route 2001:db8:1:2::/64'), 'route 2001:db8:1::/48');
  });
  test('IPv4-mapped becomes plain IPv4 (private kept)', () => {
    assert.equal(bare('peer ::ffff:192.168.1.5.'), 'peer 192.168.1.5.');
  });
  test('loopback and unspecified are left alone', () => {
    assert.equal(bare('bound to :: and ::1'), 'bound to :: and ::1');
  });
  test('C++ scope operator is not an address', () => {
    assert.equal(bare('std::vector and Foo::bar'), 'std::vector and Foo::bar');
  });
  test('redaction is idempotent', () => {
    const once = bare('fe80::a8bb:ccff:fedd:eeff and 2001:db8::1 and aa:bb:cc:dd:ee:ff');
    assert.equal(bare(once), once);
  });
});

describe('maskPublicIp', () => {
  test('IPv4 keeps two octets', () => assert.equal(prompt.maskPublicIp('203.0.113.77'), '203.0.x.x'));
  test('IPv4 with leading zeros', () => assert.equal(prompt.maskPublicIp('203.000.113.077'), '203.0.x.x'));
  test('IPv4-mapped IPv6', () => assert.equal(prompt.maskPublicIp('::ffff:1.2.3.4'), '1.2.x.x'));
  test('compressed IPv6 (regression: was 2001:db8:abcd::/48)', () => assert.equal(prompt.maskPublicIp('2001:db8::abcd:1'), '2001:db8::/48'));
  test('full IPv6', () => assert.equal(prompt.maskPublicIp('2001:db8:85a3:0:0:8a2e:370:7334'), '2001:db8:85a3::/48'));
  test('garbage', () => assert.equal(prompt.maskPublicIp('not an ip'), 'masked'));
  test('empty', () => assert.equal(prompt.maskPublicIp(''), null));
  test('out-of-range octet is not an IPv4', () => assert.equal(prompt.maskPublicIp('300.1.1.1'), 'masked'));
});

describe('public IP in free text, any spelling', () => {
  const spellings = ['203.0.113.77', '203.000.113.077', '::ffff:203.0.113.77', '203-0-113-77.dyn.example.net', '77-113-0-203.rev.example.net'];
  for (const s of spellings) {
    test(s, () => {
      const out = redact(`WAN is ${s}`);
      assert.doesNotMatch(out, /113[.-]0*77|77-113/, out);
      assert.match(out, /203\.0\.x\.x/);
    });
  }
  test('other public addresses stay (they are remote servers)', () => {
    assert.equal(redact('talking to 1.1.1.1 and 203.0.113.78'), 'talking to 1.1.1.1 and 203.0.113.78');
  });
});

describe('names: hostnames, SSIDs, BSSIDs', () => {
  test('case-insensitive hostname', () => {
    assert.equal(redact('LEV-PERSONAL-PC and lev-personal-pc.local'), '[hostname] and [hostname]');
  });
  test('NFC normalisation: decomposed input still matches', () => {
    const decomposed = 'Café Ünïcode';
    assert.equal(redact(`on ${decomposed} now`), 'on [ssid] now');
  });
  test('SSID matched case-insensitively', () => {
    assert.equal(redact('café ünïcode is slow'), '[ssid] is slow');
  });
  test('zero-width characters do not hide a name', () => {
    assert.equal(redact('LEV-PERSONAL​-PC'), '[hostname]');
  });
  test('short SSID removed as a whole word only', () => {
    assert.equal(redact('Is Bob slow? Bobby and bobcat are fine.'), 'Is [ssid] slow? Bobby and bobcat are fine.');
  });
  test('short device name removed as a whole word', () => {
    assert.equal(redact('ana, Ana_5G and banana'), '[device-name], [device-name]_5G and banana');
  });
  test('device name that is only a generic device word is kept (no identity, keeps questions readable)', () => {
    assert.equal(redact('my iPhone and my router'), 'my iPhone and my router');
  });
  test('device name with punctuation removed wherever it appears', () => {
    assert.equal(redact("lev's-iphone.lan dropped"), '[device-name].lan dropped');
  });
  test('BSSID removed (MAC pass)', () => {
    assert.equal(redact('ap F0:9F:C2:AA:BB:CC'), 'ap [mac]');
  });
  test('ordinary sentence untouched', () => {
    const s = 'Why is my Wi-Fi slow at 12:30 on version 1.2.3? Colour #aabbcc.';
    assert.equal(redact(s), s);
  });
  test('single letters and common words are never treated as names', () => {
    const r = prompt.makeRedactor({ wifi: { ssid: 'a' }, devices: [{ hostname: 'my' }] });
    assert.equal(r('a question about my network'), 'a question about my network');
  });
});

describe('minimizeSnapshot', () => {
  const min = prompt.minimizeSnapshot(SNAPSHOT);
  const json = JSON.stringify(min);

  test('no raw identifiers anywhere in the payload', () => {
    for (const needle of [
      'LEV-PERSONAL', 'lev-personal', 'Lev', 'Café', 'Café', 'NeighbourNet', '"Bob"', 'Ana',
      'a4:83:e7', '00:11:22', 'f0:9f:c2', 'aabb.ccdd', 'a8bb:ccff', '203.0.113.77', '203.000.113.077', '113.077',
    ]) {
      assert.ok(!json.includes(needle), `payload contains ${needle}: ${json}`);
    }
  });
  test('public IP masked to two octets', () => assert.equal(min.overview.publicIp, '203.0.x.x'));
  test('UPnP description gets the full pattern pass', () => {
    assert.equal(min.scan.upnpMappings[0].description, 'NAS [mac] on 2001:db8:abcd::/48');
  });
  test('scan evidence scrubbed', () => {
    assert.equal(min.scan.checks[0].evidence, 'Mapping for [hostname] at fe80::/48 from 203.0.x.x');
  });
  test('device kind survives, name does not', () => {
    assert.deepEqual(min.devices.items.map((d) => d.kind), ['router', 'iphone', null, 'iphone']);
  });
  test('a name cut by truncation cannot leak a fragment', () => {
    const long = { ...SNAPSHOT, scan: { ...SNAPSHOT.scan, checks: [{ id: 'x', title: 'x'.repeat(230) + ' LEV-PERSONAL-PC', status: 'ok' }] } };
    const out = prompt.minimizeSnapshot(long);
    assert.doesNotMatch(out.scan.checks[0].title, /LEV|PERS/);
  });
});

describe('buildUserMessage scrubs the question', () => {
  test('typed question with names, MACs, IPv6 and public IP', () => {
    const q = "Is Lev's-iPhone (A4-83-E7-12-34-56) on café ünïcode safe? My IP is 203.0.113.77, router fe80::a8bb:ccff:fedd:eeff.";
    const msg = prompt.buildUserMessage(q, SNAPSHOT);
    const question = msg.split('Question from the user:\n')[1];
    assert.equal(question, 'Is [device-name] ([mac]) on [ssid] safe? My IP is 203.0.x.x, router fe80::/48.');
    for (const needle of ["Lev's", 'A4-83', 'café', '113.77', 'a8bb']) assert.ok(!msg.includes(needle), needle);
  });
  test('question without a snapshot still gets the pattern pass', () => {
    const msg = prompt.buildUserMessage('what is aabbccddeeff at 2001:db8::abcd:1?', null);
    assert.match(msg, /what is \[mac\] at 2001:db8::\/48\?$/);
  });
  test('ordinary question unchanged', () => {
    const msg = prompt.buildUserMessage('What should I fix first?', SNAPSHOT);
    assert.ok(msg.endsWith('Question from the user:\nWhat should I fix first?'));
  });
  test('question is capped after scrubbing', () => {
    const msg = prompt.buildUserMessage('x'.repeat(10000), null);
    assert.equal(msg.split('Question from the user:\n')[1].length, prompt.LIMITS.question);
  });
});

describe('expandIPv6', () => {
  test('rejects MACs and times', () => {
    assert.equal(prompt.expandIPv6('aa:bb:cc:dd:ee:ff'), null);
    assert.equal(prompt.expandIPv6('12:30:45'), null);
    assert.equal(prompt.expandIPv6('1::2::3'), null);
  });
  test('expands compressed forms', () => {
    assert.deepEqual(prompt.expandIPv6('2001:db8::1'), [0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
    assert.deepEqual(prompt.expandIPv6('::ffff:1.2.3.4'), [0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
  });
});

// ---------------------------------------------------------------- security review reproducers
// Each case below leaked through the first version of the redactor.

const REVIEW_SNAPSHOT = {
  overview: { publicIp: '203.0.113.119', hostname: 'Johns-MacBook-Pro.local' },
  wifi: { supported: true, ssid: 'My Wifi 5G', bssid: null },
  devices: [{ ip: '192.168.1.50', hostname: 'Johns-iPhone' }, { ip: '192.168.1.51', hostname: 'Casa-Rossi' }],
  survey: { networks: [{ ssid: 'Sonos' }, { ssid: "Rossi's WiFi" }, { ssid: 'Hue' }, { ssid: 'Straße' }] },
};
const rv = prompt.makeRedactor(REVIEW_SNAPSHOT);
const noLeak = (out, re) => assert.doesNotMatch(out, re, out);

describe('review HIGH 1: public IP inside PTR / ISP names and odd separators', () => {
  for (const t of [
    'ip-203-0-113-119.eu.isp.net', 'static-203-0-113-119.x', 'host.203.0.113.119.example.com', 'v4.203.0.113.119',
    '119.113.0.203.in-addr.arpa', '203,0,113,119', '203 . 0 . 113 . 119', '203_0_113_119',
    'as integer 3405803895', 'as hex 0xCB007177', 'octal 0313.0.0161.0167', '10.203.0.113.119.20',
  ]) {
    test(t, () => {
      const out = rv(t);
      noLeak(out, /113\D{1,3}119|119\D{1,3}113|3405803895|cb007177|0161/i);
      assert.match(out, /203\.0\.x\.x/);
    });
  }
  test('nearby addresses and ordinary numbers are untouched', () => {
    const t = '203.0.113.118, 10-0-113-119, page 1, 2, 3 of 4, call 3405803896';
    assert.equal(rv(t), t);
  });
});

describe('review HIGH 2: IPv6 transition prefixes embed the IPv4', () => {
  test('6to4 keeps only 2002::/16', () => assert.equal(bare('2002:cb00:7177::1'), '2002::/16'));
  test('6to4 short form', () => assert.equal(bare('2002:cb00:7177::'), '2002::/16'));
  test('Teredo keeps only 2001::/32', () => assert.equal(bare('2001:0:4136:e378:8000:63bf:3fff:fdd2'), '2001::/32'));
  test('NAT64 keeps only 64:ff9b::/96', () => assert.equal(bare('64:ff9b::cb00:7177'), '64:ff9b::/96'));
  test('NAT64 dotted', () => assert.equal(bare('64:ff9b::203.0.113.119'), '64:ff9b::/96'));
  test('maskPublicIp on 6to4', () => assert.equal(prompt.maskPublicIp('2002:cb00:7177::1'), '2002::/16'));
  test('ordinary global /48 unchanged behaviour', () => assert.equal(bare('2001:db8:1:2::1'), '2001:db8:1::/48'));
});

describe('review HIGH 3: names differing only in separators, quoting, spacing', () => {
  for (const [t, label] of [
    ["John's MacBook Pro", '[hostname]'],
    ['johnsmacbookpro', '[hostname]'],
    ['My\nWifi 5G', '[ssid]'],
    ['My_Wifi_5G', '[ssid]'],
    ['My%20Wifi%205G', '[ssid]'],
    ['My Wifi 5G', '[ssid]'],
    ['My  Wifi  5G', '[ssid]'],
    ['Casa-\nRossi', '[device-name]'],
    ['Rossi’s WiFi', '[ssid]'],
    ['Rossi\'s WiFi', '[ssid]'],
  ]) {
    test(JSON.stringify(t), () => assert.equal(rv(`x ${t} y`), `x ${label} y`));
  }
});

describe('review MEDIUM 4: owner tokens of a hostname', () => {
  for (const t of ['Johns', 'John', "John's phone", 'John’s laptop', 'JOHN']) {
    test(t, () => noLeak(rv(`ask ${t} now`), /john/i));
  }
  test('Rossi alone (from Casa-Rossi)', () => noLeak(rv('the Rossi family'), /rossi/i));
  test('generic tokens stay (MacBook, Pro, Casa, WiFi)', () => {
    assert.equal(rv('my MacBook Pro at casa on WiFi'), 'my MacBook Pro at casa on WiFi');
  });
  test('longer words containing the token stay', () => assert.equal(rv('Johnson and Johnstone'), 'Johnson and Johnstone'));
});

describe('review MEDIUM 5: no device-word exemption for SSIDs', () => {
  test('SSID Sonos', () => assert.equal(rv('my Sonos speaker'), 'my [ssid] speaker'));
  test('SSID Hue', () => assert.equal(rv('Hue lights'), '[ssid] lights'));
  test('hostname that is only a device word is still the kind, not a name', () => {
    const r = prompt.makeRedactor({ devices: [{ hostname: 'iPhone' }] });
    assert.equal(r('my iPhone'), 'my iPhone');
  });
  test('fixed fields are not mangled by an SSID that equals a status word', () => {
    const min = prompt.minimizeSnapshot({ wifi: { ssid: 'risk' }, scan: { checks: [{ id: 'x', title: 'X', status: 'risk', severity: 'high' }] } });
    assert.equal(min.scan.checks[0].status, 'risk');
  });
});

describe('review MEDIUM 6: no snapshot / odd publicIp', () => {
  test('question with no snapshot masks public IPv4, keeps private', () => {
    const msg = prompt.buildUserMessage('my IP is 81.2.69.160, router 192.168.1.1, CGNAT 100.64.1.2', null);
    assert.ok(msg.endsWith('my IP is 81.2.x.x, router 192.168.1.1, CGNAT 100.64.1.2'), msg);
  });
  test('snapshot without publicIp also masks public IPv4 in the question', () => {
    const msg = prompt.buildUserMessage('is 81.2.69.160 mine?', { overview: {} });
    assert.ok(msg.endsWith('is 81.2.x.x mine?'), msg);
  });
  test('publicIp with extras still parsed', () => {
    for (const ip of ['203.0.113.119 (ISP)', '203.0.113.119/32', ' 203.0.113.119\n']) {
      const r = prompt.makeRedactor({ overview: { publicIp: ip } });
      assert.equal(r('wan 203.0.113.119'), 'wan 203.0.x.x');
      assert.equal(prompt.maskPublicIp(ip), '203.0.x.x');
    }
  });
});

describe('review LOW: encodings of names', () => {
  test('fullwidth (NFKC)', () => noLeak(rv('Ｊｏｈｎｓ－ＭａｃＢｏｏｋ－Ｐｒｏ'), /john|ｊｏｈｎ/i));
  test('percent-encoded', () => noLeak(rv('name=Johns%2DMacBook%2DPro'), /john/i));
  test('\\u-escaped', () => noLeak(rv('"n":"Johns\\u002dMacBook\\u002dPro"'), /john/i));
  test('ß matches SS', () => assert.equal(rv('STRASSE and Straße'), '[ssid] and [ssid]'));
  test('punycode of a non-ASCII name', () => {
    const r = prompt.makeRedactor({ wifi: { ssid: 'Café-Müller' } });
    noLeak(r('host xn--caf-mller-d4a5s.local'), /xn--/);
  });
});

describe('review LOW: more MAC notations', () => {
  for (const t of ['aa bb cc dd ee ff', 'aa_bb_cc_dd_ee_ff', 'aa.bb.cc.dd.ee.ff', 'aabbcc-ddeeff', 'aabbcc:ddeeff', 'aa:bb-cc.dd ee_ff', '0xaabbccddeeff']) {
    test(t, () => assert.equal(bare(`mac ${t} end`), 'mac [mac] end'));
  }
  for (const t of ['At 2024-12-03T10:30:00.123Z', 'deaf beef cafe', 'v10.15.7 and 1.2.3.4.5', 'colours #aabbcc #ddeeff', '12:30:45']) {
    test(`no false positive: ${t}`, () => assert.equal(bare(t), t));
  }
});

// ---------------------------------------------------------------- final review: availability + LOWs

describe('final review HIGH 1: adversarial names cannot stall the main process', () => {
  const devs = (names) => ({ devices: names.map((hostname, i) => ({ ip: `192.168.1.${i % 250}`, hostname })) });
  const time = (fn) => { const a = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - a) / 1e6; };
  test('worst cases from the review finish in under 300 ms total', () => {
    const ev = Array.from({ length: 30 }, () => ({ id: 'x', title: 't', status: 'ok', evidence: 'b'.repeat(1000) }));
    const cases = [
      () => prompt.buildUserMessage('a'.repeat(10000), devs(Array.from({ length: 200 }, (_, i) => 'a-'.repeat(95) + i))),
      () => prompt.buildUserMessage('a '.repeat(5000), devs(Array.from({ length: 200 }, (_, i) => 'a%20'.repeat(47) + i))),
      () => prompt.buildUserMessage('hi', { ...devs(Array.from({ length: 500 }, (_, i) => 'b'.repeat(185) + i)), scan: { checks: ev } }),
      // names that really occur in the text, and near-misses that end in the same letter
      () => prompt.buildUserMessage('a'.repeat(10000), devs(Array.from({ length: 200 }, (_, i) => 'a'.repeat(100 + i)))),
      () => prompt.buildUserMessage('a'.repeat(10000), devs(Array.from({ length: 190 }, (_, k) => 'a'.repeat(k) + 'b' + 'a'.repeat(189 - k)))),
      () => prompt.buildUserMessage('ab '.repeat(3000), devs(Array.from({ length: 300 }, (_, i) => `ab-ab-ab-ab-ab-ab-ab-ab${i}`))),
      () => prompt.minimizeSnapshot({ ...devs(Array.from({ length: 500 }, (_, i) => `host${i}-name`)), scan: { checks: [{ id: 'x', title: 'x', status: 'ok', evidence: 'host1-name '.repeat(20000) }] } }),
    ];
    const total = cases.reduce((sum, fn) => sum + time(fn), 0);
    assert.ok(total < 300, `took ${total.toFixed(0)} ms`);
  });
  test('the question is cut to 8000 characters before redaction', () => {
    const msg = prompt.buildUserMessage('x'.repeat(50000), null);
    assert.equal(msg.split('Question from the user:\n')[1].length, prompt.LIMITS.question);
  });
  test('names are still found when the name list is huge', () => {
    const r = prompt.makeRedactor(devs([...Array.from({ length: 600 }, (_, i) => `filler-${i}-xyz`), 'Johns-iPhone']));
    assert.doesNotMatch(r('is Johns-iPhone ok'), /john/i);
  });
  test('over the time budget, text is withheld, never sent unchecked', () => {
    const red = require('../agents/redact');
    const helpers = { obj: (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null), arr: (v) => (Array.isArray(v) ? v : []), listOf: (v) => (Array.isArray(v) ? { rows: v } : null) };
    const r = red.makeRedactor({ devices: [{ hostname: 'Johns-iPhone' }] }, helpers, { budgetMs: -1 });
    assert.equal(r('Johns-iPhone at aa:bb:cc:dd:ee:ff'), red.WITHHELD);
    assert.equal(r.question('Johns-iPhone'), red.WITHHELD);
  });
});

describe('final review LOW 3: line breaks are separators', () => {
  test('public IPv4 split by a newline, no snapshot', () => {
    const msg = prompt.buildUserMessage('my ip 81.2.\n69.160 and dns 8.8.\n4.4', null);
    assert.doesNotMatch(msg, /69\.160|69\s*\.\s*160|8\.8\.\s*4\.4/);
  });
  test('known public IP split by a newline', () => assert.equal(rv('wan 203.0.\n113.119'), 'wan 203.0.x.x'));
  test('name wrapped mid-word', () => noLeak(rv('ask Joh\nns now'), /joh\s*ns/i));
  test('name wrapped with CRLF', () => noLeak(rv('Johns-Mac\r\nBook-Pro'), /john/i));
});

describe('final review LOW 5: masked IPv6 is not read as a MAC', () => {
  test('Google DNS IPv6', () => assert.equal(bare('dns 2001:4860:4860::8888'), 'dns 2001:4860:4860::/48'));
  test('three full groups kept', () => assert.equal(bare('2a00:1450:4001:80b::200e'), '2a00:1450:4001::/48'));
  test('placeholder characters in the input cannot inject anything', () => {
    assert.equal(bare('x 0 y aa:bb:cc:dd:ee:ff'), 'x 0 y [mac]');
  });
});
