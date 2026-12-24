-- CROWN BILLIARDS: website-to-Telegram customer support inbox.
create table if not exists public.support_conversations (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique check (length(token_hash) = 64),
  status text not null default 'open' check (status in ('open','closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);
create index if not exists support_conversations_open_recent_idx
  on public.support_conversations(status, last_message_at desc);

create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.support_conversations(id) on delete cascade,
  sender text not null check (sender in ('visitor','admin')),
  body text not null check (length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists support_messages_conversation_created_idx
  on public.support_messages(conversation_id, created_at);

create table if not exists public.support_admin_sessions (
  telegram_user_id bigint primary key references public.admin_users(telegram_user_id) on delete cascade,
  chat_id bigint not null,
  conversation_id uuid not null references public.support_conversations(id) on delete cascade,
  prompt_message_id bigint,
  expires_at timestamptz not null default now() + interval '15 minutes',
  updated_at timestamptz not null default now()
);

alter table public.support_conversations enable row level security;
alter table public.support_messages enable row level security;
alter table public.support_admin_sessions enable row level security;
revoke all on public.support_conversations, public.support_messages, public.support_admin_sessions from public, anon, authenticated;
grant all privileges on public.support_conversations, public.support_messages, public.support_admin_sessions to service_role;
comment on table public.support_conversations is 'Private customer support conversations; public access is mediated by support-chat Edge Function using per-conversation bearer tokens.';
