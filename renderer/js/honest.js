// Pure display helpers that keep the UI to the honesty rules in docs/CONTRACT.md:
// unknown stays unknown (with the reason), a withheld score is "—", an estimated signal is never a
// bare dBm, and a disabled UPnP mapping is never counted as open. No DOM, no imports: unit-tested
// from test/ui-honest.test.js.

export const DASH = '—';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Counts per status. Anything not ok/warn/risk counts as unknown (never as safe). */
export function countStatuses(checks) {
  const out = { risk: 0, warn: 0, unknown: 0, ok: 0 };
  for (const c of Array.isArray(checks) ? checks : []) {
    if (!c) continue;
    if (c.status === 'risk' || c.status === 'warn' || c.status === 'ok') out[c.status] += 1;
    else out.unknown += 1;
  }
  return out;
}

/** Coverage from the report, or derived from its checks for older reports without the field. */
export function coverageOf(report) {
  const checks = report && Array.isArray(report.checks) ? report.checks : [];
  const cov = report && report.coverage;
  if (cov && isNum(cov.measured) && isNum(cov.total)) {
    return {
      measured: cov.measured,
      unknown: isNum(cov.unknown) ? cov.unknown : Math.max(0, cov.total - cov.measured),
      total: cov.total,
      measuredWeightPct: isNum(cov.measuredWeightPct) ? cov.measuredWeightPct : null,
    };
  }
  const c = countStatuses(checks);
  return { measured: c.ok + c.warn + c.risk, unknown: c.unknown, total: checks.length, measuredWeightPct: null };
}

/** "Based on 8 of 12 checks" (empty string when there is nothing to say). */
export function coverageText(report) {
  const cov = coverageOf(report);
  if (!cov.total) return '';
  return `Based on ${cov.measured} of ${cov.total} check${cov.total === 1 ? '' : 's'}`;
}

/**
 * Everything the score dial shows. `score` is a number only when the engine produced a real one;
 * null (withheld, crashed, or no report) shows "—" with no level word.
 */
export function scoreView(report, { scanning = false } = {}) {
  const has = !!(report && Array.isArray(report.checks));
  const raw = has ? report.score : null;
  const score = isNum(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null;
  const cov = has ? coverageOf(report) : null;
  const noteFromEngine = has && typeof report.scoreNote === 'string' && report.scoreNote.trim() ? report.scoreNote.trim() : '';

  let level = 'none';
  let word = has ? 'Not enough data' : 'No scan yet';
  if (score != null) {
    if (score >= 80) { level = 'ok'; word = 'Well sealed'; } else if (score >= 50) { level = 'warn'; word = 'Needs attention'; } else { level = 'risk'; word = 'Exposed'; }
  }
  if (scanning) { level = 'none'; word = 'Scanning'; }

  let note;
  if (!has) note = 'The score appears after the first scan.';
  else if (noteFromEngine) note = noteFromEngine;
  else if (score == null) note = cov && cov.unknown ? `Score withheld: ${plural(cov.unknown, 'check', 'checks')} could not be measured from this computer.` : 'Score withheld: the scan did not produce enough results.';
  else if (cov && cov.unknown) note = `This score covers only the ${plural(cov.measured, 'check', 'checks')} that could be measured; ${plural(cov.unknown, 'check is', 'checks are')} unknown and not part of it.`;
  else note = 'Every check returned a result.';

  return {
    score,
    text: score == null ? DASH : String(score),
    level,
    word,
    note,
    coverage: has ? coverageText(report) : '',
    aria: score == null
      ? (has ? 'Security score not available. ' + note : 'Security score: no scan yet')
      : `Security score ${score} out of 100, ${word.toLowerCase()}. ${has ? coverageText(report) : ''}`.trim(),
  };
}

/**
 * Short risk summary for pills: never green while any check is unknown.
 * Returns { text, tone } where tone is 'risk' | 'ok' | 'unknown'.
 */
export function riskSummary(checks) {
  const c = countStatuses(checks);
  if (c.risk) return { text: plural(c.risk, 'risk', 'risks') + (c.unknown ? ` · ${c.unknown} unknown` : ''), tone: 'risk' };
  if (c.unknown) return { text: `No risks found · ${c.unknown} unknown`, tone: 'unknown' };
  return { text: 'No risks', tone: 'ok' };
}

/**
 * Wi-Fi signal text. Measured dBm only when rssiSource is 'measured'; otherwise the percentage,
 * with an estimated dBm marked as such. Missing rssiSource with a number is treated as estimated.
 */
export function signalText(wifi) {
  if (!wifi) return DASH;
  const pct = isNum(wifi.signalPct) ? Math.round(wifi.signalPct) : null;
  const rssi = isNum(wifi.rssi) ? Math.round(wifi.rssi) : null;
  if (rssi != null && wifi.rssiSource === 'measured') return pct != null ? `${rssi} dBm (${pct}%)` : `${rssi} dBm`;
  if (pct != null) return rssi != null ? `${pct}% (≈ ${rssi} dBm, estimated)` : `${pct}%`;
  if (rssi != null) return `≈ ${rssi} dBm (estimated)`;
  return DASH;
}

/** UPnP mappings split into enabled (open) and disabled ones. Missing `enabled` counts as open. */
export function splitMappings(maps) {
  const list = Array.isArray(maps) ? maps.filter(Boolean) : [];
  const open = list.filter((m) => m.enabled !== false);
  const disabled = list.filter((m) => m.enabled === false);
  return { open, disabled, all: list };
}

/** "3 open · 1 disabled" style header for the UPnP table. */
export function mappingsMeta(maps) {
  const { open, disabled } = splitMappings(maps);
  if (!open.length && !disabled.length) return '';
  const parts = [`${open.length} open`];
  if (disabled.length) parts.push(`${disabled.length} disabled`);
  return parts.join(' · ');
}

/** Icon kind for a device: a randomized MAC says nothing about the device type. */
export function deviceKind(d) {
  if (!d) return 'unknown';
  if (d.isGateway) return 'router';
  if (d.isThisComputer) return 'computer';
  return 'unknown';
}
