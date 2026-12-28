-- Stundenzettel: Konto + Abgleich. Einmal komplett im Supabase "SQL Editor" ausführen.
-- Darf mehrfach ausgeführt werden, vorhandene Daten bleiben erhalten.

create schema if not exists ts_private;
revoke all on schema ts_private from public, anon;
grant usage on schema ts_private to authenticated;

-- Welche Anmeldung (Gerät) ist gerade aktiv? Genau eine Zeile pro Konto.
create table if not exists public.ts_active (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  session_id text not null,
  device     text not null default '',
  claimed_at timestamptz not null default now()
);

-- Alle Datensätze der App (Firmen, Projekte, Einträge, Rechnungen).
create table if not exists public.ts_records (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('companies', 'projects', 'entries', 'invoices')),
  id         text not null check (length(id) between 1 and 100),
  data       jsonb,                      -- leer, wenn gelöscht
  deleted    boolean not null default false,
  changed_at timestamptz not null,       -- wann auf dem Gerät geändert
  rev        bigint not null,            -- fortlaufend, vom Server vergeben
  primary key (user_id, kind, id)
);
create index if not exists ts_records_rev on public.ts_records (user_id, rev);
create sequence if not exists public.ts_rev;

create or replace function ts_private.stamp() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.rev := nextval('public.ts_rev');
  new.changed_at := least(new.changed_at, now());
  return new;
end $$;
revoke all on function ts_private.stamp() from public, anon;
grant execute on function ts_private.stamp() to authenticated;

drop trigger if exists ts_records_stamp on public.ts_records;
create trigger ts_records_stamp before insert or update on public.ts_records
  for each row execute function ts_private.stamp();

-- Zugriffsschutz: nur eigene Daten, und nur vom aktiven Gerät aus.
alter table public.ts_active enable row level security;
alter table public.ts_records enable row level security;

drop policy if exists ts_active_select on public.ts_active;
create policy ts_active_select on public.ts_active for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists ts_active_insert on public.ts_active;
create policy ts_active_insert on public.ts_active for insert to authenticated
  with check (user_id = (select auth.uid()) and session_id = (select auth.jwt() ->> 'session_id'));
drop policy if exists ts_active_update on public.ts_active;
create policy ts_active_update on public.ts_active for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and session_id = (select auth.jwt() ->> 'session_id'));

drop policy if exists ts_records_all on public.ts_records;
create policy ts_records_all on public.ts_records for all to authenticated
  using (user_id = (select auth.uid()) and exists (
    select 1 from public.ts_active a
    where a.user_id = (select auth.uid()) and a.session_id = (select auth.jwt() ->> 'session_id')))
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.ts_active a
    where a.user_id = (select auth.uid()) and a.session_id = (select auth.jwt() ->> 'session_id')));

revoke all on public.ts_active, public.ts_records from public, anon, authenticated;
revoke all on sequence public.ts_rev from public, anon, authenticated;
grant select, insert, update on public.ts_active to authenticated;
grant select, insert, update on public.ts_records to authenticated;
grant usage on sequence public.ts_rev to authenticated;

-- Dieses Gerät zum aktiven Gerät machen. Das bisherige verliert sofort den Zugriff.
create or replace function public.ts_claim(p_device text) returns timestamptz
language sql security invoker set search_path = '' as $$
  insert into public.ts_active as a (session_id, device)
  values (auth.jwt() ->> 'session_id', left(coalesce(p_device, ''), 80))
  on conflict (user_id) do update
    set session_id = excluded.session_id, device = excluded.device, claimed_at = now()
  returning now();
$$;

-- Bin ich noch das aktive Gerät? Liefert auch die Serverzeit (für falsch gehende Uhren).
create or replace function public.ts_status() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'now', clock_timestamp(),
    'known', a.user_id is not null,
    'active', coalesce(a.session_id = auth.jwt() ->> 'session_id', false),
    'device', a.device)
  from (select 1) x left join public.ts_active a on a.user_id = auth.uid();
$$;

-- Änderungen speichern. Die neuere Änderung gewinnt.
create or replace function public.ts_push(p_rows jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare res jsonb;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 500 then
    raise exception 'ts_bad_rows';
  end if;
  -- Sperre: ein Gerätewechsel wartet, bis dieses Speichern fertig ist (und umgekehrt).
  perform 1 from public.ts_active
    where user_id = auth.uid() and session_id = auth.jwt() ->> 'session_id' for share;
  if not found then raise exception 'ts_not_active'; end if;

  with ins as (
    insert into public.ts_records as t (kind, id, data, deleted, changed_at, rev)
    select r.kind, r.id, case when r.deleted then null else r.data end, r.deleted, r.changed_at, 0
    from jsonb_to_recordset(p_rows)
      as r(kind text, id text, data jsonb, deleted boolean, changed_at timestamptz)
    on conflict (user_id, kind, id) do update
      set data = excluded.data, deleted = excluded.deleted, changed_at = excluded.changed_at
      where excluded.changed_at >= t.changed_at
    returning t.rev)
  select jsonb_build_object('saved', count(*), 'rev', max(rev)) into res from ins;
  return res;
end $$;

-- Konto samt aller Daten löschen (nur das eigene).
create or replace function ts_private.delete_me() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'ts_not_signed_in'; end if;
  delete from auth.users where id = auth.uid();
end $$;
create or replace function public.ts_delete_account() returns void
language sql security invoker set search_path = '' as $$ select ts_private.delete_me(); $$;

revoke all on function public.ts_claim(text), public.ts_status(), public.ts_push(jsonb),
  public.ts_delete_account(), ts_private.delete_me() from public, anon;
grant execute on function public.ts_claim(text), public.ts_status(), public.ts_push(jsonb),
  public.ts_delete_account(), ts_private.delete_me() to authenticated;
