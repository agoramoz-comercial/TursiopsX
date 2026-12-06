# 06 · Modelo de dados (PostgreSQL de referência)

Convenções: PK `uuid` (v7), `tenant_id` em todas as tabelas de negócio, `created_at/updated_at timestamptz`, `version int` para optimistic locking, soft-delete só onde a retenção o exige, datas laborais em `date` + fuso do tenant.

```sql
create table tenant (
  id uuid primary key, legal_name text not null, trade_name text,
  nuit text, sector text not null, province text not null, city text not null,
  timezone text not null default 'Africa/Maputo', locale text not null default 'pt-MZ',
  status text not null check (status in ('NOT_STARTED','IN_PROGRESS','DATA_REQUIRED',
    'READY_FOR_REVIEW','ACTIVATION_PENDING','ACTIVE','BLOCKED')),
  version int not null default 1, created_at timestamptz not null default now()
);

create table org_unit (
  id uuid primary key, tenant_id uuid not null references tenant(id),
  name text not null, code text, parent_id uuid references org_unit(id),
  manager_employee_id uuid, unique (tenant_id, code)
); -- ciclo impedido por trigger com CTE recursiva

create table employee (
  id uuid primary key, tenant_id uuid not null references tenant(id),
  employee_no text not null, full_name text not null, work_email citext,
  status text not null, hire_date date, termination_date date,
  nuit_enc bytea, id_doc_enc bytea,         -- cifrados a nível de campo
  version int not null default 1,
  unique (tenant_id, employee_no), unique (tenant_id, work_email)
);

create table employment_record (              -- histórico efectivo
  id uuid primary key, tenant_id uuid not null, employee_id uuid not null references employee(id),
  org_unit_id uuid, job_title text, manager_employee_id uuid, contract_type text,
  effective_from date not null, effective_to date, reason text not null,
  exclude using gist (employee_id with =, daterange(effective_from, effective_to) with &&)
);

create table leave_policy (id uuid primary key, tenant_id uuid not null, version int not null,
  rules jsonb not null, active_from date not null, unique (tenant_id, version));

create table leave_balance (id uuid primary key, tenant_id uuid not null, employee_id uuid not null,
  cycle text not null, allocated numeric(5,1) not null, used numeric(5,1) not null default 0,
  reserved numeric(5,1) not null default 0, adjusted numeric(5,1) not null default 0,
  unique (tenant_id, employee_id, cycle), check (used >= 0 and reserved >= 0));

create table leave_request (id uuid primary key, tenant_id uuid not null, employee_id uuid not null,
  start_date date not null, end_date date not null, half_day boolean default false,
  working_days numeric(5,1) not null, status text not null, approver_employee_id uuid,
  decision_reason text, idempotency_key text not null, policy_version int not null,
  version int not null default 1, unique (tenant_id, idempotency_key),
  check (end_date >= start_date));

create table absence (id uuid primary key, tenant_id uuid not null, employee_id uuid not null,
  category_id uuid not null, start_at timestamptz not null, end_at timestamptz,
  status text not null, confidentiality text not null check (confidentiality in
  ('internal','confidential','highly_restricted')), version int not null default 1);

create table contract (id uuid primary key, tenant_id uuid not null, employee_id uuid not null,
  type text not null, start_date date not null, end_date date, status text not null,
  prior_version_id uuid references contract(id), change_reason text,
  document_id uuid, check (prior_version_id is null or change_reason is not null));

create table document (id uuid primary key, tenant_id uuid not null, owner_employee_id uuid,
  category_id uuid not null, classification text not null, storage_key text not null,
  sha256 bytea not null, mime_detected text not null, size_bytes int not null,
  scan_status text not null, expires_on date, replaced_by uuid references document(id));

create table audit_event (id bigserial primary key, tenant_id uuid not null,
  occurred_at timestamptz not null default now(), actor_id uuid, actor_type text not null,
  action text not null, resource_type text not null, resource_id uuid,
  diff jsonb, ip inet, request_id text, prev_hash bytea, hash bytea not null);
-- sem UPDATE/DELETE: revoke + trigger; hash encadeado para evidência de adulteração

create table import_job (id uuid primary key, tenant_id uuid not null, file_sha256 bytea not null,
  status text not null, report jsonb, unique (tenant_id, file_sha256));
```

## Row-Level Security
```sql
alter table employee enable row level security;
create policy tenant_isolation on employee
  using (tenant_id = current_setting('app.tenant_id')::uuid)
  with check (tenant_id = current_setting('app.tenant_id')::uuid);
-- repetir para todas as tabelas de negócio; a aplicação define app.tenant_id por transacção
-- a role da aplicação não é owner das tabelas (RLS não é ignorada)
```

Índices chave: `(tenant_id, status)` em pedidos/ausências; `(tenant_id, end_date)` em contratos para alertas; `(tenant_id, occurred_at desc)` em auditoria.
