-- E6-B: plano de integração "Dia 1" (30-60-90): modelos, planos, tarefas com evidência, testes, check-ins

create table learning_template (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  name text not null check (length(name) between 3 and 120),
  description text check (length(description) <= 1000),
  -- {tasks:[{key, phase, title, content, doneCriterion, requiresEvidence, kind, quiz?}]}
  body jsonb not null,
  active boolean not null default true,
  created_by uuid not null references app_user(id),
  version int not null default 1,
  created_at timestamptz not null default now()
);

create table learning_plan (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  employee_id uuid not null references employee(id),
  template_id uuid references learning_template(id),
  -- cópia do modelo no início: alterações posteriores ao modelo não mudam as regras a meio
  snapshot jsonb not null,
  supervisor_employee_id uuid not null references employee(id),
  mentor_employee_id uuid references employee(id),
  start_date date not null,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','COMPLETED','CANCELLED')),
  completed_at timestamptz,
  created_by uuid not null references app_user(id),
  version int not null default 1,
  created_at timestamptz not null default now(),
  check (supervisor_employee_id <> employee_id),
  check (mentor_employee_id is null or (mentor_employee_id <> supervisor_employee_id and mentor_employee_id <> employee_id))
);
create unique index learning_plan_one_active on learning_plan (tenant_id, employee_id) where status = 'ACTIVE';

create table learning_task (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  plan_id uuid not null references learning_plan(id),
  task_key text not null,
  status text not null default 'TODO' check (status in ('TODO','SUBMITTED','CONFIRMED','REVISION')),
  evidence text check (length(evidence) <= 2000),
  submitted_at timestamptz,
  reviewed_by uuid references app_user(id),
  review_note text check (length(review_note) <= 1000),
  reviewed_at timestamptz,
  unique (plan_id, task_key)
);

create table quiz_attempt (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  plan_id uuid not null references learning_plan(id),
  task_key text not null,
  attempt int not null,
  answers jsonb not null,
  -- pontos por pergunta: automáticos (escolha) e da grelha (resposta curta)
  points jsonb not null default '{}',
  score_pct numeric(5,2),
  status text not null check (status in ('GRADED','PENDING_REVIEW')),
  passed boolean,
  graded_by uuid references app_user(id),
  grade_note text check (length(grade_note) <= 1000),
  created_at timestamptz not null default now(),
  graded_at timestamptz,
  unique (plan_id, task_key, attempt)
);

create table learning_checkin (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  plan_id uuid not null references learning_plan(id),
  milestone text not null check (milestone in ('w1','d30','d60','d90')),
  comment text not null check (length(comment) between 5 and 2000),
  next_steps text check (length(next_steps) <= 1000),
  employee_comment text check (length(employee_comment) <= 1000),
  author_id uuid not null references app_user(id),
  created_at timestamptz not null default now(),
  unique (plan_id, milestone)
);

do $$
declare t text;
begin
  foreach t in array array['learning_template','learning_plan','learning_task','quiz_attempt','learning_checkin'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

create function learning_plan_tenant_of(p_id uuid) returns uuid language sql stable security definer set search_path = public as $$
  select tenant_id from learning_plan where id = p_id $$;
do $$ begin execute format('create policy owner_lookup on learning_plan for select to %I using (true)', current_user); end $$;
revoke all on function learning_plan_tenant_of(uuid) from public;

insert into permission (code, description) values ('learning.manage', 'Gerir modelos e planos de integração')
on conflict (code) do update set description = excluded.description;
insert into role_permission (tenant_id, role_id, permission_code, scope)
select r.tenant_id, r.id, g.perm, g.scope from role r
  join (values ('admin','learning.manage','tenant'), ('hr','learning.manage','tenant')) as g(role_key, perm, scope) on g.role_key = r.key
 where r.is_system
on conflict do nothing;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant select, insert, update on learning_template, learning_plan, learning_task, quiz_attempt, learning_checkin to tx_app;
    grant execute on function learning_plan_tenant_of(uuid) to tx_app;
  end if;
end $$;
