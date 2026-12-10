create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  full_name text,
  username text,
  role text not null default 'member' check (role in ('member', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists profiles_username_lower_idx
  on public.profiles (lower(username))
  where username is not null;

create table if not exists public.membership_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,
  full_name text not null,
  email text not null,
  username text not null,
  country text not null,
  introduction text not null default '',
  selected_tier text not null,
  provider_checkout_id text,
  status text not null default 'pending_payment'
    check (status in ('pending_payment', 'payment_failed', 'submitted', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.membership_applications
  add column if not exists provider_checkout_id text;

create unique index if not exists membership_applications_provider_checkout_idx
  on public.membership_applications (provider_checkout_id)
  where provider_checkout_id is not null;

create table if not exists public.deposits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,
  application_id uuid references public.membership_applications (id) on delete set null,
  product_type text not null check (product_type in ('membership', 'archive')),
  product_name text not null,
  amount_kes integer not null check (amount_kes > 0),
  currency text not null default 'KES' check (currency = 'KES'),
  phone_number text not null,
  customer_email text,
  account_reference text not null,
  provider_checkout_id text unique,
  provider_receipt text,
  status text not null default 'initiated'
    check (status in ('initiated', 'pending', 'unknown', 'succeeded', 'failed', 'cancelled')),
  provider_response jsonb,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists deposits_user_created_idx
  on public.deposits (user_id, created_at desc);
create index if not exists deposits_status_created_idx
  on public.deposits (status, created_at desc);
create index if not exists membership_applications_user_created_idx
  on public.membership_applications (user_id, created_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists applications_set_updated_at on public.membership_applications;
create trigger applications_set_updated_at
before update on public.membership_applications
for each row execute function public.set_updated_at();

drop trigger if exists deposits_set_updated_at on public.deposits;
create trigger deposits_set_updated_at
before update on public.deposits
for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, email, full_name, username)
  values (
    new.id,
    new.email,
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'username'), '')
  );
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'admin'
  );
$$;

alter table public.profiles enable row level security;
alter table public.membership_applications enable row level security;
alter table public.deposits enable row level security;

drop policy if exists "Users read own profile" on public.profiles;
create policy "Users read own profile"
on public.profiles for select to authenticated
using (id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "Users read own applications" on public.membership_applications;
create policy "Users read own applications"
on public.membership_applications for select to authenticated
using (user_id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "Users read own deposits" on public.deposits;
create policy "Users read own deposits"
on public.deposits for select to authenticated
using (user_id = (select auth.uid()) or (select public.is_admin()));

grant select on public.profiles, public.membership_applications, public.deposits to authenticated;
grant usage on schema public to service_role;
grant all privileges on public.profiles, public.membership_applications, public.deposits
  to service_role;
