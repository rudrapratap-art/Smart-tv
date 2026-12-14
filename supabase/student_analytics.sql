-- Phase 1: durable Guest Self-Practice attempts for Student Performance Analytics.
-- Run once in Supabase SQL Editor. Question Bank data is not affected.
create table if not exists public.student_quiz_attempts (
  attempt_id text primary key,
  student_name text not null,
  class_name text not null,
  subject text not null,
  chapter text not null,
  mode text not null default 'practice' check (mode in ('practice','exam')),
  total integer not null check (total between 1 and 50),
  correct integer not null check (correct between 0 and total),
  wrong integer not null check (wrong between 0 and total),
  skipped integer not null check (skipped between 0 and total),
  percentage integer not null check (percentage between 0 and 100),
  answers jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists student_quiz_attempts_created_at_idx
  on public.student_quiz_attempts (created_at desc);
create index if not exists student_quiz_attempts_student_idx
  on public.student_quiz_attempts (class_name, student_name, created_at desc);
create index if not exists student_quiz_attempts_chapter_idx
  on public.student_quiz_attempts (class_name, subject, chapter, created_at desc);
alter table public.student_quiz_attempts enable row level security;
revoke all on public.student_quiz_attempts from anon, authenticated;
grant select, insert, update, delete on public.student_quiz_attempts to service_role;

-- Extend the existing daily cleanup job: all performance data expires after 2 months.
create or replace function private.cleanup_old_classroom_performance()
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  delete from public.telegram_quiz_responses where created_at < now() - interval '2 months';
  delete from public.telegram_quizzes where created_at < now() - interval '2 months';
  delete from public.classroom_student_scores where created_at < now() - interval '2 months';
  delete from public.student_quiz_attempts where created_at < now() - interval '2 months';
end;
$$;

-- Ensure the database-side cleanup runs daily, even when Render is idle.
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;
do $$
declare existing_job record;
begin
  for existing_job in
    select jobid from cron.job where jobname = 'smart-classroom-performance-retention'
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;
end;
$$;
select cron.schedule('smart-classroom-performance-retention', '0 3 * * *',
  'select private.cleanup_old_classroom_performance();');
