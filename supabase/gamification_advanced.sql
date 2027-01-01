-- Phase 4: points, badges, team battles. Phase 5: offline-ready content metadata.
create table if not exists public.gamification_points (
  id uuid primary key default gen_random_uuid(),
  attempt_id text not null unique,
  student_name text not null check (length(trim(student_name)) between 1 and 60),
  class_name text not null,
  subject text not null default '',
  chapter text not null default '',
  points integer not null check (points >= 0 and points <= 2000),
  correct integer not null default 0,
  total integer not null default 0,
  percentage numeric(5,2) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists gamification_points_leaderboard_idx
  on public.gamification_points (class_name, created_at desc, student_name);

create table if not exists public.gamification_badges (
  id uuid primary key default gen_random_uuid(),
  student_name text not null,
  class_name text not null,
  badge_code text not null,
  badge_name text not null,
  earned_at timestamptz not null default now(),
  unique(student_name, class_name, badge_code)
);
create index if not exists gamification_badges_student_idx
  on public.gamification_badges (class_name, student_name, earned_at desc);

create table if not exists public.team_battles (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  class_name text not null,
  teams jsonb not null default '[]'::jsonb,
  status text not null default 'waiting' check (status in ('waiting','active','finished','cancelled')),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists team_battles_status_idx on public.team_battles(status, created_at desc);

create table if not exists public.team_battle_answers (
  id uuid primary key default gen_random_uuid(),
  battle_id uuid not null references public.team_battles(id) on delete cascade,
  question_id text not null,
  student_name text not null,
  team_name text not null,
  selected_option integer not null check (selected_option between 0 and 3),
  is_correct boolean not null,
  points integer not null default 0,
  created_at timestamptz not null default now(),
  unique(battle_id, question_id, student_name)
);
create index if not exists team_battle_answers_battle_idx on public.team_battle_answers(battle_id, created_at);

alter table public.gamification_points enable row level security;
alter table public.gamification_badges enable row level security;
alter table public.team_battles enable row level security;
alter table public.team_battle_answers enable row level security;
revoke all on public.gamification_points, public.gamification_badges, public.team_battles, public.team_battle_answers from anon, authenticated;
grant select, insert, update, delete on public.gamification_points, public.gamification_badges, public.team_battles, public.team_battle_answers to service_role;

-- Keep the existing two-month classroom data retention policy consistent.
create or replace function private.cleanup_old_classroom_performance()
returns void
language plpgsql
set search_path to 'pg_catalog', 'public'
as $function$
begin
  delete from public.telegram_quiz_responses where created_at < now() - interval '2 months';
  delete from public.telegram_quizzes where created_at < now() - interval '2 months';
  delete from public.classroom_student_scores where created_at < now() - interval '2 months';
  delete from public.student_attendance where attendance_date < current_date - interval '2 months';
  delete from public.student_quiz_attempts where created_at < now() - interval '2 months';
  delete from public.gamification_points where created_at < now() - interval '2 months';
  delete from public.gamification_badges where earned_at < now() - interval '2 months';
  delete from public.team_battles where created_at < now() - interval '2 months';
end;
$function$;
