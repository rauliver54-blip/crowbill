-- CROWN BILLIARDS: initial production-oriented schema
-- Apply with Supabase CLI: supabase db push
create extension if not exists pgcrypto;
create extension if not exists btree_gist;

create type public.booking_status as enum (
  'pending_payment', 'awaiting_manual_review', 'confirmed',
  'cancelled', 'expired', 'completed'
);
create type public.payment_status as enum ('pending', 'submitted', 'verified', 'rejected');

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  capacity integer not null default 2 check (capacity > 0),
  hourly_rate numeric(10,2) not null default 0 check (hourly_rate >= 0),
  image_url text,
  is_active boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.services (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  price numeric(10,2) not null default 0 check (price >= 0),
  unit text not null default 'item',
  is_active boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.room_services (
  room_id uuid not null references public.rooms(id) on delete cascade,
  service_id uuid not null references public.services(id) on delete cascade,
  primary key (room_id, service_id)
);

create table public.payment_methods (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  instructions text not null default '',
  payment_url text,
  requisites text,
  is_active boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  check (payment_url is not null or requisites is not null or instructions <> '')
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  public_code text not null unique default upper(substr(encode(gen_random_bytes(6), 'hex'), 1, 10)),
  room_id uuid not null references public.rooms(id),
  customer_name text not null,
  customer_phone text not null,
  customer_telegram text,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes > 0),
  status public.booking_status not null default 'pending_payment',
  room_price numeric(10,2) not null check (room_price >= 0),
  services_total numeric(10,2) not null default 0 check (services_total >= 0),
  discount_total numeric(10,2) not null default 0 check (discount_total >= 0),
  total_amount numeric(10,2) not null check (total_amount >= 0),
  deposit_amount numeric(10,2) not null check (deposit_amount >= 0),
  remaining_amount numeric(10,2) not null check (remaining_amount >= 0),
  hold_expires_at timestamptz,
  customer_note text not null default '',
  admin_note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (ends_at - starts_at = make_interval(mins => duration_minutes)),
  check (deposit_amount + remaining_amount = total_amount),
  check (deposit_amount = round(total_amount * 0.50, 2))
);

-- A room is the resource being booked in full. Overlapping active reservations
-- are rejected by PostgreSQL, even if two requests arrive simultaneously.
alter table public.bookings
  add constraint bookings_no_overlapping_room_slots
  exclude using gist (
    room_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  )
  where (status in ('pending_payment', 'awaiting_manual_review', 'confirmed'));

create index bookings_room_start_idx on public.bookings(room_id, starts_at);
create index bookings_status_created_idx on public.bookings(status, created_at desc);

create table public.booking_services (
  booking_id uuid not null references public.bookings(id) on delete cascade,
  service_id uuid references public.services(id) on delete set null,
  service_name text not null,
  unit_price numeric(10,2) not null check (unit_price >= 0),
  quantity integer not null check (quantity > 0),
  line_total numeric(10,2) not null check (line_total >= 0),
  primary key (booking_id, service_name)
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  payment_method_id uuid references public.payment_methods(id) on delete set null,
  amount numeric(10,2) not null check (amount > 0),
  status public.payment_status not null default 'pending',
  customer_submitted_at timestamptz,
  verified_at timestamptz,
  verified_by text,
  proof_url text,
  admin_comment text not null default '',
  idempotency_key text unique,
  created_at timestamptz not null default now()
);

create table public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  discount_type text not null check (discount_type in ('percent', 'fixed')),
  discount_value numeric(10,2) not null check (discount_value > 0),
  starts_at timestamptz,
  ends_at timestamptz,
  max_uses integer check (max_uses is null or max_uses > 0),
  uses_count integer not null default 0 check (uses_count >= 0),
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  check (ends_at is null or starts_at is null or ends_at > starts_at)
);

create table public.site_content (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Telegram IDs are provisioned by the owner through a trusted server-side process.
-- This table is never readable or writable by anonymous/public clients.
create table public.admin_users (
  telegram_user_id bigint primary key,
  display_name text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.club_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger rooms_set_updated_at before update on public.rooms
for each row execute function public.set_updated_at();
create trigger bookings_set_updated_at before update on public.bookings
for each row execute function public.set_updated_at();

-- Expired payment holds are released by this function. It is intended to be
-- called by a scheduled backend job; it does not confirm payments.
create or replace function public.expire_unpaid_booking_holds()
returns integer language plpgsql security definer
set search_path = public
as $$
declare affected integer;
begin
  update public.bookings
     set status = 'expired', hold_expires_at = null, updated_at = now()
   where status = 'pending_payment'
     and hold_expires_at is not null
     and hold_expires_at <= now();
  get diagnostics affected = row_count;
  return affected;
end;
$$;

alter table public.rooms enable row level security;
alter table public.services enable row level security;
alter table public.room_services enable row level security;
alter table public.payment_methods enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_services enable row level security;
alter table public.payments enable row level security;
alter table public.promo_codes enable row level security;
alter table public.site_content enable row level security;
alter table public.admin_users enable row level security;
alter table public.club_settings enable row level security;

-- Public catalogue reads only. No direct public booking/payment writes.
create policy "Public can view active rooms" on public.rooms
for select to anon, authenticated using (is_active = true);
create policy "Public can view active services" on public.services
for select to anon, authenticated using (is_active = true);
create policy "Public can view room service links" on public.room_services
for select to anon, authenticated using (
  exists (select 1 from public.rooms r where r.id = room_id and r.is_active)
  and exists (select 1 from public.services s where s.id = service_id and s.is_active)
);
create policy "Public can view active payment methods" on public.payment_methods
for select to anon, authenticated using (is_active = true);
create policy "Public can view site content" on public.site_content
for select to anon, authenticated using (true);
create policy "Public can view active promo codes" on public.promo_codes
for select to anon, authenticated using (
  is_active = true
  and (starts_at is null or starts_at <= now())
  and (ends_at is null or ends_at > now())
);

-- All mutations and private customer/payment records must go through trusted
-- Edge Functions using the service role after validating the request/admin.
revoke all on public.bookings, public.booking_services, public.payments,
  public.admin_users, public.club_settings from anon, authenticated;
revoke insert, update, delete on public.rooms, public.services, public.room_services,
  public.payment_methods, public.promo_codes, public.site_content from anon, authenticated;

grant select on public.rooms, public.services, public.room_services,
  public.payment_methods, public.site_content, public.promo_codes to anon, authenticated;

comment on table public.rooms is 'Each room is booked as one indivisible resource and contains exactly one billiard table.';
comment on table public.admin_users is 'Allowlisted Telegram user IDs; manage only from trusted backend.';
