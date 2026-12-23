// The IT panel page. Signs in with Logto as the app "PPI IT", always asking
// for two-step sign-in (acr_values urn:logto:acr:mfa, Logto 1.46+), and sends
// the access token to this site's /api. The server decides everything
// (MEM-15: "the browser decides nothing"); the page only shows its answers.
// Screens follow once the IT lead approves the wording.

import LogtoClient from '@logto/browser';

const ACR_MFA = 'urn:logto:acr:mfa';

const MESSAGES = Object.freeze({
  denied: 'Akses ditolak. Panel ini hanya untuk tim IT PPI Irlandia.',
  mfa: 'Verifikasi dua langkah diperlukan. Panel ini hanya dapat dibuka setelah Anda masuk dengan kode dari aplikasi authenticator.',
  sessionEnded: 'Sesi Anda berakhir. Masuk lagi untuk melanjutkan.',
  error: 'Terjadi kesalahan. Muat ulang halaman untuk mencoba lagi.',
});

const byId = (id) => document.getElementById(id);
const setStatus = (text) => { byId('status').textContent = text; };

async function main() {
  const config = await (await fetch('/config.json')).json();
  const client = new LogtoClient({
    endpoint: config.endpoint,
    appId: config.appId,
    resources: [config.resource],
    scopes: ['it:panel'],
  });
  const home = `${window.location.origin}/`;
  const signIn = () => client.signIn({
    redirectUri: `${window.location.origin}/callback`,
    extraParams: { acr_values: ACR_MFA },
  });
  byId('sign-in').addEventListener('click', () => { signIn().catch(() => setStatus(MESSAGES.error)); });
  byId('sign-out').addEventListener('click', () => { client.signOut(home).catch(() => window.location.assign(home)); });

  if (window.location.pathname === '/callback') {
    try {
      await client.handleSignInCallback(window.location.href);
    } catch {
      window.history.replaceState(null, '', '/');
      setStatus(MESSAGES.error);
      byId('sign-in').hidden = false;
      return;
    }
    window.location.replace('/');
    return;
  }
  if (!(await client.isAuthenticated())) {
    setStatus('');
    byId('sign-in').hidden = false;
    return;
  }
  byId('sign-out').hidden = false;
  let token;
  try {
    token = await client.getAccessToken(config.resource);
  } catch {
    await client.clearAllTokens();
    setStatus(MESSAGES.sessionEnded);
    byId('sign-in').hidden = false;
    return;
  }
  const res = await fetch('/api/session', { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    await client.clearAllTokens();
    setStatus(MESSAGES.sessionEnded);
    byId('sign-in').hidden = false;
    return;
  }
  const body = await res.json().catch(() => ({}));
  if (res.status === 403 && body.error === 'mfa_required') {
    setStatus(MESSAGES.mfa);
    byId('sign-in').hidden = false;
    return;
  }
  if (res.status === 403) {
    setStatus(MESSAGES.denied);
    return;
  }
  setStatus(res.ok ? '' : MESSAGES.error);
}

main().catch(() => setStatus(MESSAGES.error));
