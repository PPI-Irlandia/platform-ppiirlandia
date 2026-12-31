// Every SQL statement of Blast Mail, as the Neon role ppi_blast
// (apps/sso/sql/blast.sql: read blast.blasts and blast.recipients; change
// anything, and get the member list, only through the blast functions, which
// check the account and the state again; nothing else). The role's search_path is pg_catalog, so every
// name carries its schema. Values always travel as parameters ($1), never
// inside the SQL text.

import pg from 'pg';

/** The errors the blast functions raise, as API answers. */
export const SQL_ERRORS = Object.freeze({
  BL001: { status: 409, code: 'wrong_state' },
  BL002: { status: 409, code: 'changed' },
  BL003: { status: 403, code: 'no_account' },
  BL004: { status: 409, code: 'count_mismatch' },
  BL005: { status: 429, code: 'quota' },
  BL006: { status: 400, code: 'bad_request' },
  BL007: { status: 403, code: 'forbidden' },
  // A check in the table (for example the subject) or a bad value.
  23514: { status: 400, code: 'bad_request' },
  '22P02': { status: 400, code: 'bad_request' },
  22001: { status: 400, code: 'bad_request' },
});

const COUNT_COLUMNS = `b.total_count, b.waiting_count, b.sending_count, b.sent_count, b.failed_count,
  b.uncertain_count, b.skipped_count, b.stopped_count`;

function counts(row) {
  return {
    total: row.total_count,
    waiting: row.waiting_count,
    sending: row.sending_count,
    sent: row.sent_count,
    failed: row.failed_count,
    uncertain: row.uncertain_count,
    skipped: row.skipped_count,
    stopped: row.stopped_count,
  };
}

function summary(row) {
  return {
    id: Number(row.id),
    status: row.status,
    version: row.version,
    subject: row.subject,
    template: row.template,
    senderName: row.sender_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    lastSentAt: row.last_sent_at,
    finishedAt: row.finished_at,
    addressesDeletedAt: row.addresses_deleted_at,
    counts: counts(row),
  };
}

const SUMMARY_COLUMNS = `b.id, b.status, b.version, b.subject, b.template, b.sender_name, b.created_at, b.updated_at,
  b.started_at, b.last_sent_at, b.finished_at, b.addresses_deleted_at, ${COUNT_COLUMNS}`;

export function createStore(database, { Pool = pg.Pool } = {}) {
  const pool = new Pool({
    ...database,
    // ppi_blast has a connection limit of 3; one instance (the most there is) uses 2.
    max: 2,
    idleTimeoutMillis: 30_000,
    // Neon wakes from scale-to-zero in a few seconds.
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
    application_name: 'ppi-blast',
  });
  // An idle connection Neon closed must not stop the server.
  pool.on('error', () => {});

  const one = async (sql, values) => (await pool.query(sql, values)).rows[0];

  return {
    end: () => pool.end(),

    /** Today's use of the shared limit: { day, used, limit }. */
    quota: async () => (await one('select blast.quota() as q')).q,

    /** The account's name and sign-in email (the test email goes there). */
    async whoami(account) {
      const row = await one('select name, email from blast.whoami($1)', [account]);
      return { name: row?.name ?? null, email: row?.email ?? null };
    },

    stopCount: async () => Number((await one('select blast.stop_count() as n')).n),

    /** Every blast, newest first (at most 300: older ones go after 1 year). */
    async list() {
      const { rows } = await pool.query(`select ${SUMMARY_COLUMNS} from blast.blasts b
        order by coalesce(b.started_at, b.updated_at) desc, b.id desc limit 300`);
      return rows.map(summary);
    },

    /**
     * One blast with its content. A draft comes with all its people; a
     * confirmed blast only with the addresses that failed or are uncertain
     * (so a person can decide to retry or skip them), with the error code.
     */
    async get(id) {
      const row = await one(`select ${SUMMARY_COLUMNS}, b.content from blast.blasts b where b.id = $1`, [id]);
      if (!row) return null;
      const blast = { ...summary(row), content: row.content };
      if (row.status === 'draft') {
        const { rows } = await pool.query('select address, name from blast.recipients where blast_id = $1 order by address', [id]);
        blast.recipients = rows.map((r) => ({ address: r.address, name: r.name }));
      } else {
        const { rows } = await pool.query(`select address, status, error from blast.recipients
          where blast_id = $1 and status in ('failed', 'uncertain') order by status, address limit 2000`, [id]);
        blast.problems = rows.map((r) => ({ address: r.address, status: r.status, error: r.error }));
      }
      return blast;
    },

    /** The subject, template and content of a confirmed blast (for the batch). */
    async content(id) {
      const row = await one("select subject, template, content from blast.blasts where id = $1 and status = 'confirmed'", [id]);
      return row ?? null;
    },

    /** blast.save_draft: { id, version }. recipients: [{ a, f, n? }]
     * (f: 64 hex digits, n: the name). */
    async saveDraft(account, id, version, { subject, template, content }, recipients) {
      const row = await one('select id, version from blast.save_draft($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)',
        [account, id, version, subject, template, JSON.stringify(content), JSON.stringify(recipients)]);
      return { id: Number(row.id), version: row.version };
    },

    async deleteDraft(account, id, version) {
      await pool.query('select blast.delete_draft($1, $2, $3)', [account, id, version]);
    },

    stoppedIn: async (account, id) => (await one('select blast.stopped_in($1, $2) as n', [account, id])).n,

    confirm: async (account, id, version, count) => (await one('select blast.confirm($1, $2, $3, $4) as c', [account, id, version, count])).c,

    /** blast.claim: { claim, addresses, names, quotaLeft, reason, counts };
     * names: { address: name } of the people with one. */
    claim: async (account, id, max) => (await one('select blast.claim($1, $2, $3) as c', [account, id, max])).c,

    /** blast.report: the counts. results: [{ a, s, e }]. */
    report: async (account, id, claim, results) => (await one('select blast.report($1, $2, $3, $4::jsonb) as c',
      [account, id, claim, JSON.stringify(results)])).c,

    retryFailed: async (account, id) => (await one('select blast.retry_failed($1, $2) as c', [account, id])).c,

    skip: async (account, id, status) => (await one('select blast.skip($1, $2, $3) as c', [account, id, status])).c,

    /** blast.active_members: [{ name, email, kind }]. Writes one row to the
     * log of the member list; the only way to member data. */
    activeMembers: async (account) => (await pool.query('select name, email, kind from blast.active_members($1)', [account])).rows,

    /** blast.stops_among: which of these fingerprints (64 hex digits) are on the stop list. */
    stopsAmong: async (account, prints) => (await pool.query('select s.fp from blast.stops_among($1, $2::text[]) as s(fp)', [account, prints]))
      .rows.map((r) => r.fp),

    /** One email of today's limit (the test email): what is left. */
    useQuota: async (account) => (await one('select blast.use_quota($1) as n', [account])).n,

    stopAdd: async (account, fp) => (await one('select blast.stop_add($1, $2) as r', [account, fp])).r,
    stopRemove: async (account, fp) => (await one('select blast.stop_remove($1, $2) as r', [account, fp])).r,
    stopHas: async (account, fp) => (await one('select blast.stop_has($1, $2) as r', [account, fp])).r,
  };
}
