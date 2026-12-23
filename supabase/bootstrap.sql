-- CROWN BILLIARDS — combined Supabase SQL setup
-- Generated from supabase/migrations in their numbered order.
-- Run once in the Supabase SQL Editor for project ynqafutezysrjuhyitpd.
-- Review the optional pg_cron section (migration 007) separately if the
-- extension is not available/enabled in this Supabase project.
-- Do not run this file a second time: the initial schema creates enum types
-- and tables without IF NOT EXISTS guards.


-- =====================================================================
-- MIGRATION 01: 202612230001_initial_schema.sql
-- =====================================================================

-- CROWN BILLIARDS: initial production-oriented schema
-- Apply with Supabase CLI: supabase db push
create extension if not exists pgcrypto;
create extension if not exists btree_gist;

create type public.booking_status as enum (
  'pending_payment', 'awaiting_manual_review', 'confirmed',
  'cancelled', 'expired', 'completed'
);
create type public.payment_status as enum ('pending', 'submitted', 'verified', 'rejected');

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  capacity integer not null default 2 check (capacity > 0),
  hourly_rate numeric(10,2) not null default 0 check (hourly_rate >= 0),
  image_url text,
  is_active boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.services (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  price numeric(10,2) not null default 0 check (price >= 0),
  unit text not null default 'item',
  is_active boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.room_services (
  room_id uuid not null references public.rooms(id) on delete cascade,
  service_id uuid not null references public.services(id) on delete cascade,
  primary key (room_id, service_id)
);

create table public.payment_methods (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  instructions text not null default '',
  payment_url text,
  requisites text,
  is_active boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  check (payment_url is not null or requisites is not null or instructions <> '')
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  public_code text not null unique default upper(substr(encode(gen_random_bytes(6), 'hex'), 1, 10)),
  room_id uuid not null references public.rooms(id),
  customer_name text not null,
  customer_phone text not null,
  customer_telegram text,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes > 0),
  status public.booking_status not null default 'pending_payment',
  room_price numeric(10,2) not null check (room_price >= 0),
  services_total numeric(10,2) not null default 0 check (services_total >= 0),
  total_amount numeric(10,2) not null check (total_amount >= 0),
  deposit_amount numeric(10,2) not null check (deposit_amount >= 0),
  remaining_amount numeric(10,2) not null check (remaining_amount >= 0),
  hold_expires_at timestamptz,
  customer_note text not null default '',
  admin_note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (ends_at - starts_at = make_interval(mins => duration_minutes)),
  check (deposit_amount + remaining_amount = total_amount),
  check (deposit_amount = round(total_amount * 0.50, 2))
);

-- A room is the resource being booked in full. Overlapping active reservations
-- are rejected by PostgreSQL, even if two requests arrive simultaneously.
alter table public.bookings
  add constraint bookings_no_overlapping_room_slots
  exclude using gist (
    room_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  )
  where (status in ('pending_payment', 'awaiting_manual_review', 'confirmed'));

create index bookings_room_start_idx on public.bookings(room_id, starts_at);
create index bookings_status_created_idx on public.bookings(status, created_at desc);

create table public.booking_services (
  booking_id uuid not null references public.bookings(id) on delete cascade,
  service_id uuid references public.services(id) on delete set null,
  service_name text not null,
  unit_price numeric(10,2) not null check (unit_price >= 0),
  quantity integer not null check (quantity > 0),
  line_total numeric(10,2) not null check (line_total >= 0),
  primary key (booking_id, service_name)
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  payment_method_id uuid references public.payment_methods(id) on delete set null,
  amount numeric(10,2) not null check (amount > 0),
  status public.payment_status not null default 'pending',
  customer_submitted_at timestamptz,
  verified_at timestamptz,
  verified_by text,
  proof_url text,
  admin_comment text not null default '',
  idempotency_key text unique,
  created_at timestamptz not null default now()
);

