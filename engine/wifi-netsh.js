'use strict';

// Parsers for `netsh wlan show interfaces` and `netsh wlan show networks mode=bssid`.
//
// netsh translates its labels (and some values, e.g. "WPA2-パーソナル", "WPA2 - Personnel") into the
// Windows display language. Parsing therefore works in two passes:
//  1. a multilingual label table (below), where a label only counts if its value has the right shape;
//  2. structure: what netsh never translates or reorders. SSID/BSSID headers, MAC addresses, GUIDs,
//     "NN%" signal, "5 GHz" band, "802.11ax" radio type, the authentication and cipher lines that
//     directly follow the radio type, and the receive/transmit rates that directly precede the signal.
// A field neither pass can read is null, and the result carries a note saying so. Nothing is guessed.

const { bandFromChannel, bandFromText, isNomap, signalReading, num, normMac } = require('./wifi-values');

const LANGUAGE_NOTE_PREFIX = "This Windows language isn't fully supported for Wi-Fi details yet";

// Label variants per field, compared after normLabel() (lower case, unit suffix in brackets removed).
// Sources: en from Microsoft's netsh output; de, fr, es, it and zh-CN from real Windows 10/11 output
// published in hnykda/wifi-heatmapper (data/localization); ja from real output published on qiita.com;
// ru was already in Bastion; tr from Turkish developers' netsh parsers on GitHub.
// pt, nl, pl and ko labels are NOT verified against real output (best-effort only): those languages
// rely on the structural pass, which does not need any label.
const LABELS = {
  name: ['name', 'имя', 'nom', 'nombre', 'nome', 'naam', 'nazwa', 'ad', '名前', '名称', '이름'],
  state: ['state', 'status', 'état', 'estado', 'stato', 'состояние', '状態', '状态', 'durum', 'stan', '상태'],
  ssid: ['ssid'],
  bssid: ['bssid', 'ap bssid', "point d'accès d'identificateur ssid"],
  mac: [
    'physical address', 'physische adresse', 'adresse physique', 'dirección física', 'dirección',
    'indirizzo fisico', 'физический адрес', '物理アドレス', '物理地址', 'fiziksel adres',
    'endereço físico', 'fysiek adres', 'adres fizyczny', '물리적 주소',
  ],
  band: ['band', 'bereich', 'bande', 'banda', 'диапазон', '波段', 'バンド', 'bant', 'pasmo', '대역'],
  channel: ['channel', 'kanal', 'canal', 'canale', 'канал', 'チャネル', '通道', '信道', 'kanaal', 'kanał', '채널'],
  radio: [
    'radio type', 'funktyp', 'type de radio', 'tipo de radio', 'tipo frequenza radio', 'tipo di radio',
    'тип радио', '無線の種類', '无线电类型', 'radyo türü', 'tipo de rádio', 'radiotype', 'typ radia',
    '라디오 종류', '무선 종류',
  ],
  auth: [
    'authentication', 'authentifizierung', 'authentification', 'autenticación', 'autenticazione',
    'проверка подлинности', '認証', '身份验证', 'kimlik doğrulaması', 'autenticação', 'verificatie',
    'uwierzytelnianie', '인증',
  ],
  cipher: [
    'cipher', 'encryption', 'verschlüsselungsverfahren', 'verschlüsselung', 'chiffrement', 'cifrado',
    'crittografia', 'шифр', 'шифрование', '暗号', '密码', '加密', 'şifreleme', 'criptografia',
    'codificação', 'versleuteling', 'szyfrowanie', '암호',
  ],
  rx: [
    'receive rate', 'empfangsrate', 'réception', 'velocidad de recepción', 'velocità ricezione',
    'скорость приема', 'скорость приёма', '受信速度', '接收速率', 'alma hızı',
  ],
  tx: [
    'transmit rate', 'übertragungsrate', 'transmission', 'velocidad de transmisión', 'velocità trasmissione',
    'скорость передачи', '送信速度', '传输速率', 'iletim hızı',
  ],
  signal: ['signal', 'señal', 'segnale', 'сигнал', 'シグナル', '信号', 'sinyal', 'sinal', 'signaal', 'sygnał', '신호'],
  rssi: ['rssi'],
};

