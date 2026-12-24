// Every SQL statement of the IT panel, as the Neon role ppi_it_panel
// (apps/sso/sql/it-panel.sql: read the ppi member tables and the short
// links, change a few columns, add change-log rows; no delete anywhere). The role's search_path
// is pg_catalog, so every name carries its schema. Values always travel as
// parameters ($1), never inside the SQL text.

import pg from 'pg';

export class CommitError extends Error {}

/** Columns of ppi.members the panel shows (no phone, county or customData:
 * those live in Logto and the panel never reads them). */
const MEMBER_COLUMNS = `m.user_id, m.source, m.verified_at, m.eligible, m.membership_type, m.status_override,
  m.university, m.study_level, to_char(m.expected_graduation, 'YYYY-MM') as expected_graduation,
  m.programme_length, m.status, m.delete_after, m.created_at, m.updated_at`;

function member(row) {
  return row && {
    userId: row.user_id,
    source: row.source,
    verifiedAt: row.verified_at,
    eligible: row.eligible,
    membershipType: row.membership_type,
    override: row.status_override,
    university: row.university,
    studyLevel: row.study_level,
    expectedGraduation: row.expected_graduation,
    programmeLength: row.programme_length,
    status: row.status,
    deleteAfter: row.delete_after,
    createdAt: row.created_at,
    // Text, so it survives the trip to the page unchanged (microseconds).
    version: row.version,
  };
}

const VERSION = `to_char(m.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as version`;

/** The ppi.members column for each correction field the panel may apply. */
const CORRECTION_COLUMNS = Object.freeze({
  university: 'university = $2',
  study_level: 'study_level = $2',
  expected_graduation: "expected_graduation = ($2 || '-01')::date",
  programme_length: 'programme_length = $2',
});

/** Columns of shortlink.links the panel reads (apps/sso/sql/shortlink.sql).
 * A deleted link keeps only its code (target null) and is never shown. */
const LINK_COLUMNS = 'l.code, l.target, l.creator_id, l.created_at, l.clicks, l.disabled_at, l.disabled_reason';

function link(row) {
  return row && {
    code: row.code,
    target: row.target,
    creatorId: row.creator_id,
    createdAt: row.created_at,
    // bigint arrives as text; a short link's clicks fit a JS number.
    clicks: Number(row.clicks),
    disabledAt: row.disabled_at,
    disabledReason: row.disabled_reason,
  };
}

function transactionApi(client) {
  const q = (text, values) => client.query(text, values);
  return {
    async lockMember(userId) {
      const { rows } = await q(`select ${MEMBER_COLUMNS}, ${VERSION} from ppi.members m where m.user_id = $1 for update`, [userId]);
      return member(rows[0]) ?? null;
    },
    async verify(userId) {
      const r = await q(`update ppi.members set verified_at = now(), eligible = true, updated_at = now()
        where user_id = $1 and verified_at is null`, [userId]);
      return r.rowCount;
    },
    async setType(userId, membershipType, override) {
      const r = await q(`update ppi.members set membership_type = $2, status_override = $3, updated_at = now()
        where user_id = $1`, [userId, membershipType, override]);
      return r.rowCount;
    },
    async lockCorrection(id) {
      const { rows } = await q(`select c.id, c.user_id, c.field, c.proposed from ppi.member_corrections c
        where c.id = $1 and c.decided_at is null for update`, [id]);
      return rows[0] ? { id: Number(rows[0].id), userId: rows[0].user_id, field: rows[0].field, proposed: rows[0].proposed } : null;
    },
    async applyCorrection(userId, field, value) {
      const set = CORRECTION_COLUMNS[field];
      if (!set) throw new Error('not a correction field the panel applies');
      const r = await q(`update ppi.members set ${set}, updated_at = now() where user_id = $1`, [userId, value]);
      return r.rowCount;
    },
    async decideCorrection(id, accepted) {
      const r = await q(`update ppi.member_corrections set decided_at = now(), accepted = $2
        where id = $1 and decided_at is null`, [id, accepted]);
      return r.rowCount;
    },
    /** A short link that is not deleted, locked until the transaction ends. */
    async lockLink(code) {
      const { rows } = await q(`select ${LINK_COLUMNS} from shortlink.links l
        where l.code = $1 and l.target is not null for update`, [code]);
      return link(rows[0]) ?? null;
    },
    /** Disables the link with a reason, or enables it again (reason null).
     * The role may change only these two columns. */
    async setLinkStatus(code, reason) {
      const r = await q(`update shortlink.links
        set disabled_at = case when $2::text is null then null else now() end, disabled_reason = $2::text
        where code = $1 and target is not null`, [code, reason]);
      return r.rowCount;
    },
    async log({ actorId, userId = null, action, field = null, oldValue = null, newValue = null, linkCode = null }) {
      await q(`insert into ppi.it_changes (actor_id, user_id, action, field, old_value, new_value, link_code)
        values ($1, $2, $3, $4, $5, $6, $7)`, [actorId, userId, action, field, oldValue, newValue, linkCode]);
    },
  };
}

