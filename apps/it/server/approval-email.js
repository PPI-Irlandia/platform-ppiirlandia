// The email after the first approval (docs/approval-email.md): sent once per
// account, only after the approval is saved, and never able to change it.
//
// ppi.approval_emails holds the state of that one email per account:
//   pending    the approval is saved, nothing was sent yet
//   sending    one request took it and is sending now
//   sent       accepted by the mail server (Brevo), never sent again
//   failed     certainly not accepted; may be sent again
//   uncertain  the connection broke after the email was handed over, so it
//              may have arrived; sent again only after IT confirms
// Only the request that changed the state to "sending", under a row lock, may
// send, so two clicks or two IT members never send two emails. If the panel
// stops in the middle, "sending" counts as "uncertain" after 5 minutes (and
// "pending" as "failed"; the database's clock, server/store.js).
//
// Logs: counts and SMTP codes only, never a name, email address, account ID
// or key.

import { renderApprovalEmail } from './email.js';
import { compose as composeMail } from './mailer.js';

/** Time for one batch (at most 10 people): well under Cloud Run's 120 s. */
export const BATCH_MS = 45_000;

/** One plain address (printable ASCII, no list, name or comment syntax). */
const ADDRESS = /^[^\s@<>()[\]\\,;:"\u0000-\u001f\u007f-\uffff]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
export const addressOk = (email) => typeof email === 'string' && email.length <= 254 && ADDRESS.test(email);

/**
 * @param {object} deps
 * @param {{ sendAll: Function }|null} deps.mailer null without the SMTP login and key: every email then fails
 * @param {ReturnType<import('./store.js').createStore>} deps.store
 * @param {(event: string, fields?: object) => void} deps.log
 * @param {typeof composeMail} [deps.compose]
 * @param {() => number} [deps.now]
 */
export function createApprovalEmail({ mailer, store, log, compose = composeMail, now = Date.now }) {
  /** Takes one account's email, or says why not: "already" (sent, or being
   * sent), "uncertain" (IT has not confirmed), "changed" (no such email). */
  function claim(userId, confirmed) {
    return store.transaction(async (t) => {
      const row = await t.lockApprovalEmail(userId);
      if (!row) return { refused: 'changed' };
      if (row.status === 'sent' || (row.status === 'sending' && !row.stale)) return { refused: 'already' };
      const doubt = row.status === 'uncertain' || row.status === 'sending';
      if (doubt && !confirmed) return { refused: 'uncertain' };
      return { token: await t.takeApprovalEmail(userId), doubt };
    });
  }

  /**
   * Sends the emails of accounts whose approval is saved. Never throws.
   * @param {{ userId: string, name: string|null, email: string|null, confirmed?: boolean }[]} people
   * @returns {Promise<('sent'|'failed'|'uncertain'|'already'|'changed')[]>} one per person, in order
   */
  async function deliver(people) {
    const outcomes = people.map(() => 'failed');
    const jobs = [];
    let databaseErrors = 0;
    for (const [i, person] of people.entries()) {
      try {
        const { refused, token, doubt } = await claim(person.userId, person.confirmed === true);
        if (refused) outcomes[i] = refused;
        else jobs.push({ i, person, token, doubt, raw: null, status: 'failed' });
      } catch {
        databaseErrors += 1; // not taken, so not sent
      }
    }

    if (mailer) {
      for (const job of jobs) {
        if (!addressOk(job.person.email)) continue;
        try {
          job.raw = await compose({ to: job.person.email, ...renderApprovalEmail(job.person) });
        } catch {
          // Not written, so not sent: stays "failed".
        }
      }
    }
    const ready = jobs.filter((job) => job.raw);
    const codes = new Set();
    let unavailable = false;
    if (ready.length) {
      try {
        const batch = await mailer.sendAll(ready.map((job) => ({ to: job.person.email, raw: job.raw })), now() + BATCH_MS);
        unavailable = batch.unavailable;
        for (const [n, job] of ready.entries()) {
          const r = batch.results[n];
          // "release": never handed over, so certainly not sent.
          job.status = r?.status === 'sent' ? 'sent' : r?.status === 'failed' || r?.status === 'release' ? 'failed' : 'uncertain';
          if (r?.error) codes.add(r.error);
        }
      } catch {
        // Unknown how far it came: never claim "not sent".
        for (const job of ready) job.status = 'uncertain';
      }
    }

    for (const job of jobs) {
      // An earlier try may have arrived; a failed new one does not change that.
      if (job.status === 'failed' && job.doubt) job.status = 'uncertain';
      outcomes[job.i] = job.status;
      try {
        await store.finishApprovalEmail(job.person.userId, job.token, job.status);
      } catch {
        // The row stays "sending" and shows as "uncertain" after 5 minutes.
        databaseErrors += 1;
      }
    }

    const count = (status) => outcomes.filter((o) => o === status).length;
    log('approval_email', {
      sent: count('sent'),
      failed: count('failed'),
      uncertain: count('uncertain'),
      ...(mailer ? {} : { reason: 'no_smtp_key' }),
      ...(unavailable ? { reason: 'smtp_unavailable' } : {}),
      ...(codes.size ? { codes: [...codes].sort() } : {}),
      ...(databaseErrors ? { databaseErrors } : {}),
    });
    return outcomes;
  }

  return { deliver };
}
