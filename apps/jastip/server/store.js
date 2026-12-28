// Every SQL statement of Jastip Market, as the Neon role ppi_jastip
// (apps/sso/sql/jastip.sql: no table at all, only the jastip functions,
// which check the account, the state and the limits again). The role's
// search_path is pg_catalog, so every name carries its schema. Values always
// travel as parameters ($1), never inside the SQL text.

import pg from 'pg';

/** The errors the jastip functions raise, as API answers. */
export const SQL_ERRORS = Object.freeze({
  JA001: { status: 404, code: 'not_found' },
  JA002: { status: 409, code: 'changed' },
  JA003: { status: 403, code: 'no_account' },
  JA004: { status: 409, code: 'wrong_state' },
  JA005: { status: 429, code: 'draft_limit' },
  JA006: { status: 429, code: 'open_limit' },
  JA007: { status: 429, code: 'contact_limit' },
  JA008: { status: 429, code: 'report_limit' },
  JA009: { status: 400, code: 'bad_request' },
  JA010: { status: 403, code: 'own_post' },
  JA011: { status: 409, code: 'no_name' },
  JA012: { status: 409, code: 'already_reported' },
  // A check in the table or a bad value (the app checks first).
  23514: { status: 400, code: 'bad_request' },
  '22P02': { status: 400, code: 'bad_request' },
  22001: { status: 400, code: 'bad_request' },
  22003: { status: 400, code: 'bad_request' },
  22007: { status: 400, code: 'bad_request' },
  22008: { status: 400, code: 'bad_request' },
});

export function createStore(database, { Pool = pg.Pool } = {}) {
  const pool = new Pool({
    ...database,
    // ppi_jastip has a connection limit of 3; one instance (the most there is) uses 2.
    max: 2,
    idleTimeoutMillis: 30_000,
    // Neon wakes from scale-to-zero in a few seconds.
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
    application_name: 'ppi-jastip',
  });
  // An idle connection Neon closed must not stop the server.
  pool.on('error', () => {});

  /** One function call; its single value. */
  const call = async (sql, values) => (await pool.query(`select ${sql} as v`, values)).rows[0]?.v ?? null;
  const json = (value) => JSON.stringify(value);

  return {
    end: () => pool.end(),

    whoami: async (account) => (await call('jastip.whoami($1)', [account])) ?? { name: null },
    myPosts: (account) => call('jastip.my_posts($1)', [account]),
    myPost: (account, id) => call('jastip.my_post($1, $2)', [account, id]),
    createPost: async (account, fields) => Number(await call('jastip.create_post($1, $2::jsonb)', [account, json(fields)])),
    savePost: (account, id, rev, fields) => call('jastip.save_post($1, $2, $3, $4::jsonb)', [account, id, rev, json(fields)]),
    setLeft: (account, id, left) => call('jastip.set_left($1, $2, $3)', [account, id, left]),
    submit: (account, id, rev, s) => call('jastip.submit($1, $2, $3, $4, $5, $6)',
      [account, id, rev, s.customs, s.consent, s.noticeVersion]),
    withdraw: (account, id) => call('jastip.withdraw($1, $2)', [account, id]),
    close: async (account, id) => { await call('jastip.close_post($1, $2)', [account, id]); },
    remove: async (account, id) => { await call('jastip.delete_post($1, $2)', [account, id]); },

    market: (account) => call('jastip.market($1)', [account]),
    marketPost: (account, id) => call('jastip.market_post($1, $2)', [account, id]),
    reveal: (account, id) => call('jastip.reveal($1, $2)', [account, id]),
    report: async (account, id, reason, note) => { await call('jastip.report($1, $2, $3, $4)', [account, id, reason, note]); },

    reviewList: (account) => call('jastip.review_list($1)', [account]),
    reviewPost: (account, id) => call('jastip.review_post($1, $2)', [account, id]),
    decide: async (account, id, decision, reason) => { await call('jastip.decide($1, $2, $3, $4)', [account, id, decision, reason]); },
    takedown: async (account, id, reason) => { await call('jastip.remove_post($1, $2, $3)', [account, id, reason]); },
    handleReports: (account, id) => call('jastip.handle_reports($1, $2)', [account, id]),
    seenChanges: async (account, id) => { await call('jastip.seen_changes($1, $2)', [account, id]); },
  };
}
