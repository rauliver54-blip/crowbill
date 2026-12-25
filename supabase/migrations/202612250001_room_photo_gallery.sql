-- CROWN BILLIARDS: enable per-room additional photo galleries.
-- Safe to apply to an existing project; does not modify booking logic.

alter table public.rooms
  add column if not exists photos jsonb not null default '[]'::jsonb;

alter table public.rooms
  drop constraint if exists rooms_photos_array_check;

alter table public.rooms
  add constraint rooms_photos_array_check
  check (jsonb_typeof(photos) = 'array');

alter table public.admin_wizard_sessions
  drop constraint if exists admin_wizard_sessions_entity_table_check;

alter table public.admin_wizard_sessions
  add constraint admin_wizard_sessions_entity_table_check
  check (entity_table in ('rooms', 'services', 'payment_methods', 'site_content', 'room_photos'));
