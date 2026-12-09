-- E1 · Pessoas: estrutura, colaboradores, histórico efectivo, dados sensíveis, importação.
-- btree_gist e citext são criadas pelo administrador da instância (ver db/bootstrap-roles.sql).

-- ---------- estrutura organizacional ----------
create table org_unit (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  name text not null check (length(name) between 1 and 120),
  code text check (code ~ '^[A-Za-z0-9_-]{1,20}$'),
  parent_id uuid references org_unit(id),
  version int not null default 1,
  created_at timestamptz not null default now(),
  unique (tenant_id, code),
  check (parent_id is null or parent_id <> id)
);
create unique index org_unit_name on org_unit (tenant_id, lower(name));

-- impede ciclos (servidor é a fonte de verdade, a UI apenas avisa)
create function org_unit_no_cycle() returns trigger language plpgsql as $$
begin
  if new.parent_id is not null and exists (
    with recursive up as (
      select id, parent_id from org_unit where id = new.parent_id
      union all
      select o.id, o.parent_id from org_unit o join up on o.id = up.parent_id
    ) select 1 from up where id = new.id
  ) then raise exception 'org_unit_cycle' using errcode = '23514'; end if;
  return new;
end $$;
create trigger org_unit_cycle before insert or update of parent_id on org_unit
  for each row execute function org_unit_no_cycle();

-- ---------- colaboradores ----------
create table employee (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  employee_no text not null check (length(employee_no) between 1 and 30),
  full_name text not null check (length(full_name) between 2 and 200),
  work_email citext,
  phone text check (phone ~ '^\+?[0-9 ]{9,16}$'),
  status text not null check (status in ('DRAFT','INVITED','ONBOARDING','ACTIVE','ON_LEAVE','SUSPENDED','TERMINATION_PENDING','TERMINATED','ARCHIVED')),
  hire_date date not null,
  termination_date date,
  user_id uuid references app_user(id),
  idempotency_key text,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, employee_no),
  unique (tenant_id, work_email),
  unique (tenant_id, user_id),
  unique (tenant_id, idempotency_key),
  check (termination_date is null or termination_date >= hire_date)
);

-- histórico efectivo: mudanças de função/unidade/gestor/contrato nunca alteram o passado
create table employment_record (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  employee_id uuid not null references employee(id),
  org_unit_id uuid references org_unit(id),
  job_title text not null check (length(job_title) between 1 and 120),
  manager_employee_id uuid references employee(id),
  contract_type text not null check (contract_type in ('Prazo certo','Prazo incerto','Prazo indeterminado','Estágio','Prestação de serviços')),
  effective_from date not null,
  effective_to date,
  reason text not null check (length(reason) between 2 and 300),
  created_by uuid,
  created_at timestamptz not null default now(),
  check (effective_to is null or effective_to > effective_from),
  check (manager_employee_id is null or manager_employee_id <> employee_id),
  exclude using gist (employee_id with =, daterange(effective_from, effective_to) with &&)
);
create index employment_current on employment_record (tenant_id, employee_id) where effective_to is null;
create index employment_manager on employment_record (tenant_id, manager_employee_id) where effective_to is null;

-- dados sensíveis separados e cifrados na aplicação (AES-256-GCM); hint só com os últimos 4 dígitos
create table employee_sensitive (
  employee_id uuid primary key references employee(id),
  tenant_id uuid not null references tenant(id),
  nuit_enc text, nuit_hint text check (nuit_hint ~ '^[0-9]{4}$'),
  id_doc_enc text,
  emergency_contact_enc text,
  updated_at timestamptz not null default now()
);

-- ---------- importação ----------
create table import_job (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  kind text not null default 'employees',
  file_sha256 text not null,
  file_name text,
  status text not null check (status in ('VALIDATED','CONFIRMED','CANCELLED')),
  report jsonb not null,
  rows jsonb not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz
);
create unique index import_once on import_job (tenant_id, kind, file_sha256) where status = 'CONFIRMED';

-- ---------- RLS ----------
do $$
declare t text;
begin
  foreach t in array array['org_unit','employee','employment_record','employee_sensitive','import_job'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

-- tenant de um colaborador, só para registar tentativas cross-tenant (nunca devolvido ao cliente)
create function employee_tenant_of(p_id uuid) returns uuid
language sql stable security definer set search_path = public as $$ select tenant_id from employee where id = p_id $$;
do $$ begin execute format('create policy owner_lookup on employee for select to %I using (true)', current_user); end $$;
revoke all on function employee_tenant_of(uuid) from public;

-- ---------- permissões: Admin passa a gerir colaboradores (sem dados sensíveis por defeito) ----------
insert into role_permission (tenant_id, role_id, permission_code, scope)
  select r.tenant_id, r.id, 'employee.manage', 'tenant' from role r where r.key = 'admin' and r.is_system
  on conflict do nothing;
insert into role_permission (tenant_id, role_id, permission_code, scope)
  select r.tenant_id, r.id, 'employee.read', 'own' from role r where r.key = 'auditor' and r.is_system
  on conflict do nothing;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant select, insert, update on org_unit, employee, employment_record, employee_sensitive, import_job to tx_app;
    grant execute on function employee_tenant_of(uuid) to tx_app;
  end if;
end $$;
