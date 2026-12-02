'use strict';

// Redaction for everything that leaves the computer for an AI provider or CLI.
// Spec: docs/CONTRACT.md "AI payload rules (binding)". Pure functions, no I/O.
//
// Order of one pass (makeRedactor):
//   1. normalizeText: percent- and \uXXXX-decoding, NFKC, invisible characters
//      removed, control characters / odd spaces made plain.
//   2. IPv6 cut to /48 (special prefixes to their prefix only, IPv4-mapped to IPv4).
//   3. The public IPv4 in any spelling (separators, reversed, integer, hex,
//      octal); with no known public IP, the question masks every public IPv4.
//   4. MACs in every notation.
//   5. Collected names (hostnames, SSIDs, BSSIDs), separator-insensitive, then
//      owner tokens of those names ("Johns" from "Johns-iPhone") as whole words.

const { domainToASCII } = require('node:url');

// Generic device-type words. prompt.js reduces a hostname to one of these.
const DEVICE_WORDS = [
  'iphone', 'ipad', 'ipod', 'macbook', 'imac', 'mac-mini', 'appletv', 'apple-tv', 'homepod', 'watch',
  'android', 'galaxy', 'pixel', 'oneplus', 'xiaomi', 'redmi', 'huawei', 'honor', 'oppo', 'vivo', 'nokia', 'motorola',
  'windows', 'desktop', 'laptop', 'thinkpad', 'surface', 'chromebook', 'linux', 'ubuntu', 'raspberrypi', 'raspberry',
  'tv', 'smarttv', 'bravia', 'roku', 'chromecast', 'firetv', 'fire-tv', 'shield', 'xbox', 'playstation', 'ps4', 'ps5', 'nintendo', 'switch',
  'echo', 'alexa', 'google-home', 'nest', 'sonos', 'speaker',
  'printer', 'epson', 'brother', 'canon', 'hp', 'scanner',
  'camera', 'cam', 'ipcam', 'doorbell', 'ring', 'nvr', 'dvr',
  'esp', 'esp32', 'esp8266', 'tasmota', 'shelly', 'tuya', 'smartplug', 'plug', 'bulb', 'hue', 'thermostat', 'vacuum', 'roomba',
  'nas', 'synology', 'qnap', 'router', 'repeater', 'extender', 'mesh', 'ap',
];
const DEVICE_KEYS = new Set(DEVICE_WORDS.map((w) => w.replace(/-/g, '')));

// Function words that cannot identify anyone. A name that is exactly one of
// these (or one character) is not removed: it would wreck every sentence.
const TOO_COMMON = new Set([
  'a', 'i', 'am', 'an', 'as', 'at', 'be', 'by', 'do', 'he', 'if', 'in', 'is', 'it', 'me', 'my', 'no', 'of',
  'on', 'or', 'so', 'to', 'up', 'us', 'we', 'and', 'are', 'but', 'for', 'its', 'not', 'our', 'the', 'was', 'you',
]);

// Parts of hostnames / Wi-Fi names that say nothing about the owner. Only used
// to decide which single tokens are removed on their own (owner tokens); the
// full name is always removed.
const GENERIC_TOKENS = new Set([
  'local', 'lan', 'home', 'localdomain', 'domain', 'pro', 'max', 'mini', 'air', 'plus', 'ultra', 'lite', 'personal',
  'phone', 'tablet', 'office', 'kitchen', 'living', 'room', 'bedroom', 'guest', 'wifi', 'wlan', 'net', 'network',
  'internet', 'casa', 'haus', 'maison', 'box', 'fritz', 'fritzbox', 'speedport', 'vodafone', 'telekom', 'orange',
  'livebox', 'freebox', 'sky', 'virgin', 'xfinity', 'spectrum', 'att', 'starlink', 'eero', 'google', 'fios', 'verizon',
  'netgear', 'linksys', 'asus', 'dlink', 'tplink', 'link', 'ghz', 'new', 'old', 'main', 'upstairs', 'downstairs',
  'family', 'free', 'public', 'private', 'secure', 'hotspot', 'mobile', 'iot', 'work', 'book', 'mac', 'apple',
  'samsung', 'sony', 'amazon', 'kindle', 'studio', 'server', 'computer', 'notebook', 'station', 'base', 'hub', 'bridge',
]);

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORD = '[\\p{L}\\p{N}\\p{M}]';
// Separators people put between the words of a name (or drop entirely).
const SEP_CHARS = "\\s\\-_.'’‘`´+·";
const SEP = `(?:[${SEP_CHARS}]|%20)*`;
const SEP_SPLIT_RE = new RegExp(`[${SEP_CHARS}]+`, 'u');
const SEP_ALL_RE = new RegExp(`[${SEP_CHARS}]+|%20`, 'gu');

