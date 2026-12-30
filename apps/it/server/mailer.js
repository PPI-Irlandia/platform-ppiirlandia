// A copy of Blast Mail's mailer (apps/blast/server/mailer.js), so the panel's
// image does not need another app's files. Only the client name differs, and
// there is no List-Unsubscribe header (this email is not an announcement).
// tests/unit/mailer.test.js fails when the rest differs: change both files.
//
// Sends emails through Brevo's SMTP relay (smtp-relay.brevo.com:587,
// STARTTLS required), one message per person, never a shared To, CC or BCC.
// Uses nodemailer's low-level SMTPConnection and MailComposer, so the app
// knows exactly where a batch stopped:
//
//   1. connect (greeting, EHLO, STARTTLS) and log in. Any error here: nothing
//      was handed over, the whole batch is released ("smtp unavailable").
//   2. each person in turn over the same connection:
//      - the server's final OK               -> sent
//      - a refusal with an SMTP reply code   -> failed ("smtp-550"); trying
//        again later is safe, because the server did not accept it. After
//        421, 454 or 535 (the server or the login stops working) the rest of
//        the batch is released
//      - any break without a reply (timeout, closed connection) -> uncertain:
//        the message may have been accepted, so it is never sent again
//        automatically; the rest of the batch is released
//   3. the time left: a person is only started if a full socket timeout still
//      fits before the deadline; otherwise they are released.
//
// "Sent" means accepted by the SMTP server, not delivered to the inbox.
// Nothing here logs: SMTP replies can quote an address.

import MailComposer from 'nodemailer/lib/mail-composer';
import SMTPConnection from 'nodemailer/lib/smtp-connection';

import { FROM_NAME } from './email.js';

export const FROM_ADDRESS = 'noreply@ppiirlandia.com';
export const REPLY_TO = 'ppi.irlandia@ppi.id';
export const CLIENT_NAME = 'it.ppiirlandia.com';
/** Replies that mean the server or the login stopped working for now. */
export const STOP_CODES = Object.freeze([421, 454, 535]);

export const TIMEOUTS = Object.freeze({ connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 });

/** The raw message (MIME) for one person. No attachments, no file or URL reads. */
export function compose({ to, subject, html, text }) {
  const mail = new MailComposer({
    from: { name: FROM_NAME, address: FROM_ADDRESS },
    to,
    replyTo: REPLY_TO,
    subject,
    text,
    html,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return new Promise((resolve, reject) => {
    mail.compile().build((error, message) => (error ? reject(error) : resolve(message)));
  });
}

/** An SMTP reply code of an error, or null when no reply came. */
const replyCode = (error) => (Number.isInteger(error?.responseCode) && error.responseCode >= 200 && error.responseCode < 600 ? error.responseCode : null);

/**
 * @param {{ host: string, port: number, requireTLS: boolean, user: string, pass: string }} smtp from settings
 * @param {{ Connection?: typeof SMTPConnection, now?: () => number, timeouts?: typeof TIMEOUTS }} [options]
 */
export function createMailer(smtp, { Connection = SMTPConnection, now = Date.now, timeouts = TIMEOUTS } = {}) {
  function open() {
    const connection = new Connection({
      host: smtp.host,
      port: smtp.port,
      secure: false,
      requireTLS: smtp.requireTLS,
      ignoreTLS: !smtp.requireTLS,
      name: CLIENT_NAME,
      ...timeouts,
      socketCloseTimeout: 2_000,
      logger: false,
      debug: false,
      tls: { servername: smtp.host, minVersion: 'TLSv1.2' },
    });
    // Errors also reach the callbacks below; without a listener an 'error'
    // event would stop the server.
    connection.on('error', () => {});
    return connection;
  }

  // One SMTP step: its callback, or the connection's 'error' or 'end'
  // (a socket error while connecting or logging in only reaches the events).
  const stepOn = (connection) => (fn) => new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      connection.off('error', onError);
      connection.off('end', onEnd);
      resolve(result);
    };
    const onError = (error) => finish({ error });
    const onEnd = () => finish({ error: Object.assign(new Error('Connection closed'), { code: 'ECONNECTION' }) });
    connection.on('error', onError);
    connection.on('end', onEnd);
    fn((error, info) => finish({ error, info }));
  });

  /**
   * Sends one message to each person, in order, over one connection.
   * @param {{ to: string, raw: Buffer }[]} messages
   * @param {number} deadline time (ms, like Date.now) by which the batch must be done
   * @returns {Promise<{ unavailable: boolean, results: { to: string, status: 'sent' | 'failed' | 'uncertain' | 'release', error: string | null }[] }>}
   */
  async function sendAll(messages, deadline) {
    const results = [];
    const releaseFrom = (i) => {
      for (const m of messages.slice(i)) results.push({ to: m.to, status: 'release', error: null });
    };
    if (messages.length === 0) return { unavailable: false, results };
    const connection = open();
    const step = stepOn(connection);
    try {
      const connected = await step((done) => connection.connect((error) => done(error)));
      if (connected.error) {
        releaseFrom(0);
        return { unavailable: true, results };
      }
      const login = await step((done) => connection.login({ user: smtp.user, pass: smtp.pass }, (error) => done(error)));
      if (login.error) {
        releaseFrom(0);
        return { unavailable: true, results };
      }
      for (let i = 0; i < messages.length; i += 1) {
        if (now() + timeouts.socketTimeout > deadline) {
          releaseFrom(i);
          break;
        }
        const { to, raw } = messages[i];
        const { error, info } = await step((done) => connection.send({ from: FROM_ADDRESS, to: [to] }, raw, done));
        if (!error && Array.isArray(info?.accepted) && info.accepted.length === 1 && info.rejected?.length === 0) {
          results.push({ to, status: 'sent', error: null });
          continue;
        }
        const code = error ? replyCode(error) : replyCode(info?.rejectedErrors?.[0]);
        if (code === null) {
          // No reply: perhaps accepted. Never again automatically.
          results.push({ to, status: 'uncertain', error: error?.code === 'ETIMEDOUT' ? 'timeout' : 'no-reply' });
          releaseFrom(i + 1);
          break;
        }
        results.push({ to, status: 'failed', error: `smtp-${code}` });
        if (STOP_CODES.includes(code)) {
          releaseFrom(i + 1);
          break;
        }
        // After a refusal the session starts over (RSET) before the next person.
        if (i + 1 < messages.length) {
          const reset = await step((done) => connection.reset((resetError) => done(resetError)));
          if (reset.error) {
            releaseFrom(i + 1);
            break;
          }
        }
      }
      return { unavailable: false, results };
    } finally {
      try {
        connection.quit();
      } catch {
        connection.close();
      }
    }
  }

  return { sendAll };
}
