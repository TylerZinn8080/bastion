'use strict';

// The subscription-CLI disclosure gate (agents/index.js) and the fixed CLI argv
// (agents/cli.js). No CLI is started: cli.ask / cli.test / cli.status are stubbed.

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cli = require('../agents/cli');
const agents = require('../agents');

const calls = [];
const real = { ask: cli.ask, test: cli.test, status: cli.status };
cli.ask = async (id, opts) => { calls.push(['ask', id, opts]); return { ok: true, model: 'default', text: 'OK' }; };
cli.test = async (id) => { calls.push(['test', id]); return { ok: true, model: 'default', text: 'OK' }; };
cli.status = async () => ({ installed: true, loggedIn: true, version: '9.9.9', path: '/x/claude', authMethod: 'claude.ai', models: null, error: null });

let dir = null;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bastion-consent-'));
  agents.init(dir);
  calls.length = 0;
});
after(() => {
  Object.assign(cli, real);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

for (const id of ['claude-cli', 'codex-cli']) {
  test(`${id}: ask is refused in main before the disclosure was acknowledged`, async () => {
    const r = await agents.ask(id, 'Is my router safe?', null);
    assert.equal(r.ok, false);
    assert.equal(r.needsConsent, true);
    assert.match(r.error, /Open Agents/);
    assert.equal(calls.length, 0, 'the CLI must not be started');
  });

  test(`${id}: test is refused before acknowledgement too`, async () => {
    const r = await agents.test(id);
    assert.equal(r.ok, false);
    assert.equal(r.needsConsent, true);
    assert.equal(calls.length, 0);
  });

  test(`${id}: after acknowledgeCli the CLI runs, and the choice is persisted`, async () => {
    assert.deepEqual(agents.acknowledgeCli(id), { ok: true });
    const r = await agents.ask(id, 'Is my router safe?', null);
    assert.equal(r.ok, true);
    assert.equal(calls.filter((c) => c[0] === 'ask' && c[1] === id).length, 1);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'agent-settings.json'), 'utf8'));
    assert.equal(saved[id].consent.v, agents.CLI_CONSENT_VERSION);
    const t = await agents.test(id);
    assert.equal(t.ok, true);
  });
}

test('acknowledgement is per provider', async () => {
  agents.acknowledgeCli('claude-cli');
  assert.equal((await agents.ask('codex-cli', 'q', null)).needsConsent, true);
  const list = await agents.providers();
  assert.equal(list.find((p) => p.id === 'claude-cli').cli.acknowledged, true);
  assert.equal(list.find((p) => p.id === 'codex-cli').cli.acknowledged, false);
});

test('an older disclosure version does not count', async () => {
  fs.writeFileSync(path.join(dir, 'agent-settings.json'), JSON.stringify({ 'claude-cli': { consent: { v: 0 } } }));
  assert.equal((await agents.ask('claude-cli', 'q', null)).needsConsent, true);
  fs.writeFileSync(path.join(dir, 'agent-settings.json'), JSON.stringify({ 'claude-cli': { consent: true } }));
  assert.equal((await agents.ask('claude-cli', 'q', null)).needsConsent, true);
});

test('acknowledgeCli rejects anything but a CLI provider id', () => {
  for (const bad of ['claude', 'openai', 'grok', '', null, undefined, 42, {}, '__proto__', 'constructor', 'claude-cli ']) {
    assert.equal(agents.acknowledgeCli(bad).ok, false, String(bad));
  }
  assert.equal(fs.existsSync(path.join(dir, 'agent-settings.json')), false);
});

test('API-key providers are not gated by the disclosure', async () => {
  const r = await agents.ask('grok', 'q', null);
  assert.equal(r.needsConsent, undefined);
  assert.match(r.error, /No API key/);
});

// ---------------------------------------------------------------- fixed argv

