'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

test('openFix refuses inherited object keys as targets', async () => {
  const opened = [];
  const origLoad = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return { shell: { openExternal: async (u) => { opened.push(u); } } };
    return origLoad.call(this, req, ...rest);
  };
  try {
    const { openFix } = require('../engine/fixes');
    for (const t of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const r = await openFix(t, { openExternal: async (u) => { opened.push(u); } });
      assert.equal(r.ok, false, t);
    }
    assert.deepEqual(opened, []);
  } finally {
    Module._load = origLoad;
  }
});
