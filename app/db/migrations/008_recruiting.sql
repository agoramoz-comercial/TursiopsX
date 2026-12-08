-- E6-A: recrutamento (vagas, página pública, candidaturas com origem, scorecards com evidência)

-- endereço público da empresa: /carreiras/<public_slug>
alter table tenant add column public_slug text unique check (public_slug ~ '^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$');
-- retenção de candidatos não seleccionados (dias), definida pela empresa
alter table tenant add column candidate_retention_days int not null default 180 check (candidate_retention_days between 30 and 730);

-- categorias de documentos internas do sistema (ex.: CV de candidatos) não aparecem na gestão de documentos
alter table document_category add column system_key text check (system_key in ('candidate_cv'));
create unique index document_category_system on document_category (tenant_id, system_key) where system_key is not null;

create table job_opening (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  slug text not null check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,78}[a-z0-9])$'),
  title text not null check (length(title) between 3 and 120),
  org_unit_id uuid references org_unit(id),
  -- gestor que recruta: vê e avalia as candidaturas desta vaga (âmbito 'team')
  hiring_manager_employee_id uuid references employee(id),
  location text check (length(location) <= 120),
  contract_type text not null,
  description text not null check (length(description) between 20 and 8000),
  requirements text check (length(requirements) <= 4000),
  closes_on date,
  -- critérios fixados ANTES de abrir: [{key,label,weight}] (3–6)
  criteria jsonb not null default '[]',
  -- perguntas de triagem: [{key,label}] (0–3)
  questions jsonb not null default '[]',
  status text not null default 'DRAFT' check (status in ('DRAFT','OPEN','CLOSED')),
  opened_at timestamptz,
  closed_at timestamptz,
  created_by uuid not null references app_user(id),
  version int not null default 1,
  created_at timestamptz not null default now(),
  unique (tenant_id, slug)
);

create table candidate (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  full_name text not null check (length(full_name) between 2 and 160),
  email citext not null check (length(email) <= 254),
  phone text check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  consent_at timestamptz not null,
  consent_text_version text not null,
  erase_after date not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, email)
);

create table application (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  job_id uuid not null references job_opening(id),
  candidate_id uuid not null references candidate(id) on delete cascade,
  source text not null check (source in ('linkedin','site','whatsapp','facebook','email','referral','import','other')),
  answers jsonb not null default '{}',
  cv_document_id uuid references document(id),
  stage text not null default 'RECEIVED' check (stage in ('RECEIVED','SCREENING','INTERVIEW','OFFER','HIRED','REJECTED','WITHDRAWN')),
  rejection_reason text check (length(rejection_reason) <= 300),
  hired_employee_id uuid references employee(id),
  version int not null default 1,
  created_at timestamptz not null default now(),
  unique (job_id, candidate_id)
);
create index application_job_stage on application (tenant_id, job_id, stage);

-- histórico append-only (mudança de fase, nota)
create table application_event (
  id bigserial primary key,
  tenant_id uuid not null references tenant(id),
  application_id uuid not null references application(id) on delete cascade,
  kind text not null check (kind in ('received','stage','note','scorecard','cv')),
  from_stage text, to_stage text,
  note text check (length(note) <= 1000),
  actor_id uuid references app_user(id),
  created_at timestamptz not null default now()
);
create function application_event_append_only() returns trigger language plpgsql as $$
begin
  -- só a eliminação em cascata do candidato (retenção / pedido do titular) pode apagar
  if tg_op = 'DELETE' and not exists (select 1 from application where id = old.application_id) then return old; end if;
  raise exception 'application events are append-only';
end $$;
create trigger application_event_no_rewrite before update or delete on application_event for each row execute function application_event_append_only();

-- scorecard: um por avaliador e candidatura; cada nota com evidência
create table scorecard (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  application_id uuid not null references application(id) on delete cascade,
  reviewer_id uuid not null references app_user(id),
  -- {criterionKey: {score 1..5, evidence}}
  scores jsonb not null,
  recommendation text not null check (recommendation in ('advance','hold','reject')),
  weighted numeric(4,2) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (application_id, reviewer_id)
);

do $$
declare t text;
begin
  foreach t in array array['job_opening','candidate','application','application_event','scorecard'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

-- página pública: resolve o tenant por slug sem sessão, e só para vagas abertas
create function public_job_tenant(p_slug text) returns uuid language sql stable security definer set search_path = public as $$
  select id from tenant where public_slug = p_slug and status = 'ACTIVE' $$;
create function application_tenant_of(p_id uuid) returns uuid language sql stable security definer set search_path = public as $$
  select tenant_id from application where id = p_id $$;
-- retenção: apaga os CV (categoria de sistema) de candidatos eliminados; corre dentro do contexto do tenant
create function erase_candidate_documents(p_ids uuid[]) returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from document d using document_category c
   where d.id = any(p_ids) and c.id = d.category_id and c.system_key = 'candidate_cv' and d.tenant_id = app_tenant();
  get diagnostics n = row_count; return n;
end $$;
-- retenção: candidatos a apagar em todos os tenants (job diário)
create function tenant_ids_with_expired_candidates() returns setof uuid language sql stable security definer set search_path = public as $$
  select distinct tenant_id from candidate where erase_after < current_date $$;
do $$ begin
  execute format('create policy owner_lookup on application for select to %I using (true)', current_user);
  execute format('create policy owner_lookup on candidate for select to %I using (true)', current_user);
end $$;
revoke all on function erase_candidate_documents(uuid[]), public_job_tenant(text), application_tenant_of(uuid), tenant_ids_with_expired_candidates() from public;

insert into permission (code, description) values
  ('job.manage', 'Criar e publicar vagas, gerir candidaturas'),
  ('candidate.read', 'Ver candidatos e avaliar (scorecard)')
on conflict (code) do update set description = excluded.description;
insert into role_permission (tenant_id, role_id, permission_code, scope)
select r.tenant_id, r.id, g.perm, g.scope from role r
  join (values ('admin','job.manage','tenant'), ('admin','candidate.read','tenant'),
               ('hr','job.manage','tenant'), ('hr','candidate.read','tenant'),
               ('manager','candidate.read','team')) as g(role_key, perm, scope) on g.role_key = r.key
 where r.is_system
on conflict do nothing;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant select, insert, update on job_opening, application, scorecard to tx_app;
    grant select, insert, update, delete on candidate to tx_app;
    grant select, insert, delete on application_event to tx_app;
    grant usage on sequence application_event_id_seq to tx_app;
    grant update (public_slug, candidate_retention_days) on tenant to tx_app;
    grant execute on function erase_candidate_documents(uuid[]), public_job_tenant(text), application_tenant_of(uuid), tenant_ids_with_expired_candidates() to tx_app;
  end if;
end $$;
