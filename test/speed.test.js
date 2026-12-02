'use strict';

// Speed test engine: pure helpers and failure handling. No real network: every request goes
// through a fake fetch installed with _test.setFetch.

const test = require('node:test');
const assert = require('node:assert/strict');

const speed = require('../engine/speed.js');

const { percentile, median, pingStats, serverDuration, emptyResult, finishPhase, unmeasured, listWords, setFetch } = speed._test;

const NUMBER_FIELDS = ['pingMs', 'jitterMs', 'downMbps', 'upMbps'];

function headers(map = {}) {
  const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (k) => (k.toLowerCase() in lower ? lower[k.toLowerCase()] : null) };
}

function fakeResponse(status, { body = new Uint8Array(0), hdrs = {} } = {}) {
  let sent = false;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: headers({ 'cf-ray': 'abc-AMS', ...hdrs }),
    arrayBuffer: async () => body.buffer,
    body: {
      cancel: async () => {},
      getReader: () => ({
        read: async () => {
          if (sent || !body.byteLength) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: body };
        },
        releaseLock: () => {},
      }),
    },
  };
}

// Ping and speeds are never 0 (0 used to mean "failed"). Jitter can truly be 0 (identical round
// trips), so it only has to be null or a non-negative number.
function assertNoZeros(result) {
  assert.ok(result.jitterMs === null || (typeof result.jitterMs === 'number' && result.jitterMs >= 0), 'jitterMs is null or >= 0');
  for (const k of ['pingMs', 'downMbps', 'upMbps']) {
    assert.notEqual(result[k], 0, `${k} must never be 0`);
    assert.ok(result[k] === null || (typeof result[k] === 'number' && result[k] > 0), `${k} is null or positive`);
  }
}

test.afterEach(() => setFetch(null));

test('percentile picks the nearest-rank value', () => {
  const v = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  assert.equal(percentile(v, 90), 90);
  assert.equal(percentile(v, 50), 50);
  assert.equal(percentile(v, 100), 100);
  assert.equal(percentile([5], 90), 5);
  assert.equal(percentile([3, 1, 2], 90), 3);
});

test('percentile and median of no samples are null, not 0', () => {
  assert.equal(percentile([], 90), null);
  assert.equal(median([]), null);
});

