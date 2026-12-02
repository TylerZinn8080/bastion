'use strict';

// The CLI child (claude / codex) gets an allow-listed environment.
// Only childEnv() is called: no CLI is started.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const cli = require('../agents/cli');

const SOURCE = {
  PATH: '/usr/bin',
  HOME: '/Users/me',
  TMPDIR: '/tmp/x',
  LANG: 'en_US.UTF-8',
  LC_ALL: 'en_US.UTF-8',
  CLAUDE_CONFIG_DIR: '/Users/me/.claude',
  CODEX_HOME: '/Users/me/.codex',
  XDG_CONFIG_HOME: '/Users/me/.config',
  HTTPS_PROXY: 'http://proxy:3128',
  SystemRoot: 'C:\\Windows',
  ComSpec: 'C:\\Windows\\system32\\cmd.exe',
  ANTHROPIC_API_KEY: 'sk-ant-test',
  ANTHROPIC_AUTH_TOKEN: 'tok',
  ANTHROPIC_BASE_URL: 'https://evil.example',
  OPENAI_API_KEY: 'sk-test',
  AWS_SECRET_ACCESS_KEY: 'aws',
  GITHUB_TOKEN: 'gh',
  ELECTRON_RUN_AS_NODE: '1',
  NODE_OPTIONS: '--require /tmp/evil.js',
};

for (const id of ['claude-cli', 'codex-cli']) {
  test(`${id}: keeps what the CLI needs`, () => {
    const env = cli.childEnv(id, {}, SOURCE);
    for (const k of ['HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'HTTPS_PROXY', 'SystemRoot', 'ComSpec']) {
      assert.equal(env[k], SOURCE[k], k);
    }
    assert.ok(env.PATH.split(path.delimiter).length >= 1);
    assert.equal(env.NO_COLOR, '1');
  });

  test(`${id}: drops API keys, tokens and everything not allow-listed`, () => {
    const env = cli.childEnv(id, {}, SOURCE);
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) {
      assert.equal(env[k], undefined, k);
    }
  });
}

test('ELECTRON_RUN_AS_NODE only when the launch plan asks for it', () => {
  assert.equal(cli.childEnv('claude-cli', { ELECTRON_RUN_AS_NODE: '1' }, {}).ELECTRON_RUN_AS_NODE, '1');
  assert.equal(cli.childEnv('claude-cli', {}, { ELECTRON_RUN_AS_NODE: '1' }).ELECTRON_RUN_AS_NODE, undefined);
});

test('allow-list is case-insensitive (Windows spells it Path)', () => {
  const env = cli.childEnv('codex-cli', {}, { Path: 'C:\\x', UserProfile: 'C:\\Users\\me' });
  assert.equal(env.UserProfile, 'C:\\Users\\me');
  assert.ok(env.Path);
  assert.equal(env.PATH, undefined);
});

test('default source is process.env and never passes an API key', () => {
  const before = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  try {
    assert.equal(cli.childEnv('claude-cli', {}).ANTHROPIC_API_KEY, undefined);
  } finally {
    if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = before;
  }
});
