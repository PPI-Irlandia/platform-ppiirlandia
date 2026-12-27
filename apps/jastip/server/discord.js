// The alerts to the board's private Discord channel: one fixed line when a
// post is sent for review and one when a member reports a post, each with
// the review page's address. Never the poster's name, the route, the
// contact, the reporter or anything else from the post. Mentions are
// switched off (allowed_mentions), so it never pings anyone. The webhook
// address is a secret (JASTIP_CONFIG.discordUrl) and is never logged.

const TIMEOUT_MS = 5_000;

export function alertText(kind, publicUrl) {
  if (kind === 'report') return `🚩 Ada laporan baru tentang jastip: ${publicUrl}/tinjauan`;
  return `🧳 Ada jastip baru yang menunggu tinjauan: ${publicUrl}/tinjauan`;
}

/** Returns notify(kind): kind 'submitted' or 'report'. Resolves to true if
 * Discord took it, false if not (the action happens either way; the board
 * also sees it in "Tinjauan"). */
export function createAlerts({ url, publicUrl, fetch: fetcher = globalThis.fetch }) {
  const bodies = {
    submitted: JSON.stringify({ content: alertText('submitted', publicUrl), allowed_mentions: { parse: [] } }),
    report: JSON.stringify({ content: alertText('report', publicUrl), allowed_mentions: { parse: [] } }),
  };
  return async function notify(kind) {
    const body = bodies[kind];
    if (!body) return false;
    try {
      const res = await fetcher(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await res.arrayBuffer().catch(() => {});
      return res.ok;
    } catch {
      return false;
    }
  };
}
