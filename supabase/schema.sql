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

-- ============ Mitarbeiter am eigenen Handy ============
-- Jeder Mitarbeiter bekommt vom Chef einen persönlichen Link mit einem geheimen Code.
-- Gespeichert wird nur die Prüfsumme des Codes. Mitarbeiter haben kein Konto und erreichen
-- ausschließlich die Funktion ts_staff, nie die Tabellen.

create table if not exists public.ts_staff (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  company_id  text not null check (length(company_id) between 1 and 100),
  employee_id text not null check (length(employee_id) between 1 and 100),
  token_hash  text not null unique,
  created_at  timestamptz not null default now(),
  seen_at     timestamptz,
  primary key (user_id, company_id, employee_id)
);
-- Laufende Zeiten (entry leer) und fertige, die der Chef noch nicht abgeholt hat.
create table if not exists public.ts_shifts (
  id          uuid primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  company_id  text not null,
  employee_id text not null,
  name        text not null default '',
  project_id  text not null,
  start_at    timestamptz not null,
  pause_ms    bigint not null default 0,
  paused_at   timestamptz,
  entry       jsonb
);
create unique index if not exists ts_shifts_running on public.ts_shifts (user_id, company_id, employee_id) where entry is null;
create index if not exists ts_shifts_user on public.ts_shifts (user_id);
create index if not exists ts_records_employee on public.ts_records (user_id, (data ->> 'employee_id')) where kind = 'entries';

alter table public.ts_staff enable row level security;
alter table public.ts_shifts enable row level security;
drop policy if exists ts_staff_all on public.ts_staff;
create policy ts_staff_all on public.ts_staff for all to authenticated
  using (user_id = (select auth.uid()) and exists (
    select 1 from public.ts_active a
    where a.user_id = (select auth.uid()) and a.session_id = (select auth.jwt() ->> 'session_id')))
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.ts_active a
    where a.user_id = (select auth.uid()) and a.session_id = (select auth.jwt() ->> 'session_id')));
drop policy if exists ts_shifts_select on public.ts_shifts;
create policy ts_shifts_select on public.ts_shifts for select to authenticated
  using (user_id = (select auth.uid()) and exists (
    select 1 from public.ts_active a
    where a.user_id = (select auth.uid()) and a.session_id = (select auth.jwt() ->> 'session_id')));
drop policy if exists ts_shifts_delete on public.ts_shifts;
create policy ts_shifts_delete on public.ts_shifts for delete to authenticated
  using (user_id = (select auth.uid()) and entry is not null and exists (
    select 1 from public.ts_active a
    where a.user_id = (select auth.uid()) and a.session_id = (select auth.jwt() ->> 'session_id')));
revoke all on public.ts_staff, public.ts_shifts from public, anon, authenticated;
grant select (user_id, company_id, employee_id, created_at, seen_at), delete on public.ts_staff to authenticated;
grant insert (company_id, employee_id, token_hash), update (token_hash, created_at, seen_at) on public.ts_staff to authenticated;
grant select, delete on public.ts_shifts to authenticated;

create or replace function ts_private.token_hash(p_token text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(upper(regexp_replace(coalesce(p_token, ''), '[^A-Za-z0-9]', '', 'g')), 'UTF8')), 'hex');
$$;

-- Neuen Link für einen Mitarbeiter festlegen. Ein alter Link gilt ab sofort nicht mehr.
create or replace function public.ts_staff_link(p_company text, p_employee text, p_token text) returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if length(regexp_replace(coalesce(p_token, ''), '[^A-Za-z0-9]', '', 'g')) < 20 then raise exception 'ts_weak_token'; end if;
  delete from public.ts_staff where user_id = auth.uid() and company_id = p_company and employee_id = p_employee;
  insert into public.ts_staff (company_id, employee_id, token_hash) values (p_company, p_employee, ts_private.token_hash(p_token));
end $$;

