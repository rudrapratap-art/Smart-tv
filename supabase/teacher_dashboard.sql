-- Phase 3: teacher-managed student roster and attendance.
create table if not exists public.teacher_students (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) between 2 and 100),
  class_name text not null check (length(trim(class_name)) between 1 and 40),
  roll_number text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (class_name, full_name)
);
create index if not exists teacher_students_class_idx
  on public.teacher_students (class_name, active, full_name);

create table if not exists public.student_attendance (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.teacher_students(id) on delete cascade,
  attendance_date date not null,
  status text not null check (status in ('present','absent','late','leave')),
  note text,
  marked_at timestamptz not null default now(),
  unique (student_id, attendance_date)
);
create index if not exists student_attendance_date_idx
  on public.student_attendance (attendance_date desc, status);
create index if not exists student_attendance_student_idx
  on public.student_attendance (student_id, attendance_date desc);

alter table public.teacher_students enable row level security;
alter table public.student_attendance enable row level security;
revoke all on public.teacher_students, public.student_attendance from anon, authenticated;
grant select, insert, update, delete on public.teacher_students, public.student_attendance to service_role;
