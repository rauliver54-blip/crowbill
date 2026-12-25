-- CROWN BILLIARDS: remove the legacy 50% prepayment check.
-- The current booking flow includes the 1,000 RUB property deposit in the total
-- and requires a 70% prepayment. Keep the independent total = deposit + balance check.

do $$
declare
  v_definition text;
begin
  select pg_get_constraintdef(oid)
    into v_definition
    from pg_constraint
   where conrelid = 'public.bookings'::regclass
     and conname = 'bookings_check3'
     and contype = 'c';

  if v_definition is not null then
    if position('deposit_amount' in v_definition) > 0
       and position('total_amount' in v_definition) > 0
       and v_definition ~ '0[.]5' then
      alter table public.bookings drop constraint bookings_check3;
    else
      raise exception 'bookings_check3 exists but is not the expected legacy 50%% deposit constraint: %', v_definition;
    end if;
  end if;
end;
$$;
