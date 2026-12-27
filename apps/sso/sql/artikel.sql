-- PPI Irlandia SSO: the members' articles of artikel.ppiirlandia.com (schema
-- artikel) and their limited role ppi_artikel (apps/artikel). Rules: privacy
-- notice v1.10 (sections 3, 5 and 6), apps/artikel/docs/data-map.md.
--
-- Run as role logto (the owner of Logto's tables), by the admin session, with
-- psql, NOT in the Neon console (roles made there get neon_superuser powers),
-- after ppi-members.sql, in this order (backup-role.sql lets the backup read
-- the tables, purge-role.sql lets the daily clean-up delete old drafts,
-- rejected articles, old versions and unused photos):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/artikel.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/backup-role.sql
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f apps/sso/sql/purge-role.sql
--
-- The role gets a random throwaway password made inside the database, so no
-- password is typed, sent or logged. The admin session then resets it in the
-- Neon console (Roles > ppi_artikel > Reset password) and puts the connection
-- string only into the secret ppi-ie-artikel-config (apps/artikel/docs/setup.md).
--
-- artikel.articles: one article and its working copy (what the writer edits).
--   state      draft       the writer edits it
--              submitted   "Menunggu tinjauan": locked; the writer may withdraw it
--              revision    "Perlu revisi": the writer edits it again
--              rejected    "Ditolak"
--              approved    "Disetujui"
--              ("Tayang" is live_version_id, next to the state: an edit of a
--              live article is a new draft, and the live version stays until
--              the edit is approved)
--   author_id  the writer's Logto account; on delete set null, and then the
--              triggers below delete the article, or for a live article keep
--              only the live version, as "Anggota PPI Irlandia"
--   public_id  a random ID for the website feed; never the account
--   byline_*   the writer's name choice (notice v1.10, consent): name,
--              full (name, university, level) or anon. Copied from the
--              account and ppi.members by the database at submission, never
--              typed. anon keeps no name, university or level.
--   image_ids  the photos the working copy uses (content and cover), worked
--              out by the database from the content
-- artikel.versions: a fixed copy of every submission, and of every typo fix
--   by the board (kind typo_fix, parent: the copy it changed), with the
--   writer's three ticks and their time. The writer sees each fix.
-- artikel.images: one row per photo in the bucket ppi-ie-artikel-images.
--   id is the object name: 32 random hex digits, never the file's name.
-- artikel.decisions: the review log: who decided what, why, and when.
-- artikel.image_trash: names of deleted photos; the app deletes them from
--   the bucket, then here.
-- artikel.feed: the published articles for the future website (not opened
--   to any role yet). Never the account, and for an anonymous writer only
--   "Anggota PPI Irlandia".
--
-- What ppi_artikel can do, and nothing else:
--   articles, versions, images, decisions        read
--   artikel.whoami(account)                      the account's own name,
--                                                university and level
--   artikel.create_article / save_article / delete_article / submit /
--     withdraw / reopen / set_byline / unpublish / add_image / drop_image
--                                                the writer's own articles
--   artikel.decide / fix / publish / takedown    the board's review (the
--                                                app checks artikel:review;
--                                                never on one's own article)
--   artikel.review_names(article)                the real writer and the
--                                                deciders, for the board
--   artikel.trash_take / trash_done              empty the photo trash
-- Every function checks the account ID it is given. The role cannot reach
-- Logto's tables or the ppi member tables, and is not a member of any role.
--
-- Safe to run again: the schema, tables and indexes are only created when
-- missing (the functions, triggers and the view are replaced), the grants and
-- checks are applied again, and an existing role keeps its password.

\set ON_ERROR_STOP on

do $$
begin
  if to_regclass('public.users') is null then
    raise exception 'Logto''s tables are missing: start the sign-in service once first';
  end if;
  if not exists (
    select 1 from pg_tables where schemaname = 'public' and tablename = 'users' and tableowner = current_user
  ) then
    raise exception 'Run this file as role logto, the owner of Logto''s tables';
  end if;
  if to_regclass('ppi.members') is null then
    raise exception 'ppi.members is missing: run ppi-members.sql first';
  end if;
  if exists (select 1 from pg_roles where rolname = 'ppi_artikel') then
    raise notice 'Role ppi_artikel exists; keeping its password.';
  else
    execute format(
      'create role ppi_artikel login password %L nosuperuser nocreatedb nocreaterole noinherit nobypassrls noreplication connection limit 3',
      'Tmp-' || replace(gen_random_uuid()::text, '-', '') || '-' || upper(replace(gen_random_uuid()::text, '-', ''))
    );
  end if;
end $$;

alter role ppi_artikel set statement_timeout = '30s';
alter role ppi_artikel set idle_in_transaction_session_timeout = '30s';
alter role ppi_artikel set search_path = pg_catalog;

begin;

create schema if not exists artikel;
revoke all on schema artikel from public;

-- The photo IDs a content uses: every figure's attrs.id (apps/artikel/web/content.js).
create or replace function artikel.content_images(p_content jsonb)
returns text[]
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(array_agg(distinct x #>> '{}' order by x #>> '{}'), '{}'::text[])
    from jsonb_path_query(p_content, 'lax $.**?(@.type == "figure").attrs.id') x
   where jsonb_typeof(x) = 'string'
$$;

create table if not exists artikel.articles (
  id bigint generated always as identity primary key,
  public_id uuid not null unique default gen_random_uuid(),
  author_id text references public.users (id) on delete set null,
  state text not null default 'draft' check (state in ('draft', 'submitted', 'revision', 'rejected', 'approved')),
  rev integer not null default 1 check (rev >= 1),
  title text not null default '' check (char_length(title) <= 120 and title !~ '[[:cntrl:]]'),
  summary text not null default '' check (char_length(summary) <= 300 and summary !~ '[[:cntrl:]]'),
  category text check (category in ('berita', 'opini', 'pengalaman-studi', 'tips-info', 'budaya', 'acara')),
  language text not null default 'id' check (language in ('id', 'en')),
  cover_image text check (cover_image ~ '^[0-9a-f]{32}$'),
  content jsonb not null default '{"type": "doc", "content": [{"type": "paragraph"}]}'
    check (jsonb_typeof(content) = 'object' and content ->> 'type' = 'doc' and octet_length(content::text) <= 200000),
  image_ids text[] not null default '{}' check (cardinality(image_ids) <= 10),
  review_version_id bigint,
  live_version_id bigint,
  byline_mode text check (byline_mode in ('name', 'full', 'anon')),
  byline_name text check (char_length(byline_name) between 1 and 128 and byline_name !~ '[[:cntrl:]]'),
  byline_university text check (char_length(byline_university) between 1 and 200 and byline_university !~ '[[:cntrl:]]'),
  byline_level text check (byline_level in ('Foundation', 'S1', 'S2', 'S3')),
  byline_consent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  decided_at timestamptz,
  published_at timestamptz,
  live_at timestamptz,
  constraint articles_byline check (
       (byline_mode is null and byline_name is null and byline_university is null and byline_level is null and byline_consent_at is null)
    or (byline_mode = 'anon' and byline_name is null and byline_university is null and byline_level is null and byline_consent_at is null)
    or (byline_mode = 'name' and byline_name is not null and byline_university is null and byline_level is null and byline_consent_at is not null)
    or (byline_mode = 'full' and byline_name is not null and byline_university is not null and byline_level is not null and byline_consent_at is not null)),
  -- A deleted account's article is either deleted or live and anonymous.
  constraint articles_orphan check (author_id is not null or byline_mode = 'anon'),
  constraint articles_review check ((state = 'draft') or review_version_id is not null),
  constraint articles_live check ((live_version_id is null) = (live_at is null) and (live_version_id is null or byline_mode is not null)),
  constraint articles_cover check (cover_image is null or cover_image = any (image_ids))
);

create index if not exists articles_author on artikel.articles (author_id);
create index if not exists articles_state on artikel.articles (state);

create table if not exists artikel.versions (
  id bigint generated always as identity primary key,
  article_id bigint not null references artikel.articles (id) on delete cascade,
  n integer not null check (n >= 1),
  kind text not null check (kind in ('submission', 'typo_fix')),
  parent_id bigint references artikel.versions (id) on delete set null,
  title text not null check (char_length(title) between 5 and 120 and title !~ '[[:cntrl:]]'),
  summary text not null check (char_length(summary) between 20 and 300 and summary !~ '[[:cntrl:]]'),
  category text not null check (category in ('berita', 'opini', 'pengalaman-studi', 'tips-info', 'budaya', 'acara')),
  language text not null check (language in ('id', 'en')),
  cover_image text check (cover_image ~ '^[0-9a-f]{32}$'),
  content jsonb not null check (jsonb_typeof(content) = 'object' and content ->> 'type' = 'doc' and octet_length(content::text) <= 200000),
  image_ids text[] not null check (cardinality(image_ids) <= 10),
  -- The three ticks (own work, right to use the photos, people in the photos
  -- agree), all needed for a submission; a typo fix has none.
  consented_at timestamptz,
  created_by text references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- When a newer version took its place (the daily clean-up deletes it 90
  -- days later, unless it is one half of a typo fix).
  replaced_at timestamptz,
  unique (article_id, n),
  constraint versions_kind check (
       (kind = 'submission' and consented_at is not null)
    or (kind = 'typo_fix' and consented_at is null))
);

create index if not exists versions_parent on artikel.versions (parent_id);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'articles_review_version') then
    alter table artikel.articles add constraint articles_review_version
      foreign key (review_version_id) references artikel.versions (id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'articles_live_version') then
    alter table artikel.articles add constraint articles_live_version
      foreign key (live_version_id) references artikel.versions (id) on delete set null;
  end if;
end $$;

create table if not exists artikel.images (
  id text primary key check (id ~ '^[0-9a-f]{32}$'),
  article_id bigint not null references artikel.articles (id) on delete cascade,
  mime text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  bytes integer not null check (bytes between 1 and 2097152),
  width integer not null check (width between 1 and 1600),
  height integer not null check (height between 1 and 1600),
  created_at timestamptz not null default now(),
  -- Since when no copy of the article uses it (deleted 7 days later).
  unused_since timestamptz
);

create index if not exists images_article on artikel.images (article_id);

create table if not exists artikel.decisions (
  id bigint generated always as identity primary key,
  article_id bigint not null references artikel.articles (id) on delete cascade,
  version_id bigint references artikel.versions (id) on delete set null,
  decision text not null check (decision in (
    'submitted', 'withdrawn', 'revision', 'rejected', 'approved', 'typo_fix', 'published', 'takedown', 'unpublished')),
  reason text check (char_length(reason) between 10 and 1000),
  decided_by text references public.users (id) on delete set null,
  decided_at timestamptz not null default now(),
  constraint decisions_reason check ((decision in ('revision', 'rejected', 'takedown')) = (reason is not null))
);

create index if not exists decisions_article on artikel.decisions (article_id, decided_at);

create table if not exists artikel.image_trash (
  id text primary key check (id ~ '^[0-9a-f]{32}$'),
  queued_at timestamptz not null default now()
);

-- Errors the functions raise (the app maps them to messages):
--   AR001 no such article, or not the writer's
--   AR002 changed elsewhere first (rev)
--   AR003 no account
--   AR004 not possible in this state
--   AR005 a limit is reached (drafts, waiting, photos)
--   AR006 invalid input
--   AR007 the board's own article
--   AR008 this name option needs data the member does not have

create or replace function artikel.check_account(p_account text)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_account is null or p_account !~ '^[A-Za-z0-9_-]{1,64}$'
     or not exists (select 1 from public.users where id = p_account and tenant_id = 'default') then
    raise exception 'artikel: no account' using errcode = 'AR003';
  end if;
end
$$;

-- The account's name (Logto), university and level (ppi.members), for the
-- writer's name options. Only the caller's own data.
create or replace function artikel.whoami(p_account text)
returns table (name text, university text, level text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform artikel.check_account(p_account);
  return query
    select nullif(btrim(left(regexp_replace(coalesce(u.name, ''), '[[:cntrl:]]', '', 'g'), 128)), '')::text,
           nullif(btrim(regexp_replace(coalesce(m.university, ''), '[[:cntrl:]]', '', 'g')), '')::text,
           case m.study_level when 'foundation' then 'Foundation' when 'bachelor' then 'S1'
                              when 'master' then 'S2' when 'phd' then 'S3' end::text
      from public.users u
      left join ppi.members m on m.user_id = u.id
     where u.id = p_account and u.tenant_id = 'default';
end
$$;

-- The writer's own article, locked.
create or replace function artikel.own(p_account text, p_id bigint)
returns artikel.articles
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
begin
  perform artikel.check_account(p_account);
  select * into a from artikel.articles where id = p_id for update;
  if not found or a.author_id is distinct from p_account then
    raise exception 'artikel: no such article' using errcode = 'AR001';
  end if;
  return a;
end
$$;

-- An article for the board, locked; never the reviewer's own.
create or replace function artikel.board(p_account text, p_id bigint)
returns artikel.articles
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
begin
  perform artikel.check_account(p_account);
  select * into a from artikel.articles where id = p_id for update;
  if not found or (a.state = 'draft' and a.live_version_id is null) then
    raise exception 'artikel: no such article' using errcode = 'AR001';
  end if;
  if a.author_id = p_account then
    raise exception 'artikel: own article' using errcode = 'AR007';
  end if;
  return a;
end
$$;

-- Marks which of an article's photos no copy uses any more.
create or replace function artikel.mark_images(p_id bigint)
returns void
language sql
security invoker
set search_path = pg_catalog, pg_temp
as $$
  update artikel.images i
     set unused_since = case when u.used then null else coalesce(i.unused_since, now()) end
    from (
      select i2.id,
             exists (select 1 from artikel.articles a where a.id = i2.article_id and i2.id = any (a.image_ids))
             or exists (select 1 from artikel.versions v where v.article_id = i2.article_id and i2.id = any (v.image_ids)) as used
        from artikel.images i2 where i2.article_id = p_id
    ) u
   where i.id = u.id and (i.unused_since is null) = (not u.used)
$$;

-- Makes the working copy the same as a version.
create or replace function artikel.copy_version(p_id bigint, p_version bigint)
returns void
language sql
security invoker
set search_path = pg_catalog, pg_temp
as $$
  update artikel.articles a
     set title = v.title, summary = v.summary, category = v.category, language = v.language,
         cover_image = v.cover_image, content = v.content, image_ids = v.image_ids, rev = a.rev + 1
    from artikel.versions v
   where a.id = p_id and v.id = p_version and v.article_id = p_id
$$;

create or replace function artikel.check_drafts(p_account text)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  if (select count(*) from artikel.articles where author_id = p_account and state in ('draft', 'revision')) >= 10 then
    raise exception 'artikel: too many drafts' using errcode = 'AR005';
  end if;
end
$$;

-- A new, empty draft. At most 10 drafts (and "perlu revisi") per writer.
create or replace function artikel.create_article(p_account text, p_language text)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  new_id bigint;
begin
  perform artikel.check_account(p_account);
  perform 1 from public.users where id = p_account for update;
  perform artikel.check_drafts(p_account);
  if p_language is null or p_language not in ('id', 'en') then
    raise exception 'artikel: language' using errcode = 'AR006';
  end if;
  insert into artikel.articles (author_id, language) values (p_account, p_language) returning id into new_id;
  return new_id;
end
$$;

-- Saves the working copy (autosave). Only a draft or "perlu revisi"; p_rev
-- must be the copy the writer has. The app checked the content against its
-- allowlist; the database works out which photos it uses (at most 10, all
-- of this article). Returns the new rev.
create or replace function artikel.save_article(
  p_account text, p_id bigint, p_rev integer, p_title text, p_summary text, p_category text,
  p_language text, p_cover text, p_content jsonb)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
  imgs text[];
begin
  a := artikel.own(p_account, p_id);
  if a.state not in ('draft', 'revision') then
    raise exception 'artikel: locked' using errcode = 'AR004';
  end if;
  if p_rev is distinct from a.rev then
    raise exception 'artikel: changed elsewhere' using errcode = 'AR002';
  end if;
  if p_content is null or jsonb_typeof(p_content) <> 'object' then
    raise exception 'artikel: content' using errcode = 'AR006';
  end if;
  imgs := artikel.content_images(p_content);
  if p_cover is not null and not (p_cover = any (imgs)) then
    imgs := imgs || p_cover;
  end if;
  if cardinality(imgs) > 10 then
    raise exception 'artikel: too many photos' using errcode = 'AR005';
  end if;
  if exists (select 1 from unnest(imgs) x where not exists (
       select 1 from artikel.images i where i.id = x and i.article_id = p_id)) then
    raise exception 'artikel: unknown photo' using errcode = 'AR006';
  end if;
  update artikel.articles set title = coalesce(p_title, ''), summary = coalesce(p_summary, ''),
         category = p_category, language = p_language, cover_image = p_cover, content = p_content,
         image_ids = imgs, rev = rev + 1, updated_at = now()
   where id = p_id
   returning rev into a.rev;
  perform artikel.mark_images(p_id);
  return a.rev;
end
$$;

-- The writer deletes their article, in any state (live included). Its photos
-- go to the trash (trigger), and the app deletes them from the bucket.
create or replace function artikel.delete_article(p_account text, p_id bigint)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform artikel.own(p_account, p_id);
  delete from artikel.articles where id = p_id;
end
$$;

-- Works out the byline values for a mode from the account's own data.
create or replace function artikel.byline_values(p_account text, p_mode text, p_consent boolean,
  out name text, out university text, out level text)
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  w record;
begin
  if p_mode is null or p_mode not in ('name', 'full', 'anon') then
    raise exception 'artikel: name option' using errcode = 'AR006';
  end if;
  if p_mode = 'anon' then
    return;
  end if;
  if p_consent is not true then
    raise exception 'artikel: consent for the name' using errcode = 'AR006';
  end if;
  select * into w from artikel.whoami(p_account);
  if w.name is null or (p_mode = 'full' and (w.university is null or w.level is null)) then
    raise exception 'artikel: name option unavailable' using errcode = 'AR008';
  end if;
  name := w.name;
  if p_mode = 'full' then
    university := w.university;
    level := w.level;
  end if;
end
$$;

-- Sends the working copy for review: a fixed version with the three ticks,
-- and the writer's name choice (taken from their data now). At most 3
-- articles waiting per writer.
create or replace function artikel.submit(
  p_account text, p_id bigint, p_rev integer, p_byline text, p_name_consent boolean,
  p_own_work boolean, p_photo_rights boolean, p_people_agree boolean)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
  b record;
  vid bigint;
begin
  a := artikel.own(p_account, p_id);
  if a.state not in ('draft', 'revision') then
    raise exception 'artikel: locked' using errcode = 'AR004';
  end if;
  if p_rev is distinct from a.rev then
    raise exception 'artikel: changed elsewhere' using errcode = 'AR002';
  end if;
  if p_own_work is not true or p_photo_rights is not true or p_people_agree is not true then
    raise exception 'artikel: ticks' using errcode = 'AR006';
  end if;
  if char_length(a.title) < 5 or char_length(a.summary) < 20 or a.category is null then
    raise exception 'artikel: incomplete' using errcode = 'AR006';
  end if;
  if (select count(*) from artikel.articles where author_id = p_account and state = 'submitted') >= 3 then
    raise exception 'artikel: too many waiting' using errcode = 'AR005';
  end if;
  b := artikel.byline_values(p_account, p_byline, p_name_consent);

  insert into artikel.versions (article_id, n, kind, title, summary, category, language, cover_image, content,
                                image_ids, consented_at, created_by)
  values (p_id, coalesce((select max(n) from artikel.versions where article_id = p_id), 0) + 1, 'submission',
          a.title, a.summary, a.category, a.language, a.cover_image, a.content, a.image_ids, now(), p_account)
  returning id into vid;
  update artikel.versions set replaced_at = now()
   where id = a.review_version_id and replaced_at is null and id is distinct from a.live_version_id;
  update artikel.articles set state = 'submitted', review_version_id = vid, updated_at = now(),
         byline_mode = p_byline, byline_name = b.name, byline_university = b.university, byline_level = b.level,
         byline_consent_at = case when p_byline = 'anon' then null else now() end
   where id = p_id;
  insert into artikel.decisions (article_id, version_id, decision, decided_by) values (p_id, vid, 'submitted', p_account);
  return vid;
end
$$;

-- The writer takes a waiting article back to "Draf".
create or replace function artikel.withdraw(p_account text, p_id bigint)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
begin
  a := artikel.own(p_account, p_id);
  if a.state <> 'submitted' then
    raise exception 'artikel: not waiting' using errcode = 'AR004';
  end if;
  perform artikel.check_drafts(p_account);
  update artikel.articles set state = 'draft', updated_at = now(), rev = rev + 1 where id = p_id;
  insert into artikel.decisions (article_id, version_id, decision, decided_by)
  values (p_id, a.review_version_id, 'withdrawn', p_account);
end
$$;

-- The writer edits again: an approved article (a new review is needed), or
-- a rejected edit of a live article (from the live version).
create or replace function artikel.reopen(p_account text, p_id bigint)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
begin
  a := artikel.own(p_account, p_id);
  if not (a.state = 'approved' or (a.state = 'rejected' and a.live_version_id is not null)) then
    raise exception 'artikel: cannot edit now' using errcode = 'AR004';
  end if;
  perform artikel.check_drafts(p_account);
  if a.state = 'rejected' then
    perform artikel.copy_version(p_id, a.live_version_id);
  end if;
  update artikel.articles set state = 'draft', updated_at = now(), rev = rev + 1 where id = p_id;
end
$$;

-- The writer changes their name choice, at any time and without a new
-- review, also when live. anon deletes the saved name, university and level
-- at once.
create or replace function artikel.set_byline(p_account text, p_id bigint, p_byline text, p_name_consent boolean)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  b record;
begin
  perform artikel.own(p_account, p_id);
  b := artikel.byline_values(p_account, p_byline, p_name_consent);
  update artikel.articles set byline_mode = p_byline, byline_name = b.name,
         byline_university = b.university, byline_level = b.level,
         byline_consent_at = case when p_byline = 'anon' then null else now() end
   where id = p_id;
end
$$;

-- The writer takes their live article off the website. To go live again it
-- needs a new review.
create or replace function artikel.unpublish(p_account text, p_id bigint)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
begin
  a := artikel.own(p_account, p_id);
  if a.live_version_id is null then
    raise exception 'artikel: not live' using errcode = 'AR004';
  end if;
  update artikel.versions set replaced_at = now() where id = a.live_version_id and replaced_at is null
     and id is distinct from a.review_version_id;
  update artikel.articles set live_version_id = null, live_at = null, updated_at = now(), rev = rev + 1,
         state = case when state = 'approved' then 'draft' else state end
   where id = p_id;
  insert into artikel.decisions (article_id, version_id, decision, decided_by)
  values (p_id, a.live_version_id, 'unpublished', p_account);
end
$$;

-- A photo the app checked and is about to put in the bucket. At most 20 per
-- article at a time (unused ones go after 7 days); only while editable.
create or replace function artikel.add_image(
  p_account text, p_id bigint, p_image text, p_mime text, p_bytes integer, p_width integer, p_height integer)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
begin
  a := artikel.own(p_account, p_id);
  if a.state not in ('draft', 'revision') then
    raise exception 'artikel: locked' using errcode = 'AR004';
  end if;
  if (select count(*) from artikel.images where article_id = p_id) >= 20 then
    raise exception 'artikel: too many photos' using errcode = 'AR005';
  end if;
  insert into artikel.images (id, article_id, mime, bytes, width, height, unused_since)
  values (p_image, p_id, p_mime, p_bytes, p_width, p_height, now());
end
$$;

-- Removes a photo that no copy uses (an upload that failed).
create or replace function artikel.drop_image(p_account text, p_image text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  n integer;
begin
  perform artikel.check_account(p_account);
  delete from artikel.images i
   using artikel.articles a
   where i.id = p_image and a.id = i.article_id and a.author_id = p_account
     and not (i.id = any (a.image_ids))
     and not exists (select 1 from artikel.versions v where v.article_id = a.id and i.id = any (v.image_ids));
  get diagnostics n = row_count;
  return n = 1;
end
$$;

-- The board decides on the waiting version p_version: revision or rejected
-- (with a reason) or approved. Approving an edit of a live article replaces
-- the live version at once.
create or replace function artikel.decide(p_account text, p_id bigint, p_version bigint, p_decision text, p_reason text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
  why text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  a := artikel.board(p_account, p_id);
  if a.state <> 'submitted' or p_version is distinct from a.review_version_id then
    raise exception 'artikel: not waiting' using errcode = 'AR004';
  end if;
  if p_decision is null or p_decision not in ('revision', 'rejected', 'approved')
     or (p_decision in ('revision', 'rejected') and (why is null or char_length(why) not between 10 and 1000))
     or (p_decision = 'approved' and why is not null) then
    raise exception 'artikel: decision' using errcode = 'AR006';
  end if;
  update artikel.articles set state = p_decision, decided_at = now(), updated_at = now(), rev = rev + 1 where id = p_id;
  insert into artikel.decisions (article_id, version_id, decision, reason, decided_by)
  values (p_id, p_version, p_decision, why, p_account);
  if p_decision = 'approved' and a.live_version_id is not null then
    update artikel.versions set replaced_at = now() where id = a.live_version_id and replaced_at is null;
    update artikel.articles set live_version_id = p_version, live_at = now() where id = p_id;
    insert into artikel.decisions (article_id, version_id, decision, decided_by)
    values (p_id, p_version, 'published', p_account);
  end if;
end
$$;

-- The board fixes small typos in the waiting version: text only (the app
-- checks the structure and at most 200 changed characters). Both versions
-- stay; the writer sees the change.
create or replace function artikel.fix(
  p_account text, p_id bigint, p_version bigint, p_title text, p_summary text, p_content jsonb)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
  v artikel.versions%rowtype;
  vid bigint;
begin
  a := artikel.board(p_account, p_id);
  if a.state <> 'submitted' or p_version is distinct from a.review_version_id then
    raise exception 'artikel: not waiting' using errcode = 'AR004';
  end if;
  select * into v from artikel.versions where id = p_version;
  if p_content is null or jsonb_typeof(p_content) <> 'object'
     or artikel.content_images(p_content) <> artikel.content_images(v.content) then
    raise exception 'artikel: fix changes photos' using errcode = 'AR006';
  end if;
  insert into artikel.versions (article_id, n, kind, parent_id, title, summary, category, language, cover_image,
                                content, image_ids, created_by)
  values (p_id, coalesce((select max(n) from artikel.versions where article_id = p_id), 0) + 1, 'typo_fix', p_version,
          p_title, p_summary, v.category, v.language, v.cover_image, p_content, v.image_ids, p_account)
  returning id into vid;
  update artikel.articles set review_version_id = vid where id = p_id;
  perform artikel.copy_version(p_id, vid);
  update artikel.articles set updated_at = now() where id = p_id;
  insert into artikel.decisions (article_id, version_id, decision, decided_by) values (p_id, vid, 'typo_fix', p_account);
  return vid;
end
$$;

-- The board puts an approved article live (the app allows it only once the
-- website exists: website_live).
create or replace function artikel.publish(p_account text, p_id bigint)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
begin
  a := artikel.board(p_account, p_id);
  if a.state <> 'approved' or a.live_version_id is not null then
    raise exception 'artikel: not approved' using errcode = 'AR004';
  end if;
  update artikel.articles set live_version_id = review_version_id, live_at = now(),
         published_at = coalesce(published_at, now()), updated_at = now(), rev = rev + 1
   where id = p_id;
  insert into artikel.decisions (article_id, version_id, decision, decided_by)
  values (p_id, a.review_version_id, 'published', p_account);
end
$$;

-- The board takes a live article off the website, with a reason. An
-- approved one goes back to "Perlu revisi"; a deleted account's article is
-- deleted.
create or replace function artikel.takedown(p_account text, p_id bigint, p_reason text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a artikel.articles%rowtype;
  why text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  a := artikel.board(p_account, p_id);
  if a.live_version_id is null then
    raise exception 'artikel: not live' using errcode = 'AR004';
  end if;
  if why is null or char_length(why) not between 10 and 1000 then
    raise exception 'artikel: reason' using errcode = 'AR006';
  end if;
  if a.author_id is null then
    delete from artikel.articles where id = p_id;
    return;
  end if;
  update artikel.versions set replaced_at = now() where id = a.live_version_id and replaced_at is null
     and id is distinct from a.review_version_id;
  update artikel.articles set live_version_id = null, live_at = null, updated_at = now(), rev = rev + 1,
         state = case when state = 'approved' then 'revision' else state end,
         decided_at = case when state = 'approved' then now() else decided_at end
   where id = p_id;
  insert into artikel.decisions (article_id, version_id, decision, reason, decided_by)
  values (p_id, a.live_version_id, 'takedown', why, p_account);
end
$$;

-- For the board: the real writer (also when anonymous) and the names of the
-- board members in the log of one article.
create or replace function artikel.review_names(p_account text, p_id bigint)
returns table (account text, name text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform artikel.check_account(p_account);
  if not exists (select 1 from artikel.articles a where a.id = p_id and (a.state <> 'draft' or a.live_version_id is not null)) then
    raise exception 'artikel: no such article' using errcode = 'AR001';
  end if;
  return query
    select u.id::text, nullif(btrim(left(regexp_replace(coalesce(u.name, ''), '[[:cntrl:]]', '', 'g'), 128)), '')::text
      from public.users u
     where u.tenant_id = 'default'
       and u.id in (select a.author_id from artikel.articles a where a.id = p_id
                    union select d.decided_by from artikel.decisions d where d.article_id = p_id);
end
$$;

-- Photo names to delete from the bucket, then forget.
create or replace function artikel.trash_take(p_max integer)
returns setof text
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$ select id from artikel.image_trash order by queued_at, id limit least(greatest(coalesce(p_max, 0), 0), 500) $$;

create or replace function artikel.trash_done(p_ids text[])
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  n integer;
begin
  if p_ids is null or cardinality(p_ids) > 500 then
    raise exception 'artikel: trash' using errcode = 'AR006';
  end if;
  delete from artikel.image_trash where id = any (p_ids);
  get diagnostics n = row_count;
  return n;
end
$$;

-- A deleted photo row: its object goes to the trash. Owner rights (as the
-- two triggers below), because it can run inside Logto's delete.
create or replace function artikel.images_trash()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  insert into artikel.image_trash (id) values (old.id) on conflict (id) do nothing;
  return old;
end
$$;


create or replace trigger images_trash after delete on artikel.images
  for each row execute function artikel.images_trash();

-- A deleted account (Logto sets author_id to null): before the row changes,
-- the writer becomes "Anggota PPI Irlandia" (no name, university or level)
-- and the working copy goes back to the live version; after it, an article
-- that is not live is deleted, and a live one keeps only its live version
-- and its photos. Runs inside Logto's own delete, so it does nothing else.
-- Owner rights: Logto's server does not run as role logto, and PostgreSQL
-- runs the "after" trigger of the foreign key's update as the user who
-- deleted the account, who cannot use the artikel schema. Nobody can call
-- these functions directly (they return a trigger; no execute grants).
create or replace function artikel.author_gone_before()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v artikel.versions%rowtype;
begin
  new.byline_mode := 'anon';
  new.byline_name := null;
  new.byline_university := null;
  new.byline_level := null;
  new.byline_consent_at := null;
  if new.live_version_id is not null then
    select * into v from artikel.versions where id = new.live_version_id;
    new.state := 'approved';
    new.review_version_id := new.live_version_id;
    new.title := v.title;
    new.summary := v.summary;
    new.category := v.category;
    new.language := v.language;
    new.cover_image := v.cover_image;
    new.content := v.content;
    new.image_ids := v.image_ids;
  end if;
  return new;
end
$$;

create or replace function artikel.author_gone_after()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.live_version_id is null then
    delete from artikel.articles where id = new.id;
  else
    delete from artikel.versions where article_id = new.id and id <> new.live_version_id;
    delete from artikel.images i where i.article_id = new.id and not (i.id = any (new.image_ids));
  end if;
  return null;
end
$$;


create or replace trigger author_gone_before before update of author_id on artikel.articles
  for each row when (old.author_id is not null and new.author_id is null)
  execute function artikel.author_gone_before();

create or replace trigger author_gone_after after update of author_id on artikel.articles
  for each row when (old.author_id is not null and new.author_id is null)
  execute function artikel.author_gone_after();

-- The daily clean-up (privacy notice v1.10 section 6), run by
-- ppi.purge_expired() (purge-role.sql) as the owner. Returns the number of
-- rows deleted.
create or replace function artikel.purge_expired()
returns integer
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  total integer := 0;
  n integer;
begin
  -- A deleted account's article that is no longer live.
  delete from artikel.articles where author_id is null and live_version_id is null;
  get diagnostics n = row_count;
  total := total + n;

  -- Drafts and "perlu revisi" not sent again: 12 months after the last
  -- change (the app warns 30 days before). An edit of a live article goes;
  -- the live version stays.
  delete from artikel.articles
   where state in ('draft', 'revision') and live_version_id is null and updated_at < now() - interval '12 months';
  get diagnostics n = row_count;
  total := total + n;
  -- Rejected articles: 90 days after the decision. A rejected edit of a live
  -- article goes; the live version stays.
  delete from artikel.articles
   where state = 'rejected' and live_version_id is null and decided_at < now() - interval '90 days';
  get diagnostics n = row_count;
  total := total + n;
  with old as (
    select id, live_version_id from artikel.articles
     where live_version_id is not null
       and ((state in ('draft', 'revision') and updated_at < now() - interval '12 months')
         or (state = 'rejected' and decided_at < now() - interval '90 days'))
  ), v as (
    update artikel.articles a
       set state = 'approved', review_version_id = old.live_version_id, updated_at = now(), rev = a.rev + 1,
           title = x.title, summary = x.summary, category = x.category, language = x.language,
           cover_image = x.cover_image, content = x.content, image_ids = x.image_ids
      from old join artikel.versions x on x.id = old.live_version_id
     where a.id = old.id
    returning a.id
  )
  select count(*) into n from v;
  total := total + n;

  -- Versions 90 days after a newer one replaced them; both halves of a typo
  -- fix stay while the article exists.
  delete from artikel.versions v
   where v.replaced_at < now() - interval '90 days'
     and v.kind = 'submission'
     and not exists (select 1 from artikel.versions c where c.parent_id = v.id)
     and not exists (select 1 from artikel.articles a where v.id in (a.review_version_id, a.live_version_id));
  get diagnostics n = row_count;
  total := total + n;

  -- Photos no copy uses: 7 days after that (Google keeps them 7 more days
  -- as soft-deleted).
  update artikel.images i
     set unused_since = case when u.used then null else coalesce(i.unused_since, now()) end
    from (
      select i2.id,
             exists (select 1 from artikel.articles a where a.id = i2.article_id and i2.id = any (a.image_ids))
             or exists (select 1 from artikel.versions v where v.article_id = i2.article_id and i2.id = any (v.image_ids)) as used
        from artikel.images i2
    ) u
   where i.id = u.id and (i.unused_since is null) = (not u.used);
  delete from artikel.images where unused_since < now() - interval '7 days';
  get diagnostics n = row_count;
  total := total + n;
  return total;
end
$$;

-- The published articles for the future website. Not opened to any role
-- yet (a later change grants it to the website's own role). No account ID,
-- no review data; an anonymous writer (or a deleted account) is only
-- "Anggota PPI Irlandia", and university and level appear only for the
-- "full" choice.
create or replace view artikel.feed as
select a.public_id as id,
       v.language,
       v.category,
       v.title,
       v.summary,
       v.content,
       v.cover_image,
       v.image_ids,
       a.published_at,
       a.live_at as updated_at,
       case when a.author_id is not null and a.byline_mode in ('name', 'full') then a.byline_name
            else 'Anggota PPI Irlandia' end as byline_name,
       case when a.author_id is not null and a.byline_mode = 'full' then a.byline_university end as byline_university,
       case when a.author_id is not null and a.byline_mode = 'full' then a.byline_level end as byline_level,
       not (a.author_id is not null and a.byline_mode in ('name', 'full')) as anonymous
  from artikel.articles a
  join artikel.versions v on v.id = a.live_version_id;

comment on view artikel.feed is
  'PPI Tulis Artikel: published articles for the future website; never an account ID, an anonymous writer is "Anggota PPI Irlandia" (apps/sso/sql/artikel.sql).';
comment on function artikel.purge_expired() is
  'PPI Tulis Artikel: deletes drafts > 12 months, rejected > 90 days, replaced versions > 90 days, unused photos > 7 days (apps/sso/sql/artikel.sql, privacy notice v1.10).';

revoke all on all functions in schema artikel from public;
revoke all on all tables in schema artikel from public;
revoke all on all sequences in schema artikel from public;

revoke all on all tables in schema artikel from ppi_artikel;
revoke all on all sequences in schema artikel from ppi_artikel;
revoke all on all functions in schema artikel from ppi_artikel;

grant usage on schema artikel to ppi_artikel;
grant select on artikel.articles, artikel.versions, artikel.images, artikel.decisions to ppi_artikel;
grant execute on function artikel.whoami(text) to ppi_artikel;
grant execute on function artikel.create_article(text, text) to ppi_artikel;
grant execute on function artikel.save_article(text, bigint, integer, text, text, text, text, text, jsonb) to ppi_artikel;
grant execute on function artikel.delete_article(text, bigint) to ppi_artikel;
grant execute on function artikel.submit(text, bigint, integer, text, boolean, boolean, boolean, boolean) to ppi_artikel;
grant execute on function artikel.withdraw(text, bigint) to ppi_artikel;
grant execute on function artikel.reopen(text, bigint) to ppi_artikel;
grant execute on function artikel.set_byline(text, bigint, text, boolean) to ppi_artikel;
grant execute on function artikel.unpublish(text, bigint) to ppi_artikel;
grant execute on function artikel.add_image(text, bigint, text, text, integer, integer, integer) to ppi_artikel;
grant execute on function artikel.drop_image(text, text) to ppi_artikel;
grant execute on function artikel.decide(text, bigint, bigint, text, text) to ppi_artikel;
grant execute on function artikel.fix(text, bigint, bigint, text, text, jsonb) to ppi_artikel;
grant execute on function artikel.publish(text, bigint) to ppi_artikel;
grant execute on function artikel.takedown(text, bigint, text) to ppi_artikel;
grant execute on function artikel.review_names(text, bigint) to ppi_artikel;
grant execute on function artikel.trash_take(integer) to ppi_artikel;
grant execute on function artikel.trash_done(text[]) to ppi_artikel;

-- Checks: the role must stay this small.
do $$
declare
  r pg_roles%rowtype;
  problem text;
begin
  select * into r from pg_roles where rolname = 'ppi_artikel';
  if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication or r.rolinherit then
    raise exception 'ppi_artikel has more powers than it should';
  end if;
  if r.rolconnlimit <> 3 then
    raise exception 'ppi_artikel must have a connection limit of 3';
  end if;
  if exists (select 1 from pg_auth_members m where m.member = r.oid) then
    raise exception 'ppi_artikel must not be a member of any role';
  end if;

  -- Every table, view and column in every schema, also through PUBLIC:
  -- reading the four article tables, nothing else (not the trash, not the feed).
  select string_agg(n.nspname || '.' || c.relname || '.' || a.attname || ' ' || p.priv, ', ') into problem
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_column_privilege('ppi_artikel', c.oid, a.attnum, p.priv)
     and not (n.nspname = 'artikel' and c.relname in ('articles', 'versions', 'images', 'decisions') and p.priv = 'SELECT');
  if problem is not null then
    raise exception 'ppi_artikel can use a column it must not: %', problem;
  end if;
  select string_agg(n.nspname || '.' || c.relname, ', ') into problem
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and c.relkind in ('r', 'v', 'm', 'p', 'f')
     and has_table_privilege('ppi_artikel', c.oid, 'delete, truncate, trigger');
  if problem is not null then
    raise exception 'ppi_artikel can delete or empty tables: %', problem;
  end if;
  -- case: has_sequence_privilege fails on anything that is not a sequence.
  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
       and case when c.relkind = 'S' then has_sequence_privilege('ppi_artikel', c.oid, 'usage, select, update') else false end
  ) then
    raise exception 'ppi_artikel must not use any sequence';
  end if;
  select string_agg(nspname, ', ') into problem
    from pg_namespace
   where nspname not in ('pg_catalog', 'information_schema') and nspname not like 'pg\_%'
     and has_schema_privilege('ppi_artikel', oid, 'create');
  if problem is not null then
    raise exception 'ppi_artikel can create objects in: %', problem;
  end if;
  select string_agg(n.nspname || '.' || p.proname, ', ') into problem
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
     and has_function_privilege('ppi_artikel', p.oid, 'execute')
     and p.oid not in (
       'artikel.whoami(text)'::regprocedure,
       'artikel.create_article(text, text)'::regprocedure,
       'artikel.save_article(text, bigint, integer, text, text, text, text, text, jsonb)'::regprocedure,
       'artikel.delete_article(text, bigint)'::regprocedure,
       'artikel.submit(text, bigint, integer, text, boolean, boolean, boolean, boolean)'::regprocedure,
       'artikel.withdraw(text, bigint)'::regprocedure,
       'artikel.reopen(text, bigint)'::regprocedure,
       'artikel.set_byline(text, bigint, text, boolean)'::regprocedure,
       'artikel.unpublish(text, bigint)'::regprocedure,
       'artikel.add_image(text, bigint, text, text, integer, integer, integer)'::regprocedure,
       'artikel.drop_image(text, text)'::regprocedure,
       'artikel.decide(text, bigint, bigint, text, text)'::regprocedure,
       'artikel.fix(text, bigint, bigint, text, text, jsonb)'::regprocedure,
       'artikel.publish(text, bigint)'::regprocedure,
       'artikel.takedown(text, bigint, text)'::regprocedure,
       'artikel.review_names(text, bigint)'::regprocedure,
       'artikel.trash_take(integer)'::regprocedure,
       'artikel.trash_done(text[])'::regprocedure)
     -- Functions of extensions run with the caller's rights; only
     -- owner-rights functions matter.
     and p.prosecdef;
  if problem is not null then
    raise exception 'ppi_artikel can run functions with their owner''s rights: %', problem;
  end if;
  -- The feed must never carry the account or review data.
  select string_agg(attname, ', ') into problem
    from pg_attribute
   where attrelid = 'artikel.feed'::regclass and attnum > 0 and not attisdropped
     and attname not in ('id', 'language', 'category', 'title', 'summary', 'content', 'cover_image', 'image_ids',
                         'published_at', 'updated_at', 'byline_name', 'byline_university', 'byline_level', 'anonymous');
  if problem is not null then
    raise exception 'artikel.feed has a column it must not: %', problem;
  end if;
end $$;

commit;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'ppi_sso_backup')
     and not has_table_privilege('ppi_sso_backup', 'artikel.articles', 'select') then
    raise notice 'Now run backup-role.sql again, so the daily backup can read the artikel tables.';
  end if;
  -- (Nested: SQL does not promise to check the first condition first.)
  if to_regprocedure('ppi.purge_expired()') is not null then
    if position('artikel.purge_expired' in pg_get_functiondef(to_regprocedure('ppi.purge_expired()'))) = 0 then
      raise notice 'Now run purge-role.sql again, so the daily clean-up deletes old drafts, rejected articles, old versions and unused photos.';
    end if;
  end if;
end $$;

\echo 'Done: the artikel tables are ready; ppi_artikel can read articles, versions, images and decisions and change them only through the artikel functions, and nothing else.'
