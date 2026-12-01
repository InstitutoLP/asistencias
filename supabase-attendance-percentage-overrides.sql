alter table public.students
add column if not exists attendance_percentage_overrides jsonb not null default '{"bySubject":{},"totals":{}}'::jsonb;

notify pgrst, 'reload schema';
