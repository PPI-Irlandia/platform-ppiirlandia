// Every SQL statement of the tree app, as the Neon role ppi_tree
// (apps/sso/sql/tree.sql: read the three tree tables; change pages only
// through tree.save_page, tree.change_handle, tree.delete_page and
// tree.count_click, which check the account and the rules again; nothing
// else). The role's search_path is pg_catalog, so every name carries its
// schema. Values always travel as parameters ($1), never inside the SQL text.

import pg from 'pg';

/** The page columns the editor and the export see. */
const PAGE_COLUMNS = `p.id, p.name, p.kind, p.display_name, p.bio, p.logo, p.consent_version, p.consent_at,
  p.handle_changed_at, p.created_at, p.updated_at, p.hidden_at, p.hidden_reason`;

function links(value) {
  // json_agg sends bigint ids and clicks as JSON numbers (far below 2^53).
  return Array.isArray(value) ? value.map((l) => ({ id: Number(l.id), title: l.title, url: l.url, clicks: Number(l.clicks ?? 0) })) : [];
}

function page(row) {
  return {
    id: Number(row.id),
    name: row.name,
    kind: row.kind,
    displayName: row.display_name,
    bio: row.bio,
    logo: row.logo,
    consentVersion: row.consent_version,
    consentAt: row.consent_at,
    handleChangedAt: row.handle_changed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    hidden: row.hidden_at !== null,
    hiddenAt: row.hidden_at,
    hiddenReason: row.hidden_reason,
    links: links(row.links),
  };
}

export function createStore(database, { Pool = pg.Pool } = {}) {
  const pool = new Pool({
    ...database,
    // ppi_tree has a connection limit of 3; one instance uses 2.
    max: 2,
    idleTimeoutMillis: 30_000,
    // Neon wakes from scale-to-zero in a few seconds.
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
    application_name: 'ppi-tree',
  });
  // An idle connection Neon closed must not stop the server.
  pool.on('error', () => {});

  return {
    end: () => pool.end(),

    /**
     * What the public sees at /<name>: the page, if it exists and IT has
     * not hidden it; else the member's current handle if <name> is their
     * old handle still in its 90 days (forwarded); else null.
     * @returns {Promise<{ page: { id: number, name: string, kind: string, displayName: string, bio: string, logo: string, links: object[] } }
     *   | { handle: string } | null>}
     */
    async visit(name) {
      const { rows } = await pool.query(`select p.id, p.name, p.kind, p.display_name, p.bio, p.logo,
          coalesce((select json_agg(json_build_object('id', l.id, 'title', l.title, 'url', l.url) order by l.position)
                      from tree.links l where l.page_id = p.id), '[]'::json) as links
        from tree.pages p where p.name = $1 and p.hidden_at is null`, [name]);
      if (rows.length) {
        const r = rows[0];
        return { page: { id: Number(r.id), name: r.name, kind: r.kind, displayName: r.display_name, bio: r.bio, logo: r.logo, links: links(r.links).map(({ clicks, ...l }) => l) } };
      }
      const { rows: old } = await pool.query(`select h.name from tree.names o
          join tree.names h on h.owner_id = o.owner_id and h.kind = 'handle'
         where o.name = $1 and o.kind = 'old' and o.blocked_until > now()`, [name]);
      return old.length ? { handle: old[0].name } : null;
    },

    /** A visit to a link on a page: one more click and its link, or null
     * (unknown link, or its page is hidden). Nothing about the visitor. */
    async follow(id) {
      const { rows } = await pool.query('select tree.count_click($1) as url', [id]);
      return rows[0]?.url ?? null;
    },

    /** The same answer without counting a click (HEAD requests). */
    async peek(id) {
      const { rows } = await pool.query(`select l.url from tree.links l join tree.pages p on p.id = l.page_id
        where l.id = $1 and p.hidden_at is null`, [id]);
      return rows[0]?.url ?? null;
    },

    /**
     * Everything the account has in the tree: its personal page, the
     * organisation names assigned to it (with their page, if made), and its
     * old handles still blocked.
     */
    async mine(account) {
      const [{ rows: pages }, { rows: names }] = await Promise.all([
        pool.query(`select ${PAGE_COLUMNS},
            coalesce((select json_agg(json_build_object('id', l.id, 'title', l.title, 'url', l.url, 'clicks', l.clicks) order by l.position)
                        from tree.links l where l.page_id = p.id), '[]'::json) as links
          from tree.pages p
         where (p.kind = 'personal' and p.owner_id = $1)
            or (p.kind = 'org' and p.name in (select n.name from tree.names n where n.kind = 'reserved' and n.assignee_id = $1))
         order by p.kind desc, p.name`, [account]),
        pool.query(`select name, kind, blocked_until from tree.names
          where (kind = 'old' and owner_id = $1 and blocked_until > now()) or (kind = 'reserved' and assignee_id = $1)
          order by name`, [account]),
      ]);
      const all = pages.map(page);
      const personal = all.find((p) => p.kind === 'personal') ?? null;
      return {
        personal,
        org: names.filter((n) => n.kind === 'reserved').map((n) => ({ name: n.name, page: all.find((p) => p.kind === 'org' && p.name === n.name) ?? null })),
        oldHandles: names.filter((n) => n.kind === 'old').map((n) => ({ name: n.name, blockedUntil: n.blocked_until })),
      };
    },

    /** tree.save_page: creates or changes the account's page; the page id. */
    async save(account, name, { displayName, bio, logo, links: list }, consentVersion) {
      const { rows } = await pool.query('select tree.save_page($1, $2, $3, $4, $5, $6::jsonb, $7) as id',
        [account, name, displayName, bio, logo, JSON.stringify(list), consentVersion ?? null]);
      return Number(rows[0].id);
    },

    /** tree.change_handle: the new handle. */
    async changeHandle(account, name) {
      const { rows } = await pool.query('select tree.change_handle($1, $2) as name', [account, name]);
      return rows[0].name;
    },

    /** tree.delete_page: true if the account's page (or the content of its
     * organisation page) was deleted. */
    async remove(account, name) {
      const { rows } = await pool.query('select tree.delete_page($1, $2) as deleted', [account, name]);
      return rows[0]?.deleted === true;
    },
  };
}
