-- A stand-in for Logto's users table, for the database tests only (made-up
-- data, never a real account). Run as a superuser on an empty database. In
-- Neon, the owner role logto can create roles too.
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
  primary_email text
);
alter table public.users owner to logto;
-- Logto's server deletes accounts as a role that is not the table owner
-- (like Logto's own tenant role): it may only read and delete users.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'fake_logto_server') then
    create role fake_logto_server login;
  end if;
end $$;
grant select, delete on public.users to fake_logto_server;
