-- CROWN BILLIARDS — optional scheduled maintenance
-- Run only after bootstrap.sql succeeds and if pg_cron is available.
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
