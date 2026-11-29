-- Smart Classroom: persistent question bank and per-room presentation state.
-- All client-facing access is denied; the Node server uses the server-only service role key.
create table if not exists public.questions (
  id text primary key,
  cls text not null default '',
  subject text not null default '',
  chapter text not null default '',
  hi text not null default '',
  en text not null default '',
  opts jsonb not null default '[]'::jsonb,
  answer smallint not null default 0 check (answer between 0 and 3),
  explain text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.classroom_state (
  room text primary key,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.questions enable row level security;
alter table public.classroom_state enable row level security;
revoke all on public.questions from anon, authenticated;
revoke all on public.classroom_state from anon, authenticated;
grant all on public.questions to service_role;
grant all on public.classroom_state to service_role;

-- One durable quiz session per Telegram group; question snapshots survive restarts.
create table if not exists public.telegram_quiz_sessions (
  chat_id text primary key,
  room text not null,
  questions jsonb not null default '[]'::jsonb,
  current_index integer not null default 0,
  active boolean not null default true,
  status text not null default 'asking',
  updated_at timestamptz not null default now()
);
alter table public.telegram_quiz_sessions enable row level security;
revoke all on public.telegram_quiz_sessions from anon, authenticated;
grant all on public.telegram_quiz_sessions to service_role;

 
-- Telegram group quiz records and one-response-per-student enforcement.
create table if not exists public.telegram_quizzes (
  id text primary key,
  room text not null,
  chat_id text not null,
  message_id bigint,
  question_id text not null,
  question_text text not null,
  options jsonb not null default '[]'::jsonb,
  correct_answer smallint not null check (correct_answer between 0 and 3),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create unique index if not exists telegram_quizzes_one_active_per_room
  on public.telegram_quizzes (room) where active = true;

alter table public.telegram_quizzes add column if not exists class_name text not null default '';
alter table public.telegram_quizzes add column if not exists subject text not null default '';
alter table public.telegram_quizzes add column if not exists chapter text not null default '';

create table if not exists public.telegram_quiz_responses (
  quiz_id text not null,
  user_id text not null,
  display_name text not null,
  selected_option smallint not null check (selected_option between 0 and 3),
  is_correct boolean not null,
  created_at timestamptz not null default now(),
  primary key (quiz_id, user_id)
);

alter table public.telegram_quizzes enable row level security;
alter table public.telegram_quiz_responses enable row level security;
revoke all on public.telegram_quizzes from anon, authenticated;
revoke all on public.telegram_quiz_responses from anon, authenticated;
grant all on public.telegram_quizzes to service_role;
grant all on public.telegram_quiz_responses to service_role;


-- Teacher-entered student answers for chapter-wise reports and certificates.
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
create index if not exists classroom_student_scores_created_at_idx on public.classroom_student_scores (created_at);
create index if not exists classroom_student_scores_report_idx on public.classroom_student_scores (class_name, subject, chapter, student_name);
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


-- Idempotent NCERT 2026-27 chapter catalog for Telegram AI question generation.
create table if not exists public.syllabus_chapters (
  id bigint generated by default as identity primary key,
  class_name text not null,
  subject text not null,
  chapter text not null,
  chapter_hi text not null default '',
  chapter_number integer not null default 0,
  curriculum_version text not null default 'NCERT 2026-27',
  created_at timestamptz not null default now(),
  constraint syllabus_chapters_class_subject_chapter_key unique (class_name, subject, chapter)
);
alter table public.syllabus_chapters enable row level security;
revoke all on public.syllabus_chapters from anon, authenticated;
grant select, insert, update, delete on public.syllabus_chapters to service_role;

insert into public.syllabus_chapters (class_name,subject,chapter,chapter_hi,chapter_number,curriculum_version) values
('Class 9','Science','Exploration: Entering the World of Secondary Science','अन्वेषण: माध्यमिक विज्ञान की दुनिया में प्रवेश',1,'NCERT 2026-27'),
('Class 9','Science','Cell: The Building Block of Life','कोशिका: जीवन की मूल इकाई',2,'NCERT 2026-27'),
('Class 9','Science','Tissues in Action','क्रियाशील ऊतक',3,'NCERT 2026-27'),
('Class 9','Science','Describing Motion Around Us','हमारे आसपास की गति का वर्णन',4,'NCERT 2026-27'),
('Class 9','Science','Exploring Mixtures and their Separation','मिश्रणों और उनके पृथक्करण की खोज',5,'NCERT 2026-27'),
('Class 9','Science','How Forces Affect Motion','बल गति को कैसे प्रभावित करते हैं',6,'NCERT 2026-27'),
('Class 9','Science','Work, Energy, and Simple Machines','कार्य, ऊर्जा और सरल मशीनें',7,'NCERT 2026-27'),
('Class 9','Science','Journey Inside the Atom','परमाणु के भीतर की यात्रा',8,'NCERT 2026-27'),
('Class 9','Science','Atomic Foundations of Matter','पदार्थ के परमाण्विक आधार',9,'NCERT 2026-27'),
('Class 9','Science','Sound Waves: Characteristics and Applications','ध्वनि तरंगें: विशेषताएँ और अनुप्रयोग',10,'NCERT 2026-27'),
('Class 9','Science','Reproduction: How Life Continues','प्रजनन: जीवन कैसे चलता है',11,'NCERT 2026-27'),
('Class 9','Science','Patterns in Life: Diversity and Classification','जीवन में प्रतिरूप: विविधता और वर्गीकरण',12,'NCERT 2026-27'),
('Class 9','Science','Earth as a System: Energy, Matter, and Life','एक तंत्र के रूप में पृथ्वी: ऊर्जा, पदार्थ और जीवन',13,'NCERT 2026-27'),
('Class 10','Science','Chemical Reactions and Equations','रासायनिक अभिक्रियाएँ एवं समीकरण',1,'NCERT 2026-27'),
('Class 10','Science','Acids, Bases and Salts','अम्ल, क्षारक एवं लवण',2,'NCERT 2026-27'),
('Class 10','Science','Metals and Non-metals','धातु एवं अधातु',3,'NCERT 2026-27'),
('Class 10','Science','Carbon and its Compounds','कार्बन एवं उसके यौगिक',4,'NCERT 2026-27'),
('Class 10','Science','Life Processes','जैव प्रक्रम',5,'NCERT 2026-27'),
('Class 10','Science','Control and Coordination','नियंत्रण एवं समन्वय',6,'NCERT 2026-27'),
('Class 10','Science','How do Organisms Reproduce?','जीव जनन कैसे करते हैं?',7,'NCERT 2026-27'),
('Class 10','Science','Heredity','आनुवंशिकता',8,'NCERT 2026-27'),
('Class 10','Science','Light – Reflection and Refraction','प्रकाश – परावर्तन तथा अपवर्तन',9,'NCERT 2026-27'),
('Class 10','Science','The Human Eye and the Colourful World','मानव नेत्र तथा रंग-बिरंगा संसार',10,'NCERT 2026-27'),
('Class 10','Science','Electricity','विद्युत',11,'NCERT 2026-27'),
('Class 10','Science','Magnetic Effects of Electric Current','विद्युत धारा के चुंबकीय प्रभाव',12,'NCERT 2026-27'),
('Class 10','Science','Our Environment','हमारा पर्यावरण',13,'NCERT 2026-27')
on conflict (class_name,subject,chapter) do nothing;

create index if not exists syllabus_chapters_lookup_idx
on public.syllabus_chapters (class_name, subject, chapter_number);
