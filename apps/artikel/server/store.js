// Every SQL statement of Tulis Artikel, as the Neon role ppi_artikel
// (apps/sso/sql/artikel.sql: read artikel.articles, versions, images and
// decisions; change anything only through the artikel functions, which check
// the account and the state again; nothing else). The role's search_path is
// pg_catalog, so every name carries its schema. Values always travel as
// parameters ($1), never inside the SQL text.

import pg from 'pg';

/** The errors the artikel functions raise, as API answers. */
export const SQL_ERRORS = Object.freeze({
  AR001: { status: 404, code: 'not_found' },
  AR002: { status: 409, code: 'changed' },
  AR003: { status: 403, code: 'no_account' },
  AR004: { status: 409, code: 'wrong_state' },
  AR005: { status: 429, code: 'limit' },
  AR006: { status: 400, code: 'bad_request' },
  AR007: { status: 403, code: 'own_article' },
  AR008: { status: 409, code: 'byline_unavailable' },
  // A check in the table (for example the title) or a bad value.
  23514: { status: 400, code: 'bad_request' },
  '22P02': { status: 400, code: 'bad_request' },
  22001: { status: 400, code: 'bad_request' },
});

/** An article as the board may see it: sent at least once, or live. */
const VISIBLE = "(a.state <> 'draft' or a.live_version_id is not null)";

/** When the writer last sent the article for review (null: never). A typo
 * fix makes a new version but is not a new submission, so this is the last
 * "submitted" entry of the log, not the review version's time. */
const SENT_AT = `(select max(d.decided_at) from artikel.decisions d
  where d.article_id = a.id and d.decision = 'submitted') as sent_at`;

const LIST_COLUMNS = `a.id, a.state, a.rev, a.title, a.category, a.language, a.updated_at, a.decided_at,
  a.live_at, a.byline_mode, a.review_version_id, ${SENT_AT}`;

function listItem(row) {
  return {
    id: Number(row.id),
    state: row.state,
    rev: row.rev,
    title: row.title,
    category: row.category,
    language: row.language,
    updatedAt: row.updated_at,
    decidedAt: row.decided_at,
    live: row.live_at !== null,
    liveAt: row.live_at,
    byline: row.byline_mode,
    sent: row.sent_at ?? null,
  };
}

function version(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    n: row.n,
    kind: row.kind,
    parent: row.parent_id === null ? null : Number(row.parent_id),
    title: row.title,
    summary: row.summary,
    category: row.category,
    language: row.language,
    cover: row.cover_image,
    content: row.content,
    images: row.image_ids,
    createdAt: row.created_at,
  };
}

const VERSION_COLUMNS = 'v.id, v.n, v.kind, v.parent_id, v.title, v.summary, v.category, v.language, v.cover_image, v.content, v.image_ids, v.created_at';

