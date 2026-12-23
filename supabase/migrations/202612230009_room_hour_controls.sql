-- CROWN BILLIARDS: per-room, per-date manual hourly availability controls.
-- Manual blocks can only close an hour inside configured opening hours.
-- Existing bookings and opening hours always take precedence.

create table public.room_time_blocks (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  created_by bigint,
  created_at timestamptz not null default now(),
  constraint room_time_blocks_one_hour check (ends_at = starts_at + interval '1 hour'),
  constraint room_time_blocks_unique unique (room_id, starts_at)
);

alter table public.room_time_blocks enable row level security;
revoke all on public.room_time_blocks from public, anon, authenticated;
grant all on public.room_time_blocks to service_role;

create or replace function public.get_room_hour_grid(
  p_room_id uuid,
  p_local_date date
)
returns table (hour_number integer, status text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_timezone text;
  v_hours public.opening_hours%rowtype;
  v_start timestamptz;
  v_end timestamptz;
  v_now timestamptz := now();
  v_hour integer;
  v_has_hours boolean := false;
begin
  if p_room_id is null or p_local_date is null then
    raise exception 'Room and date are required' using errcode = '22023';
  end if;
  if not exists (select 1 from public.rooms where id = p_room_id and is_active = true) then
    raise exception 'Room is unavailable' using errcode = 'P0002';
  end if;

  select value->>'timezone' into v_timezone
    from public.club_settings where key = 'timezone';
  if coalesce(v_timezone, '') = '' then
    raise exception 'Club timezone is not configured' using errcode = '22023';
  end if;
  if p_local_date < (v_now at time zone v_timezone)::date
     or p_local_date > (v_now at time zone v_timezone)::date + 2 then
    raise exception 'Date must be today, tomorrow or the day after tomorrow' using errcode = '22023';
  end if;

  select * into v_hours
    from public.opening_hours
   where weekday = extract(isodow from p_local_date)::smallint;
  v_has_hours := found;

  perform public.expire_unpaid_booking_holds();

  for v_hour in 0..23 loop
    v_start := (p_local_date + make_time(v_hour, 0, 0)) at time zone v_timezone;
    v_end := v_start + interval '1 hour';
    hour_number := v_hour;

    if not v_has_hours or v_hours.is_closed or v_hours.opens_at is null
       or v_start < ((p_local_date + v_hours.opens_at) at time zone v_timezone)
       or v_end > ((p_local_date + v_hours.closes_at) at time zone v_timezone) then
      status := 'outside_hours';
    elsif v_start <= v_now then
      status := 'past';
    elsif exists (
      select 1 from public.bookings b
       where b.room_id = p_room_id
         and b.status in ('pending_payment', 'awaiting_manual_review', 'confirmed')
         and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(v_start, v_end, '[)')
    ) then
      status := 'booked';
    elsif exists (
      select 1 from public.room_time_blocks x
       where x.room_id = p_room_id and x.starts_at = v_start
    ) then
      status := 'blocked';
    else
      status := 'available';
    end if;
    return next;
  end loop;
end;
$$;

create or replace function public.set_room_hour_block(
  p_room_id uuid,
  p_local_date date,
  p_hour integer,
  p_blocked boolean,
  p_telegram_user_id bigint
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_timezone text;
  v_hours public.opening_hours%rowtype;
  v_start timestamptz;
  v_end timestamptz;
begin
  if p_hour is null or p_hour < 0 or p_hour > 23 or p_blocked is null then
    raise exception 'Invalid hour or block state' using errcode = '22023';
  end if;
  if not exists (select 1 from public.rooms where id = p_room_id and is_active = true) then
    raise exception 'Room is unavailable' using errcode = 'P0002';
  end if;
  -- Serialize manual blocks against booking creation, which takes FOR SHARE
  -- on the same room row in create_booking().
  perform 1 from public.rooms where id = p_room_id for update;

  select value->>'timezone' into v_timezone
    from public.club_settings where key = 'timezone';
  if coalesce(v_timezone, '') = '' then
    raise exception 'Club timezone is not configured' using errcode = '22023';
  end if;
  if p_local_date < (now() at time zone v_timezone)::date
     or p_local_date > (now() at time zone v_timezone)::date + 2 then
    raise exception 'Date must be today, tomorrow or the day after tomorrow' using errcode = '22023';
  end if;

  v_start := (p_local_date + make_time(p_hour, 0, 0)) at time zone v_timezone;
  v_end := v_start + interval '1 hour';

  if p_blocked then
    select * into v_hours
      from public.opening_hours
     where weekday = extract(isodow from p_local_date)::smallint;
    if not found or v_hours.is_closed or v_hours.opens_at is null
       or v_start < ((p_local_date + v_hours.opens_at) at time zone v_timezone)
       or v_end > ((p_local_date + v_hours.closes_at) at time zone v_timezone) then
      raise exception 'Cannot block time outside configured opening hours' using errcode = '22023';
    end if;
    if v_start <= now() then
      raise exception 'Cannot change a past or already started hour' using errcode = '22023';
    end if;
    if exists (
      select 1 from public.bookings b
       where b.room_id = p_room_id
         and b.status in ('pending_payment', 'awaiting_manual_review', 'confirmed')
         and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(v_start, v_end, '[)')
    ) then
      raise exception 'This hour overlaps an existing booking' using errcode = '23P01';
    end if;
    insert into public.room_time_blocks(room_id, starts_at, ends_at, created_by)
    values (p_room_id, v_start, v_end, p_telegram_user_id)
    on conflict (room_id, starts_at) do nothing;
    return 'blocked';
  else
    delete from public.room_time_blocks
     where room_id = p_room_id and starts_at = v_start;
    return 'unblocked';
  end if;
end;
$$;

revoke all on function public.get_room_hour_grid(uuid, date) from public, anon, authenticated;
grant execute on function public.get_room_hour_grid(uuid, date) to service_role;
revoke all on function public.set_room_hour_block(uuid, date, integer, boolean, bigint) from public, anon, authenticated;
grant execute on function public.set_room_hour_block(uuid, date, integer, boolean, bigint) to service_role;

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
  if p_local_date < (now() at time zone v_timezone)::date then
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

  perform public.expire_unpaid_booking_holds();

  v_slot := v_open;
  while v_slot + v_duration <= v_close loop
    if v_slot > now()
       and not exists (
         select 1 from public.bookings b
          where b.room_id = p_room_id
            and b.status in ('pending_payment', 'awaiting_manual_review', 'confirmed')
            and tstzrange(b.starts_at, b.ends_at, '[)') &&
                tstzrange(v_slot, v_slot + v_duration, '[)')
       )
       and not exists (
         select 1 from public.room_time_blocks x
          where x.room_id = p_room_id
            and tstzrange(x.starts_at, x.ends_at, '[)') &&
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

comment on table public.room_time_blocks is
  'Manual one-hour blocks for an individual room and local date. These never override opening hours or existing bookings.';


-- Enforce manual room blocks at the database boundary as well as in availability.
-- The room-row lock in set_room_hour_block serializes this check against create_booking().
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

  if exists (
    select 1 from public.room_time_blocks x
     where x.room_id = new.room_id
       and tstzrange(x.starts_at, x.ends_at, '[)') &&
           tstzrange(new.starts_at, new.ends_at, '[)')
  ) then
    raise exception 'Selected time is manually blocked for this room' using errcode = '23P01';
  end if;

  return new;
end;
$$;
