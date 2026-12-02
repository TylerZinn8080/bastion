// macOS Location access, asked for only so macOS reveals the Wi-Fi network name.
//
// askMacLocation() opens a short window in the main process (electron/location.js) in which this
// page may use geolocation, then calls getCurrentPosition() once. That call makes macOS show its
// Location prompt for Bastion. The position, if macOS gives one, is never read: the success
// callback takes no argument, nothing is stored, logged or sent. Pure view state lives in
// locationPanel() (unit-tested in test/location-access.test.js).

// Under the main-process window (90 s), so the window is still open while macOS waits for an answer.
export const ASK_TIMEOUT_MS = 60 * 1000;

/**
 * True when the Mac is on Wi-Fi but macOS withheld the network name (no Location access).
 * @param {string} platform
 * @param {object|null|undefined} wifi WifiInfo
 * @param {boolean} hasApi window.bastion.location exists (false in the browser preview)
 */
export function needsLocationAccess(platform, wifi, hasApi = true) {
  if (platform !== 'darwin' || !hasApi) return false;
  if (!wifi || typeof wifi !== 'object' || wifi.supported !== true) return false;
  if (wifi.ssid) return false;
  const connected = wifi.channel != null || Number.isFinite(Number(wifi.rssi ?? NaN));
  return connected;
}

/**
 * Maps a geolocation error code to an outcome word. 1 = denied, 2 = unavailable, 3 = timeout.
 * @param {unknown} err
 * @returns {'denied'|'unavailable'|'timeout'|'error'}
 */
export function outcomeFromGeoError(err) {
  const code = err && typeof err === 'object' ? Number(err.code) : NaN;
  if (code === 1) return 'denied';
  if (code === 2) return 'unavailable';
  if (code === 3) return 'timeout';
  return 'error';
}

/**
 * Asks macOS for Location access. Resolves with an outcome word, never rejects.
 * 'answered' = macOS gave a position (so access was granted); the position itself is discarded unread.
 * @returns {Promise<'answered'|'denied'|'unavailable'|'timeout'|'unsupported'|'error'>}
 */
export async function askMacLocation(api, geolocation, { timeoutMs = ASK_TIMEOUT_MS } = {}) {
  if (!api || !api.location || typeof api.location.arm !== 'function') return 'unsupported';
  if (!geolocation || typeof geolocation.getCurrentPosition !== 'function') return 'unsupported';
  let armed;
  try {
    armed = await api.location.arm();
  } catch {
    return 'error';
  }
  if (!armed || armed.ok !== true) return 'error';
  try {
    return await new Promise((resolve) => {
      geolocation.getCurrentPosition(
        () => resolve('answered'), // the position argument is deliberately not taken
        (err) => resolve(outcomeFromGeoError(err)),
        { enableHighAccuracy: false, maximumAge: Infinity, timeout: timeoutMs },
      );
    });
  } catch {
    return 'error';
  } finally {
    try { await api.location.disarm(); } catch { /* the window closes on its own after 90 s */ }
  }
}

const PRIVACY =
  'Bastion never uses, stores or sends your location. It asks only because macOS treats the Wi-Fi name as location data.';

/**
 * What the Wi-Fi card shows while the name is hidden.
 * @param {{ phase: 'idle'|'asking'|'checking'|'done', outcome?: string|null }} state
 * @returns {{ title: string, body: string, fine: string, busy: boolean,
 *             ask: string|null, openSettings: boolean }}
 *   ask: label of the button that starts the request (null = no such button)
 */
export function locationPanel(state) {
  const phase = state && state.phase;
  const outcome = state && state.outcome;
  if (phase === 'asking') {
    return { title: 'Waiting for macOS', body: 'Answer the macOS Location prompt. Choose Allow to see your network name here.', fine: PRIVACY, busy: true, ask: 'Waiting for macOS', openSettings: false };
  }
  if (phase === 'checking') {
    return { title: 'Reading Wi-Fi again', body: 'Checking whether macOS now shares the network name.', fine: PRIVACY, busy: true, ask: null, openSettings: false };
  }
  if (phase === 'done' && outcome === 'denied') {
    return {
      title: 'Location access is off for Bastion',
      body: 'macOS keeps the network name hidden. To change this, open System Settings > Privacy & Security > Location Services, turn on Bastion, then press Refresh.',
      fine: PRIVACY, busy: false, ask: null, openSettings: true,
    };
  }
  if (phase === 'done' && (outcome === 'unsupported' || outcome === 'error')) {
    return {
      title: 'Bastion could not ask macOS',
      body: 'The Location request did not start. You can turn Bastion on under System Settings > Privacy & Security > Location Services if it is listed there, then press Refresh.',
      fine: PRIVACY, busy: false, ask: 'Try again', openSettings: true,
    };
  }
  if (phase === 'done') {
    return {
      title: 'The network name is still hidden',
      body: 'macOS has not shared the name yet. If you chose Allow, press Refresh in a moment. If no prompt appeared, Location Services may be off for this Mac, or Bastion was turned off there earlier.',
      fine: PRIVACY, busy: false, ask: 'Ask again', openSettings: true,
    };
  }
  return {
    title: 'macOS is hiding your network name',
    body: 'macOS only reveals the Wi-Fi network name to apps with Location access. Channel, signal and speed below are still real.',
    fine: PRIVACY, busy: false, ask: 'Allow Location access', openSettings: false,
  };
}
