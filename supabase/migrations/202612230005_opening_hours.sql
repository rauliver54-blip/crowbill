-- CROWN BILLIARDS: configurable weekly opening hours.
-- No hours or timezone are assumed; the owner must configure them before
-- availability can be calculated or displayed to customers.

create table public.opening_hours (
  weekday smallint primary key check (weekday between 1 and 7),
  opens_at time,
  closes_at time,
  is_closed boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint opening_hours_valid_interval check (
    (is_closed = true and opens_at is null and closes_at is null)
    or
    (is_closed = false and opens_at is not null and closes_at is not null and closes_at > opens_at)
  )
);

alter table public.opening_hours enable row level security;
revoke all on public.opening_hours from anon, authenticated;
grant all on public.opening_hours to service_role;

comment on table public.opening_hours is
  'Weekly local opening hours. ISO weekday: Monday=1 through Sunday=7. Empty table means schedule is not configured.';
comment on column public.opening_hours.closes_at is
  'Closing time on the same local calendar day; overnight opening intervals are intentionally not supported yet.';

-- The IANA timezone is stored in the existing club_settings table under key
-- "timezone" as {"timezone":"Region/City"}. It remains unset until configured.