const LABEL_INDEX = new Map();
for (const [key, list] of Object.entries(LABELS)) {
  for (const label of list) if (!LABEL_INDEX.has(label)) LABEL_INDEX.set(label, key);
}

// Value shapes netsh does not translate.
const RE = {
  pct: /^(?:\d{1,3}\s*[%％]|[%％]\s*\d{1,3})$/, // "88%", "88 %", "%88" (Turkish style)
  ghz: /^(?:2[.,]4|5|6)\s*(?:\S{0,2}hz|ггц)$/i,
  radio: /^802\.11\s*[a-z0-9/]*$/i,
  int: /^\d{1,3}$/,
  numeric: /^\d{1,5}(?:[.,]\d{1,3})?$/,
  mac: /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i,
  guid: /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i,
  dbm: /^-\d{1,3}$/,
};

// A label only counts when its value has the shape that field always has.
const VALUE_FITS = {
  signal: (v) => RE.pct.test(v),
  channel: (v) => RE.int.test(v),
  band: (v) => RE.ghz.test(v),
  bssid: (v) => RE.mac.test(v),
  mac: (v) => RE.mac.test(v),
  rx: (v) => RE.numeric.test(v),
  tx: (v) => RE.numeric.test(v),
  rssi: (v) => RE.dbm.test(v),
  radio: (v) => RE.radio.test(v),
};

// "Open" in the languages above. Inferred, not verified: an unmatched word is left as reported
// (the security check then says it does not recognise it) rather than guessed.
const OPEN_WORDS = /^(?:open|offen|ouvert|ouvrir|abiert|apert|abert|otwart|açık|acik|открыт|オープン|开放|開放|개방)/i;

