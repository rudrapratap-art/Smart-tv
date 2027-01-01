-- Extend the existing two-month retention job to attendance history.
-- The active teacher roster is intentionally retained; only dated attendance records expire.
create or replace function private.cleanup_old_classroom_performance()
returns void
language plpgsql
security invoker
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
