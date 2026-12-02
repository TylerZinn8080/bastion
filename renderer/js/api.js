// The only way the renderer talks to the system. Inside Electron this is window.bastion
// (see electron/preload.js). The sample-data mock loads ONLY for the local preview server
// (`npm run preview`, http://127.0.0.1 or http://localhost), where it is labelled "Sample data".
// Anywhere else without window.bastion (a packaged app whose preload failed) shows an error
// screen and stops: never sample data (docs/CONTRACT.md, honesty rule 6).

import { withUnwrappedResults } from './ipc-envelope.js';

const PREVIEW_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLocalPreview(loc) {
  return !!loc && (loc.protocol === 'http:' || loc.protocol === 'https:') && PREVIEW_HOSTS.has(loc.hostname);
}

function showScannerError() {
  document.body.classList.add('is-fatal');
  const box = document.createElement('section');
  box.className = 'fatal-screen';
  box.setAttribute('role', 'alert');
  const eyebrow = document.createElement('p');
  eyebrow.className = 'eyebrow';
  eyebrow.textContent = 'Bastion';
  const title = document.createElement('h1');
  title.textContent = "Bastion's scanner did not start.";
  const body = document.createElement('p');
  body.textContent = 'The connection between this window and the network scanner is missing, so Bastion cannot read your network. '
    + 'Nothing is shown rather than made-up data. Quit Bastion and open it again; if this keeps happening, reinstall it '
    + 'or report it at github.com/TylerZinn8080/bastion/issues.';
  box.append(eyebrow, title, body);
  const app = document.getElementById('app');
  if (app) app.replaceChildren(box);
  else document.body.replaceChildren(box);
}

let api;
if (window.bastion) {
  // Lists that carry errors / sweepNote arrive as envelopes (electron/guard.js); unwrap them here.
  api = withUnwrappedResults(window.bastion);
} else if (isLocalPreview(window.location)) {
  api = (await import('./mock-api.js')).default;
} else {
  showScannerError();
  // Stops app.js (and every module that imports this one) from running.
  throw new Error("Bastion's scanner did not start: window.bastion is missing.");
}

document.body.classList.add(`platform-${api.platform}`);
if (api.platform === 'browser-mock') document.body.classList.add('is-mock');

export const isMock = api.platform === 'browser-mock';
export default api;
