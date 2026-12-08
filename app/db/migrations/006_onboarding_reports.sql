-- E4: assistente de onboarding, convites, snapshot de configuração, exportações de relatórios

alter table tenant
  add column trade_name text check (length(trade_name) <= 200),
  add column nuit text check (nuit ~ '^[0-9]{5,15}$'),
  add column sector text check (length(sector) <= 120),
  add column employee_band text check (employee_band in ('1-4','5-10','11-25','26-50','51+')),
  add column province text check (length(province) <= 80),
  add column city text check (length(city) <= 120),
  add column address text check (length(address) <= 300),
  add column phone text check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  add column email citext check (length(email) <= 254),
  add column nuit_rule text not null default '^[0-9]{9}$',
  add column activated_at timestamptz;

-- progresso por passo: retoma em qualquer dispositivo
create table onboarding_step (
  tenant_id uuid not null references tenant(id),
  step int not null check (step between 1 and 8),
  status text not null default 'PENDING' check (status in ('PENDING','SAVED','SKIPPED_DEFAULT')),
  data jsonb not null default '{}',
  saved_by uuid references app_user(id),
  saved_at timestamptz,
  version int not null default 0,
  primary key (tenant_id, step)
);

create table invitation (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  email citext not null check (length(email) <= 254),
  full_name text not null check (length(full_name) between 2 and 160),
  role_keys text[] not null check (cardinality(role_keys) between 1 and 6),
  employee_id uuid references employee(id),
  token_hash bytea not null unique,
  token_enc text,                       -- cifrado (FieldCipher) só até o email sair; depois null
  email_status text not null default 'PENDING' check (email_status in ('PENDING','SENT','FAILED')),
  status text not null default 'SENT' check (status in ('SENT','ACCEPTED','EXPIRED','REVOKED')),
  expires_at timestamptz not null,
  resend_count int not null default 0 check (resend_count between 0 and 3),
  invited_by uuid not null references app_user(id),
  accepted_user_id uuid references app_user(id),
  idempotency_key text,
  version int not null default 1,
  created_at timestamptz not null default now(),
  unique (tenant_id, idempotency_key)
);
create unique index invitation_one_live on invitation (tenant_id, email) where status = 'SENT';

-- snapshot imutável da configuração no momento da activação
create table config_snapshot (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  data jsonb not null,
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  created_by uuid not null references app_user(id),
  created_at timestamptz not null default now()
);
create function snapshot_append_only() returns trigger language plpgsql as $$
begin raise exception 'config snapshots are append-only'; end $$;
create trigger config_snapshot_no_rewrite before update or delete on config_snapshot for each row execute function snapshot_append_only();

create table report_export (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  type text not null check (type in ('employees','leave','absences','contracts')),
  params jsonb not null default '{}',
  scope text not null check (scope in ('tenant','team')),
  scope_employee_ids uuid[],            -- congelado no pedido quando scope = team
  status text not null default 'QUEUED' check (status in ('QUEUED','RUNNING','READY','FAILED','EXPIRED')),
  storage_key text unique,
  row_count int,
  sha256 text,
  error text,
  attempts int not null default 0,
  requested_by uuid not null references app_user(id),
  idempotency_key text not null,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (tenant_id, requested_by, idempotency_key)
);
create index report_export_queue on report_export (status, created_at) where status in ('QUEUED','RUNNING');

do $$
declare t text;
begin
  foreach t in array array['onboarding_step','invitation','config_snapshot','report_export'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

-- aceitar convite sem sessão: devolve só o necessário para abrir a transacção no tenant certo
create function find_invitation(p_hash bytea) returns table (id uuid, tenant_id uuid) language sql stable security definer set search_path = public as $$
  select id, tenant_id from invitation where token_hash = p_hash $$;
create function report_tenant_of(p_id uuid) returns uuid language sql stable security definer set search_path = public as $$
  select tenant_id from report_export where id = p_id $$;
create function invitation_tenant_of(p_id uuid) returns uuid language sql stable security definer set search_path = public as $$
  select tenant_id from invitation where id = p_id $$;
-- aviso de possível duplicado sem revelar o outro tenant
create function nuit_in_use_elsewhere(p_nuit text, p_tenant uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from tenant where nuit = p_nuit and id <> p_tenant) $$;
do $$ begin
  execute format('create policy owner_lookup on invitation for select to %I using (true)', current_user);
  execute format('create policy owner_lookup on report_export for select to %I using (true)', current_user);
end $$;
revoke all on function find_invitation(bytea), report_tenant_of(uuid), invitation_tenant_of(uuid), nuit_in_use_elsewhere(text, uuid) from public;

insert into permission (code, description) values ('report.read_sensitive', 'Incluir dados sensíveis em relatórios (não atribuída por defeito)')
on conflict (code) do update set description = excluded.description;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant select, insert, update on onboarding_step, invitation, report_export to tx_app;
    grant select, insert on config_snapshot to tx_app;
    grant execute on function find_invitation(bytea), report_tenant_of(uuid), invitation_tenant_of(uuid), nuit_in_use_elsewhere(text, uuid) to tx_app;
  end if;
end $$;
