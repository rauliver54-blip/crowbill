-- Restrict operational maintenance to the trusted backend role.
revoke all on function public.expire_unpaid_booking_holds() from public, anon, authenticated;
grant execute on function public.expire_unpaid_booking_holds() to service_role;
