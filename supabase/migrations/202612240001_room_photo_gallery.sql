-- Multiple room gallery images, managed through the Telegram admin bot.
alter table public.rooms
  add column if not exists photos text[] not null default '{}'::text[];

comment on column public.rooms.photos is
  'Additional room gallery image URLs uploaded directly in Telegram; first image_url remains the cover.';
