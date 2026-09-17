-- Priority Scheduler — calendar change detection
-- Stores a Google Calendar incremental sync token per (user, calendar) so the
-- background watcher can ask "what changed since last check?" cheaply, instead of
-- re-listing everything. The watcher only triggers a full sync when a *real*
-- (non-app-owned) event changes.

create table if not exists public.calendar_sync_state (
  user_id     uuid not null references auth.users (id) on delete cascade,
  calendar_id text not null,
  sync_token  text,                                   -- Google nextSyncToken (opaque)
  updated_at  timestamptz not null default now(),
  primary key (user_id, calendar_id)
);

create index if not exists calendar_sync_state_user_idx
  on public.calendar_sync_state (user_id);

drop trigger if exists calendar_sync_state_touch on public.calendar_sync_state;
create trigger calendar_sync_state_touch before update on public.calendar_sync_state
  for each row execute function public.touch_updated_at();

-- RLS: users only ever see their own rows. The background watcher uses the
-- service-role key (bypasses RLS) and filters by user_id explicitly.
alter table public.calendar_sync_state enable row level security;

drop policy if exists calendar_sync_state_owner on public.calendar_sync_state;
create policy calendar_sync_state_owner on public.calendar_sync_state
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
