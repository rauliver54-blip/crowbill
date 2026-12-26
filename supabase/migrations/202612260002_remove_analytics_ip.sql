-- IP addresses are not part of CROWN website analytics.
-- Drop the legacy column as well as any values collected by earlier iterations.
alter table public.site_analytics_events
  drop column if exists ip_address;

comment on table public.site_analytics_events is
  'Private website event log. Stores event and technical device metadata only; IP addresses are not collected or retained by this application.';
