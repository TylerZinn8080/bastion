'use strict';

const http = require('node:http');
const { execFile } = require('node:child_process');
const { decodeConsole, oemCodePage, knownOemCodePage } = require('./codepage');

const DEFAULT_TIMEOUT = 8000;
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

// ---------- process helpers ----------

// Console tools on localized Windows print in the OEM code page (cp850, cp866, cp932 ...).
// Valid UTF-8 is read as UTF-8; otherwise the system OEM code page (read once from the registry,
// see codepage.js) is used, with a guess only when that could not be read.
function decode(buf, oemCp = knownOemCodePage()) {
  if (!isWin && buf && typeof buf !== 'string' && buf.length) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      return buf.toString('latin1'); // macOS tools print UTF-8; anything else is read byte for byte
    }
  }
  return decodeConsole(buf, oemCp);
}

// Runs a command without a shell. Always resolves: { stdout, stderr, code, error }.
function run(cmd, args = [], opts = {}) {
  const timeout = opts.timeout || DEFAULT_TIMEOUT;
  return new Promise((resolve) => {
    try {
      execFile(
        cmd,
        args,
        { timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer' },
        async (err, stdout, stderr) => {
          const cp = isWin ? await oemCodePage() : null;
          const out = decode(stdout, cp);
          const errText = decode(stderr, cp);
          let code = 0;
          let error = null;
          if (err) {
            code = typeof err.code === 'number' ? err.code : -1;
            if (err.killed || err.signal) error = `${cmd} timed out after ${timeout} ms`;
            else if (err.code === 'ENOENT') error = `${cmd} is not available on this computer`;
            else if (code !== 0 && !out) error = `${cmd} failed: ${(errText || err.message || '').trim().split(/\r?\n/)[0]}`;
          }
          resolve({ stdout: out, stderr: errText, code, error });
        },
      );
    } catch (err) {
      resolve({ stdout: '', stderr: '', code: -1, error: `${cmd} could not start: ${err.message}` });
    }
  });
}

// Runs a PowerShell script and parses its JSON output. The script must print JSON
// (use ConvertTo-Json). Resolves { ok, data, error }.
async function runPowerShell(script, opts = {}) {
  if (!isWin) return { ok: false, data: null, error: 'PowerShell is only used on Windows' };
  const full = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$ProgressPreference = 'SilentlyContinue'\n" + script;
  // -EncodedCommand avoids every quoting problem of passing a script on the command line.
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  const res = await run(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { timeout: opts.timeout || 15000 },
  );
  const text = res.stdout.replace(/^﻿/, '').trim();
  if (!text) return { ok: false, data: null, error: res.error || 'PowerShell returned no data' };
  try {
    return { ok: true, data: JSON.parse(text), error: null };
  } catch {
    // Some cmdlets print warnings before the JSON; take the last JSON-looking block.
    const start = text.search(/[[{]/);
    if (start >= 0) {
      try {
        return { ok: true, data: JSON.parse(text.slice(start)), error: null };
      } catch {
        // fall through
      }
    }
    return { ok: false, data: null, error: res.error || 'PowerShell output was not valid JSON' };
  }
}

// PowerShell 5.1 turns one-element arrays into a bare object and empty arrays into null.
function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

// ---------- MAC / IP helpers ----------

// Returns 'aa:bb:cc:dd:ee:ff' or null. Accepts '-', ':' or '.' separators and unpadded octets (macOS).
function normalizeMac(mac) {
  if (!mac || typeof mac !== 'string') return null;
  const s = mac.trim().toLowerCase();
  let parts;
  if (/^[0-9a-f]{12}$/.test(s)) parts = s.match(/../g);
  else if (/^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/.test(s)) parts = s.replace(/\./g, '').match(/../g);
  else parts = s.split(/[:-]/);
  if (parts.length !== 6 || parts.some((p) => !/^[0-9a-f]{1,2}$/.test(p))) return null;
  const out = parts.map((p) => p.padStart(2, '0')).join(':');
  if (out === '00:00:00:00:00:00') return null;
  return out;
}

// A MAC with the locally-administered bit set (second-lowest bit of the first octet)
// is not a burned-in vendor address: phones and laptops use these for Wi-Fi privacy.
function isRandomizedMac(mac) {
  const m = normalizeMac(mac);
  if (!m) return null;
  const first = parseInt(m.slice(0, 2), 16);
  if (first & 0x01) return false; // multicast, not a device address
  return (first & 0x02) !== 0;
}

function isMulticastMac(mac) {
  const m = normalizeMac(mac);
  if (!m) return false;
  return m === 'ff:ff:ff:ff:ff:ff' || (parseInt(m.slice(0, 2), 16) & 0x01) === 1;
}

function isIPv4(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.split('.');
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function ipToInt(ip) {
  return ip.split('.').reduce((acc, p) => ((acc << 8) + Number(p)) >>> 0, 0);
}

function intToIp(n) {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function prefixToMask(prefix) {
  return prefix <= 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

function maskToPrefix(mask) {
  if (!isIPv4(mask)) return null;
  let n = ipToInt(mask);
  let bits = 0;
  while (n & 0x80000000) {
    bits++;
    n = (n << 1) >>> 0;
  }
  return bits;
}

function sameSubnet(a, b, prefix) {
  if (!isIPv4(a) || !isIPv4(b) || prefix == null) return false;
  const mask = prefixToMask(prefix);
  return (ipToInt(a) & mask) === (ipToInt(b) & mask);
}

// RFC 1918 + link-local: addresses that only exist inside a local network.
function isPrivateIPv4(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

// RFC 1918 only (no link-local): the address ranges a home router hands out.
function isRfc1918(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// IPv6 unique local address (fc00::/7), with or without URL brackets.
function isUlaIPv6(ip) {
  if (typeof ip !== 'string') return false;
  const s = ip.replace(/^\[|\]$/g, '').toLowerCase();
  return s.includes(':') && /^f[cd][0-9a-f]{0,2}:/.test(s);
}

// A literal address that can only be on the local network and is not link-local (169.254/16, fe80::/10).
function isLanHost(host) {
  return isRfc1918(host) || isUlaIPv6(host);
}

function isLoopback(ip) {
  if (!ip) return false;
  const s = String(ip).replace(/^\[|\]$/g, '').toLowerCase();
  return s.startsWith('127.') || s === '::1' || s === '::ffff:127.0.0.1' || s === 'localhost';
}

function isMulticastIPv4(ip) {
  if (!isIPv4(ip)) return false;
  const a = Number(ip.split('.')[0]);
  return a >= 224 && a <= 239;
}

// ---------- async helpers ----------

function withTimeout(promise, ms, fallback) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// Runs fn over items with at most `limit` in flight.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch {
        out[i] = undefined;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function errMsg(err) {
  return String((err && err.message) || err);
}

// Plain HTTP for talking to devices on the local network. Never used for the internet.
//
// Node's strict HTTP parser is used first. Some routers send slightly malformed responses (bare LF,
// spaces in header names, duplicate Content-Length); only when the strict parser rejects a reply from
// a literal LAN address is the request repeated once with the lenient parser. That is safe here
// because Bastion is the client, the body is size-capped and time-limited, the response is only
// read (never forwarded), and the lenient parser's known risk is request smuggling through proxies,
// which does not apply to a one-shot client connection.
//
// Resolves { status, body, error, truncated }. truncated is true when the body was longer than maxBytes
// and was cut.
function httpRequest(url, opts = {}) {
  return httpOnce(url, opts, false).then((res) => (wantsLenientRetry(res, opts) ? httpOnce(url, opts, true) : res));
}

// Retry with the lenient parser only for a strict-parser rejection from a literal LAN address.
function wantsLenientRetry(res, opts = {}) {
  return Boolean(res && res.parseError && res.lanHost && opts.allowLenient !== false);
}

function httpOnce(url, opts, lenient) {
  const { method = 'GET', headers = {}, body = null, timeout = 3000, maxBytes = 2 * 1024 * 1024, privateOnly = false } = opts;
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      resolve({ status: 0, body: '', error: `Invalid URL: ${url}`, truncated: false });
      return;
    }
    if (u.protocol !== 'http:') {
      resolve({ status: 0, body: '', error: `Only plain HTTP on the local network is supported: ${url}`, truncated: false });
      return;
    }
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const lanHost = isLanHost(host);
    // privateOnly: the host must be a literal RFC 1918 / ULA address, so nothing leaves the local network.
    if (privateOnly && !lanHost) {
      resolve({ status: 0, body: '', error: `Refused a request outside the local network: ${url}`, truncated: false });
      return;
    }
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ truncated: false, lanHost, ...result });
    };
    let req;
    const timer = setTimeout(() => {
      if (req) req.destroy();
      finish({ status: 0, body: '', error: `HTTP ${method} ${url} timed out` });
    }, timeout);
    try {
      const payload = body == null ? null : Buffer.from(body, 'utf8');
      const h = { Connection: 'close', ...headers };
      if (payload) h['Content-Length'] = payload.length;
      req = http.request(
        {
          hostname: host,
          port: u.port || 80,
          path: (u.pathname || '/') + (u.search || ''),
          method,
          headers: h,
          insecureHTTPParser: lenient,
        },
        (res) => {
          const chunks = [];
          let size = 0;
          let truncated = false;
          res.on('data', (c) => {
            if (truncated) return;
            if (size + c.length > maxBytes) {
              chunks.push(c.subarray(0, maxBytes - size));
              size = maxBytes;
              truncated = true;
              // Stop reading: a hostile device must not keep us busy with an endless body.
              finish({ status: res.statusCode || 0, headers: res.headers || {}, body: Buffer.concat(chunks).toString('utf8'), error: null, truncated: true });
              req.destroy();
              return;
            }
            size += c.length;
            chunks.push(c);
          });
          res.on('end', () => finish({ status: res.statusCode || 0, headers: res.headers || {}, body: Buffer.concat(chunks).toString('utf8'), error: null }));
          res.on('error', (err) => finish({ status: 0, body: '', error: errMsg(err) }));
        },
      );
      req.on('error', (err) => {
        const parseError = Boolean(err && typeof err.code === 'string' && err.code.startsWith('HPE_'));
        finish({ status: 0, body: '', error: `HTTP ${method} ${url}: ${errMsg(err)}`, parseError });
      });
      if (payload) req.write(payload);
      req.end();
    } catch (err) {
      finish({ status: 0, body: '', error: errMsg(err) });
    }
  });
}

// ---------- XML (indexOf based, namespace tolerant) ----------
//
// Router descriptions and SOAP answers come from any device on the LAN that answers SSDP, so the
// scanner must stay linear on hostile input: no backtracking regexes over the body. Every search
// below only moves forward with indexOf, and once an opening tag has no closing tag after it,
// no later one can either, so the scan stops instead of rescanning the tail.

const CDATA_OPEN = '<![CDATA[';
const CDATA_CLOSE = ']]>';

function stripCdata(s) {
  let out = '';
  let pos = 0;
  for (;;) {
    const start = s.indexOf(CDATA_OPEN, pos);
    if (start < 0) break;
    const end = s.indexOf(CDATA_CLOSE, start + CDATA_OPEN.length);
    if (end < 0) break; // unterminated: keep the rest as text
    out += s.slice(pos, start) + s.slice(start + CDATA_OPEN.length, end);
    pos = end + CDATA_CLOSE.length;
  }
  return out + s.slice(pos);
}

function xmlDecode(s) {
  return stripCdata(String(s))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d{1,7});/g, (_m, d) => safeCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .trim();
}

function safeCodePoint(n) {
  try {
    return String.fromCodePoint(n);
  } catch {
    return '';
  }
}

function isNameChar(code) {
  // [A-Za-z0-9_:.-]
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 58 || code === 46 || code === 45;
}

// Reads the tag name starting at `i` and returns { local, end } where local is the lower-cased
// name without its namespace prefix.
function readName(lower, i) {
  let j = i;
  while (j < lower.length && isNameChar(lower.charCodeAt(j))) j++;
  const full = lower.slice(i, j);
  const colon = full.indexOf(':');
  return { local: colon >= 0 ? full.slice(colon + 1) : full, end: j };
}

function isSpace(code) {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

// Finds the first </name> (any prefix, optional whitespace before '>') at or after `from`.
// Returns { start, end } (end is just past '>') or null.
function findClose(lower, name, from) {
  let pos = from;
  for (;;) {
    const lt = lower.indexOf('</', pos);
    if (lt < 0) return null;
    const { local, end } = readName(lower, lt + 2);
    let k = end;
    while (k < lower.length && isSpace(lower.charCodeAt(k))) k++;
    if (local === name && lower.charCodeAt(k) === 62 /* > */) return { start: lt, end: k + 1 };
    pos = lt + 2;
  }
}

// Lower-cases A-Z only. String#toLowerCase can change the length (e.g. U+0130 becomes two code
// units), which would shift every offset used to slice the original text.
function asciiLower(s) {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}

// Yields raw inner text of every <name ...>...</name> (non-nested, first closing tag wins).
function scanBlocks(xml, name, limit) {
  const src = typeof xml === 'string' ? xml : String(xml || '');
  const lower = asciiLower(src);
  const want = asciiLower(String(name));
  const out = [];
  let pos = 0;
  while (out.length < limit) {
    const lt = lower.indexOf('<', pos);
    if (lt < 0) break;
    const c = lower.charCodeAt(lt + 1);
    if (c === 47 /* / */ || c === 33 /* ! */ || c === 63 /* ? */) {
      pos = lt + 1;
      continue;
    }
    const { local, end } = readName(lower, lt + 1);
    const after = lower.charCodeAt(end);
    if (local !== want || !(after === 62 || isSpace(after))) {
      pos = lt + 1;
      continue;
    }
    const gt = lower.indexOf('>', end);
    if (gt < 0) break;
    if (lower.charCodeAt(gt - 1) === 47 /* self-closing <name/> */) {
      pos = gt + 1;
      continue;
    }
    const close = findClose(lower, want, gt + 1);
    if (!close) break; // no closing tag anywhere after this one: none of the later ones can close either
    out.push(src.slice(gt + 1, close.start));
    pos = close.end;
  }
  return out;
}

// First <name>...</name> (any namespace prefix), decoded; null when missing.
function xmlTag(xml, name) {
  const found = scanBlocks(xml, name, 1);
  return found.length ? xmlDecode(found[0]) : null;
}

// Every <name>...</name> block, raw (not decoded) so it can be searched further.
function xmlBlocks(xml, name, limit = 256) {
  return scanBlocks(xml, name, limit);
}

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

module.exports = {
  DEFAULT_TIMEOUT,
  isWin,
  isMac,
  decode,
  run,
  runPowerShell,
  asArray,
  normalizeMac,
  isRandomizedMac,
  isMulticastMac,
  isIPv4,
  ipToInt,
  intToIp,
  prefixToMask,
  maskToPrefix,
  sameSubnet,
  isPrivateIPv4,
  isRfc1918,
  isUlaIPv6,
  isLanHost,
  isLoopback,
  isMulticastIPv4,
  withTimeout,
  mapLimit,
  errMsg,
  httpRequest,
  xmlDecode,
  xmlTag,
  xmlBlocks,
  xmlEscape,
  _internal: { httpOnce, wantsLenientRetry },
};