// ---------------------------------------------------------------- text

const INVISIBLE_RE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;

function decodeEscapes(s) {
  let v = s.replace(/(?:%[0-9a-f]{2})+/gi, (m) => {
    try { return decodeURIComponent(m); } catch { return m; }
  });
  v = v.replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return v;
}

// Plain text the patterns can rely on: decoded, NFKC (fullwidth -> ASCII),
// no invisible characters, control characters and odd spaces made plain.
// Newlines are kept (watch-mode lists use them).
function normalizeText(text) {
  return decodeEscapes(String(text))
    .normalize('NFKC')
    .replace(INVISIBLE_RE, '')
    .replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[^\S\n\t ]/gu, ' ');
}

// Comparison key: case-folded, separators dropped.
const canon = (s) => normalizeText(s).toLowerCase().replace(/ß/g, 'ss').replace(SEP_ALL_RE, '');

// ---------------------------------------------------------------- IP

function octet(str) {
  const vals = [];
  const d = parseInt(str, 10);
  if (str.length <= 3 && d <= 255) vals.push(d);
  if (/^0[0-7]+$/.test(str)) {
    const o = parseInt(str, 8);
    if (o <= 255) vals.push(o);
  }
  return vals;
}

function parseIPv4(text) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(text).trim());
  if (!m) return null;
  const o = m.slice(1).map((x) => parseInt(x, 10));
  return o.every((x) => x <= 255) ? o : null;
}

