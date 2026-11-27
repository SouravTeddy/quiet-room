-- The quiet room: one table, one row per finished sit.
-- Run once in the Supabase SQL editor (Dashboard -> SQL Editor -> New query).
--
-- Gives you: users per day (count / distinct visitor), real percentiles,
-- and the record book (today's longest, all-time longest) that survives restarts.
-- No accounts, no personal data: "visitor" is a random id kept in the browser.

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

-- Only the room server (secret key) may read or write. Browsers get nothing.
alter table public.quiet_sits enable row level security;
revoke all on table public.quiet_sits from anon, authenticated;
grant select, insert on table public.quiet_sits to service_role;

-- Handy queries for you (not used by the app):
--   visitors today:  select count(distinct visitor) from quiet_sits where ended_at >= date_trunc('day', now());
--   sits per day:    select date_trunc('day', ended_at) d, count(*), count(distinct visitor) from quiet_sits group by 1 order by 1 desc;
--   median sit:      select percentile_cont(0.5) within group (order by duration_ms) / 1000 as seconds from quiet_sits;