-- Laufende Zeit beenden und als fertigen Eintrag ablegen. Gleiche Rundung wie in der App.
create or replace function ts_private.finish_shift(p_id uuid, p_end timestamptz, p_activity text) returns text
language plpgsql security definer set search_path = '' as $$
declare s public.ts_shifts; pause bigint; work int; pm int; loc timestamp; fin timestamp;
begin
  select * into s from public.ts_shifts where id = p_id and entry is null for update;
  if not found then return 'gone'; end if;
  p_end := least(p_end, now());
  if p_end <= s.start_at then delete from public.ts_shifts where id = p_id; return 'short'; end if;
  pause := s.pause_ms;
  if s.paused_at is not null and p_end > s.paused_at then
    pause := pause + round(extract(epoch from p_end - s.paused_at) * 1000);
  end if;
  work := round((extract(epoch from p_end - s.start_at) * 1000 - pause) / 60000);
  pm := round(pause / 60000.0);
  if work < 1 then delete from public.ts_shifts where id = p_id; return 'short'; end if;
  if work + pm >= 1440 then return 'long'; end if;
  loc := date_trunc('minute', s.start_at at time zone 'Europe/Berlin');
  fin := loc + make_interval(mins => work + pm);
  update public.ts_shifts set paused_at = null, entry = jsonb_build_object(
    'id', s.id::text, 'project_id', s.project_id, 'date', to_char(loc, 'YYYY-MM-DD'),
    'start_time', to_char(loc, 'HH24:MI'), 'end_time', to_char(fin, 'HH24:MI'),
    'pause_minutes', pm, 'net_minutes', work, 'workers', 1, 'activity', left(btrim(coalesce(p_activity, '')), 300),
    'employee_id', s.employee_id, 'employee', s.name, 'source', 'phone',
    'created_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) where id = p_id;
  return 'ok';
end $$;

-- Der Chef beendet eine laufende Zeit, z. B. wenn das Stoppen vergessen wurde.
create or replace function ts_private.stop_shift(p_id uuid, p_end timestamptz) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.ts_shifts s join public.ts_active a on a.user_id = s.user_id
    where s.id = p_id and s.user_id = auth.uid() and a.session_id = auth.jwt() ->> 'session_id') then
    raise exception 'ts_not_active';
  end if;
  return ts_private.finish_shift(p_id, coalesce(p_end, now()), '');
end $$;
create or replace function public.ts_shift_stop(p_id uuid, p_end timestamptz default null) returns text
language sql security invoker set search_path = '' as $$ select ts_private.stop_shift(p_id, p_end); $$;

