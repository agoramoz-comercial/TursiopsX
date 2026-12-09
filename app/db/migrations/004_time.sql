-- E2 · Férias e ausências + notificações.

-- ---------- políticas (versionadas, nunca alteradas) ----------
create table leave_policy (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  version int not null,
  rules jsonb not null,
  active_from date not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, version)
);
create function leave_policy_immutable() returns trigger language plpgsql as $$
begin raise exception 'leave_policy is versioned: create a new version'; end $$;
create trigger leave_policy_no_update before update or delete on leave_policy for each row execute function leave_policy_immutable();

create table holiday (
  tenant_id uuid not null references tenant(id),
  day date not null,
  name text not null check (length(name) between 2 and 120),
  primary key (tenant_id, day)
);

-- ---------- saldos ----------
create table leave_balance (
  tenant_id uuid not null references tenant(id),
  employee_id uuid not null references employee(id),
  cycle int not null check (cycle between 2000 and 2100),
  allocated numeric(5,1) not null,
  used numeric(5,1) not null default 0 check (used >= 0),
  reserved numeric(5,1) not null default 0 check (reserved >= 0),
  adjusted numeric(5,1) not null default 0,
  primary key (employee_id, cycle)
);
create table leave_balance_adjustment (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  employee_id uuid not null references employee(id),
  cycle int not null,
  delta numeric(5,1) not null check (delta <> 0 and abs(delta) <= 60),
  reason text not null check (length(reason) between 3 and 300),
  created_by uuid not null,
  created_at timestamptz not null default now()
);

-- ---------- pedidos ----------
create table leave_request (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  employee_id uuid not null references employee(id),
  cycle int not null,
  start_date date not null,
  end_date date not null,
  half_day_end boolean not null default false,
  working_days numeric(5,1) not null check (working_days > 0),
  status text not null check (status in ('PENDING_APPROVAL','APPROVED','REJECTED','RETURNED_FOR_CHANGES','CANCELLED','CANCELLATION_REQUESTED','COMPLETED')),
  note text check (length(note) <= 300),
  approver_employee_id uuid references employee(id),
  decided_by uuid,
  decision_reason text,
  decided_at timestamptz,
  policy_version int not null,
  idempotency_key text not null,
  version int not null default 1,
  created_at timestamptz not null default now(),
  unique (tenant_id, idempotency_key),
  check (end_date >= start_date),
  check (extract(year from start_date) = extract(year from end_date)),
  -- sem sobreposição entre pedidos vivos do mesmo colaborador (garantido pela BD, também sob concorrência)
  exclude using gist (employee_id with =, daterange(start_date, end_date, '[]') with &&)
    where (status in ('PENDING_APPROVAL','APPROVED','RETURNED_FOR_CHANGES','CANCELLATION_REQUESTED'))
);
create index leave_request_status on leave_request (tenant_id, status);

create table approval_delegation (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  delegator_employee_id uuid not null references employee(id),
  delegate_employee_id uuid not null references employee(id),
  starts_on date not null,
  ends_on date not null,
  created_by uuid not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on and ends_on - starts_on <= 90),
  check (delegator_employee_id <> delegate_employee_id)
);

-- ---------- ausências ----------
create table absence_category (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  name text not null check (length(name) between 2 and 80),
  requires_proof boolean not null default false,
  confidentiality text not null check (confidentiality in ('internal','confidential','highly_restricted')),
  manager_sees_proof boolean not null default false,
  manager_can_decide boolean not null default false,
  active boolean not null default true,
  version int not null default 1,
  check (confidentiality = 'internal' or not manager_sees_proof)
);
create unique index absence_category_name on absence_category (tenant_id, lower(name));

create table absence (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  employee_id uuid not null references employee(id),
  category_id uuid not null references absence_category(id),
  start_date date not null,
  end_date date not null,
  status text not null check (status in ('REPORTED','JUSTIFICATION_REQUIRED','UNDER_REVIEW','RETURNED','JUSTIFIED','UNJUSTIFIED','CLOSED')),
  note text check (length(note) <= 300),
  proof_enc text,                -- justificativo (cifrado). Ficheiros chegam no E3 (pipeline de documentos)
  reported_by uuid not null,
  decided_by uuid,
  decision_reason text,
  version int not null default 1,
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);
create index absence_emp on absence (tenant_id, employee_id, start_date);

