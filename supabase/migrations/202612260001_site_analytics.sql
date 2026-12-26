-- CROWN BILLIARDS: private event log for website activity.
create table if not exists public.site_analytics_events (
  id uuid primary key default gen_random_uuid(),
  visitor_id uuid not null,
  event_type text not null check (event_type in ('page_view','click','field_change','form_submit','navigation','page_exit')),
  element_label text,
  page_path text not null,
  referrer text,
  ip_address text,
  user_agent text,
  device_type text,
  operating_system text,
  browser text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists site_analytics_events_created_at_idx
  on public.site_analytics_events(created_at desc);
create index if not exists site_analytics_events_visitor_created_idx
  on public.site_analytics_events(visitor_id, created_at desc);
create index if not exists site_analytics_events_type_created_idx
  on public.site_analytics_events(event_type, created_at desc);

alter table public.site_analytics_events enable row level security;
revoke all on public.site_analytics_events from public, anon, authenticated;
grant all privileges on public.site_analytics_events to service_role;

comment on table public.site_analytics_events is
  'Private website event log. May contain IP addresses and technical device metadata; access is service-role only.';
