-- The quiet room: one table, one row per finished sit.
-- Lives inside the Elara Supabase project (free plan allows only two projects),
-- walled off from Elara's tables:
--   * its own table, quiet_sits; nothing references Elara's tables or vice versa
--   * the quiet room server uses the PUBLISHABLE key (low privilege), never a
--     secret key, so it has no power over anything of Elara's
--   * that key may only insert sits and read three columns of this one table;
--     the anonymous visitor id is write-only
--
-- Run once in the Supabase SQL editor (Dashboard -> SQL Editor -> New query -> Run).
-- Safe to run again.

create table if not exists public.quiet_sits (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null,
  ended_at    timestamptz not null default now(),
  duration_ms integer     not null check (duration_ms between 0 and 86400000),
  place       text        check (char_length(place) <= 64),   -- city from the browser timezone, e.g. "tokyo"
  visitor     uuid                                              -- random id from the visitor's browser
);

-- "today" queries and the record book
create index if not exists quiet_sits_ended_at_idx on public.quiet_sits (ended_at);
create index if not exists quiet_sits_duration_idx on public.quiet_sits (duration_ms desc);

-- Access: start from nothing, then grant exactly what the room server needs.
alter table public.quiet_sits enable row level security;
revoke all on table public.quiet_sits from anon, authenticated;

-- the server (publishable key = "anon" role) can add a sit...
grant insert (started_at, duration_ms, place, visitor) on table public.quiet_sits to anon;
drop policy if exists "quiet room server adds sits" on public.quiet_sits;
create policy "quiet room server adds sits" on public.quiet_sits
  for insert to anon
  with check (duration_ms between 2500 and 86400000);

-- ...and read the record book (durations, times, places). Not the visitor id.
grant select (duration_ms, ended_at, place) on table public.quiet_sits to anon;
drop policy if exists "quiet room server reads the record book" on public.quiet_sits;
create policy "quiet room server reads the record book" on public.quiet_sits
  for select to anon
  using (true);

-- Handy queries for you (run here in the SQL editor; not used by the app):
--   visitors today:  select count(distinct visitor) from quiet_sits where ended_at >= date_trunc('day', now());
--   sits per day:    select date_trunc('day', ended_at) d, count(*) sits, count(distinct visitor) visitors from quiet_sits group by 1 order by 1 desc;
--   median sit:      select percentile_cont(0.5) within group (order by duration_ms) / 1000 as seconds from quiet_sits;
