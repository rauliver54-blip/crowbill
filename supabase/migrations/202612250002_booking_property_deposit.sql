-- CROWN BILLIARDS: include the upfront half of the property deposit in every booking.
-- The full property deposit is 2,000 RUB; 1,000 RUB is included at booking.
-- New bookings use a 70% prepayment. Historical bookings retain their recorded amounts.

alter table public.bookings
  add column if not exists property_deposit_amount numeric(10,2) not null default 0;

do $$
declare
  c record;
begin
  for c in
    select conname
      from pg_constraint
     where conrelid = 'public.bookings'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%deposit_amount%'
       and pg_get_constraintdef(oid) ilike '%0.50%'
  loop
    execute format('alter table public.bookings drop constraint %I', c.conname);
  end loop;
end;
$$;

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
  v_property_deposit numeric(10,2) := 1000;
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

  v_total := v_room_price + v_services_total + v_property_deposit;
  v_deposit := round(v_total * 0.70, 2);

  insert into public.bookings (
    room_id, customer_name, customer_phone, customer_telegram,
    starts_at, ends_at, duration_minutes, status,
    room_price, services_total, property_deposit_amount, total_amount, deposit_amount,
    remaining_amount, hold_expires_at, customer_note
  ) values (
    p_room_id, trim(p_customer_name), trim(p_customer_phone), nullif(trim(p_customer_telegram), ''),
    p_starts_at, v_ends_at, p_duration_minutes, 'pending_payment',
    v_room_price, v_services_total, v_property_deposit, v_total, v_deposit,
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

