-- Run this once in your Supabase project: Dashboard -> SQL Editor -> New query -> paste -> Run.
--
-- One row per user, holding the whole tracker state as JSON. This keeps the
-- schema independent of however the tracker happens to shape its data, so
-- changing the app's state doesn't require a migration here.

create table if not exists public.tracker_state (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  state      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Row Level Security: without this, the public anon key would let anyone read
-- everyone's rows. With it, a request can only touch rows whose user_id matches
-- the logged-in user encoded in that request's JWT.
alter table public.tracker_state enable row level security;

drop policy if exists "read own state" on public.tracker_state;
create policy "read own state"
  on public.tracker_state for select
  using (auth.uid() = user_id);

drop policy if exists "insert own state" on public.tracker_state;
create policy "insert own state"
  on public.tracker_state for insert
  with check (auth.uid() = user_id);

drop policy if exists "update own state" on public.tracker_state;
create policy "update own state"
  on public.tracker_state for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Keep updated_at honest even if a client forgets to send it. The sync layer
-- uses this column to decide which side is newer.
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists tracker_state_touch on public.tracker_state;
create trigger tracker_state_touch
  before update on public.tracker_state
  for each row execute function public.touch_updated_at();