-- Einziger Zugang für Mitarbeiter: Code prüfen, Aktionen der Reihe nach ausführen, Stand liefern.
-- Aktionen tragen ihre Uhrzeit, damit sie auch nach einem Funkloch richtig ankommen.
create or replace function ts_private.staff(p_token text, p_actions jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare st public.ts_staff; co jsonb; who text; a jsonb; at timestamptz; sid uuid; notes jsonb := '[]'; r text; sh public.ts_shifts;
  today date := (now() at time zone 'Europe/Berlin')::date;
begin
  select * into st from public.ts_staff where token_hash = ts_private.token_hash(p_token) for update;
  if found then
    select data into co from public.ts_records where user_id = st.user_id and kind = 'companies' and id = st.company_id and not deleted;
    select e ->> 'name' into who from jsonb_array_elements(case when jsonb_typeof(co -> 'employees') = 'array' then co -> 'employees' else '[]' end) e where e ->> 'id' = st.employee_id;
  end if;
  if who is null then return jsonb_build_object('error', 'invalid'); end if;
  if jsonb_typeof(p_actions) is distinct from 'array' or jsonb_array_length(p_actions) > 200 then raise exception 'ts_bad_rows'; end if;
  update public.ts_staff set seen_at = now() where token_hash = st.token_hash;

  for a in select * from jsonb_array_elements(p_actions) loop
    sid := (a ->> 'id')::uuid;
    at := greatest(least((a ->> 'at')::timestamptz, now()), now() - interval '7 days');
    if a ->> 'do' = 'start' then
      if exists (select 1 from public.ts_shifts where id = sid)
        or exists (select 1 from public.ts_records where user_id = st.user_id and kind = 'entries' and id = sid::text) then continue; end if;
      if exists (select 1 from public.ts_shifts where user_id = st.user_id and company_id = st.company_id and employee_id = st.employee_id and entry is null)
        or co -> 'timers' @> jsonb_build_array(jsonb_build_object('employee_id', st.employee_id)) then notes := notes || '"busy"'; continue; end if;
      if not exists (select 1 from public.ts_records where user_id = st.user_id and kind = 'projects' and id = a ->> 'project' and not deleted
        and data ->> 'company_id' = st.company_id) then notes := notes || '"project"'; continue; end if;
      insert into public.ts_shifts (id, user_id, company_id, employee_id, name, project_id, start_at)
        values (sid, st.user_id, st.company_id, st.employee_id, who, a ->> 'project', at);
      continue;
    end if;
    select * into sh from public.ts_shifts where id = sid and user_id = st.user_id and company_id = st.company_id and employee_id = st.employee_id and entry is null;
    if not found then continue; end if;
    if a ->> 'do' = 'pause' then
      update public.ts_shifts set paused_at = greatest(at, start_at) where id = sid and paused_at is null;
    elsif a ->> 'do' = 'resume' then
      update public.ts_shifts set pause_ms = pause_ms + greatest(0, round(extract(epoch from at - paused_at) * 1000)), paused_at = null where id = sid and paused_at is not null;
    elsif a ->> 'do' = 'stop' then
      r := ts_private.finish_shift(sid, at, a ->> 'activity');
      if r <> 'ok' then notes := notes || to_jsonb(r); end if;
    end if;
  end loop;

  return jsonb_build_object('now', clock_timestamp(), 'name', who, 'company', co ->> 'name', 'notes', notes,
    'projects', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', data ->> 'name', 'customer', data ->> 'customer_name') order by data ->> 'name')
      from public.ts_records where user_id = st.user_id and kind = 'projects' and not deleted and data ->> 'company_id' = st.company_id and coalesce(data ->> 'archived', 'false') <> 'true'), '[]'),
    'shift', (select jsonb_build_object('id', id, 'project', project_id, 'start', start_at, 'pause_ms', pause_ms, 'paused_at', paused_at)
      from public.ts_shifts where user_id = st.user_id and company_id = st.company_id and employee_id = st.employee_id and entry is null),
    'entries', coalesce((select jsonb_agg(d order by d ->> 'date' desc, d ->> 'start_time' desc) from (
      select jsonb_build_object('date', x ->> 'date', 'start_time', x ->> 'start_time', 'end_time', x ->> 'end_time', 'pause_minutes', x -> 'pause_minutes',
          'minutes', x -> 'net_minutes', 'project', p.data ->> 'name') as d
      from (select data as x from public.ts_records where user_id = st.user_id and kind = 'entries' and not deleted and data ->> 'employee_id' = st.employee_id
            union all
            select s.entry from public.ts_shifts s where s.user_id = st.user_id and s.company_id = st.company_id and s.employee_id = st.employee_id and s.entry is not null
              and not exists (select 1 from public.ts_records t where t.user_id = s.user_id and t.kind = 'entries' and t.id = s.id::text)) q
      join public.ts_records p on p.user_id = st.user_id and p.kind = 'projects' and p.id = x ->> 'project_id' and p.data ->> 'company_id' = st.company_id
      where x ->> 'date' >= to_char(date_trunc('month', today) - interval '1 month', 'YYYY-MM-DD')) z), '[]'));
end $$;
create or replace function public.ts_staff(p_token text, p_actions jsonb default '[]') returns jsonb
language sql security invoker set search_path = '' as $$ select ts_private.staff(p_token, p_actions); $$;

grant usage on schema ts_private to anon;
revoke all on function ts_private.token_hash(text), ts_private.finish_shift(uuid, timestamptz, text), ts_private.stop_shift(uuid, timestamptz),
  ts_private.staff(text, jsonb), public.ts_staff(text, jsonb), public.ts_staff_link(text, text, text), public.ts_shift_stop(uuid, timestamptz) from public, anon, authenticated;
grant execute on function ts_private.token_hash(text), ts_private.stop_shift(uuid, timestamptz), public.ts_staff_link(text, text, text), public.ts_shift_stop(uuid, timestamptz) to authenticated;
grant execute on function ts_private.staff(text, jsonb), public.ts_staff(text, jsonb) to anon, authenticated;
