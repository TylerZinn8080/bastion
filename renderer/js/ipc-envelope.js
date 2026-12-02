// Undoes electron/guard.js wrapIpcResult: contextBridge copies arrays by index only, so main sends a
// list that carries properties (errors, sweepNote) as { __bastionList: true, items, ...extras }.
// This turns it back into an array with those properties, so views see the engine's shape.
// Anything that is not an envelope passes through unchanged (the browser mock returns plain arrays).

export const ENVELOPE_KEY = '__bastionList';

function isEnvelope(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && v[ENVELOPE_KEY] === true && Array.isArray(v.items);
}

function unwrapList(env) {
  const out = env.items.slice();
  for (const [k, v] of Object.entries(env)) {
    // Never let an extra overwrite array internals (length) or touch the prototype chain.
    if (k === ENVELOPE_KEY || k === 'items' || k === 'length' || k === '__proto__' || k === 'constructor' || /^\d+$/.test(k)) continue;
    out[k] = v;
  }
  return out;
}

/** Unwraps an envelope result, or envelopes in the fields of an object result (one level deep). */
export function unwrapIpcResult(value) {
  if (isEnvelope(value)) return unwrapList(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  let out = null;
  for (const [k, v] of Object.entries(value)) {
    if (!isEnvelope(v)) continue;
    out = out || { ...value };
    out[k] = unwrapList(v);
  }
  return out || value;
}

/** Wraps every method of the preload API so promise results are unwrapped before views see them. */
export function withUnwrappedResults(source) {
  const out = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'function') {
      out[key] = (...args) => {
        const r = value(...args);
        return r && typeof r.then === 'function' ? r.then(unwrapIpcResult) : r;
      };
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = withUnwrappedResults(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
