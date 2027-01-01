// Every SQL statement of the IT panel, as the Neon role ppi_it_panel
// (apps/sso/sql/it-panel.sql: read the ppi member tables, the short links
// and the tree pages, change a few columns, add change-log rows and the
// member row of a sign-up being approved, keep the state of its approval
// email; the only delete is a reserved tree name without a page). The role's
// search_path is pg_catalog, so every name carries its schema. Values always
// travel as parameters ($1), never inside the SQL text.

import pg from 'pg';

export class CommitError extends Error {}

/** Columns of ppi.members the panel shows (no phone or county: those live in
 * Logto and the panel never reads them). */
const MEMBER_COLUMNS = `m.user_id, m.source, m.verified_at, m.eligible, m.membership_type, m.status_override,
  m.university, m.study_level, to_char(m.expected_graduation, 'YYYY-MM') as expected_graduation,
  m.programme_name, m.programme_length, m.status, m.delete_after, m.created_at, m.updated_at`;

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
    programmeName: row.programme_name,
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

/** Columns of tree.pages and tree.names the panel reads
 * (apps/sso/sql/tree.sql): never the bio, logo, consent or the links
 * themselves, only how many links a page has. */
const PAGE_COLUMNS = `p.name, p.kind, p.owner_id, n.assignee_id, p.display_name, p.created_at, p.hidden_at, p.hidden_reason,
  (select count(*) from tree.links k where k.page_id = p.id) as links`;

function page(row) {
  return row && {
    name: row.name,
    kind: row.kind,
    ownerId: row.owner_id,
    assigneeId: row.assignee_id,
    displayName: row.display_name,
    createdAt: row.created_at,
    hiddenAt: row.hidden_at,
    hiddenReason: row.hidden_reason,
    links: Number(row.links),
  };
}

const NAME_COLUMNS = `n.name, n.kind, n.assignee_id, n.created_at,
  exists (select 1 from tree.pages p where p.name = n.name) as has_page`;

function nameRow(row) {
  return row && {
    name: row.name,
    kind: row.kind,
    assigneeId: row.assignee_id,
    createdAt: row.created_at,
    hasPage: row.has_page === true,
  };
}

/** Whether an approval email has been "pending" or "sending" for too long:
 * the request that should have finished it is gone (a request ends within 2
 * minutes). The database's clock, so every instance agrees. */
const EMAIL_STALE = "(e.status in ('pending', 'sending') and e.at < now() - interval '5 minutes')";

/** The member a tree change-log row names: the account only when it has a
 * ppi.members row (the log's foreign key), else no member. */
const MEMBER_OR_NULL = '(select m.user_id from ppi.members m where m.user_id = $2)';