export function createStore(database, { Pool = pg.Pool } = {}) {
  const pool = new Pool({
    ...database,
    // ppi_it_panel has a connection limit of 3; one instance uses 2.
    max: 2,
    idleTimeoutMillis: 30_000,
    // Neon wakes from scale-to-zero in a few seconds.
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
    application_name: 'ppi-it-panel',
  });
  // An idle connection Neon closed must not stop the server.
  pool.on('error', () => {});

  const query = async (text, values) => (await pool.query(text, values)).rows;

  return {
    end: () => pool.end(),

    /** Marks the account as alerted (sign-up alert to Discord). True only
     * the first time: Logto sends the same account again on every save.
     * No conflict target and no "returning": the role may only add user_id
     * (apps/sso/sql/it-panel.sql). */
    async claimSignupAlert(userId) {
      const result = await pool.query('insert into ppi.signup_alerts (user_id) values ($1) on conflict do nothing', [userId]);
      return result.rowCount === 1;
    },

    /** Self sign-ups the lifecycle job recorded and nobody verified yet. */
    async pendingSignups() {
      const rows = await query(`select ${MEMBER_COLUMNS}, ${VERSION} from ppi.members m
        where m.source = 'self_signup' and m.verified_at is null and m.status = 'active'
        order by m.created_at`);
      return rows.map(member);
    },

    /** All members, or the given ones. */
    async members(userIds = null) {
      const rows = userIds === null
        ? await query(`select ${MEMBER_COLUMNS}, ${VERSION} from ppi.members m`)
        : await query(`select ${MEMBER_COLUMNS}, ${VERSION} from ppi.members m where m.user_id = any($1::text[])`, [userIds]);
      return rows.map(member);
    },

    /** User ID -> whether their latest alumni-network record gives consent. */
    async alumniConsent(userIds) {
      const rows = await query(`select distinct on (user_id) user_id, given from ppi.member_consents
        where choice = 'alumniNetwork' and user_id = any($1::text[])
        order by user_id, recorded_at desc, id desc`, [userIds]);
      return new Map(rows.map((r) => [r.user_id, r.given === true]));
    },

    /** Corrections waiting for IT, with today's official value. */
    async pendingCorrections() {
      const rows = await query(`select c.id, c.user_id, c.field, c.proposed, c.requested_at,
          case c.field when 'university' then m.university
                       when 'study_level' then m.study_level
                       when 'expected_graduation' then to_char(m.expected_graduation, 'YYYY-MM')
                       when 'programme_length' then m.programme_length
                       when 'campus_email' then (select e.email from ppi.member_emails e where e.user_id = c.user_id and e.kind = 'campus')
          end as current
        from ppi.member_corrections c join ppi.members m using (user_id)
        where c.decided_at is null
        order by c.requested_at, c.id`);
      return rows.map((r) => ({
        id: Number(r.id), userId: r.user_id, field: r.field, proposed: r.proposed, requestedAt: r.requested_at, current: r.current,
      }));
    },

    /** Short links that are not deleted, newest first; `q` finds part of
     * the code or the target (plain text, no pattern characters). */
    async links({ q = '', limit = 200 } = {}) {
      const rows = await query(`select ${LINK_COLUMNS} from shortlink.links l
        where l.target is not null
          and ($1::text = '' or strpos(l.code, lower($1)) > 0 or strpos(lower(l.target), lower($1)) > 0)
        order by l.created_at desc, l.code limit $2`, [q, limit]);
      return rows.map(link);
    },

    /** The newest change-log rows, optionally for one member or one IT member. */
    async changes({ userId = null, actorId = null, limit = 200 } = {}) {
      const rows = await query(`select id, at, actor_id, user_id, action, field, old_value, new_value, link_code from ppi.it_changes
        where ($1::text is null or user_id = $1) and ($2::text is null or actor_id = $2)
        order by at desc, id desc limit $3`, [userId, actorId, limit]);
      return rows.map((r) => ({
        id: Number(r.id), at: r.at, actorId: r.actor_id, userId: r.user_id, action: r.action, field: r.field, oldValue: r.old_value, newValue: r.new_value, linkCode: r.link_code,
      }));
    },

    /**
     * Runs `fn(t)` in one transaction on one connection. Commits when it
     * resolves, rolls back when it throws. A failed COMMIT throws
     * CommitError, so the caller can undo what it did outside Neon.
     */
    async transaction(fn) {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('begin');
        let result;
        try {
          result = await fn(transactionApi(client));
        } catch (error) {
          try {
            await client.query('rollback');
          } catch {
            broken = true;
          }
          throw error;
        }
        try {
          await client.query('commit');
        } catch {
          broken = true;
          throw new CommitError('commit failed');
        }
        return result;
      } finally {
        client.release(broken);
      }
    },
  };
}
