-- Схема за „100 Национални туристически обекта“.
-- Пуснете целия файл веднъж в Supabase → SQL Editor → New query → Run.

-- Профили (показвано име на всеки потребител)
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  created_at timestamptz not null default now()
);

-- Посещения: един ред на потребител и обект
create table if not exists public.visits (
  user_id uuid not null references auth.users (id) on delete cascade,
  site_id text not null check (char_length(site_id) <= 8),
  visited_on date,  -- по желание
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  primary key (user_id, site_id)
);

-- Права за влезли потребители (новите Supabase проекти не ги дават автоматично)
grant usage on schema public to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.visits to authenticated;

alter table public.profiles enable row level security;
alter table public.visits enable row level security;

-- Всеки влязъл потребител вижда профилите и посещенията на всички (т.е. и на партньора си)
drop policy if exists "profiles read" on public.profiles;
create policy "profiles read" on public.profiles for select to authenticated using (true);
drop policy if exists "profiles insert own" on public.profiles;
create policy "profiles insert own" on public.profiles for insert to authenticated with check (id = auth.uid());
drop policy if exists "profiles update own" on public.profiles;
create policy "profiles update own" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "visits read" on public.visits;
create policy "visits read" on public.visits for select to authenticated using (true);
drop policy if exists "visits insert own" on public.visits;
create policy "visits insert own" on public.visits for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "visits update own" on public.visits;
create policy "visits update own" on public.visits for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "visits delete own" on public.visits;
create policy "visits delete own" on public.visits for delete to authenticated using (user_id = auth.uid());

-- Автоматичен профил при създаване на потребител
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, left(coalesce(new.raw_user_meta_data ->> 'display_name', new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)), 40))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Профили за вече съществуващи потребители
insert into public.profiles (id, display_name)
select id, left(coalesce(raw_user_meta_data ->> 'full_name', raw_user_meta_data ->> 'name', split_part(email, '@', 1)), 40) from auth.users
on conflict (id) do nothing;

-- Обновяване на живо (когато партньорът отбележи обект)
do $$
begin
  alter publication supabase_realtime add table public.visits;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.profiles;
exception when duplicate_object then null;
end $$;

-- Датата на посещение е по желание (за бази, създадени с по-стара версия на този файл)
alter table public.visits alter column visited_on drop not null;
alter table public.visits alter column visited_on drop default;