// Any IPv6 spelling (compressed, zone, prefix, brackets, dotted tail) -> 8 numbers or null.
function expandIPv6(text) {
  let s = String(text).trim().toLowerCase().replace(/^\[|\]$/g, '');
  s = s.split('/')[0].split('%')[0];
  if (!s.includes(':')) return null;
  const v4 = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const o = parseIPv4(v4[2]);
    if (!o) return null;
    s = `${v4[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const part = (p) => (p === '' ? [] : p.split(':'));
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  if (![...head, ...tail].every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  let groups;
  if (halves.length === 1) {
    if (head.length !== 8) return null;
    groups = head;
  } else {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...new Array(missing).fill('0'), ...tail];
  }
  return groups.map((g) => parseInt(g, 16));
}

// ::ffff:a.b.c.d (mapped) or ::a.b.c.d (compatible, only when written dotted).
function embeddedIPv4(groups, dotted) {
  if (!groups || !groups.slice(0, 5).every((g) => g === 0)) return null;
  const mapped = groups[5] === 0xffff;
  const compat = dotted && groups[5] === 0 && groups[6] !== 0;
  if (!mapped && !compat) return null;
  return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255];
}

const maskV4 = (o) => `${o[0]}.${o[1]}.x.x`;

// IPv6 reduced to /48; transition prefixes that embed an IPv4 keep only the prefix.
function maskV6(groups) {
  if (groups[0] === 0x2002) return '2002::/16'; // 6to4: next 32 bits are the IPv4
  if (groups[0] === 0x2001 && groups[1] === 0) return '2001::/32'; // Teredo
  if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0)) return '64:ff9b::/96'; // NAT64
  const head = groups.slice(0, 3);
  while (head.length && head[head.length - 1] === 0) head.pop();
  return `${head.map((g) => g.toString(16)).join(':')}::/48`;
}

const IPV6_CANDIDATE_RE = /(?<![0-9a-z:.])(?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{1,4})?(?:%[0-9a-z_.-]+)?(?:\/\d{1,3})?(?![0-9a-z:]|\.\d)/gi;
// Dots may have whitespace (also line breaks) around them: "8.8.\n4.4".
const IPV4_STRICT_RE = /(?<!\d)(\d{1,3})\s*\.\s*(\d{1,3})\s*\.\s*(\d{1,3})\s*\.\s*(\d{1,3})(?![0-9]|\.\d)/g;

// The public IP as stored may carry extras ("203.0.113.9 (ISP)", "/32").
function parsePublicV4(value) {
  if (typeof value !== 'string') return null;
  const s = normalizeText(value);
  const m = /(?<!\d)\d{1,3}(?:\.\d{1,3}){3}(?!\d)/.exec(s);
  if (m) {
    const o = parseIPv4(m[0]);
    if (o) return o;
  }
  for (const c of s.match(IPV6_CANDIDATE_RE) || []) {
    const v4 = embeddedIPv4(expandIPv6(c), c.includes('.'));
    if (v4) return v4;
  }
  return null;
}

function maskPublicIp(ip) {
  if (typeof ip !== 'string' || !ip.trim()) return null;
  const v4 = parsePublicV4(ip);
  if (v4) return maskV4(v4);
  for (const c of normalizeText(ip).match(IPV6_CANDIDATE_RE) || []) {
    const g = expandIPv6(c);
    if (g) return maskV6(g);
  }
  return 'masked';
}

// Not private, loopback, link-local, CGNAT, documentation, benchmark or multicast.
function isPublicV4([a, b, c]) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function replaceSpans(s, spans, text) {
  if (!spans.length) return s;
  spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  let out = '';
  let at = 0;
  for (const [a, b] of spans) {
    if (a < at) continue;
    out += s.slice(at, a) + text;
    at = b;
  }
  return out + s.slice(at);
}

// Every spelling of the known public IPv4: four digit runs joined by up to
// three non-alphanumeric characters (". ", "-", ",", " . "), forward or
// reversed (in-addr.arpa), octets decimal or octal; the 32-bit integer in
// decimal or hex. Overlapping candidates are all checked.
function maskKnownV4(s, pub) {
  const spans = [];
  const runs = [...s.matchAll(/\d+/g)].map((m) => ({ a: m.index, b: m.index + m[0].length, v: octet(m[0]), t: m[0] }));
  const gapOk = (x, y) => /^[^\p{L}\p{N}]{1,3}$/u.test(s.slice(x.b, y.a)); // newlines count as separators
  const fits = (four, order) => four.every((r, k) => r.v.includes(order[k]));
  const rev = [...pub].reverse();
  for (let i = 0; i + 3 < runs.length; i += 1) {
    const four = runs.slice(i, i + 4);
    if (!gapOk(four[0], four[1]) || !gapOk(four[1], four[2]) || !gapOk(four[2], four[3])) continue;
    if (fits(four, pub) || fits(four, rev)) spans.push([four[0].a, four[3].b]);
  }
  const int = ((pub[0] * 256 + pub[1]) * 256 + pub[2]) * 256 + pub[3];
  for (const r of runs) if (r.t.replace(/^0+/, '') === String(int)) spans.push([r.a, r.b]);
  for (const m of s.matchAll(/0x0*([0-9a-f]{1,8})(?![0-9a-z])/gi)) {
    if (parseInt(m[1], 16) === int) spans.push([m.index, m.index + m[0].length]);
  }
  return replaceSpans(s, spans, maskV4(pub));
}

const maskAnyPublicV4 = (s) => s.replace(IPV4_STRICT_RE, (m, ...o) => {
  const v = o.slice(0, 4).map((x) => parseInt(x, 10));
  return v.every((x) => x <= 255) && isPublicV4(v) ? maskV4(v) : m;
});

// ---------------------------------------------------------------- MAC

// Hex runs must not touch other letters/digits, so hashes, IDs and words stay.
const MAC_RES = [
  // six pairs with any single separator, also mixed: aa:bb-cc.dd ee_ff
  /(?<![0-9a-z])[0-9a-f]{2}(?:[:\-._ ][0-9a-f]{2}){5}(?![0-9a-z])/gi,
  // macOS arp drops leading zeros: 0:11:2:33:4:5
  /(?<![0-9a-f:])[0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5}(?![0-9a-f:])/gi,
  // three quads: aabb.ccdd.eeff (Cisco), aabb-ccdd-eeff (HP). No space
  // separator here: "deaf beef cafe" is prose.
  /(?<![0-9a-z.:-])[0-9a-f]{4}[.\-:_][0-9a-f]{4}[.\-:_][0-9a-f]{4}(?![0-9a-z]|[.:-][0-9a-f])/gi,
  // two halves: aabbcc-ddeeff, aabbcc:ddeeff
  /(?<![0-9a-z.:-])[0-9a-f]{6}[.\-:_][0-9a-f]{6}(?![0-9a-z]|[.:-][0-9a-f])/gi,
  // bare 12 hex, optionally 0x-prefixed
  /(?<![0-9a-z])(?:0x)?[0-9a-f]{12}(?![0-9a-z])/gi,
];

// ---------------------------------------------------------------- patterns pass

// `publicV4`: parsed public IPv4 or null. `anyPublic`: mask every public IPv4
// (used for the question when the public IP is not known).
// Masked IPv6 prefixes are parked behind private-use placeholders while the
// MAC pass runs, so "2001:4860:4860::/48" is not read as a MAC quad.
const SHIELD_RE = /\ue000(\d+)\ue001/g;

function redactPatterns(text, publicV4, { anyPublic = false } = {}) {
  let s = normalizeText(text).replace(/[\ue000\ue001]/g, '');
  const shielded = [];
  s = s.replace(IPV6_CANDIDATE_RE, (m) => {
    const g = expandIPv6(m);
    if (!g) return m;
    const v4 = embeddedIPv4(g, m.includes('.'));
    if (v4) return v4.join('.');
    if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return m; // "::" and "::1" identify nothing
    shielded.push(maskV6(g));
    return `\ue000${shielded.length - 1}\ue001`;
  });
  if (publicV4) s = maskKnownV4(s, publicV4);
  else if (anyPublic) s = maskAnyPublicV4(s);
  for (const re of MAC_RES) s = s.replace(re, '[mac]');
  return s.replace(SHIELD_RE, (_, i) => shielded[Number(i)]);
}

// ---------------------------------------------------------------- names

const tokensOf = (name) => name.split(SEP_SPLIT_RE).filter(Boolean);

// Limits that keep matching cheap however a LAN device names itself
// (a device controls its own hostname). Names over these limits, or past the
// first FLEX_NAMES_MAX names, are matched as literal text only.
const NAME_MAX_CHARS = 64;
const NAME_MAX_TOKENS = 8;
const FLEX_NAMES_MAX = 300;
const OWNER_TOKENS_MAX = 300;
// Total time one redactor may spend on names. Past it, remaining text is
// withheld rather than sent unchecked.
const BUDGET_MS = 1500;
const WITHHELD = '[withheld: too much text to check for private names]';

// Letter-by-letter units of a token joined by an optional line break, so a
// name wrapped mid-word ("Joh\nns") still matches.
function unitsPattern(low) {
  const units = [];
  for (let i = 0; i < low.length; i += 1) {
    if (low[i] === 's' && low[i + 1] === 's') { units.push('(?:ss|ß)'); i += 1; } else units.push(escapeRe(low[i]));
  }
  return units;
}

function tokenPattern(tok) {
  const low = tok.toLowerCase().replace(/ß/g, 'ss');
  const units = unitsPattern(low);
  if (/^\p{L}{3,}s$/u.test(low) && !low.endsWith('ss')) units[units.length - 1] = "['’]?s"; // Johns ~ John's
  return units.join('\\n?');
}

// Separator-insensitive pattern for a whole name. A single short plain word
// (letters only, under 6 characters) matches as a whole word only, so SSID
// "Bob" does not eat "Bobby" and "Test" does not turn "latest" into "la[ssid]".
// `flexible: false` (or a name over the limits) gives a literal pattern.
function namePattern(name, flexible = true) {
  const toks = tokensOf(name);
  if (!toks.length) return null;
  if (!flexible || name.length > NAME_MAX_CHARS || toks.length > NAME_MAX_TOKENS) return escapeRe(name);
  const body = toks.map(tokenPattern).join(SEP);
  const whole = toks.length === 1 && name.length < 6 && /^\p{L}+$/u.test(name);
  return whole ? `(?<!${WORD})${body}(?!${WORD})` : body;
}

const ownerPattern = (base) => `(?<!${WORD})${unitsPattern(base).join('\\n?')}(?:['’]?s)?(?!${WORD})`;

// Collects { full: Map, owner: Map } of canon -> { canon, label, pattern }.
function collectNames(snapshot, { obj, arr, listOf }) {
  const full = new Map();
  const owner = new Map();
  const put = (map, key, label, pattern) => {
    if (key && pattern && !map.has(key)) map.set(key, { canon: key, label, pattern });
  };
  const addOwnerTokens = (v, label) => {
    for (const tok of tokensOf(v)) {
      const low = tok.toLowerCase();
      if (!/^\p{L}{3,}$/u.test(low)) continue;
      const base = low.length >= 4 && low.endsWith('s') && !low.endsWith('ss') ? low.slice(0, -1) : low;
      if ([low, base].some((w) => TOO_COMMON.has(w) || GENERIC_TOKENS.has(w) || DEVICE_KEYS.has(w))) continue;
      if (owner.size < OWNER_TOKENS_MAX) put(owner, base, label, ownerPattern(base));
    }
  };
  // isHost: a hostname that is only a device word ("iPhone") is the device
  // kind, not a name. SSIDs/BSSIDs get no such exemption.
  const add = (value, label, { isHost = false, ownerTokens = false } = {}) => {
    if (typeof value !== 'string') return;
    for (const variant of [value, redactPatterns(value, null)]) {
      const v = normalizeText(variant).replace(/\s+/g, ' ').trim();
      const key = canon(v);
      if (!key || v.length > 200 || v.length < 2 || TOO_COMMON.has(key)) continue;
      if (isHost && DEVICE_KEYS.has(key)) continue;
      if (!key.replace(/\[mac\]/g, '').replace(/[^\p{L}\p{N}]/gu, '')) continue; // only a MAC: pattern pass handles it
      put(full, key, label, namePattern(v, full.size < FLEX_NAMES_MAX));
      // Punycode spelling of non-ASCII names (xn--...).
      if (/[^\x00-\x7f]/.test(v)) {
        const ascii = domainToASCII(tokensOf(v.toLowerCase()).join('-'));
        if (ascii && ascii !== v.toLowerCase()) put(full, canon(ascii), label, escapeRe(ascii));
        for (const tok of tokensOf(v.toLowerCase())) {
          const a = /[^\x00-\x7f]/.test(tok) ? domainToASCII(tok) : '';
          if (a && a.startsWith('xn--')) put(full, canon(a), label, escapeRe(a));
        }
      }
      if (ownerTokens) addOwnerTokens(v, label);
    }
  };
  const addHost = (h, label) => {
    add(h, label, { isHost: true, ownerTokens: true });
    if (typeof h === 'string' && h.includes('.')) add(h.split('.')[0], label, { isHost: true, ownerTokens: true });
  };
  const s = obj(snapshot) || {};
  const overview = obj(s.overview) || {};
  addHost(overview.hostname, '[hostname]');
  const wifi = obj(s.wifi || s.wifiInfo) || {};
  add(wifi.ssid, '[ssid]', { ownerTokens: true });
  add(wifi.bssid, '[bssid]');
  const devices = listOf(s.devices, ['list', 'items', 'devices']);
  if (devices) for (const d of devices.rows.slice(0, 2000)) if (obj(d)) addHost(d.hostname, '[device-name]');
  const survey = obj(s.survey || s.wifiSurvey) || {};
  for (const n of arr(survey.networks).slice(0, 1000)) {
    if (!obj(n)) continue;
    add(n.ssid, '[ssid]');
    add(n.bssid, '[bssid]');
  }
  return { full, owner };
}

// Prefilter key: the canonical name (separators and line breaks dropped,
// case-folded). A name can only match where its canonical form occurs in the
// canonical text, so only those names ever run their regex.
function prepare(full, owner) {
  const order = [
    ...[...full.values()].sort((a, b) => b.canon.length - a.canon.length),
    ...[...owner.values()].sort((a, b) => b.canon.length - a.canon.length),
  ];
  return order.map((x) => ({ ...x, re: null }));
}

// One function every outgoing string goes through for this snapshot.
// redact(text) for snapshot values; redact.question(text) for the user's
// question, which also masks every public IPv4 when the public IP is unknown.
function makeRedactor(snapshot, helpers, { budgetMs = BUDGET_MS, now = Date.now } = {}) {
  const s = helpers.obj(snapshot) || {};
  const overview = helpers.obj(s.overview) || {};
  const publicV4 = parsePublicV4(overview.publicIp);
  const { full, owner } = collectNames(snapshot, helpers);
  const entries = prepare(full, owner);
  const lookup = new Map([...owner.values(), ...full.values()].map((x) => [x.canon, x.label]));
  const label = (m) => {
    const c = canon(m);
    return lookup.get(c) || lookup.get(c.replace(/s$/, '')) || '[name]';
  };
  const deadline = now() + budgetMs;
  const names = (v) => {
    if (!entries.length) return v;
    let out = v;
    let c = canon(out);
    for (const e of entries) {
      if (now() > deadline) return WITHHELD;
      if (!c.includes(e.canon)) continue;
      if (!e.re) e.re = new RegExp(e.pattern, 'giu');
      const next = out.replace(e.re, label);
      if (next !== out) {
        out = next;
        c = canon(out);
      }
    }
    return out;
  };
  const guarded = (fn) => (text) => (now() > deadline ? WITHHELD : names(fn(text)));
  const redact = guarded((text) => redactPatterns(text, publicV4));
  redact.question = guarded((text) => redactPatterns(text, publicV4, { anyPublic: !publicV4 }));
  return redact;
}

module.exports = {
  DEVICE_WORDS, WITHHELD, normalizeText, expandIPv6, maskPublicIp, parsePublicV4, isPublicV4, redactPatterns, makeRedactor,
};
