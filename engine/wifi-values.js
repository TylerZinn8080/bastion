'use strict';

// Small value parsers shared by the Windows (netsh) and macOS Wi-Fi code.

function bandFromChannel(channel) {
  if (!Number.isFinite(channel)) return null;
  if (channel >= 1 && channel <= 14) return '2.4';
  if (channel >= 32 && channel <= 177) return '5';
  return null;
}

// Parses a band string such as "5 GHz", "2,4 GHz", "2,4 ГГц", "6GHz".
function bandFromText(text) {
  if (!text) return null;
  const m = String(text).match(/(2[.,]4|5|6)\s*(?:g|г)/i);
  if (!m) return null;
  return m[1].replace(',', '.');
}

function isNomap(ssid) {
  if (ssid == null) return null;
  const s = String(ssid).toLowerCase();
  return s.endsWith('_nomap') || s.includes('_optout');
}

function pctToRssi(pct) {
  if (!Number.isFinite(pct)) return null;
  return Math.round(pct / 2 - 100);
}

function rssiToPct(rssi) {
  if (!Number.isFinite(rssi)) return null;
  return Math.max(0, Math.min(100, Math.round((rssi + 100) * 2)));
}

// Rule 4: a dBm value derived from a percentage is an estimate, never a measurement.
// Returns { rssi, rssiSource } for a reported dBm (measured) or a percentage (estimated).
function signalReading(dbm, pct) {
  if (Number.isFinite(dbm) && dbm < 0) return { rssi: dbm, rssiSource: 'measured' };
  const est = pctToRssi(pct);
  return est == null ? { rssi: null, rssiSource: null } : { rssi: est, rssiSource: 'estimated' };
}

// First number in the text; a decimal comma ("866,7") is read as a decimal point.
function num(text) {
  if (text == null) return null;
  const m = String(text).replace(',', '.').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function normMac(text) {
  if (!text) return null;
  const m = String(text).match(/([0-9a-f]{1,2}[:-]){5}[0-9a-f]{1,2}/i);
  if (!m) return null;
  return m[0]
    .split(/[:-]/)
    .map((p) => p.padStart(2, '0'))
    .join(':')
    .toLowerCase();
}

module.exports = { bandFromChannel, bandFromText, isNomap, pctToRssi, rssiToPct, signalReading, num, normMac };
