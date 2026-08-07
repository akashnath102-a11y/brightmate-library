-- ============================================================
-- Brightmate Library — Supabase database setup
-- Paste this entire file into: Supabase Dashboard → SQL Editor → New query → Run
-- Safe to re-run: uses "if not exists" / "or replace" where possible.
-- ============================================================

-- ---------- PROFILES (one row per staff account) ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text,
  role text not null default 'staff' check (role in ('staff','master')),
  status text not null default 'pending' check (status in ('pending','approved','rejected','disabled')),
  last_login_at timestamptz,
  last_login_ip text,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Helper functions (security definer = bypasses RLS internally, safe because
-- they only ever return a boolean, never raw data)
create or replace function public.is_master()
returns boolean language sql security definer stable as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'master' and status = 'approved'
  );
$$;

create or replace function public.is_approved()
returns boolean language sql security definer stable as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and status = 'approved'
  );
$$;

-- Every signed-in user can see their own profile row; the master admin can see everyone's.
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles for select
  using (id = auth.uid() or public.is_master());

-- Users can update their own row (e.g. last_login_at); master can update anyone's
-- (a trigger below stops non-master users from changing role/status on themselves).
drop policy if exists "profiles_update" on public.profiles;
create policy "profiles_update" on public.profiles for update
  using (id = auth.uid() or public.is_master())
  with check (id = auth.uid() or public.is_master());

-- Master can remove a profile (does not delete the underlying login — see notes).
drop policy if exists "profiles_delete" on public.profiles;
create policy "profiles_delete" on public.profiles for delete
  using (public.is_master());

-- Prevent a non-master user from promoting/approving themselves via the update policy above.
create or replace function public.protect_profile_fields()
returns trigger language plpgsql security definer as $$
begin
  if auth.uid() = old.id and not public.is_master() then
    new.role := old.role;
    new.status := old.status;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_profile_fields_trigger on public.profiles;
create trigger protect_profile_fields_trigger
  before update on public.profiles
  for each row execute procedure public.protect_profile_fields();

-- Auto-create a profile whenever someone signs up.
-- The very first person to ever sign up becomes an approved master admin automatically.
-- Everyone after that starts as pending staff, awaiting the master admin's approval.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer as $$
declare
  is_first boolean;
begin
  select not exists(select 1 from public.profiles) into is_first;
  insert into public.profiles (id, name, email, role, status)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
    new.email,
    case when is_first then 'master' else 'staff' end,
    case when is_first then 'approved' else 'pending' end
  );
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ---------- STUDENTS ----------
create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  student_code text unique,
  name text not null,
  guardian_relation text,
  guardian_name text,
  mobile text,
  aadhar text,
  shift_timing text,
  plan_months int not null default 1,
  monthly_fee numeric not null default 0,
  join_date date,
  notes text,
  created_at timestamptz not null default now()
);

-- Belt-and-suspenders duplicate protection at the database level (same name + same
-- phone number can never both exist, even under a race condition between two staff).
create unique index if not exists students_name_mobile_unique
  on public.students (lower(trim(name)), regexp_replace(coalesce(mobile,''), '[^0-9]', '', 'g'))
  where mobile is not null and mobile <> '';

alter table public.students enable row level security;

drop policy if exists "students_all" on public.students;
create policy "students_all" on public.students for all
  using (public.is_approved())
  with check (public.is_approved());

-- ---------- PAYMENTS ----------
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  receipt_no text,
  date date,
  amount numeric not null default 0,
  dues text default 'No',
  plan_months int default 1,
  mode text default 'Offline',
  order_no text,
  shift_timing text,
  photo_url text,
  entered_by text,
  recorded_at timestamptz not null default now()
);

alter table public.payments enable row level security;

drop policy if exists "payments_all" on public.payments;
create policy "payments_all" on public.payments for all
  using (public.is_approved())
  with check (public.is_approved());

-- ---------- STORAGE (receipt photos) ----------
insert into storage.buckets (id, name, public)
values ('receipts', 'receipts', true)
on conflict (id) do nothing;

drop policy if exists "receipts_insert" on storage.objects;
create policy "receipts_insert" on storage.objects for insert
  with check (bucket_id = 'receipts' and public.is_approved());

drop policy if exists "receipts_select" on storage.objects;
create policy "receipts_select" on storage.objects for select
  using (bucket_id = 'receipts');

drop policy if exists "receipts_delete" on storage.objects;
create policy "receipts_delete" on storage.objects for delete
  using (bucket_id = 'receipts' and public.is_approved());

-- ============================================================
-- Done. Next: in the Supabase dashboard go to
-- Authentication → Providers → Email and turn OFF "Confirm email"
-- (this is an internal staff tool — you don't want sign-ups blocked
-- on an email confirmation link that may never arrive).
-- ============================================================
