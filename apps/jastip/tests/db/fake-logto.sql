-- A stand-in for the Logto tables jastip.sql reads (users, and the role
-- tables that say who holds app:jastip), for the database tests only
-- (made-up data, never a real account). Columns as in Logto 1.47, only the
-- ones jastip.sql uses. Run as a superuser on an empty database. In Neon,
-- the owner role logto can create roles too.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'logto') then
    create role logto login;
  end if;
  alter role logto createrole;
  execute format('grant create on database %I to logto', current_database());
end $$;
create table public.users (
  tenant_id text not null default 'default',
  id text primary key,
  name text,
  primary_email text,
  is_suspended boolean not null default false
);
create table public.resources (
  tenant_id text not null default 'default',
  id text primary key,
  indicator text not null
);
create table public.scopes (
  tenant_id text not null default 'default',
  id text primary key,
  resource_id text not null references public.resources (id) on delete cascade,
  name text not null
);
create table public.roles (
  tenant_id text not null default 'default',
  id text primary key,
  name text not null
);
create table public.roles_scopes (
  tenant_id text not null default 'default',
  id text primary key,
  role_id text not null references public.roles (id) on delete cascade,
  scope_id text not null references public.scopes (id) on delete cascade
);
create table public.users_roles (
  tenant_id text not null default 'default',
  id text primary key,
  user_id text not null references public.users (id) on delete cascade,
  role_id text not null references public.roles (id) on delete cascade
);
alter table public.users owner to logto;
alter table public.resources owner to logto;
alter table public.scopes owner to logto;
alter table public.roles owner to logto;
alter table public.roles_scopes owner to logto;
alter table public.users_roles owner to logto;

-- The platform's API resource with app:jastip, given to the role "member";
-- the role "no-jastip" has another permission only.
insert into public.resources (id, indicator) values
  ('res-apps', 'https://platform.ppiirlandia.com/apps'),
  ('res-other', 'https://other.example.test/api');
insert into public.scopes (id, resource_id, name) values
  ('scope-jastip', 'res-apps', 'app:jastip'),
  ('scope-artikel', 'res-apps', 'app:artikel'),
  -- The same name on another resource does not count.
  ('scope-fake', 'res-other', 'app:jastip');
insert into public.roles (id, name) values ('role-member', 'member'), ('role-other', 'no-jastip');
insert into public.roles_scopes (id, role_id, scope_id) values
  ('rs-1', 'role-member', 'scope-jastip'),
  ('rs-2', 'role-member', 'scope-artikel'),
  ('rs-3', 'role-other', 'scope-artikel'),
  ('rs-4', 'role-other', 'scope-fake');

-- Logto's server deletes accounts as a role that is not the table owner
-- (like Logto's own tenant role): it may only read and delete users.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'fake_logto_server') then
    create role fake_logto_server login;
  end if;
end $$;
grant select, delete on public.users to fake_logto_server;
grant select, delete, update on public.users_roles to fake_logto_server;
grant update (is_suspended) on public.users to fake_logto_server;
