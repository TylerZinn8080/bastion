'use strict';

// Feedback & help (main process).
//
// Feedback opens a pre-filled "new issue" page for this fork on GitHub in the user's browser
// (https://github.com/TylerZinn8080/bastion/issues). Bastion itself sends nothing: the user reads
// the issue there and decides whether to submit it. GitHub issues are public, so no email field and
// nothing from scans, devices, connections or keys is ever attached. System info (app version, OS,
// arch) is added only when the user turns the switch on.
//
// Tipping was removed: it sent money to the original author's profile, and this fork has its own owner.
//
// Every IPC handler resolves with { ok: true, ... } or { ok: false, error } and never throws.

const os = require('node:os');
const { app, shell, clipboard } = require('electron');
const { isTrustedSender, isAllowedExternalUrl } = require('./guard');

const REPO_URL = 'https://github.com/TylerZinn8080/bastion';
const ISSUES_URL = `${REPO_URL}/issues`;
const NEW_ISSUE_URL = `${ISSUES_URL}/new`;

const FEEDBACK_MIN = 3;
const FEEDBACK_MAX = 2000; // same cap as the textarea in renderer/js/views/support.js
// Budget for the percent-encoded issue body; GitHub rejects very long new-issue URLs.
const ISSUE_BODY_ENCODED_MAX = 6000;
const KINDS = ['idea', 'bug', 'love'];
const KIND_TITLE = { idea: 'Idea', bug: 'Bug', love: 'Feedback' };

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const errText = (err) => String((err && err.message) || err || 'Something went wrong.');

/* ------------------------------------------------------------------ system info */

/** Public system details only: no home directory, no user or host name. */
function systemInfo() {
  let osVersion = os.release();
  try {
    if (typeof os.version === 'function') osVersion = `${os.version()} (${os.release()})`;
  } catch {
    // os.version() is missing on very old runtimes; the release number is enough.
  }
  const platform = process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux';
  return {
    platform,
    arch: process.arch,
    osVersion: String(osVersion).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120),
    appVersion: app.getVersion(),
  };
}

/* ------------------------------------------------------------------ feedback */

function validateFeedback(payload) {
  if (!isRecord(payload)) throw new Error('Invalid feedback.');
  if (!KINDS.includes(payload.kind)) throw new Error('Please pick what kind of feedback this is.');

  const message = typeof payload.message === 'string' ? payload.message.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';
  if (message.length < FEEDBACK_MIN) throw new Error('Please write a little more so we know what you mean.');
  if (message.length > FEEDBACK_MAX) throw new Error(`That message is a bit long. Please keep it under ${FEEDBACK_MAX} characters.`);

  let rating = null;
  if (payload.rating !== null && payload.rating !== undefined) {
    if (!Number.isInteger(payload.rating) || payload.rating < 1 || payload.rating > 5) throw new Error('Rating must be from 1 to 5.');
    rating = payload.rating;
  }

  return { kind: payload.kind, message, rating, includeSystemInfo: payload.includeSystemInfo === true };
}

function systemLines(sys) {
  return [`- App: Bastion ${sys.appVersion}`, `- OS: ${sys.platform} ${sys.osVersion}`, `- Arch: ${sys.arch}`].join('\n');
}

function firstLine(message) {
  const line = message.split('\n').find((l) => l.trim()) || '';
  const clean = line.trim().replace(/\s+/g, ' ');
  return clean.length > 70 ? `${clean.slice(0, 67)}...` : clean;
}

/**
 * Builds the GitHub new-issue URL. Metadata (rating, system info) goes after the message and is
 * never cut; only the message is shortened, by whole code points, until the encoded body fits.
 */
function issueParts(fb, sys) {
  const meta = [];
  if (fb.rating) meta.push(`Rating: ${fb.rating}/5`);
  if (fb.includeSystemInfo && sys) meta.push(systemLines(sys));
  const tail = meta.length ? `\n\n---\n${meta.join('\n')}` : '';
  const chars = Array.from(fb.message);
  let keep = chars.length;
  let body = fb.message + tail;
  let truncated = false;
  while (encodeURIComponent(body).length > ISSUE_BODY_ENCODED_MAX && keep > 0) {
    const ratio = ISSUE_BODY_ENCODED_MAX / encodeURIComponent(body).length;
    keep = Math.max(0, Math.min(keep - 1, Math.floor(keep * ratio)));
    body = `${chars.slice(0, keep).join('')}... [shortened: the full text is on your clipboard]${tail}`;
    truncated = true;
  }
  const title = `${KIND_TITLE[fb.kind]}: ${firstLine(fb.message)}`;
  return { url: `${NEW_ISSUE_URL}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`, truncated };
}

let feedbackBusy = false;

async function sendFeedback(payload) {
  const fb = validateFeedback(payload);
  if (feedbackBusy) throw new Error('Your last message is still being opened.');
  feedbackBusy = true;
  try {
    const { url, truncated } = issueParts(fb, systemInfo());
    if (!isAllowedExternalUrl(url)) throw new Error('Could not build the GitHub link. Please open the issues page instead.');
    try {
      await shell.openExternal(url);
    } catch {
      clipboard.writeText(fb.message);
      throw new Error(`Could not open your browser. Your message is on the clipboard; paste it into a new issue at ${ISSUES_URL}.`);
    }
    if (truncated) {
      clipboard.writeText(fb.message);
      return { via: 'github', message: 'GitHub is open in your browser. The message was too long for a link, so the full text is on your clipboard: paste it over the shortened part, then submit the issue.' };
    }
    return { via: 'github', message: 'GitHub is open in your browser with your message filled in. Review it there and press "Create" to submit it. Issues are public.' };
  } finally {
    feedbackBusy = false;
  }
}

async function openIssues() {
  await shell.openExternal(ISSUES_URL);
  return { url: ISSUES_URL };
}

/* ------------------------------------------------------------------ IPC */

function register(ipcMain) {
  const on = (channel, fn) => {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrustedSender(event)) return { ok: false, error: 'Blocked: not Bastion\'s own window.' };
      try {
        return { ok: true, ...(await fn(...args)) };
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
    });
  };

  on('support:send-feedback', (payload) => sendFeedback(payload));
  on('support:open-issues', () => openIssues());
  on('support:system-info', async () => ({ system: systemInfo() }));
}

module.exports = {
  register,
  // exported for tests; not used by main.js
  _internal: { validateFeedback, issueParts, systemLines, firstLine, ISSUES_URL, NEW_ISSUE_URL },
};
