-- Allow short-lived Telegram wizard sessions for public website text fields.
alter table public.admin_wizard_sessions
  drop constraint if exists admin_wizard_sessions_entity_table_check;

alter table public.admin_wizard_sessions
  add constraint admin_wizard_sessions_entity_table_check
  check (entity_table in ('rooms','services','payment_methods','promo_codes','site_content'));

comment on table public.site_content is
  'Public website text and presentation content. Mutations are restricted to the trusted Telegram admin Edge Function.';
