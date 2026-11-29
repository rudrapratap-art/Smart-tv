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
