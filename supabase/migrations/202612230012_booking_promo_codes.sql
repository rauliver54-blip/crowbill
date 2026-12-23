alter table public.bookings add column if not exists promo_code text;
alter table public.bookings add column if not exists promo_code_id uuid references public.promo_codes(id) on delete set null;

-- Atomic booking creation with optional promo-code validation and use accounting.
drop function if exists public.create_booking(uuid, timestamptz, integer, text, text, text, text, jsonb);
-- Prices are read from the database; client-supplied totals are never accepted.
create or replace function public.create_booking(
  p_room_id uuid,
  p_starts_at timestamptz,
  p_duration_minutes integer,
  p_customer_name text,
  p_customer_phone text,
  p_customer_telegram text default null,
  p_customer_note text default '',
  p_services jsonb default '[]'::jsonb,
  p_promo_code text default null
)
returns table (booking_id uuid, booking_code text, total_amount numeric, deposit_amount numeric, hold_expires_at timestamptz, discount_total numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms%rowtype;
  v_ends_at timestamptz;
  v_room_price numeric(10,2);
  v_services_total numeric(10,2) := 0;
  v_subtotal numeric(10,2);
  v_discount numeric(10,2) := 0;
  v_promo public.promo_codes%rowtype;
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

  v_subtotal := v_room_price + v_services_total;
  if nullif(trim(coalesce(p_promo_code, '')), '') is not null then
    select * into v_promo
      from public.promo_codes
     where code = upper(trim(p_promo_code))
       and is_active = true
     for update;
    if not found then
      raise exception 'Promo code is invalid or inactive' using errcode = '22023';
    end if;
    if (v_promo.starts_at is not null and v_promo.starts_at > now())
       or (v_promo.ends_at is not null and v_promo.ends_at <= now()) then
      raise exception 'Promo code is outside its validity period' using errcode = '22023';
    end if;
    if v_promo.max_uses is not null and v_promo.uses_count >= v_promo.max_uses then
      raise exception 'Promo code usage limit has been reached' using errcode = '22023';
    end if;
    if v_promo.discount_type = 'percent' then
      v_discount := round(v_subtotal * v_promo.discount_value / 100.0, 2);
    else
      v_discount := v_promo.discount_value;
    end if;
    v_discount := least(v_discount, greatest(v_subtotal - 0.01, 0));
    update public.promo_codes set uses_count = uses_count + 1 where id = v_promo.id;
  end if;
  v_total := greatest(v_subtotal - v_discount, 0);
  if v_total <= 0 then
    raise exception 'Booking total must be greater than zero after discount' using errcode = '22023';
  end if;
  v_deposit := round(v_total * 0.50, 2);

  insert into public.bookings (
    room_id, customer_name, customer_phone, customer_telegram,
    starts_at, ends_at, duration_minutes, status,
    room_price, services_total, discount_total, promo_code, promo_code_id, total_amount, deposit_amount,
    remaining_amount, hold_expires_at, customer_note
  ) values (
    p_room_id, trim(p_customer_name), trim(p_customer_phone), nullif(trim(p_customer_telegram), ''),
    p_starts_at, v_ends_at, p_duration_minutes, 'pending_payment',
    v_room_price, v_services_total, v_discount, nullif(upper(trim(coalesce(p_promo_code, ''))), ''), v_promo.id, v_total, v_deposit,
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

  return query select v_booking.id, v_booking.public_code, v_total, v_deposit, v_hold, v_discount;
exception
  when exclusion_violation then
    raise exception 'The selected time is no longer available' using errcode = '23P01';
end;
$$;

revoke all on function public.create_booking(uuid, timestamptz, integer, text, text, text, text, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.create_booking(uuid, timestamptz, integer, text, text, text, text, jsonb, text)
  to service_role;
