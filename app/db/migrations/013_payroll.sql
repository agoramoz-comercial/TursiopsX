-- Payroll real (Professional): ficha salarial, processamento mensal com separação de funções, recibos imutáveis.
-- Regras: INSS 3% trabalhador + 4% entidade; IRPS por tabela de retenção (CIRPS art. 65-A) guardada no próprio processamento.
-- Valores fiscais a validar com contabilista antes de uso em produção.

-- ficha salarial (dados sensíveis: NIB cifrado na aplicação; hint com os últimos 4 dígitos)
create table employee_pay (
  employee_id uuid primary key references employee(id),
  tenant_id uuid not null references tenant(id),
  base_salary numeric(14,2) not null check (base_salary >= 0),
  allowances numeric(14,2) not null default 0 check (allowances >= 0),
  dependants int not null default 0 check (dependants between 0 and 20),
  nib_enc text,
  nib_hint text check (nib_hint ~ '^[0-9]{4}$'),
  version int not null default 1,
  updated_by uuid references app_user(id),
  updated_at timestamptz not null default now()
);

create table payroll_run (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  period text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status text not null default 'DRAFT' check (status in ('DRAFT','CALCULATED','SUBMITTED','APPROVED','PAID')),
  -- regras usadas (taxas + tabela IRPS): o processamento é reprodutível mesmo que a tabela mude depois
  rules jsonb not null,
  return_note text,
  calculated_at timestamptz,
  submitted_by uuid references app_user(id), submitted_at timestamptz,
  approved_by uuid references app_user(id), approved_at timestamptz,
  paid_by uuid references app_user(id), paid_at timestamptz,
  created_by uuid not null references app_user(id),
  version int not null default 1,
  created_at timestamptz not null default now(),
  unique (tenant_id, period),
  -- separação de funções: quem submete nunca aprova
  constraint payroll_sod check (approved_by is null or approved_by <> submitted_by)
);

create table payroll_item (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  run_id uuid not null references payroll_run(id),
  employee_id uuid not null references employee(id),
  -- variáveis do mês
  overtime_hours numeric(6,2) not null default 0 check (overtime_hours between 0 and 200),
  absence_days numeric(5,2) not null default 0 check (absence_days between 0 and 31),
  bonus numeric(14,2) not null default 0 check (bonus >= 0),
  other_deductions numeric(14,2) not null default 0 check (other_deductions >= 0),
  -- snapshot da ficha e resultado
  base_salary numeric(14,2) not null, allowances numeric(14,2) not null, dependants int not null,
  overtime_pay numeric(14,2), absence_deduction numeric(14,2), gross numeric(14,2),
  inss_employee numeric(14,2), inss_employer numeric(14,2), irps numeric(14,2), net numeric(14,2),
  unique (run_id, employee_id)
);
create index payroll_item_employee on payroll_item (tenant_id, employee_id);

-- depois de aprovado, o processamento e os recibos são imutáveis (só a transição para PAID é permitida)
create function payroll_item_immutable() returns trigger language plpgsql as $$
declare s text;
begin
  select status into s from payroll_run where id = coalesce(new.run_id, old.run_id);
  if s in ('APPROVED','PAID') then raise exception 'payroll_item immutable after approval'; end if;
  return coalesce(new, old);
end $$;
create trigger payroll_item_lock before insert or update or delete on payroll_item
  for each row execute function payroll_item_immutable();

create function payroll_run_immutable() returns trigger language plpgsql as $$
begin
  if old.status = 'PAID' then raise exception 'payroll_run immutable after payment'; end if;
  if old.status = 'APPROVED' and not (new.status = 'PAID' and new.rules = old.rules and new.period = old.period
      and new.approved_by = old.approved_by and new.submitted_by = old.submitted_by) then
    raise exception 'payroll_run immutable after approval';
  end if;
  return new;
end $$;
create trigger payroll_run_lock before update on payroll_run for each row execute function payroll_run_immutable();

do $$ declare t text; begin
  foreach t in array array['employee_pay','payroll_run','payroll_item'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

create function payroll_run_tenant_of(p_id uuid) returns uuid language sql stable security definer set search_path = public as $$
  select tenant_id from payroll_run where id = p_id $$;
do $$ begin execute format('create policy owner_lookup on payroll_run for select to %I using (true)', current_user); end $$;
revoke all on function payroll_run_tenant_of(uuid) from public;

insert into permission (code, description) values
  ('payroll.manage', 'Gerir fichas salariais e preparar processamentos'),
  ('payroll.approve', 'Aprovar e marcar processamentos como pagos')
on conflict (code) do update set description = excluded.description;
insert into role_permission (tenant_id, role_id, permission_code, scope)
select r.tenant_id, r.id, g.perm, g.scope from role r
  join (values ('admin','payroll.manage','tenant'), ('admin','payroll.approve','tenant'), ('hr','payroll.manage','tenant')) as g(role_key, perm, scope) on g.role_key = r.key
 where r.is_system
on conflict do nothing;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant select, insert, update on employee_pay, payroll_run to tx_app;
    grant select, insert, update, delete on payroll_item to tx_app;
    grant execute on function payroll_run_tenant_of(uuid) to tx_app;
  end if;
end $$;
