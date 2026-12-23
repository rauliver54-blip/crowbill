-- Release reserved promo-code usage when an unpaid booking hold expires.
-- Confirmed bookings keep their usage counted.
create or replace function public.expire_unpaid_booking_holds()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_affected integer := 0;
  v_expired record;
begin
  for v_expired in
    update public.bookings
       set status = 'expired', hold_expires_at = null, updated_at = now()
     where status = 'pending_payment'
       and hold_expires_at is not null
       and hold_expires_at <= now()
    returning promo_code_id
  loop
    v_affected := v_affected + 1;
    if v_expired.promo_code_id is not null then
      update public.promo_codes
         set uses_count = greatest(uses_count - 1, 0)
       where id = v_expired.promo_code_id;
    end if;
  end loop;
  return v_affected;
end;
$$;
