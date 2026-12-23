-- CROWN BILLIARDS: set the club timezone confirmed by the owner.
-- ON CONFLICT DO NOTHING preserves a timezone later changed by the administrator.
insert into public.club_settings (key, value)
values ('timezone', '{"timezone":"Europe/Moscow"}'::jsonb)
on conflict (key) do nothing;