create table public.site_content (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Telegram IDs are provisioned by the owner through a trusted server-side process.
-- This table is never readable or writable by anonymous/public clients.
create table public.admin_users (
  telegram_user_id bigint primary key,
  display_name text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.club_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger rooms_set_updated_at before update on public.rooms
for each row execute function public.set_updated_at();
create trigger bookings_set_updated_at before update on public.bookings
for each row execute function public.set_updated_at();

-- Expired payment holds are released by this function. It is intended to be
-- called by a scheduled backend job; it does not confirm payments.
create or replace function public.expire_unpaid_booking_holds()
returns integer language plpgsql security definer
set search_path = public
as $$
declare affected integer;
begin
  update public.bookings
     set status = 'expired', hold_expires_at = null, updated_at = now()
   where status = 'pending_payment'
     and hold_expires_at is not null
     and hold_expires_at <= now();
  get diagnostics affected = row_count;
  return affected;
end;
$$;

alter table public.rooms enable row level security;
alter table public.services enable row level security;
alter table public.room_services enable row level security;
alter table public.payment_methods enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_services enable row level security;
alter table public.payments enable row level security;
alter table public.site_content enable row level security;
alter table public.admin_users enable row level security;
alter table public.club_settings enable row level security;

-- Public catalogue reads only. No direct public booking/payment writes.
create policy "Public can view active rooms" on public.rooms
for select to anon, authenticated using (is_active = true);
create policy "Public can view active services" on public.services
for select to anon, authenticated using (is_active = true);
create policy "Public can view room service links" on public.room_services
for select to anon, authenticated using (
  exists (select 1 from public.rooms r where r.id = room_id and r.is_active)
  and exists (select 1 from public.services s where s.id = service_id and s.is_active)
);
create policy "Public can view active payment methods" on public.payment_methods
for select to anon, authenticated using (is_active = true);
create policy "Public can view site content" on public.site_content
for select to anon, authenticated using (true);


-- All mutations and private customer/payment records must go through trusted
-- Edge Functions using the service role after validating the request/admin.
revoke all on public.bookings, public.booking_services, public.payments,
  public.admin_users, public.club_settings from anon, authenticated;
revoke insert, update, delete on public.rooms, public.services, public.room_services,
  public.payment_methods, public.site_content from anon, authenticated;

grant select on public.rooms, public.services, public.room_services,
  public.payment_methods, public.site_content to anon, authenticated;

comment on table public.rooms is 'Each room is booked as one indivisible resource and contains exactly one billiard table.';
comment on table public.admin_users is 'Allowlisted Telegram user IDs; manage only from trusted backend.';


-- =====================================================================
-- MIGRATION 02: 202612230002_booking_rpc.sql
-- =====================================================================

-- Atomic booking creation. Call only from a trusted Edge Function using service_role.
-- Prices are read from the database; client-supplied totals are never accepted.
create or replace function public.create_booking(
  p_room_id uuid,
  p_starts_at timestamptz,
  p_duration_minutes integer,
  p_customer_name text,
  p_customer_phone text,
  p_customer_telegram text default null,
  p_customer_note text default '',
  p_services jsonb default '[]'::jsonb
)
returns table (booking_id uuid, booking_code text, total_amount numeric, deposit_amount numeric, hold_expires_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms%rowtype;
  v_ends_at timestamptz;
  v_room_price numeric(10,2);
  v_services_total numeric(10,2) := 0;
  v_total numeric(10,2);
  v_deposit numeric(10,2);
  v_booking public.bookings%rowtype;
  v_item jsonb;
  v_service public.services%rowtype;
  v_quantity integer;
  v_line_total numeric(10,2);
  v_hold timestamptz := now() + interval '10 minutes';
begin
  if p_duration_minutes is null or p_duration_minutes < 30 or p_duration_minutes > 720
     or p_duration_minutes % 30 <> 0 then
    raise exception 'Invalid booking duration' using errcode = '22023';
  end if;
  if p_starts_at is null or p_starts_at <= now() then
    raise exception 'Booking start must be in the future' using errcode = '22023';
  end if;
  if length(trim(coalesce(p_customer_name, ''))) < 2
     or length(trim(coalesce(p_customer_phone, ''))) < 5 then
    raise exception 'Customer name and phone are required' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_services, '[]'::jsonb)) <> 'array' then
    raise exception 'Services must be an array' using errcode = '22023';
  end if;

  select * into v_room from public.rooms
   where id = p_room_id and is_active = true
   for share;
  if not found then
    raise exception 'Room is unavailable' using errcode = 'P0002';
  end if;

  v_ends_at := p_starts_at + make_interval(mins => p_duration_minutes);
  v_room_price := round(v_room.hourly_rate * p_duration_minutes / 60.0, 2);

  for v_item in select value from jsonb_array_elements(coalesce(p_services, '[]'::jsonb))
  loop
    if not (v_item ? 'service_id') or not (v_item ? 'quantity') then
      raise exception 'Each service requires service_id and quantity' using errcode = '22023';
    end if;
    v_quantity := (v_item->>'quantity')::integer;
    if v_quantity < 1 or v_quantity > 50 then
      raise exception 'Invalid service quantity' using errcode = '22023';
    end if;
    select * into v_service from public.services
     where id = (v_item->>'service_id')::uuid and is_active = true;
    if not found then
      raise exception 'Selected service is unavailable' using errcode = 'P0002';
    end if;
    v_line_total := round(v_service.price * v_quantity, 2);
    v_services_total := v_services_total + v_line_total;
  end loop;

  v_total := v_room_price + v_services_total;
  v_deposit := round(v_total * 0.50, 2);

  insert into public.bookings (
    room_id, customer_name, customer_phone, customer_telegram,
    starts_at, ends_at, duration_minutes, status,
    room_price, services_total, total_amount, deposit_amount,
    remaining_amount, hold_expires_at, customer_note
  ) values (
    p_room_id, trim(p_customer_name), trim(p_customer_phone), nullif(trim(p_customer_telegram), ''),
    p_starts_at, v_ends_at, p_duration_minutes, 'pending_payment',
    v_room_price, v_services_total, v_total, v_deposit,
    v_total - v_deposit, v_hold, coalesce(p_customer_note, '')
  ) returning * into v_booking;

  for v_item in select value from jsonb_array_elements(coalesce(p_services, '[]'::jsonb))
  loop
    v_quantity := (v_item->>'quantity')::integer;
    select * into v_service from public.services
     where id = (v_item->>'service_id')::uuid and is_active = true;
    insert into public.booking_services (
      booking_id, service_id, service_name, unit_price, quantity, line_total
    ) values (
      v_booking.id, v_service.id, v_service.name, v_service.price,
      v_quantity, round(v_service.price * v_quantity, 2)
    );
  end loop;

  insert into public.payments (booking_id, amount, status)
  values (v_booking.id, v_deposit, 'pending');

  return query select v_booking.id, v_booking.public_code, v_total, v_deposit, v_hold;
exception
  when exclusion_violation then
    raise exception 'The selected time is no longer available' using errcode = '23P01';
end;
$$;

revoke all on function public.create_booking(uuid, timestamptz, integer, text, text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_booking(uuid, timestamptz, integer, text, text, text, text, jsonb)
  to service_role;


-- =====================================================================
-- MIGRATION 03: 202612230003_maintenance_permissions.sql
-- =====================================================================

-- Restrict operational maintenance to the trusted backend role.
revoke all on function public.expire_unpaid_booking_holds() from public, anon, authenticated;
grant execute on function public.expire_unpaid_booking_holds() to service_role;


-- =====================================================================
-- MIGRATION 04: 202612230004_payment_workflow.sql
-- =====================================================================

-- Customer payment submission and manual administrator review.
-- "Submitted" is never equivalent to "verified".
create or replace function public.submit_booking_payment(
  p_booking_code text,
  p_payment_method_id uuid
)
returns table (booking_code text, payment_status public.payment_status)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking public.bookings%rowtype;
  v_payment_method public.payment_methods%rowtype;
  v_payment public.payments%rowtype;
begin
  select * into v_booking
    from public.bookings
   where public_code = upper(trim(p_booking_code))
   for update;
  if not found then raise exception 'Booking not found' using errcode = 'P0002'; end if;
  if v_booking.status <> 'pending_payment'
     or v_booking.hold_expires_at is null
     or v_booking.hold_expires_at <= now() then
    raise exception 'Booking payment window has expired' using errcode = '22023';
  end if;

  select * into v_payment_method from public.payment_methods
   where id = p_payment_method_id and is_active = true;
  if not found then raise exception 'Payment method unavailable' using errcode = 'P0002'; end if;

  select * into v_payment from public.payments
   where booking_id = v_booking.id
   order by created_at desc limit 1 for update;
  if not found then raise exception 'Payment record not found' using errcode = 'P0002'; end if;
  if v_payment.status = 'verified' then
    raise exception 'Payment is already verified' using errcode = '22023';
  end if;

  update public.payments
     set payment_method_id = p_payment_method_id,
         status = 'submitted',
         customer_submitted_at = now()
   where id = v_payment.id;

  update public.bookings
     set status = 'awaiting_manual_review', hold_expires_at = null
   where id = v_booking.id;

  return query select v_booking.public_code, 'submitted'::public.payment_status;
end;
$$;

create or replace function public.admin_review_booking_payment(
  p_telegram_user_id bigint,
  p_booking_code text,
  p_approve boolean,
  p_comment text default ''
)
returns table (booking_code text, booking_status public.booking_status, payment_status public.payment_status)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking public.bookings%rowtype;
  v_payment public.payments%rowtype;
  v_status public.payment_status;
  v_booking_status public.booking_status;
begin
  if not exists (
    select 1 from public.admin_users
     where telegram_user_id = p_telegram_user_id and is_active = true
  ) then
    raise exception 'Administrator access denied' using errcode = '42501';
  end if;

  select * into v_booking from public.bookings
   where public_code = upper(trim(p_booking_code))
   for update;
  if not found then raise exception 'Booking not found' using errcode = 'P0002'; end if;
  if v_booking.status <> 'awaiting_manual_review' then
    raise exception 'Booking is not awaiting payment review' using errcode = '22023';
  end if;

  select * into v_payment from public.payments
   where booking_id = v_booking.id and status = 'submitted'
   order by customer_submitted_at desc limit 1 for update;
  if not found then raise exception 'Submitted payment not found' using errcode = 'P0002'; end if;

  if p_approve then
    v_status := 'verified';
    v_booking_status := 'confirmed';
    update public.payments
       set status = v_status, verified_at = now(),
           verified_by = p_telegram_user_id::text,
           admin_comment = coalesce(p_comment, '')
     where id = v_payment.id;
    update public.bookings set status = v_booking_status where id = v_booking.id;
  else
    v_status := 'rejected';
    v_booking_status := 'pending_payment';
    update public.payments
       set status = v_status, verified_by = p_telegram_user_id::text,
           admin_comment = coalesce(p_comment, '')
     where id = v_payment.id;
    update public.bookings
       set status = v_booking_status, hold_expires_at = now() + interval '10 minutes'
     where id = v_booking.id;
  end if;

  return query select v_booking.public_code, v_booking_status, v_status;
end;
$$;

revoke all on function public.submit_booking_payment(text, uuid) from public, anon, authenticated;
revoke all on function public.admin_review_booking_payment(bigint, text, boolean, text) from public, anon, authenticated;
grant execute on function public.submit_booking_payment(text, uuid) to service_role;
grant execute on function public.admin_review_booking_payment(bigint, text, boolean, text) to service_role;


-- =====================================================================
-- MIGRATION 05: 202612230005_opening_hours.sql
-- =====================================================================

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


-- =====================================================================
-- MIGRATION 06: 202612230006_availability.sql
-- =====================================================================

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


-- =====================================================================
-- MIGRATION 07: 202612230007_rate_limits_and_cron.sql
-- =====================================================================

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


-- =====================================================================
-- MIGRATION 08: 202612230008_club_timezone.sql
-- =====================================================================

-- CROWN BILLIARDS: set the club timezone confirmed by the owner.
-- ON CONFLICT DO NOTHING preserves a timezone later changed by the administrator.
insert into public.club_settings (key, value)
values ('timezone', '{"timezone":"Europe/Moscow"}'::jsonb)
on conflict (key) do nothing;


-- =====================================================================
-- MIGRATION 09: 202612230009_room_hour_controls.sql
-- =====================================================================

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


-- =====================================================================
-- MIGRATION 10: 202612230010_admin_wizard_sessions.sql
-- =====================================================================

create table if not exists public.admin_wizard_sessions (
  telegram_user_id bigint primary key references public.admin_users(telegram_user_id) on delete cascade,
  chat_id bigint not null,
  entity_table text not null check (entity_table in ('rooms','services','payment_methods','site_content')),
  action text not null check (action in ('create','edit')),
  entity_id uuid,
  field_name text,
  step integer not null default 0 check (step >= 0),
  payload jsonb not null default '{}'::jsonb,
  prompt_message_id bigint,
  expires_at timestamptz not null default now() + interval '15 minutes',
  updated_at timestamptz not null default now()
);
alter table public.admin_wizard_sessions enable row level security;
revoke all on public.admin_wizard_sessions from anon, authenticated;

grant all on public.admin_wizard_sessions to service_role;


-- =====================================================================
-- MIGRATION 11: 202612230011_booking_reminders.sql
-- =====================================================================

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
