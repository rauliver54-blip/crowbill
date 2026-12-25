-- B PAY API v1: automatic SBP payments and signed webhook processing.
alter table public.payments
  add column if not exists provider text,
  add column if not exists provider_public_id text,
  add column if not exists provider_payment_url text,
  add column if not exists provider_status text,
  add column if not exists provider_qr_url text;

create unique index if not exists payments_provider_public_id_uidx
  on public.payments(provider_public_id)
  where provider_public_id is not null;

create table if not exists public.bpay_webhook_events (
  id bigint generated always as identity primary key,
  provider_public_id text not null,
  event text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  unique(provider_public_id, event)
);
alter table public.bpay_webhook_events enable row level security;
revoke all on public.bpay_webhook_events from public, anon, authenticated;
grant all on public.bpay_webhook_events to service_role;

create or replace function public.prepare_bpay_payment(p_booking_code text)
returns table (
  payment_id uuid,
  booking_code text,
  amount numeric,
  provider_public_id text,
  payment_url text,
  should_create boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking public.bookings%rowtype;
  v_payment public.payments%rowtype;
begin
  select * into v_booking
    from public.bookings
   where public_code = upper(trim(p_booking_code))
   for update;
  if not found then raise exception 'Booking not found' using errcode = 'P0002'; end if;
  if v_booking.deposit_amount < 3000 then
    raise exception 'B PAY is only used for prepayments of 3000 RUB or more' using errcode = '22023';
  end if;
  if v_booking.status <> 'pending_payment'
     or v_booking.hold_expires_at is null
     or v_booking.hold_expires_at <= now() then
    raise exception 'Booking payment window has expired' using errcode = '22023';
  end if;

  select * into v_payment from public.payments
   where booking_id = v_booking.id
   order by created_at desc limit 1 for update;
  if not found then raise exception 'Payment record not found' using errcode = 'P0002'; end if;
  if v_payment.status = 'verified' then
    raise exception 'Payment is already verified' using errcode = '22023';
  end if;

  if v_payment.provider_public_id is not null then
    return query select v_payment.id, v_booking.public_code, v_payment.amount,
      v_payment.provider_public_id, v_payment.provider_payment_url, false;
    return;
  end if;
  if v_payment.provider_status = 'REQUESTING' then
    raise exception 'Payment creation is already in progress; do not retry automatically' using errcode = '22023';
  end if;

  update public.payments
     set provider = 'bpay', provider_status = 'REQUESTING'
   where id = v_payment.id;
  -- B PAY QR can remain payable for up to 25 minutes. Keep the room held
  -- longer than that while this provider payment is active.
  update public.bookings
     set hold_expires_at = greatest(hold_expires_at, now() + interval '30 minutes')
   where id = v_booking.id;

  return query select v_payment.id, v_booking.public_code, v_payment.amount,
    null::text, null::text, true;
end;
$$;

create or replace function public.process_bpay_webhook(
  p_event text,
  p_public_id text,
  p_order_id text,
  p_amount numeric,
  p_currency text,
  p_status text,
  p_qr_url text,
  p_payload jsonb
)
returns table (duplicate boolean, booking_code text, booking_status text, payment_outcome text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments%rowtype;
  v_booking public.bookings%rowtype;
  v_inserted integer;
  v_outcome text := 'recorded';
begin
  if p_event not in ('payment.success','payment.failed','qr.ready') then
    raise exception 'Unsupported B PAY event' using errcode = '22023';
  end if;
  if coalesce(p_public_id,'') = '' or coalesce(p_order_id,'') = '' then
    raise exception 'Missing B PAY payment identifiers' using errcode = '22023';
  end if;

  select p.* into v_payment
    from public.payments p
    join public.bookings b on b.id = p.booking_id
   where p.provider = 'bpay'
     and p.provider_public_id = p_public_id
     and b.public_code = upper(trim(p_order_id))
   order by p.created_at desc limit 1
   for update of p;
  if not found then raise exception 'B PAY payment/order mismatch' using errcode = 'P0002'; end if;

  select * into v_booking from public.bookings where id = v_payment.booking_id for update;
  if p_currency <> 'RUB' or p_amount is null or p_amount <> v_payment.amount then
    raise exception 'B PAY amount or currency mismatch' using errcode = '22023';
  end if;

  insert into public.bpay_webhook_events(provider_public_id,event,payload)
  values (p_public_id,p_event,coalesce(p_payload,'{}'::jsonb))
  on conflict (provider_public_id,event) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return query select true, v_booking.public_code, v_booking.status::text, 'duplicate';
    return;
  end if;

  if p_event = 'qr.ready' then
    update public.payments
       set provider_status = coalesce(nullif(p_status,''),'PENDING'),
           provider_qr_url = coalesce(nullif(p_qr_url,''),provider_qr_url)
     where id = v_payment.id;
  elsif p_event = 'payment.failed' then
    update public.payments
       set provider_status = coalesce(nullif(p_status,''),'FAILED')
     where id = v_payment.id;
    v_outcome := 'failed';
  elsif p_event = 'payment.success' then
    if p_status <> 'SUCCESS' then
      raise exception 'B PAY success event has unexpected status' using errcode = '22023';
    end if;
    update public.payments
       set status = case when v_booking.status = 'pending_payment'
                          and v_booking.hold_expires_at > now()
                         then 'verified'::public.payment_status
                         else 'submitted'::public.payment_status end,
           provider_status = 'SUCCESS',
           verified_at = case when v_booking.status = 'pending_payment'
                               and v_booking.hold_expires_at > now()
                              then now() else null end,
           verified_by = 'bpay_webhook'
     where id = v_payment.id;
    if v_booking.status = 'pending_payment' and v_booking.hold_expires_at > now() then
      update public.bookings
         set status = 'confirmed', hold_expires_at = null
       where id = v_booking.id;
      v_outcome := 'confirmed';
    else
      v_outcome := 'paid_after_hold_expired_review_required';
    end if;
  end if;

  select status::text into v_booking.status from public.bookings where id = v_booking.id;
  return query select false, v_booking.public_code, v_booking.status::text, v_outcome;
end;
$$;

revoke all on function public.prepare_bpay_payment(text) from public, anon, authenticated;
revoke all on function public.process_bpay_webhook(text,text,text,numeric,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.prepare_bpay_payment(text) to service_role;
grant execute on function public.process_bpay_webhook(text,text,text,numeric,text,text,text,jsonb) to service_role;
