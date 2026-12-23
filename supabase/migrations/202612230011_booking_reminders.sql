-- One-time reminder claim prevents duplicate notifications from overlapping cron invocations.
alter table public.bookings
  add column if not exists reminder_sent_at timestamptz;
alter table public.bookings
  add column if not exists reminder_claimed_at timestamptz;

create or replace function public.claim_upcoming_booking_reminders()
returns table (
  booking_id uuid,
  public_code text,
  customer_name text,
  customer_phone text,
  starts_at timestamptz,
  duration_minutes integer,
  room_name text
)
language sql
security definer
set search_path = public
as $$
  with due as (
    select b.id
      from public.bookings b
     where b.status = 'confirmed'
       and b.reminder_sent_at is null
       and (b.reminder_claimed_at is null or b.reminder_claimed_at < now() - interval '10 minutes')
       and b.starts_at > now()
       and b.starts_at <= now() + interval '60 minutes'
     order by b.starts_at
     for update skip locked
     limit 10
  )
  update public.bookings b
     set reminder_claimed_at = now(), updated_at = now()
    from due
   where b.id = due.id
  returning b.id, b.public_code, b.customer_name, b.customer_phone,
            b.starts_at, b.duration_minutes,
            (select r.name from public.rooms r where r.id = b.room_id);
$$;

revoke all on function public.claim_upcoming_booking_reminders()
  from public, anon, authenticated;
grant execute on function public.claim_upcoming_booking_reminders()
  to service_role;
