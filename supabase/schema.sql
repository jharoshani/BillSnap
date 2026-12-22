-- =============================================================================
-- BillSnap — Supabase Database Schema & Real-Time Security Rules
-- Run this entire script once in: Supabase Dashboard -> SQL Editor -> New Query
-- =============================================================================

create extension if not exists pgcrypto;

-- 1. Profiles (display names & usernames for members in shared ledgers)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique,
  display_name text not null default 'Member',
  created_at timestamptz not null default now()
);

create unique index if not exists profiles_username_ci_unique
  on public.profiles (lower(username))
  where username is not null;

-- Check and suggest usernames without exposing profile records to anonymous visitors.
create or replace function public.is_username_available(p_username text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1
    from public.profiles
    where lower(username) = lower(trim(coalesce(p_username, '')))
  );
$$;

create or replace function public.suggest_usernames(p_base text, p_limit integer default 3)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_base text := lower(trim(coalesce(p_base, '')));
  v_suggestions text[] := array[]::text[];
  v_candidate text;
  v_suffix text;
  v_attempt integer := 0;
  v_limit integer := greatest(1, least(coalesce(p_limit, 3), 5));
begin
  if v_base !~ '^[a-z0-9._-]{1,26}$' then
    return v_suggestions;
  end if;

  while cardinality(v_suggestions) < v_limit and v_attempt < 100 loop
    v_attempt := v_attempt + 1;
    if cardinality(v_suggestions) = 0 then
      v_suffix := lpad(floor(random() * 1000)::integer::text, 3, '0');
    elsif cardinality(v_suggestions) = 1 then
      v_suffix := lpad(floor(random() * 100000)::integer::text, 5, '0');
    else
      v_suffix := lpad(floor(random() * 10000)::integer::text, 4, '0');
    end if;
    v_candidate := v_base || '/' || v_suffix;

    if v_candidate <> all(v_suggestions)
      and not exists (
        select 1
        from public.profiles
        where lower(username) = v_candidate
      )
    then
      v_suggestions := array_append(v_suggestions, v_candidate);
    end if;
  end loop;

  return v_suggestions;
end;
$$;

revoke all on function public.is_username_available(text) from public;
grant execute on function public.is_username_available(text) to anon, authenticated;
revoke all on function public.suggest_usernames(text, integer) from public;
grant execute on function public.suggest_usernames(text, integer) to anon, authenticated;

-- Auto-create a profile when an account signs up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_display text;
  v_username text;
begin
  if coalesce(new.is_anonymous, false) then
    raise exception 'Anonymous accounts are not supported';
  end if;

  v_username := nullif(lower(trim(coalesce(new.raw_user_meta_data ->> 'username', ''))), '');
  v_display := coalesce(
    nullif(trim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), ''),
    v_username,
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Member'
  );

  insert into public.profiles (id, username, display_name)
  values (new.id, v_username, v_display)
  on conflict (id) do update
    set username = coalesce(excluded.username, public.profiles.username),
        display_name = coalesce(nullif(excluded.display_name, ''), public.profiles.display_name);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.profiles drop column if exists is_guest;

-- 2. Groups. Existing ledgers and memberships are preserved; legacy invite codes and
-- personal-ledger flags are removed so every ledger is now a group.
create table if not exists public.ledgers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 48),
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

drop policy if exists "ledgers_delete_owner" on public.ledgers;
drop function if exists public.join_ledger_by_code(text);
drop function if exists public.generate_sync_code();
drop function if exists public.create_ledger_with_owner(text, boolean);
alter table public.ledgers drop column if exists invite_code;
alter table public.ledgers drop column if exists is_personal;