test('claudeArgs: fixed flags, only paths and a valid model vary', () => {
  const base = cli.claudeArgs({ settingsFile: '/r/settings.json', promptFile: '/r/system.txt' });
  assert.deepEqual(base, [
    '-p', '--output-format', 'json', '--tools', '', '--disallowedTools', '*', '--strict-mcp-config',
    '--permission-mode', 'dontAsk', '--setting-sources', 'project', '--settings', '/r/settings.json',
    '--disable-slash-commands', '--no-session-persistence', '--system-prompt-file', '/r/system.txt',
  ]);
  assert.ok(base.every((a) => typeof a === 'string'));
  assert.deepEqual(cli.claudeArgs({ settingsFile: '/s', promptFile: '/p', safeMode: true, model: 'opus' }).slice(-3), ['--safe-mode', '--model', 'opus']);
  // safeMode must be exactly true; a bad model is dropped, never passed through.
  assert.ok(!cli.claudeArgs({ settingsFile: '/s', promptFile: '/p', safeMode: 'yes' }).includes('--safe-mode'));
  for (const bad of ['--dangerously-skip-permissions', 'a b', 'x;rm -rf', '']) {
    assert.ok(!cli.claudeArgs({ settingsFile: '/s', promptFile: '/p', model: bad }).includes('--model'), bad);
  }
  assert.ok(!cli.claudeArgs({ settingsFile: '/s', promptFile: '/p' }).includes('--bare'), '--bare would drop the subscription login');
});

test('codexArgs: fixed flags, prompt on stdin, only a valid model varies', () => {
  const a = cli.codexArgs({});
  assert.deepEqual(a.slice(0, 13), ['exec', '--json', '--color', 'never', '--skip-git-repo-check', '--ephemeral',
    '--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only', '-c', 'approval_policy=never', '-c']);
  assert.equal(a[a.length - 1], '-');
  assert.ok(a.includes('features.shell_tool=false'));
  assert.ok(a.includes('features.code_mode_host=false'));
  assert.ok(!a.includes('-m'));
  assert.deepEqual(cli.codexArgs({ model: 'gpt-5' }).slice(-3), ['-m', 'gpt-5', '-']);
  assert.ok(!cli.codexArgs({ model: '-c x=1' }).includes('-m'));
});

test('childEnv: only CLAUDE_CODE_DISABLE_AUTO_MEMORY is added, and only for Claude Code', () => {
  const source = { HOME: '/Users/me', LANG: 'C' };
  const claude = cli.childEnv('claude-cli', {}, source);
  const codex = cli.childEnv('codex-cli', {}, source);
  assert.deepEqual(Object.keys(claude).sort(), ['CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'HOME', 'LANG', 'NO_COLOR', 'PATH']);
  assert.equal(claude.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  assert.deepEqual(Object.keys(codex).sort(), ['HOME', 'LANG', 'NO_COLOR', 'PATH']);
  // A user's own value cannot turn auto-memory back on.
  assert.equal(cli.childEnv('claude-cli', {}, { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' }).CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
});

test('runDir: random 0700 folder in os.tmpdir(), empty cwd, removed by cleanup', () => {
  const rd = cli.runDir();
  try {
    assert.ok(rd.dir.startsWith(path.join(os.tmpdir(), 'bastion-run-')));
    assert.ok(!rd.dir.includes('userData') && !rd.dir.includes(dir));
    assert.deepEqual(fs.readdirSync(rd.cwd), []);
    if (process.platform !== 'win32') assert.equal(fs.statSync(rd.dir).mode & 0o077, 0);
  } finally { rd.cleanup(); }
  assert.equal(fs.existsSync(rd.dir), false);
});

test('a corrupt or hostile settings file fails closed', async () => {
  for (const text of ['{not json', '[]', '"x"', '{"claude-cli":"yes"}', '{"claude-cli":{"consent":{"v":"1"}}}', '{"__proto__":{"consent":{"v":9}}}']) {
    fs.writeFileSync(path.join(dir, 'agent-settings.json'), text);
    assert.equal((await agents.ask('claude-cli', 'q', null)).needsConsent, true, text);
  }
});
