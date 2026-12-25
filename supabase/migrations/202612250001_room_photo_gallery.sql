-- CROWN BILLIARDS: enable per-room additional photo galleries.
-- Existing rooms.photos is a PostgreSQL text[] of image URLs.

alter table public.rooms
  add column if not exists photos text[] not null default '{}'::text[];

alter table public.admin_wizard_sessions
  drop constraint if exists admin_wizard_sessions_entity_table_check;

alter table public.admin_wizard_sessions
  add constraint admin_wizard_sessions_entity_table_check
  check (entity_table in ('rooms', 'services', 'payment_methods', 'site_content', 'room_photos'));