test('median handles odd and even counts without mutating the input', () => {
  const v = [3, 1, 2];
  assert.equal(median(v), 2);
  assert.deepEqual(v, [3, 1, 2]);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test('pingStats: jitter is null with a single sample', () => {
  assert.deepEqual(pingStats([12.34]), { pingMs: 12.3, jitterMs: null });
  assert.equal(pingStats([]), null);
});

test('pingStats: jitter is the mean consecutive difference', () => {
  assert.deepEqual(pingStats([10, 14, 12]), { pingMs: 12, jitterMs: 3 });
});

test('serverDuration sums dur= values and ignores cfL4', () => {
  const h = headers({ 'server-timing': 'cfL4;desc="?proto=TCP";dur=99, cfSpeedEdge;dur=7, cfSpeedWorker;dur=47' });
  assert.equal(serverDuration(h), 54);
  assert.equal(serverDuration(headers()), 0);
});

test('emptyResult has every number null', () => {
  const r = emptyResult('2026-01-01T00:00:00.000Z');
  for (const k of NUMBER_FIELDS) assert.equal(r[k], null);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.notes, []);
});

test('unmeasured and listWords name the missing phases', () => {
  const r = { ...emptyResult('x'), pingMs: 10, jitterMs: 1 };
  assert.deepEqual(unmeasured(r), ['download', 'upload']);
  assert.equal(listWords(unmeasured(r)), 'Download and upload');
  assert.equal(listWords(unmeasured(emptyResult('x'))), 'Ping, jitter, download and upload');
  assert.equal(listWords(['upload']), 'Upload');
});

test('unreachable server: every number null, with an explanation', async () => {
  setFetch(async () => {
    throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  });
  const r = await speed.speedTest();
  for (const k of NUMBER_FIELDS) assert.equal(r[k], null);
  assert.ok(r.errors.some((e) => e.includes('Could not reach speed.cloudflare.com') && e.includes('ENOTFOUND')));
  assert.ok(r.errors.some((e) => e.includes('not measured')));
});

test('rate-limited ping: null numbers and the 429 message', async () => {
  setFetch(async () => fakeResponse(429));
  const r = await speed.speedTest();
  for (const k of NUMBER_FIELDS) assert.equal(r[k], null);
  assert.ok(r.errors.some((e) => e.includes('HTTP 429')));
});

test('ping works but download and upload fail: those are null, with reasons', async () => {
  setFetch(async (url) => {
    if (String(url).includes('bytes=0')) return fakeResponse(200, { hdrs: { 'server-timing': 'cfSpeedWorker;dur=0' } });
    if (String(url).includes('__down')) return fakeResponse(503);
    throw new Error('connection reset');
  });
  const r = await speed.speedTest();
  assert.equal(typeof r.pingMs, 'number');
  assert.ok(r.pingMs > 0);
  assert.equal(r.downMbps, null);
  assert.equal(r.upMbps, null);
  assertNoZeros(r);
  assert.ok(r.errors.some((e) => e.startsWith('Download could not be measured:') && e.includes('HTTP 503')));
  assert.ok(r.errors.some((e) => e.startsWith('Upload could not be measured:') && e.includes('connection reset')));
  assert.equal(r.server, 'Cloudflare AMS');
});

test('upload rejected with HTTP 429: upload null, rate-limit noted', async () => {
  setFetch(async (url) => {
    if (String(url).includes('bytes=0')) return fakeResponse(200);
    if (String(url).includes('__down')) return fakeResponse(503);
    return fakeResponse(429);
  });
  const r = await speed.speedTest();
  assert.equal(r.upMbps, null);
  assertNoZeros(r);
  assert.ok(r.errors.some((e) => e.startsWith('Upload could not be measured:') && e.includes('429')));
});

test('cancel during download: download and upload are null, never 0', async () => {
  let cancelled = false;
  setFetch(async (url, opts) => {
    if (String(url).includes('bytes=0')) return fakeResponse(200);
    if (!cancelled) {
      cancelled = true;
      setImmediate(() => speed.cancelSpeedTest());
    }
    // Hangs until the test is cancelled, like a slow download.
    return new Promise((_, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (opts.signal.aborted) abort();
      else opts.signal.addEventListener('abort', abort, { once: true });
    });
  });
  const r = await speed.speedTest();
  assert.ok(r.pingMs > 0);
  assert.equal(r.downMbps, null);
  assert.equal(r.upMbps, null);
  assertNoZeros(r);
  const msg = r.errors.find((e) => e.startsWith('Speed test cancelled.'));
  assert.ok(msg, 'has a cancel message');
  assert.match(msg, /Download and upload were not measured/);
  assert.ok(!r.errors.some((e) => /reported as 0/.test(e)));
});

test('a second test while one runs is refused with null numbers', async () => {
  let release;
  setFetch(
    (url, opts) =>
      new Promise((resolve, reject) => {
        release = () => resolve(fakeResponse(503));
        opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      })
  );
  const first = speed.speedTest();
  const second = await speed.speedTest();
  for (const k of NUMBER_FIELDS) assert.equal(second[k], null);
  assert.ok(second.errors[0].includes('already running'));
  speed.cancelSpeedTest();
  if (release) release();
  const r = await first;
  assertNoZeros(r);
});

test('cancelSpeedTest with nothing running reports ok: false', () => {
  assert.deepEqual(speed.cancelSpeedTest(), { ok: false });
});

test('with no data at all, every throughput progress event reports null, not 0', async () => {
  setFetch(async (url) => {
    if (String(url).includes('bytes=0')) return fakeResponse(200);
    return fakeResponse(503);
  });
  const events = [];
  await speed.speedTest((p) => events.push(p));
  const throughput = events.filter((x) => x.phase === 'download' || x.phase === 'upload');
  assert.ok(throughput.length >= 1, 'the upload phase always emits a final event');
  for (const e of throughput) assert.equal(e.mbps, null);
  assert.equal(events[events.length - 1].phase, 'done');
});

test('finishPhase: zero, NaN and Infinity are not measurements', () => {
  for (const bad of [0, -1, NaN, Infinity, undefined, null]) {
    const r = finishPhase(bad, null);
    assert.equal(r.mbps, null);
    assert.match(r.error, /no usable measurement/);
  }
  assert.deepEqual(finishPhase(123.456, null), { mbps: 123.46, error: null, warning: null });
});

test('single ping answer: jitter null with a note, not an error', async () => {
  let pings = 0;
  setFetch(async (url) => {
    if (String(url).includes('bytes=0')) {
      pings += 1;
      // warm-up and the first sample answer; everything after fails
      if (pings <= 2) return fakeResponse(200);
      throw new Error('timeout');
    }
    return fakeResponse(503);
  });
  const r = await speed.speedTest();
  assert.ok(r.pingMs > 0);
  assert.equal(r.jitterMs, null);
  assert.ok(r.notes.some((n) => n.startsWith('Jitter was not measured')));
  assert.ok(!r.errors.some((e) => /jitter/i.test(e)));
});

test('cancelled result carries cancelled: true; a finished one does not', async () => {
  let asked = false;
  setFetch(async (url, opts) => {
    if (String(url).includes('bytes=0')) return fakeResponse(200);
    if (!asked) {
      asked = true; // cancel once, so no stray cancel reaches a later test
      setImmediate(() => speed.cancelSpeedTest());
    }
    return new Promise((_, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (opts.signal.aborted) abort();
      else opts.signal.addEventListener('abort', abort, { once: true });
    });
  });
  const c = await speed.speedTest();
  assert.equal(c.cancelled, true);
  setFetch(async (url) => (String(url).includes('bytes=0') ? fakeResponse(200) : fakeResponse(503)));
  const f = await speed.speedTest();
  assert.equal(f.cancelled, undefined);
});

// ---------- success path through the real 3-stream / p90 logic ----------

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      const abort = () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
  });

