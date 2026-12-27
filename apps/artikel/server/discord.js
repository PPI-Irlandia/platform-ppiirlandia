// The alert to the board's private Discord channel when an article is sent
// for review. One fixed line with the review page's address: never the
// writer's name, the title or anything else from the article. Mentions are
// switched off (allowed_mentions), so it never pings anyone. The webhook
// address is a secret (ARTIKEL_CONFIG.discordUrl) and is never logged.

const TIMEOUT_MS = 5_000;

export function alertText(publicUrl) {
  return `📝 Ada artikel baru yang menunggu tinjauan: ${publicUrl}/tinjauan`;
}

/** Returns notify(): resolves to true if Discord took it, false if not
 * (the article is sent either way; the board also sees it in the app). */
export function createAlerts({ url, publicUrl, fetch: fetcher = globalThis.fetch }) {
  const body = JSON.stringify({ content: alertText(publicUrl), allowed_mentions: { parse: [] } });
  return async function notify() {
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
