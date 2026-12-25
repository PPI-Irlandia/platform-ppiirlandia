// Helpers shared by the dashboard (web/main.js) and the account pages
// (web/akun.js). Text is always written with textContent, never innerHTML.

import { INFOBAR_KEY } from './notice.js';

export const byId = (id) => document.getElementById(id);

// The SSO and this service scale to zero, so the first visit after a quiet
// spell can take about 30 s while they start. Say so instead of an error:
// after SLOW_MS show WAKING_UP, and retry a "not ready" answer (502, 503,
// 504, or no answer) every RETRY_MS for up to GIVE_UP_MS.
export const WAKING_UP = 'Sedang dimulai, mohon tunggu sebentar…';
const SLOW_MS = 2_000;
const RETRY_MS = 3_000;
const GIVE_UP_MS = 90_000;
const NOT_READY = new Set([502, 503, 504]);

export const MESSAGES = Object.freeze({
  loading: 'Memuat…', // as in index.html and akun.html
  unreachable: 'Layanan masuk tidak dapat dihubungi. Coba lagi nanti.',
  unavailable: 'Layanan masuk sedang tidak tersedia. Coba lagi nanti.',
  sessionEnded: 'Sesi Anda telah berakhir. Silakan masuk kembali.',
  signInFailed: 'Proses masuk tidak selesai. Silakan coba lagi.',
  error: 'Terjadi kesalahan. Muat ulang halaman untuk mencoba lagi.',
});

/** How the status line looks (web/style.css): "loading" with a spinner,
 * "info" or "error" as an alert with an icon, so the status is never shown
 * by colour alone (design guideline 3.2). Other text counts as info. */
export function statusKind(message) {
  if (message === '') return '';
  if (message === MESSAGES.loading || message === WAKING_UP) return 'loading';
  if (message === MESSAGES.sessionEnded) return 'info';
  return Object.values(MESSAGES).includes(message) ? 'error' : 'info';
}

export function setStatus(message) {
  const status = byId('status');
  status.textContent = message;
  status.dataset.kind = statusKind(message);
  status.hidden = message === '';
}

export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Shows WAKING_UP if `promise` takes longer than SLOW_MS. */
export async function wakingUpWhile(promise) {
  const timer = setTimeout(() => setStatus(WAKING_UP), SLOW_MS);
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
  }
}

/** fetch(), retried while the services start. null = no answer. */
export async function fetchWhileWaking(url, options) {
  const started = Date.now();
  for (;;) {
    let response = null;
    try {
      response = await fetch(url, { cache: 'no-store', ...options });
    } catch {
      // network error or cold start cut off: try again below
    }
    if ((response && !NOT_READY.has(response.status))
      || Date.now() - started + RETRY_MS > GIVE_UP_MS) {
      return response;
    }
    setStatus(WAKING_UP);
    await sleep(RETRY_MS);
  }
}

export async function loadConfig() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) {
    throw new Error('config');
  }
  return response.json();
}

/**
 * The information bar (privacy notice part C): shown until the member
 * presses "Mengerti", once per browser (MEM-04). Only "1" is stored.
 */
export function showInfoBar() {
  const bar = byId('infobar');
  let seen = false;
  try {
    seen = window.localStorage.getItem(INFOBAR_KEY) === '1';
  } catch {
    // storage blocked: show the bar every time
  }
  if (seen) return;
  bar.hidden = false;
  byId('infobar-ok').addEventListener('click', () => {
    try {
      window.localStorage.setItem(INFOBAR_KEY, '1');
    } catch {
      // storage blocked: hide it for this page only
    }
    bar.hidden = true;
  });
}
