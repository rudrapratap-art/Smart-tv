-- Run this once in Supabase SQL Editor before using cloud student reports.
-- Existing quiz history gains chapter metadata for accurate chapter-level certificates.
alter table public.telegram_quizzes
  add column if not exists class_name text not null default '',
  add column if not exists subject text not null default '',
  add column if not exists chapter text not null default '';

create table if not exists public.classroom_student_scores (
  id text primary key,
  student_name text not null,
  class_name text not null,
  subject text not null,
  chapter text not null,
  question_text text not null default '',
  is_correct boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists classroom_student_scores_created_at_idx
  on public.classroom_student_scores (created_at);
create index if not exists classroom_student_scores_report_idx
  on public.classroom_student_scores (class_name, subject, chapter, student_name);

alter table public.classroom_student_scores enable row level security;
revoke all on public.classroom_student_scores from anon, authenticated;
grant select, insert, update, delete on public.classroom_student_scores to service_role;

-- Database-side retention: runs daily even when the Render web service sleeps.
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

create schema if not exists private;
create or replace function private.cleanup_old_classroom_performance()
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  delete from public.telegram_quiz_responses
  where created_at < now() - interval '2 months';
  delete from public.telegram_quizzes
  where created_at < now() - interval '2 months';
  delete from public.classroom_student_scores
  where created_at < now() - interval '2 months';
end;
$$;
revoke all on function private.cleanup_old_classroom_performance() from public, anon, authenticated, service_role;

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
