-- Extend the private Telegram wizard to support promo code management.
alter table public.admin_wizard_sessions
  drop constraint if exists admin_wizard_sessions_entity_table_check;

alter table public.admin_wizard_sessions
  add constraint admin_wizard_sessions_entity_table_check
  check (entity_table in ('rooms','services','payment_methods','promo_codes','site_content'));

comment on table public.admin_wizard_sessions is
  'Private, short-lived Telegram admin form state. Access is service-role only.';

-- Keep percentage discounts below 100% so a positive booking total retains a positive 50% deposit.
alter table public.promo_codes
  add constraint promo_codes_percent_max_100
  check (discount_type <> 'percent' or discount_value < 100);
