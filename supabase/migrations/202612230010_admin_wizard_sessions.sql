create table if not exists public.admin_wizard_sessions (
  telegram_user_id bigint primary key references public.admin_users(telegram_user_id) on delete cascade,
  chat_id bigint not null,
  entity_table text not null check (entity_table in ('rooms','services','payment_methods','promo_codes','site_content')),
  action text not null check (action in ('create','edit')),
  entity_id uuid,
  field_name text,
  step integer not null default 0 check (step >= 0),
  payload jsonb not null default '{}'::jsonb,
  prompt_message_id bigint,
  expires_at timestamptz not null default now() + interval '15 minutes',
  updated_at timestamptz not null default now()
);
alter table public.admin_wizard_sessions enable row level security;
revoke all on public.admin_wizard_sessions from anon, authenticated;

grant all on public.admin_wizard_sessions to service_role;