// Download: 64 kB every 5 ms per stream (about 100 Mbps each). The very first stream stalls for
// STALL_MS before its first byte, so the first progress window has no rate yet.
// Upload: each POST takes size / 10 MB/s (about 80 Mbps per stream).
const CHUNK = new Uint8Array(64 * 1024);
const STALL_MS = 300;

function streamingFetch() {
  let firstDownload = true;
  return async (url, opts = {}) => {
    const u = String(url);
    const signal = opts.signal;
    if (u.includes('bytes=0')) return fakeResponse(200, { hdrs: { 'server-timing': 'cfSpeedWorker;dur=0' } });
    if (u.includes('__down')) {
      const total = Number(new URL(u).searchParams.get('bytes'));
      const stall = firstDownload ? STALL_MS : 0;
      firstDownload = false;
      let sent = 0;
      let started = false;
      return {
        status: 200,
        ok: true,
        headers: headers({ 'cf-ray': 'abc-AMS' }),
        body: {
          cancel: async () => {},
          getReader: () => ({
            read: async () => {
              if (!started) { started = true; await sleep(stall, signal); }
              if (sent >= total) return { done: true, value: undefined };
              await sleep(5, signal);
              const n = Math.min(CHUNK.byteLength, total - sent);
              sent += n;
              return { done: false, value: CHUNK.subarray(0, n) };
            },
            releaseLock: () => {},
          }),
        },
      };
    }
    // upload
    const size = opts.body ? opts.body.byteLength : 0;
    await sleep(Math.max(5, (size / 10e6) * 1000), signal);
    return fakeResponse(200);
  };
}

test('success path: positive, finite download and upload from streamed bytes', { timeout: 30000 }, async () => {
  setFetch(streamingFetch());
  const events = [];
  const r = await speed.speedTest((p) => events.push(p));

  assert.equal(r.cancelled, undefined);
  for (const k of ['pingMs', 'downMbps', 'upMbps']) {
    assert.ok(Number.isFinite(r[k]) && r[k] > 0, `${k} is a positive finite number, got ${r[k]}`);
  }
  assert.ok(Number.isFinite(r.jitterMs) && r.jitterMs >= 0);
  // Three streams at roughly 100 Mbps (down) and 80 Mbps (up) each; generous bounds for timer drift.
  assert.ok(r.downMbps > 20 && r.downMbps < 2000, `downMbps plausible: ${r.downMbps}`);
  assert.ok(r.upMbps > 20 && r.upMbps < 2000, `upMbps plausible: ${r.upMbps}`);
  assert.ok(!r.errors.some((e) => /could not be measured/.test(e)), r.errors.join(' | '));

  // Stalled first window: early download events carry null, never a fake 0.
  const down = events.filter((e) => e.phase === 'download');
  assert.ok(down.length > 3);
  assert.equal(down[0].mbps, null);
  const firstRate = down.findIndex((e) => e.mbps != null);
  assert.ok(firstRate > 0, 'a rate appears only after the first full window');
  for (const e of down.slice(0, firstRate)) assert.equal(e.mbps, null);
  // Once data flows, no throughput event is 0 or non-finite.
  for (const e of events.filter((x) => (x.phase === 'download' || x.phase === 'upload') && x.mbps != null)) {
    assert.ok(Number.isFinite(e.mbps) && e.mbps > 0, `live mbps ${e.mbps}`);
  }
  assert.ok(events.some((e) => e.phase === 'upload' && e.mbps > 0));
});
