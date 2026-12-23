-- CROWN BILLIARDS: automatic hold expiry and database-backed request throttling.
-- Requires Supabase's supported pg_cron extension.

create table if not exists public.api_rate_limits (
  bucket_key text primary key,
  window_started_at timestamptz not null,
  hit_count integer not null check (hit_count > 0),
  updated_at timestamptz not null default now()
);
alter table public.api_rate_limits enable row level security;
revoke all on public.api_rate_limits from public, anon, authenticated;
grant all on public.api_rate_limits to service_role;

create or replace function public.consume_api_rate_limit(
  p_bucket text,
  p_identity text,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_window timestamptz;
  v_key text;
  v_count integer;
begin
  if p_bucket is null or length(p_bucket) < 1 or length(p_bucket) > 80
     or p_identity is null or length(p_identity) < 1 or length(p_identity) > 256
     or p_limit < 1 or p_limit > 10000
     or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'Invalid rate limit parameters' using errcode = '22023';
  end if;

  v_window := to_timestamp(
    floor(extract(epoch from clock_timestamp()) / p_window_seconds) * p_window_seconds
  );
  v_key := encode(digest(p_bucket || ':' || p_identity, 'sha256'), 'hex');

  insert into public.api_rate_limits as current_limits (bucket_key, window_started_at, hit_count, updated_at)
  values (v_key, v_window, 1, now())
  on conflict (bucket_key) do update
    set window_started_at = excluded.window_started_at,
        hit_count = case
          when current_limits.window_started_at = excluded.window_started_at
            then current_limits.hit_count + 1
          else 1
        end,
        updated_at = now()
  returning hit_count into v_count;

  return v_count <= p_limit;
end;
$$;

revoke all on function public.consume_api_rate_limit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_api_rate_limit(text, text, integer, integer) to service_role;

-- Supabase supports pg_cron. Run expiry once per minute; clean rate-limit rows daily.
create extension if not exists pg_cron with schema pg_catalog;

do $$
declare
  v_job record;
begin
  for v_job in
    select jobid from cron.job
     where jobname in ('crown-expire-booking-holds', 'crown-clean-rate-limits')
  loop
    perform cron.unschedule(v_job.jobid);
  end loop;
end;
$$;

select cron.schedule(
  'crown-expire-booking-holds',
  '* * * * *',
  'select public.expire_unpaid_booking_holds();'
);

select cron.schedule(
  'crown-clean-rate-limits',
  '17 3 * * *',
  'delete from public.api_rate_limits where updated_at < now() - interval ''2 days'';'
);

comment on table public.api_rate_limits is
  'Hashed, short-lived request counters. Raw client IP addresses are not stored.';