-- ---------- notificações (in-app + email via outbox com retries e DLQ) ----------
create table notification (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  user_id uuid not null references app_user(id),
  kind text not null,
  title text not null,
  body text not null,
  link text,
  read_at timestamptz,
  email_status text not null default 'SKIPPED' check (email_status in ('SKIPPED','PENDING','SENDING','SENT','DEAD')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now()
);
create index notification_inbox on notification (tenant_id, user_id, created_at desc);
create index notification_outbox on notification (next_attempt_at) where email_status = 'PENDING';

create table notification_preference (
  tenant_id uuid not null references tenant(id),
  user_id uuid not null references app_user(id),
  kind text not null,
  in_app boolean not null default true,
  email boolean not null default true,
  primary key (user_id, kind)
);

-- ---------- RLS ----------
do $$
declare t text;
begin
  foreach t in array array['leave_policy','holiday','leave_balance','leave_balance_adjustment','leave_request','approval_delegation','absence_category','absence','notification','notification_preference'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

-- worker de email: opera sem tenant, só através destas funções estreitas
do $$ begin
  execute format('create policy owner_worker on notification for all to %I using (true) with check (true)', current_user);
  execute format('create policy owner_worker on app_user for select to %I using (true)', current_user);
end $$;
create function claim_email_notifications(p_limit int)
returns table (id uuid, tenant_id uuid, email citext, title text, body text, link text, attempts int)
language sql security definer set search_path = public as $$
  update notification n set email_status = 'SENDING', attempts = n.attempts + 1
   where n.id in (select id from notification where email_status = 'PENDING' and next_attempt_at <= now()
                  order by next_attempt_at limit p_limit for update skip locked)
  returning n.id, n.tenant_id, (select u.email from app_user u where u.id = n.user_id), n.title, n.body, n.link, n.attempts $$;
create function finish_email_notification(p_id uuid, p_ok boolean, p_error text, p_max int) returns text
language sql security definer set search_path = public as $$
  update notification set
    email_status = case when p_ok then 'SENT' when attempts >= p_max then 'DEAD' else 'PENDING' end,
    next_attempt_at = case when p_ok then next_attempt_at else now() + make_interval(secs => 30 * power(2, attempts)) end,
    last_error = case when p_ok then null else left(p_error, 300) end
  where id = p_id returning email_status $$;
-- recupera mensagens presas em SENDING (worker caiu a meio)
create function requeue_stuck_notifications(p_older_than_secs int) returns int
language sql security definer set search_path = public as $$
  with u as (update notification set email_status = 'PENDING'
              where email_status = 'SENDING' and next_attempt_at < now() - make_interval(secs => p_older_than_secs) returning 1)
  select count(*)::int from u $$;
revoke all on function claim_email_notifications(int), finish_email_notification(uuid, boolean, text, int), requeue_stuck_notifications(int) from public;

-- ---------- permissões novas ----------
insert into permission (code, description) values
  ('leave.configure', 'Configurar políticas, feriados e categorias'),
  ('leave.adjust', 'Ajustar saldos de férias'),
  ('absence.manage', 'Registar e decidir ausências'),
  ('absence.read_confidential', 'Ver justificativos confidenciais')
on conflict (code) do update set description = excluded.description;

insert into role_permission (tenant_id, role_id, permission_code, scope)
select r.tenant_id, r.id, g.perm, g.scope from role r
  join (values ('admin','leave.configure','tenant'), ('hr','leave.configure','tenant'), ('hr','leave.adjust','tenant'),
               ('hr','absence.manage','tenant'), ('hr','absence.read_confidential','tenant'), ('manager','absence.manage','team'))
       as g(role_key, perm, scope) on g.role_key = r.key
 where r.is_system on conflict do nothing;

-- novo perfil de sistema: RH com acesso a dados de saúde (atribuição explícita)
insert into role (tenant_id, key, name, is_system) select id, 'hr_medical', 'RH (dados de saúde)', true from tenant on conflict do nothing;
insert into role_permission (tenant_id, role_id, permission_code, scope)
select r.tenant_id, r.id, 'absence.read_restricted', 'tenant' from role r where r.key = 'hr_medical' on conflict do nothing;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant select, insert on leave_policy, leave_balance_adjustment to tx_app;
    grant select, insert, update on leave_balance, leave_request, approval_delegation, absence_category, absence, notification, notification_preference to tx_app;
    grant select, insert, update, delete on holiday to tx_app;
    grant execute on function claim_email_notifications(int), finish_email_notification(uuid, boolean, text, int), requeue_stuck_notifications(int) to tx_app;
  end if;
end $$;
