// Every SQL statement of the link shortener, as the Neon role ppi_shortlink
// (apps/sso/sql/shortlink.sql: read shortlink.links, add a link with code,
// target and creator, raise the click count, and delete one's own link only
// through shortlink.delete_link; nothing else). The role's search_path is
// pg_catalog, so every name carries its schema. Values always travel as
// parameters ($1), never inside the SQL text.

import pg from 'pg';

/** New links one account may make in a rolling 24 hours. */
export const DAILY_LIMIT = 20;
/** At most this many of one's own links are listed ("Link saya"). */
export const LIST_LIMIT = 1000;

function link(row) {
  return {
    code: row.code,
    target: row.target,
    createdAt: row.created_at,
    // bigint comes back as text; a click count stays far below 2^53.
    clicks: Number(row.clicks),
    disabled: row.disabled,
  };
}

const LINK_COLUMNS = 'code, target, created_at, clicks, disabled_at is not null as disabled';

export function createStore(database, { Pool = pg.Pool } = {}) {
  const pool = new Pool({
    ...database,
    // ppi_shortlink has a connection limit of 3; one instance uses 2.
    max: 2,
    idleTimeoutMillis: 30_000,
    // Neon wakes from scale-to-zero in a few seconds.
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
    application_name: 'ppi-shortlink',
  });
  // An idle connection Neon closed must not stop the server.
  pool.on('error', () => {});

  return {
    end: () => pool.end(),

    /** A visit to a short link: one more click and the target, or null for
     * an unknown, deleted or disabled code. Nothing about the visitor. */
    async follow(code) {
      const { rows } = await pool.query(`update shortlink.links set clicks = clicks + 1
        where code = $1 and target is not null and disabled_at is null returning target`, [code]);
      return rows[0]?.target ?? null;
    },

    /** The same answer without counting a click (HEAD requests). */
    async peek(code) {
      const { rows } = await pool.query(`select target from shortlink.links
        where code = $1 and target is not null and disabled_at is null`, [code]);
      return rows[0]?.target ?? null;
    },

    /** The account's own links, newest first (deleted ones are gone). */
    async list(creatorId) {
      const { rows } = await pool.query(`select ${LINK_COLUMNS} from shortlink.links
        where creator_id = $1 and target is not null order by created_at desc, code limit ${LIST_LIMIT}`, [creatorId]);
      return rows.map(link);
    },

    /**
     * Adds a link for the account: 'ok' with the link, 'taken' if the code
     * exists (also a deleted link's code, which is never given out again),
     * or 'limit' after DAILY_LIMIT new links in the last 24 hours. The
     * account's own lock makes two requests at once count correctly.
     * @returns {Promise<{ result: 'ok', link: object } | { result: 'taken'|'limit' }>}
     */
    async create(creatorId, code, target) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query("select pg_advisory_xact_lock(hashtext('shortlink:' || $1))", [creatorId]);
        const { rows: [{ n }] } = await client.query(`select count(*)::int as n from shortlink.links
          where creator_id = $1 and created_at > now() - interval '24 hours'`, [creatorId]);
        if (n >= DAILY_LIMIT) {
          await client.query('rollback');
          return { result: 'limit' };
        }
        // "do nothing" needs only the insert right; "returning" reads back
        // the new row (the role may read the table).
        const { rows } = await client.query(`insert into shortlink.links (code, target, creator_id) values ($1, $2, $3)
          on conflict (code) do nothing returning ${LINK_COLUMNS}`, [code, target, creatorId]);
        await client.query('commit');
        return rows.length ? { result: 'ok', link: link(rows[0]) } : { result: 'taken' };
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },

    /** Deletes the account's own link: the target and everything else go,
     * only the code stays (shortlink.delete_link). False if the account has
     * no such link. */
    async remove(creatorId, code) {
      const { rows } = await pool.query('select shortlink.delete_link($1, $2) as deleted', [code, creatorId]);
      return rows[0]?.deleted === true;
    },
  };
}
