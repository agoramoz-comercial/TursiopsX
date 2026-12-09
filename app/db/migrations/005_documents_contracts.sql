-- E3 · Contratos e documentos.

create table tenant_setting (
  tenant_id uuid primary key references tenant(id),
  contract_alert_days int[] not null default '{90,60,30,7}' check (array_length(contract_alert_days, 1) between 1 and 6),
  updated_at timestamptz not null default now()
);

-- ---------- documentos ----------
create table document_category (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  name text not null check (length(name) between 2 and 80),
  classification text not null check (classification in ('internal','confidential','highly_restricted')),
  required boolean not null default false,
  expiry_alert_days int[] not null default '{90,60,30,7}',
  employee_can_view boolean not null default true,
  employee_can_upload boolean not null default false,
  manager_can_view boolean not null default false,
  version int not null default 1,
  check (classification = 'internal' or not manager_can_view)
);
create unique index document_category_name on document_category (tenant_id, lower(name));

create table document (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  employee_id uuid references employee(id),
  category_id uuid not null references document_category(id),
  file_name text not null check (length(file_name) between 1 and 120),
  storage_key text not null unique,
  sha256 text check (sha256 ~ '^[a-f0-9]{64}$'),
  mime text,
  size_bytes int not null check (size_bytes > 0 and size_bytes <= 10485760),
  status text not null check (status in ('QUARANTINED','SCANNING','AVAILABLE','REJECTED','REPLACED','ARCHIVED')),
  reject_reason text,
  expires_on date,
  published boolean not null default false,
  replaces_id uuid references document(id),
  uploaded_by uuid not null,
  version int not null default 1,
  created_at timestamptz not null default now()
);
create unique index document_no_dup on document (tenant_id, coalesce(employee_id, '00000000-0000-0000-0000-000000000000'::uuid), category_id, sha256) where status = 'AVAILABLE';
create index document_expiry on document (tenant_id, expires_on) where status = 'AVAILABLE';

-- ---------- contratos (cadeia de versões imutável) ----------
create table contract (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  employee_id uuid not null references employee(id),
  contract_type text not null check (contract_type in ('Prazo certo','Prazo incerto','Prazo indeterminado','Estágio','Prestação de serviços')),
  start_date date not null,
  end_date date,
  status text not null check (status in ('DRAFT','PENDING_REVIEW','ACTIVE','SUPERSEDED','TERMINATED','EXPIRED','ARCHIVED')),
  version_no int not null default 1,
  prior_version_id uuid unique references contract(id),
  change_reason text,
  document_id uuid references document(id),
  published boolean not null default false,
  terminated_on date,
  created_by uuid not null,
  version int not null default 1,
  created_at timestamptz not null default now(),
  check (end_date is null or end_date >= start_date),
  check (prior_version_id is null or length(change_reason) >= 3),
  check ((contract_type = 'Prazo indeterminado') = (end_date is null) or contract_type in ('Prazo incerto','Prestação de serviços'))
);
create unique index contract_one_active on contract (tenant_id, employee_id) where status = 'ACTIVE';
create index contract_expiry on contract (tenant_id, end_date) where status = 'ACTIVE';

-- termos de um contrato fora de DRAFT nunca mudam; versões nunca são apagadas
create function contract_immutable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'contracts are never deleted'; end if;
  if old.status <> 'DRAFT' and (new.contract_type, new.start_date, new.end_date, new.prior_version_id, new.employee_id, new.document_id)
       is distinct from (old.contract_type, old.start_date, old.end_date, old.prior_version_id, old.employee_id, old.document_id)
  then raise exception 'contract terms are immutable after DRAFT: create a new version' using errcode = '23514'; end if;
  return new;
end $$;
create trigger contract_no_rewrite before update or delete on contract for each row execute function contract_immutable();

-- alertas de expiração idempotentes (um por limiar)
create table expiry_alert_sent (
  tenant_id uuid not null references tenant(id),
  subject_type text not null check (subject_type in ('contract','document')),
  subject_id uuid not null,
  threshold int not null,
  sent_at timestamptz not null default now(),
  primary key (subject_type, subject_id, threshold)
);

do $$
declare t text;
begin
  foreach t in array array['tenant_setting','document_category','document','contract','expiry_alert_sent'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

-- job diário percorre organizações activas (só ids)
create function tenant_ids_for_jobs() returns setof uuid language sql stable security definer set search_path = public as $$
  select id from tenant where status <> 'BLOCKED' $$;
create function document_tenant_of(p_id uuid) returns uuid language sql stable security definer set search_path = public as $$
  select tenant_id from document where id = p_id $$;
do $$ begin execute format('create policy owner_lookup on document for select to %I using (true)', current_user); end $$;
revoke all on function tenant_ids_for_jobs(), document_tenant_of(uuid) from public;

insert into permission (code, description) values ('document.read_restricted', 'Ver documentos altamente restritos')
on conflict (code) do update set description = excluded.description;
insert into role_permission (tenant_id, role_id, permission_code, scope)
select r.tenant_id, r.id, 'document.read_restricted', 'tenant' from role r where r.key = 'hr_medical' on conflict do nothing;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant select, insert, update on tenant_setting, document_category, document, contract to tx_app;
    grant select, insert on expiry_alert_sent to tx_app;
    grant execute on function tenant_ids_for_jobs(), document_tenant_of(uuid) to tx_app;
  end if;
end $$;
