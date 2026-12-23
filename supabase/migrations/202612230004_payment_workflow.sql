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