export function createStore(database, { Pool = pg.Pool } = {}) {
  const pool = new Pool({
    ...database,
    // ppi_artikel has a connection limit of 3; one instance (the most there is) uses 2.
    max: 2,
    idleTimeoutMillis: 30_000,
    // Neon wakes from scale-to-zero in a few seconds.
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
    application_name: 'ppi-artikel',
  });
  // An idle connection Neon closed must not stop the server.
  pool.on('error', () => {});

  const all = async (sql, values) => (await pool.query(sql, values)).rows;
  const one = async (sql, values) => (await all(sql, values))[0];

  /** The typo fixes of an article: each fix with the copy it changed. */
  async function fixes(id) {
    const rows = await all(`select ${VERSION_COLUMNS}, p.title as p_title, p.summary as p_summary, p.content as p_content
        from artikel.versions v join artikel.versions p on p.id = v.parent_id
       where v.article_id = $1 and v.kind = 'typo_fix' order by v.n`, [id]);
    return rows.map((r) => ({
      version: Number(r.id),
      at: r.created_at,
      before: { title: r.p_title, summary: r.p_summary, content: r.p_content },
      after: { title: r.title, summary: r.summary, content: r.content },
    }));
  }

  return {
    end: () => pool.end(),

    /** The account's name, university and level (from its own data). */
    async whoami(account) {
      const row = await one('select name, university, level from artikel.whoami($1)', [account]);
      return { name: row?.name ?? null, university: row?.university ?? null, level: row?.level ?? null };
    },

    /** The writer's articles, last changed first. */
    async listOwn(account) {
      const rows = await all(`select ${LIST_COLUMNS} from artikel.articles a
        where a.author_id = $1 order by a.updated_at desc, a.id desc limit 500`, [account]);
      return rows.map(listItem);
    },

    /**
     * One of the writer's articles: the working copy, the name choice, the
     * review log without the deciders' names (decisions and reasons only),
     * the typo fixes and the photos. null if it is not theirs.
     */
    async getOwn(account, id) {
      const a = await one(`select a.*, (select title from artikel.versions where id = a.live_version_id) as live_title, ${SENT_AT}
        from artikel.articles a where a.id = $1 and a.author_id = $2`, [id, account]);
      if (!a) return null;
      const log = await all(`select decision, reason, decided_at, decided_by = $2 as mine from artikel.decisions
        where article_id = $1 order by decided_at, id`, [id, account]);
      const images = await all('select id, mime, width, height from artikel.images where article_id = $1 order by created_at, id', [id]);
      return {
        ...listItem(a),
        summary: a.summary,
        cover: a.cover_image,
        content: a.content,
        reviewVersion: a.review_version_id === null ? null : Number(a.review_version_id),
        liveTitle: a.live_title,
        bylineName: a.byline_name,
        bylineUniversity: a.byline_university,
        bylineLevel: a.byline_level,
        createdAt: a.created_at,
        publishedAt: a.published_at,
        log: log.map((r) => ({ decision: r.decision, reason: r.reason, at: r.decided_at, byWriter: r.mine === true })),
        fixes: await fixes(id),
        images: images.map((r) => ({ id: r.id, mime: r.mime, width: r.width, height: r.height })),
      };
    },

    /** The title, summary and content saved for a submit check. */
    ownForSubmit: async (account, id) => one(`select a.title, a.summary, a.category, a.content, a.rev
      from artikel.articles a where a.id = $1 and a.author_id = $2`, [id, account]),

    /** Every article the board may see, waiting ones first. */
    async listReview(account) {
      const rows = await all(`select ${LIST_COLUMNS}, v.title as review_title, a.author_id = $1 as own
          from artikel.articles a left join artikel.versions v on v.id = coalesce(a.review_version_id, a.live_version_id)
         where ${VISIBLE}
         order by (a.state = 'submitted') desc, a.updated_at desc, a.id desc limit 500`, [account]);
      return rows.map((r) => ({ ...listItem(r), title: r.review_title ?? r.title, own: r.own === true }));
    },

    /**
     * One article for the board: the version under review, the live version,
     * the real writer (also when anonymous) and the full log with names.
     */
    async getReview(account, id) {
      const a = await one(`select a.*, a.author_id = $2 as own from artikel.articles a where a.id = $1 and ${VISIBLE}`, [id, account]);
      if (!a) return null;
      const review = await one(`select ${VERSION_COLUMNS} from artikel.versions v where v.id = $1`, [a.review_version_id]);
      const live = a.live_version_id === null ? null
        : await one(`select ${VERSION_COLUMNS} from artikel.versions v where v.id = $1`, [a.live_version_id]);
      const names = new Map((await all('select account, name from artikel.review_names($1, $2)', [account, id]))
        .map((r) => [r.account, r.name]));
      const log = await all('select decision, reason, decided_at, decided_by from artikel.decisions where article_id = $1 order by decided_at, id', [id]);
      const who = (accountId) => {
        if (accountId === null) return { name: null, gone: true };
        return { name: names.get(accountId) ?? null, gone: false, writer: accountId === a.author_id, you: accountId === account };
      };
      return {
        id: Number(a.id),
        state: a.state,
        own: a.own === true,
        live: a.live_version_id !== null,
        liveAt: a.live_at,
        decidedAt: a.decided_at,
        updatedAt: a.updated_at,
        writer: who(a.author_id),
        byline: {
          mode: a.byline_mode,
          name: a.byline_name,
          university: a.byline_university,
          level: a.byline_level,
        },
        review: version(review),
        liveVersion: version(live),
        log: log.map((r) => ({ decision: r.decision, reason: r.reason, at: r.decided_at, by: who(r.decided_by) })),
        fixes: await fixes(id),
      };
    },

    /** The version under review, for a typo fix check. */
    reviewVersion: async (id, versionId) => version(await one(`select ${VERSION_COLUMNS} from artikel.versions v
      join artikel.articles a on a.id = v.article_id and a.review_version_id = v.id where a.id = $1 and v.id = $2`, [id, versionId])),

    /** A photo's type, if it belongs to one of the writer's articles. */
    ownImage: async (account, imageId) => (await one(`select i.mime from artikel.images i
      join artikel.articles a on a.id = i.article_id where i.id = $1 and a.author_id = $2`, [imageId, account]))?.mime ?? null,

    /** A photo's type, if the board may see it: in the version under review
     * or the live version of an article the board sees. */
    reviewImage: async (imageId) => (await one(`select i.mime from artikel.images i
      join artikel.articles a on a.id = i.article_id
      where i.id = $1 and ${VISIBLE}
        and exists (select 1 from artikel.versions v where v.article_id = a.id
                     and v.id in (a.review_version_id, a.live_version_id) and i.id = any (v.image_ids))`, [imageId]))?.mime ?? null,

    createArticle: async (account, language) => Number((await one('select artikel.create_article($1, $2) as id', [account, language])).id),

    saveArticle: async (account, id, rev, a) => (await one(
      'select artikel.save_article($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) as rev',
      [account, id, rev, a.title, a.summary, a.category, a.language, a.cover, JSON.stringify(a.content)])).rev,

    deleteArticle: async (account, id) => { await pool.query('select artikel.delete_article($1, $2)', [account, id]); },

    submit: async (account, id, rev, s) => Number((await one(
      'select artikel.submit($1, $2, $3, $4, $5, $6, $7, $8) as v',
      [account, id, rev, s.byline, s.nameConsent, s.ownWork, s.photoRights, s.peopleAgree])).v),

    withdraw: async (account, id) => { await pool.query('select artikel.withdraw($1, $2)', [account, id]); },
    reopen: async (account, id) => { await pool.query('select artikel.reopen($1, $2)', [account, id]); },
    setByline: async (account, id, byline, consent) => { await pool.query('select artikel.set_byline($1, $2, $3, $4)', [account, id, byline, consent]); },
    unpublish: async (account, id) => { await pool.query('select artikel.unpublish($1, $2)', [account, id]); },

    addImage: async (account, id, image) => {
      await pool.query('select artikel.add_image($1, $2, $3, $4, $5, $6, $7)',
        [account, id, image.id, image.mime, image.bytes, image.width, image.height]);
    },
    dropImage: async (account, imageId) => (await one('select artikel.drop_image($1, $2) as ok', [account, imageId])).ok,

    decide: async (account, id, versionId, decision, reason) => {
      await pool.query('select artikel.decide($1, $2, $3, $4, $5)', [account, id, versionId, decision, reason]);
    },
    fix: async (account, id, versionId, f) => Number((await one('select artikel.fix($1, $2, $3, $4, $5, $6::jsonb) as v',
      [account, id, versionId, f.title, f.summary, JSON.stringify(f.content)])).v),
    publish: async (account, id) => { await pool.query('select artikel.publish($1, $2)', [account, id]); },
    takedown: async (account, id, reason) => { await pool.query('select artikel.takedown($1, $2, $3)', [account, id, reason]); },

    trashTake: async (max) => (await all('select artikel.trash_take($1) as id', [max])).map((r) => r.id),
    trashDone: async (ids) => (await one('select artikel.trash_done($1::text[]) as n', [ids])).n,
  };
}
