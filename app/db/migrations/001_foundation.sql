-- E0 · Fundação: multiempresa, identidade, RBAC, sessões, auditoria.
-- Executada pela role dona (tx_owner). A aplicação liga-se como tx_app (sem BYPASSRLS, não-dona).

create extension if not exists citext;

-- ---------- tenancy ----------
create table tenant (
  id uuid primary key default gen_random_uuid(),
  legal_name text not null check (length(legal_name) between 2 and 200),
  timezone text not null default 'Africa/Maputo',
  locale text not null default 'pt-MZ',
  status text not null default 'NOT_STARTED' check (status in
    ('NOT_STARTED','IN_PROGRESS','DATA_REQUIRED','READY_FOR_REVIEW','ACTIVATION_PENDING','ACTIVE','BLOCKED')),
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- identidade ----------
create table app_user (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  email citext not null,
  full_name text not null check (length(full_name) between 2 and 200),
  password_hash text not null,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','DISABLED')),
  mfa_secret text,                 -- base32; em produção cifrado via KMS (ver docs/essential/07)
  mfa_enabled boolean not null default false,
  mfa_last_step bigint,            -- anti-replay TOTP
  failed_logins int not null default 0,
  locked_until timestamptz,
  version int not null default 1,
  created_at timestamptz not null default now(),
  unique (tenant_id, email)
);
-- email é único globalmente no login (um utilizador = uma organização no Essential)
create unique index app_user_email_global on app_user (email);

-- ---------- RBAC ----------
create table permission (
  code text primary key,
  description text not null
);

create table role (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  key text not null,
  name text not null,
  is_system boolean not null default false,
  unique (tenant_id, key)
);

create table role_permission (
  tenant_id uuid not null references tenant(id),
  role_id uuid not null references role(id) on delete cascade,
  permission_code text not null references permission(code),
  scope text not null check (scope in ('own','team','tenant')),
  primary key (role_id, permission_code)
);

create table user_role (
  tenant_id uuid not null references tenant(id),
  user_id uuid not null references app_user(id) on delete cascade,
  role_id uuid not null references role(id) on delete cascade,
  primary key (user_id, role_id)
);

-- ---------- sessões ----------
create table session (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  user_id uuid not null references app_user(id) on delete cascade,
  token_hash bytea not null unique,      -- sha256 do token opaco; o token nunca é guardado
  mfa_verified boolean not null default false,
  authenticated_at timestamptz not null default now(),   -- para re-autenticação recente
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ip inet, user_agent text
);
create index session_by_user on session (user_id) where revoked_at is null;

-- ---------- auditoria append-only com hash encadeado ----------
create table audit_event (
  id bigserial primary key,
  tenant_id uuid not null references tenant(id),
  seq bigint not null,
  occurred_at timestamptz not null default now(),
  actor_id uuid,
  actor_type text not null check (actor_type in ('user','system','support')),
  action text not null,
  resource_type text not null,
  resource_id text,
  diff jsonb,
  ip inet,
  request_id text,
  prev_hash bytea,
  hash bytea not null,
  unique (tenant_id, seq)
);
create index audit_tenant_time on audit_event (tenant_id, occurred_at desc);

create function audit_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit_event is append-only'; end $$;
create trigger audit_no_update before update or delete on audit_event
  for each row execute function audit_immutable();
create trigger audit_no_truncate before truncate on audit_event
  for each statement execute function audit_immutable();

-- ---------- eventos de segurança (fora do tenant: inclui tentativas cross-tenant) ----------
create table security_event (
  id bigserial primary key,
  occurred_at timestamptz not null default now(),
  kind text not null,
  actor_tenant_id uuid,
  actor_user_id uuid,
  detail jsonb,
  ip inet,
  request_id text
);

-- ---------- Row-Level Security ----------
-- app.tenant_id é definido por transacção (set_config(..., true)). Sem ele, nada é visível.
create function app_tenant() returns uuid language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid $$;

do $$
declare t text;
begin
  foreach t in array array['app_user','role','role_permission','user_role','session','audit_event'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

alter table tenant enable row level security;
alter table tenant force row level security;
create policy tenant_self on tenant using (id = app_tenant()) with check (id = app_tenant());

-- A role dona (migrações + funções SECURITY DEFINER abaixo) tem políticas explícitas e estreitas.
-- A role da aplicação (tx_app) nunca é abrangida por estas políticas.
do $$ begin
  execute format('create policy owner_lookup on app_user for select to %I using (true)', current_user);
  execute format('create policy owner_lookup on session for select to %I using (true)', current_user);
  execute format('create policy owner_create on tenant for insert to %I with check (true)', current_user);
  execute format('create policy owner_read on tenant for select to %I using (true)', current_user);
end $$;

-- ---------- funções privilegiadas estreitas (SECURITY DEFINER) ----------
-- Necessárias antes de existir contexto de tenant: registo e procura por token/email.

-- Criação de organização: só cria tenant; o resto corre já com app.tenant_id definido.
create function create_tenant(p_legal_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  insert into tenant (legal_name, status) values (p_legal_name, 'IN_PROGRESS') returning id into v;
  return v;
end $$;

-- Login: devolve apenas o necessário para verificar a palavra-passe.
create function find_login(p_email citext)
returns table (user_id uuid, tenant_id uuid, password_hash text, status text, locked_until timestamptz, mfa_enabled boolean)
language sql stable security definer set search_path = public as $$
  select id, tenant_id, password_hash, status, locked_until, mfa_enabled from app_user where email = p_email $$;

-- Resolução de sessão por hash do token.
create function find_session(p_hash bytea)
returns table (session_id uuid, tenant_id uuid, user_id uuid, mfa_verified boolean,
               authenticated_at timestamptz, last_seen_at timestamptz, expires_at timestamptz, revoked_at timestamptz)
language sql stable security definer set search_path = public as $$
  select id, tenant_id, user_id, mfa_verified, authenticated_at, last_seen_at, expires_at, revoked_at
  from session where token_hash = p_hash $$;

create function email_taken(p_email citext) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_user where email = p_email) $$;

-- Tenant de um recurso, apenas para registar tentativa cross-tenant (não é devolvido ao cliente).
create function user_tenant_of(p_user uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select tenant_id from app_user where id = p_user $$;

-- ---------- privilégios ----------
revoke all on all tables in schema public from public;
revoke all on all functions in schema public from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant usage on schema public to tx_app;
    grant select, insert, update on tenant, app_user, role, role_permission, user_role, session to tx_app;
    grant delete on role_permission, user_role to tx_app;
    grant select on permission to tx_app;
    grant select, insert on audit_event, security_event to tx_app;
    grant usage on all sequences in schema public to tx_app;
    grant execute on function app_tenant(), create_tenant(text), find_login(citext), find_session(bytea),
      email_taken(citext), user_tenant_of(uuid) to tx_app;
  end if;
end $$;