-- 3. Ledger Membership
create table if not exists public.ledger_members (
  ledger_id uuid not null references public.ledgers(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (ledger_id, user_id)
);

create index if not exists idx_ledger_members_user on public.ledger_members(user_id);

-- 4. Bills (scoped to a ledger; synced live across all members)
create table if not exists public.bills (
  id text primary key,
  ledger_id uuid not null references public.ledgers(id) on delete cascade,
  topic text not null check (char_length(trim(topic)) between 1 and 60),
  total_amount integer not null check (total_amount >= 0),
  paid_by text not null default '',
  split_mode text not null default 'equal' check (split_mode in ('equal', 'exact', 'percentage')),
  status text not null default 'unsettled' check (status in ('unsettled', 'settled')),
  participants jsonb not null default '[]'::jsonb,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_by_name text not null default 'Member',
  created_at bigint not null,
  settled_at bigint,
  updated_at timestamptz not null default now()
);

create index if not exists idx_bills_ledger on public.bills(ledger_id);
create index if not exists idx_bills_status on public.bills(status);

-- Keep updated_at fresh on updates
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_bills_updated_at on public.bills;
create trigger trg_bills_updated_at
  before update on public.bills
  for each row execute function public.touch_updated_at();

-- =============================================================================
-- Security Definer Helpers (prevent RLS recursion)
-- =============================================================================

create or replace function public.is_ledger_member(p_ledger_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.ledger_members
    where ledger_id = p_ledger_id
      and user_id = auth.uid()
  );
$$;

create or replace function public.is_ledger_owner(p_ledger_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.ledger_members
    where ledger_id = p_ledger_id
      and user_id = auth.uid()
      and role = 'owner'
  );
$$;

create or replace function public.shares_ledger_with(p_other_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.ledger_members m1
    join public.ledger_members m2 on m1.ledger_id = m2.ledger_id
    where m1.user_id = auth.uid()
      and m2.user_id = p_other_user_id
  );
$$;

-- RPC: Create a ledger and add caller as owner atomically
create or replace function public.create_ledger_with_owner(
  p_name text
)
returns public.ledgers
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_ledger public.ledgers;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  insert into public.ledgers (name, owner_id)
  values (trim(p_name), v_uid)
  returning * into v_ledger;

  insert into public.ledger_members (ledger_id, user_id, role)
  values (v_ledger.id, v_uid, 'owner')
  on conflict (ledger_id, user_id) do nothing;

  return v_ledger;
end;
$$;

-- =============================================================================
-- Row Level Security (RLS) Policies — Collaborative Model
-- =============================================================================

alter table public.profiles enable row level security;
alter table public.ledgers enable row level security;
alter table public.ledger_members enable row level security;
alter table public.bills enable row level security;

-- Profiles
drop policy if exists "profiles_select_visible" on public.profiles;
create policy "profiles_select_visible" on public.profiles
  for select using (id = auth.uid() or public.shares_ledger_with(id));

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert with check (id = auth.uid());

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

-- Ledgers
drop policy if exists "ledgers_select_member" on public.ledgers;
create policy "ledgers_select_member" on public.ledgers
  for select using (public.is_ledger_member(id));

drop policy if exists "ledgers_update_owner" on public.ledgers;
create policy "ledgers_update_owner" on public.ledgers
  for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists "ledgers_delete_owner" on public.ledgers;
create policy "ledgers_delete_owner" on public.ledgers
  for delete using (owner_id = auth.uid());

-- Ledger Members
drop policy if exists "members_select_same_ledger" on public.ledger_members;
create policy "members_select_same_ledger" on public.ledger_members
  for select using (public.is_ledger_member(ledger_id));

drop policy if exists "members_delete_self_or_owner" on public.ledger_members;
create policy "members_delete_self_or_owner" on public.ledger_members
  for delete using (user_id = auth.uid() or public.is_ledger_owner(ledger_id));

-- Bills (Collaborative: any member can view/add/edit; creator or ledger owner can delete)
drop policy if exists "bills_select_member" on public.bills;
create policy "bills_select_member" on public.bills
  for select using (public.is_ledger_member(ledger_id));

drop policy if exists "bills_insert_member" on public.bills;
create policy "bills_insert_member" on public.bills
  for insert with check (public.is_ledger_member(ledger_id) and created_by = auth.uid());

drop policy if exists "bills_update_member" on public.bills;
create policy "bills_update_member" on public.bills
  for update using (public.is_ledger_member(ledger_id))
  with check (public.is_ledger_member(ledger_id));

drop policy if exists "bills_delete_creator_or_owner" on public.bills;
create policy "bills_delete_creator_or_owner" on public.bills
  for delete using (
    public.is_ledger_member(ledger_id)
    and (created_by = auth.uid() or public.is_ledger_owner(ledger_id))
  );

-- =============================================================================
-- Enable Real-Time Broadcasts for Shared Ledgers & Bills
-- =============================================================================

do $$
begin
  begin
    alter publication supabase_realtime add table public.bills;
  exception when duplicate_object then null;
  end;

  begin
    alter publication supabase_realtime add table public.ledger_members;
  exception when duplicate_object then null;
  end;

  begin
    alter publication supabase_realtime add table public.ledgers;
  exception when duplicate_object then null;
  end;
end;
$$;

-- =============================================================================
-- One-Time Recovery Codes (for Username + Password accounts, no email required)
-- Accessed ONLY by the `recovery-code` Edge Function via service_role.
-- RLS is enabled with NO public policies so client keys can never read hashes.
-- =============================================================================

create table if not exists public.recovery_codes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code_salt text not null,
  code_hash text not null,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  rotated_at timestamptz not null default now()
);

alter table public.recovery_codes
  add column if not exists failed_attempts integer not null default 0;
alter table public.recovery_codes
  add column if not exists locked_until timestamptz;

alter table public.recovery_codes enable row level security;
revoke all on table public.recovery_codes from anon, authenticated;
grant all on table public.recovery_codes to service_role;

-- Atomically validate and consume a code; failed attempts are rate-limited per account.
create or replace function public.consume_username_recovery_code(
  p_username text,
  p_candidate_hash text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_code_hash text;
  v_failed_attempts integer;
  v_locked_until timestamptz;
begin
  select id into v_user_id
  from public.profiles
  where lower(username) = lower(trim(coalesce(p_username, '')))
  limit 1;

  if v_user_id is null then
    return null;
  end if;

  select code_hash, failed_attempts, locked_until
    into v_code_hash, v_failed_attempts, v_locked_until
  from public.recovery_codes
  where user_id = v_user_id
  for update;

  if not found then
    return null;
  end if;

  if v_locked_until is not null and v_locked_until > now() then
    return null;
  end if;

  if v_locked_until is not null then
    v_failed_attempts := 0;
  end if;

  if v_code_hash = p_candidate_hash then
    delete from public.recovery_codes where user_id = v_user_id;
    return v_user_id;
  end if;

  v_failed_attempts := coalesce(v_failed_attempts, 0) + 1;
  update public.recovery_codes
  set failed_attempts = v_failed_attempts,
      locked_until = case
        when v_failed_attempts >= 5 then now() + interval '15 minutes'
        else null
      end
  where user_id = v_user_id;

  return null;
end;
$$;

revoke all on function public.consume_username_recovery_code(text, text) from public, anon, authenticated;
grant execute on function public.consume_username_recovery_code(text, text) to service_role;

