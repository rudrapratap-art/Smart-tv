-- Security hardening for Team Battle participant identity.
-- Access codes are displayed once to the teacher; only SHA-256 hashes are stored.
create table if not exists public.team_battle_member_codes (
  id uuid primary key default gen_random_uuid(),
  battle_id uuid not null references public.team_battles(id) on delete cascade,
  student_name text not null check (length(trim(student_name)) between 1 and 60),
  team_name text not null,
  code_hash text not null check (length(code_hash) = 64),
  created_at timestamptz not null default now(),
  unique (battle_id, student_name),
  unique (battle_id, code_hash)
);
create index if not exists team_battle_member_codes_battle_idx
  on public.team_battle_member_codes (battle_id, student_name);
alter table public.team_battle_member_codes enable row level security;
revoke all on public.team_battle_member_codes from anon, authenticated;
grant select, insert, update, delete on public.team_battle_member_codes to service_role;
