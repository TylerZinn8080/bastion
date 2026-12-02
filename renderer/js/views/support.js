// Feedback & help view. Feedback (idea / bug / love, optional rating, message, optional app version
// and OS) opens a pre-filled issue on this fork's GitHub page in the browser, where the user reviews
// and submits it. Bastion sends nothing itself. Talks only to api.support.* (electron/support.js);
// every call resolves { ok, ... } or { ok: false, error }.

import { initGlowKit } from '../glow-kit.js';

const ISSUES_URL = 'https://github.com/TylerZinn8080/bastion/issues';
const MSG_MIN = 3;
const MSG_MAX = 2000;
const RATING_LABELS = ['Not great', 'Could be better', 'It is okay', 'Pretty good', 'Love it'];
const PLACEHOLDERS = {
  idea: 'What would make Bastion more useful on your network?',
  bug: 'What happened, and what did you expect instead?',
  love: 'What do you like about Bastion?',
};
const SEND_SUB = { idea: 'Idea', bug: 'Bug report', love: 'Kind words' };

const ICONS = {
  shield: '<path d="M12 2.5l8 3.2v5.6c0 5-3.4 9.1-8 10.7-4.6-1.6-8-5.7-8-10.7V5.7z"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5s1.2-6.2 3.6-8.5z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chat: '<path d="M4.5 5.5h15v10h-8l-4.5 3.5v-3.5h-2.5z"/>',
  eye: '<path d="M2.9 12s3.3-6 9.1-6 9.1 6 9.1 6-3.3 6-9.1 6-9.1-6-9.1-6z"/><circle cx="12" cy="12" r="2.5"/>',
};
const icon = (name, cls = '') => `<svg class="su-ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.6l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';

const errMsg = (err, fallback) => String((err && err.message) || err || fallback);

export function mount(el, ctx) {
  const { api, toast } = ctx;
  const support = api.support;
  let alive = true;
  let kind = 'idea';
  let rating = null;
  let hoverRating = null;
  let includeSys = false;
  let sending = false;
  let system = null;

  el.innerHTML = `
    <section class="v-support view-pad" aria-labelledby="su-title">
      <header class="su-head">
        <div>
          <p class="eyebrow">Feedback &amp; help</p>
          <h1 class="h-display" id="su-title">Tell us what you found.</h1>
        </div>
        <p class="su-lede">Bastion is free and open source. Ideas, bugs and questions go to its GitHub issues, where you can follow the answer.</p>
      </header>

      <div class="su-grid">
        <section class="su-card su-help" aria-labelledby="su-help-title">
          <p class="su-kicker"><span class="dot dot--info"></span>GitHub issues</p>
          <h2 class="su-h2" id="su-help-title">Browse or report a problem</h2>
          <p class="su-fine">See whether someone already reported it, or open a new issue. This opens github.com/TylerZinn8080/bastion/issues in your browser.</p>
          <div class="su-row"><button type="button" class="btn btn--outline" data-issues>${icon('globe')}Open GitHub issues</button></div>
        </section>

        <section class="su-card su-fb" aria-labelledby="su-fb-title">
          <div class="su-fb-h">
            <div>
              <p class="su-kicker"><span class="dot dot--info"></span>Opens in your browser</p>
              <h2 class="su-h2" id="su-fb-title">Write it here, submit it on GitHub</h2>
            </div>
            <p class="su-fine">Your text is filled into a new GitHub issue. Nothing is sent until you press "Create" there. GitHub issues are public, so leave out anything private.</p>
          </div>

          <div class="su-state" data-fb-done role="status" hidden>
            <span class="su-badge su-badge--mint">${icon('check')}</span>
            <h3>GitHub is open in your browser</h3>
            <p data-fb-done-text></p>
            <div class="su-row"><button type="button" class="btn btn--outline" data-fb-again>${icon('chat')}Write another</button></div>
          </div>

          <form class="su-form" data-fb-form novalidate>
            <div class="su-sec su-sec--row">
              <div class="su-sec-h">
                <b>What is it about?</b>
                <div class="gk-segment su-seg" role="tablist" aria-label="Feedback type" data-kind>
                  <button role="tab" aria-selected="true" data-value="idea">Idea</button>
                  <button role="tab" aria-selected="false" data-value="bug">Bug</button>
                  <button role="tab" aria-selected="false" data-value="love">Love</button>
                </div>
              </div>
              <div class="su-sec-h">
                <b>How is Bastion working for you?</b>
                <div class="su-rate">
                  <div class="su-stars" role="radiogroup" aria-label="Rating" data-stars>
                    ${[1, 2, 3, 4, 5].map((n) => `<button type="button" role="radio" class="su-star" aria-checked="false" tabindex="${n === 1 ? 0 : -1}" aria-label="${n} ${n === 1 ? 'star' : 'stars'}, ${RATING_LABELS[n - 1]}" data-star="${n}">${STAR}</button>`).join('')}
                  </div>
                  <span class="su-rate-label" aria-hidden="true" data-rate-label>Optional</span>
                </div>
              </div>
            </div>

            <label class="su-field">
              <span class="su-sec-h"><span class="su-label">Message</span><span class="su-count" data-msg-count>0/${MSG_MAX}</span></span>
              <textarea class="field su-textarea" rows="5" maxlength="${MSG_MAX}" placeholder="${PLACEHOLDERS.idea}" aria-describedby="su-msg-hint" data-msg></textarea>
              <span class="su-hint" id="su-msg-hint" data-msg-hint>Ctrl + Enter to open on GitHub</span>
            </label>

            <div class="su-field su-sys">
              <div class="su-switch">
                <span class="su-switch__txt">
                  <b id="su-sys-label">Include app version and OS</b>
                  <span data-sys-hint>Off unless you turn it on. Nothing else from your computer is added.</span>
                </span>
                <button class="gk-toggle" type="button" role="switch" aria-checked="false" aria-labelledby="su-sys-label" data-sys></button>
              </div>
              <pre class="su-pre" aria-label="System info that will be included" data-sys-pre hidden></pre>
            </div>

            <div class="su-actions">
              <button type="submit" class="gk-btn gk-btn--primary su-go" data-fb-go disabled>${icon('globe')}<span>Open on GitHub</span><small data-fb-go-sub>Idea</small></button>
              <span class="su-hint" data-fb-go-hint>Write at least ${MSG_MIN} characters.</span>
            </div>
          </form>

          <ul class="su-promises" aria-label="How feedback is handled">
            <li>${icon('eye')}You review the issue on GitHub before anything is posted.</li>
            <li>${icon('shield')}No scan results, device lists or addresses are added.</li>
            <li>${icon('lock')}Issues are public: no email field, and nothing private is needed.</li>
          </ul>
        </section>
      </div>
    </section>`;

  const $ = (sel) => el.querySelector(sel);
  const glowCleanup = initGlowKit(el);

  async function openIssues() {
    try {
      const res = support && typeof support.openIssues === 'function'
        ? await support.openIssues()
        : await api.app.openExternal(ISSUES_URL);
      if (res && res.ok === false) toast(res.error || 'Could not open your browser.', 'risk');
    } catch (err) {
      toast(errMsg(err, 'Could not open your browser.'), 'risk');
    }
  }
  $('[data-issues]').addEventListener('click', openIssues);

  const form = $('[data-fb-form]');
  const msgIn = $('[data-msg]');
  const sysToggle = $('[data-sys]');
  const stars = [...el.querySelectorAll('[data-star]')];

  function renderSys() {
    const pre = $('[data-sys-pre]');
    pre.hidden = !includeSys;
    if (!includeSys) return;
    pre.textContent = system
      ? [['app', `Bastion ${system.appVersion}`], ['os', system.osVersion], ['platform', `${system.platform} / ${system.arch}`]]
        .map(([k, v]) => `${k.padEnd(10)}${v}`).join('\n')
      : 'System details are still loading.';
  }

  function renderSysHint() {
    $('[data-sys-hint]').textContent = kind === 'bug' && !includeSys
      ? 'Off. Turning this on helps reproduce bugs. Nothing else from your computer is added.'
      : 'Off unless you turn it on. Nothing else from your computer is added.';
  }

  function renderStars() {
    const shown = hoverRating ?? rating ?? 0;
    stars.forEach((b, i) => {
      const n = i + 1;
      b.classList.toggle('is-lit', shown >= n);
      b.setAttribute('aria-checked', String(rating === n));
      b.tabIndex = (rating ?? 1) === n ? 0 : -1;
    });
    $('[data-rate-label]').textContent = shown ? RATING_LABELS[shown - 1] : 'Optional';
  }

  function renderFb() {
    const tooShort = msgIn.value.trim().length < MSG_MIN;
    $('[data-msg-count]').textContent = `${msgIn.value.length}/${MSG_MAX}`;
    $('[data-msg-count]').classList.toggle('is-near', msgIn.value.length > MSG_MAX - 100);
    $('[data-msg-hint]').textContent = tooShort && msgIn.value.length > 0 ? `A few more characters, please (at least ${MSG_MIN})` : 'Ctrl + Enter to open on GitHub';
    const go = $('[data-fb-go]');
    go.disabled = tooShort || sending;
    go.classList.toggle('is-busy', sending);
    $('[data-fb-go-sub]').textContent = sending ? 'Opening' : SEND_SUB[kind];
    $('[data-fb-go-hint]').hidden = !tooShort;
    msgIn.placeholder = PLACEHOLDERS[kind];
  }

  async function send() {
    const message = msgIn.value.trim();
    if (sending || message.length < MSG_MIN || !support || typeof support.sendFeedback !== 'function') return;
    sending = true;
    renderFb();
    let res = null;
    try {
      res = await support.sendFeedback({ kind, message, rating, includeSystemInfo: includeSys });
    } catch (err) {
      res = { ok: false, error: errMsg(err, 'Could not open GitHub.') };
    }
    if (!alive) return;
    sending = false;
    if (res && res.ok) {
      $('[data-fb-done-text]').textContent = res.message || 'Review the issue in your browser and submit it there.';
      $('[data-fb-done]').hidden = false;
      form.hidden = true;
    } else {
      toast((res && res.error) || 'Could not open GitHub.', 'risk');
    }
    renderFb();
  }

  function resetFb() {
    $('[data-fb-done]').hidden = true;
    form.hidden = false;
    msgIn.value = '';
    rating = null;
    hoverRating = null;
    includeSys = false;
    sysToggle.setAttribute('aria-checked', 'false');
    const first = el.querySelector('[data-kind] [data-value="idea"]');
    if (first && first.getAttribute('aria-selected') !== 'true') first.click();
    kind = 'idea';
    renderStars();
    renderSys();
    renderSysHint();
    renderFb();
    msgIn.focus();
  }

  $('[data-kind]').addEventListener('change', (e) => {
    kind = (e.detail && e.detail.value) || 'idea';
    renderSysHint();
    renderFb();
  });
  sysToggle.addEventListener('change', (e) => {
    includeSys = !!(e.detail && e.detail.checked);
    renderSysHint();
    renderSys();
  });
  $('[data-stars]').addEventListener('mouseleave', () => { hoverRating = null; renderStars(); });
  stars.forEach((b, i) => {
    const n = i + 1;
    b.addEventListener('mouseenter', () => { hoverRating = n; renderStars(); });
    b.addEventListener('click', () => { rating = rating === n ? null : n; renderStars(); });
    b.addEventListener('keydown', (e) => {
      const cur = rating ?? 0;
      const next = { ArrowRight: Math.min(5, cur + 1), ArrowUp: Math.min(5, cur + 1), ArrowLeft: Math.max(1, cur - 1), ArrowDown: Math.max(1, cur - 1), Home: 1, End: 5 }[e.key];
      if (next) {
        e.preventDefault();
        rating = next;
        renderStars();
        stars[next - 1].focus();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        rating = null;
        renderStars();
      }
    });
  });
  msgIn.addEventListener('input', renderFb);
  msgIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
  form.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  $('[data-fb-again]').addEventListener('click', resetFb);

  renderStars();
  renderSys();
  renderSysHint();
  renderFb();
  if (support && support.systemInfo) {
    support.systemInfo().then((res) => {
      if (!alive || !res || !res.ok) return;
      system = res.system;
      renderSys();
    }).catch(() => {});
  }

  return {
    unmount() {
      alive = false;
      try { glowCleanup && glowCleanup(); } catch { /* already gone */ }
    },
  };
}
