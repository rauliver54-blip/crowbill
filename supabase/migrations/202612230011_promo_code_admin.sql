-- Extend the private Telegram wizard to support promo code management.
alter table public.admin_wizard_sessions
  drop constraint if exists admin_wizard_sessions_entity_table_check;

alter table public.admin_wizard_sessions
  add constraint admin_wizard_sessions_entity_table_check
  check (entity_table in ('rooms','services','payment_methods','promo_codes'));

comment on table public.admin_wizard_sessions is
  'Private, short-lived Telegram admin form state. Access is service-role only.';