function transactionApi(client) {
  const q = (text, values) => client.query(text, values);
  return {
    async lockMember(userId) {
      const { rows } = await q(`select ${MEMBER_COLUMNS}, ${VERSION} from ppi.members m where m.user_id = $1 for update`, [userId]);
      return member(rows[0]) ?? null;
    },
    /** The row of a self sign-up the lifecycle job has not recorded yet;
     * nothing when it is there. The role may only give user_id, so the
     * database's default source "self_signup" always applies. Waits for the
     * job or another IT member adding the same row. False when the account
     * no longer exists (foreign key to Logto's users): the transaction can
     * then only be rolled back. */
    async addMember(userId) {
      try {
        await q('insert into ppi.members (user_id) values ($1) on conflict do nothing', [userId]);
        return true;
      } catch (error) {
        if (error?.code === '23503') return false;
        throw error;
      }
    },
    /** IT approved the account: verified now (an earlier time stays) and
     * eligible. Study details only where the row has none yet. */
    async approve(userId, study) {
      const r = await q(`update ppi.members set verified_at = coalesce(verified_at, now()), eligible = true,
          university = coalesce(university, $2), study_level = coalesce(study_level, $3),
          expected_graduation = coalesce(expected_graduation, ($4::text || '-01')::date),
          programme_length = coalesce(programme_length, $5), programme_name = coalesce(programme_name, $6), updated_at = now()
        where user_id = $1`, [userId, study.university, study.studyLevel, study.expectedGraduation, study.programmeLength, study.programmeName]);
      return r.rowCount;
    },
    /** The one approval email of this account, not sent yet. False when it
     * already has one. The role may only give user_id. */
    async addApprovalEmail(userId) {
      const r = await q('insert into ppi.approval_emails (user_id) values ($1) on conflict do nothing', [userId]);
      return r.rowCount === 1;
    },
    /** The state of an account's approval email, locked until the
     * transaction ends; null when it has none. */
    async lockApprovalEmail(userId) {
      const { rows } = await q(`select e.status, ${EMAIL_STALE} as stale from ppi.approval_emails e where e.user_id = $1 for update`, [userId]);
      return rows[0] ? { status: rows[0].status, stale: rows[0].stale === true } : null;
    },
    /** Marks the email as being sent by this request. The time (as text, to
     * keep the microseconds) is the token finishApprovalEmail needs. */
    async takeApprovalEmail(userId) {
      const { rows } = await q(`update ppi.approval_emails set status = 'sending', at = clock_timestamp()
        where user_id = $1 returning at::text as token`, [userId]);
      return rows[0].token;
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
    /** A tree page by its name, locked until the transaction ends. */
    async lockPage(name) {
      const { rows } = await q(`select ${PAGE_COLUMNS} from tree.pages p join tree.names n on n.name = p.name
        where p.name = $1 for update of p`, [name]);
      return page(rows[0]) ?? null;
    },
    /** Hides the page with a reason, or shows it again (reason null). The
     * role may change only these two columns. */
    async setPageHidden(name, reason) {
      const r = await q(`update tree.pages
        set hidden_at = case when $2::text is null then null else now() end, hidden_reason = $2::text
        where name = $1`, [name, reason]);
      return r.rowCount;
    },
    /** A tree name with whether it has a page, locked until the
     * transaction ends; null when nobody holds it. */
    async lockName(name) {
      const { rows } = await q(`select ${NAME_COLUMNS} from tree.names n where n.name = $1 for update of n`, [name]);
      return nameRow(rows[0]) ?? null;
    },
    /** Adds a reserved name (the default kind); 0 when the name is taken.
     * The role may give only name and assignee_id. */
    async addReservedName(name, assigneeId) {
      const r = await q('insert into tree.names (name, assignee_id) values ($1, $2) on conflict do nothing', [name, assigneeId]);
      return r.rowCount;
    },
    async setAssignee(name, assigneeId) {
      const r = await q(`update tree.names set assignee_id = $2 where name = $1 and kind = 'reserved'`, [name, assigneeId]);
      return r.rowCount;
    },
    /** Deletes a reserved name; tree.names_guard refuses one with a page. */
    async deleteReservedName(name) {
      const r = await q(`delete from tree.names where name = $1 and kind = 'reserved'`, [name]);
      return r.rowCount;
    },
    /** One change-log row. A tree row (treeName) names the member only when
     * the account has a ppi.members row. */
    async log({ actorId, userId = null, action, field = null, oldValue = null, newValue = null, linkCode = null, treeName = null }) {
      const user = treeName === null ? '$2' : MEMBER_OR_NULL;
      await q(`insert into ppi.it_changes (actor_id, user_id, action, field, old_value, new_value, link_code, tree_name)
        values ($1, ${user}, $3, $4, $5, $6, $7, $8)`, [actorId, userId, action, field, oldValue, newValue, linkCode, treeName]);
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

    /** Saves how sending ended, only for the request that holds `token`
     * (takeApprovalEmail). False when another request took it since. */
    async finishApprovalEmail(userId, token, status) {
      const result = await pool.query(`update ppi.approval_emails set status = $3, at = now()
        where user_id = $1 and status = 'sending' and at = $2::timestamptz`, [userId, token, status]);
      return result.rowCount === 1;
    },

    /** What the panel shows for the approval email of each given account:
     * sending, sent, failed or uncertain; accounts without one are left out.
     * After 5 minutes "pending" is failed (nothing was sent) and "sending"
     * uncertain (it may have been). */
    async approvalEmails(userIds) {
      const rows = await query(`select e.user_id, case
          when e.status = 'pending' then case when ${EMAIL_STALE} then 'failed' else 'sending' end
          when ${EMAIL_STALE} then 'uncertain'
          else e.status end as state
        from ppi.approval_emails e where e.user_id = any($1::text[])`, [userIds]);
      return new Map(rows.map((r) => [r.user_id, r.state]));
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

    /** Tree pages, newest first; `q` finds part of the name (handle) or the
     * display name (plain text, no pattern characters). */
    async treePages({ q = '', limit = 200 } = {}) {
      const rows = await query(`select ${PAGE_COLUMNS} from tree.pages p join tree.names n on n.name = p.name
        where ($1::text = '' or strpos(p.name, lower($1)) > 0 or strpos(lower(p.display_name), lower($1)) > 0)
        order by p.created_at desc, p.name limit $2`, [q, limit]);
      return rows.map(page);
    },

    /** Reserved and system names (reserved first, then by name); `q` finds
     * part of the name. */
    async reservedNames({ q = '', limit = 500 } = {}) {
      const rows = await query(`select ${NAME_COLUMNS} from tree.names n
        where n.kind in ('reserved', 'system') and ($1::text = '' or strpos(n.name, lower($1)) > 0)
        order by n.kind = 'system', n.name limit $2`, [q, limit]);
      return rows.map(nameRow);
    },

    /** The newest change-log rows, optionally for one member or one IT member. */
    async changes({ userId = null, actorId = null, limit = 200 } = {}) {
      const rows = await query(`select id, at, actor_id, user_id, action, field, old_value, new_value, link_code, tree_name from ppi.it_changes
        where ($1::text is null or user_id = $1) and ($2::text is null or actor_id = $2)
        order by at desc, id desc limit $3`, [userId, actorId, limit]);
      return rows.map((r) => ({
        id: Number(r.id), at: r.at, actorId: r.actor_id, userId: r.user_id, action: r.action, field: r.field, oldValue: r.old_value, newValue: r.new_value, linkCode: r.link_code, treeName: r.tree_name,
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
