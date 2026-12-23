-- CROWN BILLIARDS: enforce opening hours and expose room-only availability.
-- All calculations use the configured IANA timezone and local club date.

create or replace function public.enforce_booking_opening_hours()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_timezone text;
  v_local_start timestamp;
  v_local_end timestamp;
  v_hours public.opening_hours%rowtype;
begin
  if new.status not in ('pending_payment', 'awaiting_manual_review', 'confirmed') then
    return new;
  end if;

  select value->>'timezone' into v_timezone
    from public.club_settings where key = 'timezone';
  if coalesce(v_timezone, '') = '' then
    raise exception 'Club timezone is not configured' using errcode = '22023';
  end if;

  v_local_start := new.starts_at at time zone v_timezone;
  v_local_end := new.ends_at at time zone v_timezone;

  if v_local_start::date <> v_local_end::date then
    raise exception 'Booking must fit within the same local business day' using errcode = '22023';
  end if;
  if extract(minute from v_local_start)::integer % 30 <> 0
     or extract(second from v_local_start) <> 0 then
    raise exception 'Booking start must be on a 30-minute boundary' using errcode = '22023';
  end if;

  select * into v_hours
    from public.opening_hours
   where weekday = extract(isodow from v_local_start)::smallint;

  if not found or v_hours.is_closed then
    raise exception 'Club is closed on the selected day' using errcode = '22023';
  end if;

  if v_local_start::time < v_hours.opens_at or v_local_end::time > v_hours.closes_at then
    raise exception 'Selected time is outside club opening hours' using errcode = '22023';
  end if;

  return new;
end;
$$;

drop trigger if exists bookings_check_opening_hours on public.bookings;
create trigger bookings_check_opening_hours
before insert or update of starts_at, ends_at, status on public.bookings
for each row execute function public.enforce_booking_opening_hours();

create or replace function public.get_room_availability(
  p_room_id uuid,
  p_local_date date,
  p_duration_minutes integer
)
returns table (starts_at timestamptz, local_time text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_timezone text;
  v_weekday smallint;
  v_hours public.opening_hours%rowtype;
  v_open timestamptz;
  v_close timestamptz;
  v_slot timestamptz;
  v_duration interval;
begin
  if p_duration_minutes is null or p_duration_minutes < 30
     or p_duration_minutes > 720 or p_duration_minutes % 30 <> 0 then
    raise exception 'Invalid booking duration' using errcode = '22023';
  end if;
  if p_local_date is null then
    raise exception 'Booking date is required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.rooms where id = p_room_id and is_active = true) then
    raise exception 'Room is unavailable' using errcode = 'P0002';
  end if;

  select value->>'timezone' into v_timezone
    from public.club_settings where key = 'timezone';
  if coalesce(v_timezone, '') = '' then
    raise exception 'Club timezone is not configured' using errcode = '22023';
  end if;
  if p_local_date is null or p_local_date < (now() at time zone v_timezone)::date then
    raise exception 'Booking date must be today or later in the club timezone' using errcode = '22023';
  end if;

  v_weekday := extract(isodow from p_local_date)::smallint;
  select * into v_hours from public.opening_hours where weekday = v_weekday;
  if not found or v_hours.is_closed then
    return;
  end if;

  v_open := (p_local_date + v_hours.opens_at) at time zone v_timezone;
  v_close := (p_local_date + v_hours.closes_at) at time zone v_timezone;
  v_duration := make_interval(mins => p_duration_minutes);

  -- Release timed-out payment holds before calculating availability. This also
  -- prevents stale rows from blocking the database exclusion constraint.
  perform public.expire_unpaid_booking_holds();

  v_slot := v_open;
  while v_slot + v_duration <= v_close loop
    if v_slot > now() and not exists (
      select 1 from public.bookings b
       where b.room_id = p_room_id
         and b.status in ('pending_payment', 'awaiting_manual_review', 'confirmed')
         and tstzrange(b.starts_at, b.ends_at, '[)') &&
             tstzrange(v_slot, v_slot + v_duration, '[)')
    ) then
      starts_at := v_slot;
      local_time := to_char(v_slot at time zone v_timezone, 'HH24:MI');
      return next;
    end if;
    v_slot := v_slot + interval '30 minutes';
  end loop;
end;
$$;

revoke all on function public.get_room_availability(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.get_room_availability(uuid, date, integer) to service_role;
revoke all on function public.enforce_booking_opening_hours() from public, anon, authenticated;

comment on function public.get_room_availability(uuid, date, integer) is
  'Returns available start times for one whole room, in 30-minute increments, using the configured club timezone and opening hours.';