function normLabel(label) {
  return String(label)
    .normalize('NFC')
    .toLowerCase()
    .replace(/i\u0307/g, 'i') // Turkish "İ" lower-cases to i + combining dot
    .replace(/[’`´]/g, "'")
    .replace(/\s*[(（][^)）]*[)）]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function classifyLabel(label) {
  return LABEL_INDEX.get(normLabel(label)) || null;
}

// Splits "    Label      : value" at the first colon (MAC addresses in values keep their colons).
function splitLine(line) {
  const m = line.match(/^(\s*)([^:]+?)\s*:\s?(.*)$/);
  if (!m) return null;
  return { indent: m[1].length, label: m[2].trim(), value: m[3].trim(), key: classifyLabel(m[2]) };
}

function isPlainText(v) {
  return Boolean(v) && !RE.numeric.test(v) && !RE.mac.test(v) && !RE.pct.test(v) && !RE.ghz.test(v) && !RE.radio.test(v);
}

function validChannel(channel, band) {
  if (!Number.isInteger(channel) || channel < 1 || channel > 233) return null;
  if (band === '2.4') return channel <= 14 ? channel : null;
  if (band === '5') return channel >= 32 && channel <= 177 ? channel : null;
  if (band === '6') return channel;
  return bandFromChannel(channel) ? channel : null;
}

// Band for a channel when netsh printed no band. 6 GHz channel numbers (1, 5, 9 ... 233) overlap the
// 2.4 and 5 GHz ones, so for a Wi-Fi 6E/7-capable radio type (802.11ax/be) the channel alone is
// ambiguous when it is also a valid 6 GHz number: the band is then unknown, not guessed.
function inferBand(channel, radioText) {
  const band = bandFromChannel(channel);
  if (band && /802\.11\s*(?:ax|be)/i.test(radioText || '') && channel % 4 === 1) return null;
  return band;
}

function pctValue(text) {
  if (text == null || !RE.pct.test(String(text).trim())) return null;
  const n = num(text);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

// ---------- show interfaces ----------

// Label pass over a block of lines. Returns { fields, at } (raw value and line index per key).
function labelPass(lines) {
  const fields = {};
  const at = {};
  lines.forEach((l, i) => {
    if (!l.key || fields[l.key] != null) return;
    const fits = VALUE_FITS[l.key];
    if (fits && !fits(l.value)) return;
    fields[l.key] = l.value;
    at[l.key] = i;
  });
  return { fields, at };
}

function claim(state, key, index) {
  state.fields[key] = state.lines[index].value;
  state.at[key] = index;
  state.structural.push(key);
}

function isClaimed(state, index) {
  return Object.values(state.at).includes(index);
}

function firstIndex(state, test, from = 0) {
  for (let i = from; i < state.lines.length; i++) {
    if (!isClaimed(state, i) && test(state.lines[i].value)) return i;
  }
  return -1;
}

function fillShapes(state) {
  const { fields } = state;
  const simple = [['signal', RE.pct], ['band', RE.ghz], ['radio', RE.radio]];
  for (const [key, re] of simple) {
    if (fields[key] != null) continue;
    const i = firstIndex(state, (v) => re.test(v));
    if (i >= 0) claim(state, key, i);
  }
  // The adapter's own address comes first; the access point's BSSID is the next MAC.
  if (fields.mac == null) {
    const i = firstIndex(state, (v) => RE.mac.test(v));
    if (i >= 0) claim(state, 'mac', i);
  }
  if (fields.bssid == null) {
    const i = firstIndex(state, (v) => RE.mac.test(v));
    if (i >= 0) claim(state, 'bssid', i);
  }
}

// Authentication and cipher always directly follow the radio type line.
function fillSecurity(state) {
  const r = state.at.radio;
  if (r == null) return;
  const next = (i) => (i < state.lines.length && !isClaimed(state, i) && isPlainText(state.lines[i].value) ? i : -1);
  if (state.fields.auth == null && next(r + 1) >= 0 && (state.fields.cipher != null || next(r + 2) >= 0)) claim(state, 'auth', r + 1);
  if (state.fields.cipher == null && state.at.auth === r + 1 && next(r + 2) >= 0) claim(state, 'cipher', r + 2);
}

// With no usable labels, the receive and transmit rates are the two numbers directly before the
// signal line (every known field order). That is only trusted when those two are the only unexplained
// numbers (plus one more for the channel when it is unlabelled); any other count is an unknown layout
// and the rates stay null. The only other plain number above the signal line
// is the channel, and it is taken only when exactly one candidate fits.
function fillNumbers(state) {
  const s = state.at.signal;
  if (s == null) return;
  const cands = [];
  for (let i = 0; i < s; i++) if (!isClaimed(state, i) && RE.numeric.test(state.lines[i].value)) cands.push(i);
  const take = (key, i) => {
    if (i == null) return;
    claim(state, key, i);
    cands.splice(cands.indexOf(i), 1);
  };
  if (state.fields.rx == null && state.fields.tx == null) {
    const n = cands.length;
    const adjacent = n >= 2 && cands[n - 1] === s - 1 && cands[n - 2] === s - 2;
    if (adjacent && n === (state.fields.channel != null ? 2 : 3)) {
      const [rxAt, txAt] = [cands[n - 2], cands[n - 1]];
      take('tx', txAt);
      take('rx', rxAt);
    }
  } else if (state.fields.tx == null && state.fields.rx != null) {
    take('tx', cands.find((i) => i === state.at.rx + 1)); // transmit rate directly follows receive rate
  } else if (state.fields.rx == null && state.fields.tx != null) {
    take('rx', cands.find((i) => i === state.at.tx - 1));
  }
  if (state.fields.channel == null) {
    const band = bandFromText(state.fields.band);
    const ints = cands.filter((i) => validChannel(Number(state.lines[i].value), band) != null && RE.int.test(state.lines[i].value));
    if (ints.length === 1 && cands.length === 1) claim(state, 'channel', ints[0]);
  }
}

function resolveInterface(lines) {
  const state = { lines, ...labelPass(lines), structural: [] };
  fillShapes(state);
  fillSecurity(state);
  fillNumbers(state);
  return { fields: state.fields, structural: state.structural };
}

// Hostile or corrupt output must not cost unbounded time: real netsh output is a few KB with lines
// under 150 characters, so input is capped and over-long lines are dropped (never parsed).
const MAX_TEXT = 512 * 1024;
const MAX_LINES = 8000;
const MAX_LINE = 400;

function textLines(text) {
  const lines = String(text || '').slice(0, MAX_TEXT).split(/\r?\n/, MAX_LINES);
  return lines.map((l) => (l.length > MAX_LINE ? '' : l));
}

// Groups the output into interface blocks. netsh separates interfaces with a blank line; a group
// is an interface when it carries a GUID or MAC address. Other groups (the "There is 1 interface"
// header, the hosted-network footer) are attached to the interface above them or dropped.
function interfaceGroups(text) {
  const groups = [[]];
  for (const raw of textLines(text)) {
    if (!raw.trim()) {
      if (groups[groups.length - 1].length) groups.push([]);
      continue;
    }
    const kv = splitLine(raw);
    if (!kv) continue;
    const cur = groups[groups.length - 1];
    // A second Name line inside one group (no blank line between interfaces) starts a new block.
    if (kv.key === 'name' && cur.some((l) => l.key === 'name')) groups.push([kv]);
    else cur.push(kv);
  }
  const blocks = [];
  for (const g of groups) {
    const isIface = g.some((l) => RE.guid.test(l.value) || RE.mac.test(l.value));
    if (isIface) blocks.push(g);
    else if (blocks.length && g.length) blocks[blocks.length - 1].push(...g);
  }
  return blocks;
}

function parseWinInterfaces(text) {
  return interfaceGroups(text).map(resolveInterface);
}

function normalizeAuth(auth) {
  if (!auth) return null;
  const a = auth.trim();
  if (!/WPA|WEP|SAE|OWE|802\.1X|RSNA|CCKM/i.test(a) && OPEN_WORDS.test(a)) return 'Open';
  return a;
}

function securityText(auth, cipher) {
  const a = normalizeAuth(auth);
  if (!a) return null;
  return cipher ? `${a} (${cipher})` : a;
}

function languageNote(missing) {
  return `${LANGUAGE_NOTE_PREFIX}: netsh's ${missing.join(', ')} could not be read, so ${missing.length === 1 ? 'it is' : 'they are'} shown as unknown.`;
}

function infoFromWinBlock(f) {
  const errors = [];
  const ssid = f.ssid != null && f.ssid !== '' ? f.ssid : null;
  if (!ssid) {
    errors.push('This computer is not connected to a Wi-Fi network right now.');
  }
  const textBand = bandFromText(f.band);
  const channel = validChannel(num(f.channel), textBand);
  const band = textBand || inferBand(channel, f.radio);
  const signalPct = pctValue(f.signal);
  // netsh reports a percentage; only some builds also print a real "Rssi" line in dBm.
  const sig = signalReading(f.rssi != null && RE.dbm.test(String(f.rssi).trim()) ? num(f.rssi) : null, signalPct);
  const security = securityText(f.auth, f.cipher);
  const rx = num(f.rx);
  const tx = num(f.tx);
  if (ssid) {
    const missing = [];
    if (channel == null) missing.push('channel');
    if (signalPct == null) missing.push('signal');
    if (!security) missing.push('security type');
    if (rx == null && tx == null) missing.push('link speed');
    if (missing.length) errors.push(languageNote(missing));
  }
  return {
    supported: true,
    ssid,
    bssid: ssid ? normMac(f.bssid) : null,
    band: ssid ? band : null,
    channel: ssid ? channel : null,
    widthMHz: null, // netsh does not report channel width
    rssi: ssid ? sig.rssi : null,
    rssiSource: ssid ? sig.rssiSource : null,
    signalPct: ssid ? signalPct : null,
    rxMbps: ssid ? rx : null,
    txMbps: ssid ? tx : null,
    security: ssid ? security : null,
    nomap: isNomap(ssid),
    errors,
  };
}

// First meaningful line of netsh output, for an error message when nothing could be parsed.
function firstLine(text) {
  const line = textLines(text).map((l) => l.trim()).find(Boolean) || '';
  return line.length > 160 ? line.slice(0, 157) + '...' : line;
}

// { info } for the connected interface, or { error } when no interface block could be read.
function interfaceInfo(text) {
  const blocks = parseWinInterfaces(text);
  if (!blocks.length) {
    const said = firstLine(text);
    return { error: said ? `netsh did not list a Wi-Fi interface (it said: "${said}").` : 'netsh returned no Wi-Fi details.' };
  }
  const connected = blocks.find((b) => b.fields.ssid) || blocks[0];
  return { info: infoFromWinBlock(connected.fields) };
}

// ---------- show networks mode=bssid ----------

const SSID_HEAD = /^SSID\s+\d+\s*:\s?(.*)$/i;
// "    BSSID 1                 : 02:00:00:00:00:01" (any label that ends in a number, MAC value)
const BSSID_HEAD = /^\s+\S.*?\s+\d+\s*:\s*((?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2})\s*$/i;

function networkSecurity(lines) {
  // Network type, authentication, encryption: always exactly these three lines, in this order, under
  // the SSID line. Any other count means an unknown layout, so unlabelled lines are not guessed at.
  const { fields, at } = labelPass(lines);
  const plain = (i) => i < lines.length && isPlainText(lines[i].value);
  const known = lines.length === 3 && plain(0) && plain(1) && plain(2);
  let auth = fields.auth;
  let cipher = fields.cipher;
  if (auth == null && known) auth = lines[1].value;
  if (cipher == null && known && auth === lines[1].value && at.auth == null) cipher = lines[2].value;
  if (cipher == null && at.auth != null && plain(at.auth + 1) && lines.length === 3) cipher = lines[at.auth + 1].value;
  return securityText(auth, cipher);
}

function resolveAccessPoint(lines) {
  // Only the access point's own fields; nested "Bss Load" lines are indented further.
  const indent = lines.length ? Math.min(...lines.map((l) => l.indent)) : 0;
  const direct = lines.filter((l) => l.indent === indent);
  const state = { lines: direct, ...labelPass(direct), structural: [] };
  fillShapes(state);
  if (state.fields.channel == null) {
    // Only when exactly one plain integer follows the signal line; two or more is an unknown layout.
    const band = bandFromText(state.fields.band);
    const from = state.at.signal != null ? state.at.signal + 1 : 0;
    const fits = [];
    for (let i = from; i < state.lines.length; i++) {
      const v = state.lines[i].value;
      if (!isClaimed(state, i) && RE.int.test(v)) fits.push(i);
    }
    if (fits.length === 1 && validChannel(Number(state.lines[fits[0]].value), band) != null) claim(state, 'channel', fits[0]);
  }
  const textBand = bandFromText(state.fields.band);
  const channel = validChannel(num(state.fields.channel), textBand);
  return { channel, band: textBand || inferBand(channel, state.fields.radio), signalPct: pctValue(state.fields.signal) };
}

// { networks, skipped }: skipped = access points whose channel could not be read.
function parseWinNetworksDetailed(text) {
  const aps = [];
  let ssid = null;
  let netLines = [];
  let ap = null;
  const flush = () => {
    if (ap) aps.push(ap);
    ap = null;
  };
  for (const raw of textLines(text)) {
    const ssidHead = raw.match(SSID_HEAD);
    if (ssidHead) {
      flush();
      ssid = ssidHead[1].trim();
      netLines = [];
      continue;
    }
    const bssidHead = raw.match(BSSID_HEAD);
    if (bssidHead && ssid != null) {
      flush();
      ap = { ssid, bssid: normMac(bssidHead[1]), netLines, lines: [] };
      continue;
    }
    const kv = splitLine(raw);
    if (!kv) continue;
    if (ap) ap.lines.push(kv);
    else if (ssid != null) netLines.push(kv);
  }
  flush();
  const networks = [];
  let skipped = 0;
  for (const a of aps) {
    const r = resolveAccessPoint(a.lines);
    if (r.channel == null) {
      skipped += 1;
      continue;
    }
    networks.push({
      ssid: a.ssid,
      bssid: a.bssid,
      channel: r.channel,
      band: r.band || 'unknown',
      signalPct: r.signalPct,
      ...signalReading(null, r.signalPct),
      widthMHz: null,
      security: networkSecurity(a.netLines),
    });
  }
  return { networks, skipped };
}

function parseWinNetworks(text) {
  return parseWinNetworksDetailed(text).networks;
}

function skippedNote(skipped) {
  if (!skipped) return null;
  const what = skipped === 1 ? '1 access point was' : `${skipped} access points were`;
  return `${LANGUAGE_NOTE_PREFIX}: ${what} left out because netsh's channel could not be read.`;
}

module.exports = {
  parseWinInterfaces,
  infoFromWinBlock,
  interfaceInfo,
  parseWinNetworks,
  parseWinNetworksDetailed,
  skippedNote,
  LANGUAGE_NOTE_PREFIX,
  _internal: { normLabel, classifyLabel, splitLine, validChannel, pctValue, normalizeAuth },
};
