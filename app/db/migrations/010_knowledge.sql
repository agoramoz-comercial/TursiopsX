-- E6-D: conhecimento que fica — procedimentos "Como faço" (com dono e versões) e passagem de testemunho na saída

create table process_doc (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  title text not null check (length(title) between 3 and 140),
  purpose text check (length(purpose) <= 1000),
  -- [{text}] passo a passo
  steps jsonb not null check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) between 1 and 50),
  tools text check (length(tools) <= 1000),
  contacts text check (length(contacts) <= 1000),
  frequency text check (length(frequency) <= 120),
  expected_result text check (length(expected_result) <= 1000),
  owner_employee_id uuid not null references employee(id),
  org_unit_id uuid references org_unit(id),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','ARCHIVED')),
  version int not null default 1,
  updated_by uuid not null references app_user(id),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index process_doc_owner on process_doc (tenant_id, owner_employee_id) where status = 'ACTIVE';

-- histórico imutável: cada versão guardada por inteiro
create table process_doc_version (
  id bigserial primary key,
  tenant_id uuid not null references tenant(id),
  doc_id uuid not null references process_doc(id),
  version int not null,
  snapshot jsonb not null,
  change_note text check (length(change_note) <= 300),
  author_id uuid not null references app_user(id),
  created_at timestamptz not null default now(),
  unique (doc_id, version)
);
create function process_doc_version_append_only() returns trigger language plpgsql as $$
begin raise exception 'process_doc_version is append-only'; end $$;
create trigger process_doc_version_no_rewrite before update or delete on process_doc_version for each row execute function process_doc_version_append_only();

create table handover (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  employee_id uuid not null references employee(id),
  status text not null default 'OPEN' check (status in ('OPEN','DONE','WAIVED','CANCELLED')),
  opened_by uuid not null references app_user(id),
  opened_at timestamptz not null default now(),
  closed_by uuid references app_user(id),
  closed_at timestamptz,
  waiver_reason text check (length(waiver_reason) <= 500),
  version int not null default 1,
  check (status <> 'WAIVED' or length(coalesce(waiver_reason, '')) >= 10)
);
create unique index handover_one_open on handover (tenant_id, employee_id) where status = 'OPEN';

create table handover_item (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  handover_id uuid not null references handover(id),
  kind text not null check (kind in ('process','documents','tasks','access','other')),
  process_doc_id uuid references process_doc(id),
  title text not null check (length(title) between 3 and 200),
  new_owner_employee_id uuid references employee(id),
  status text not null default 'PENDING' check (status in ('PENDING','DONE')),
  note text check (length(note) <= 1000),
  done_by uuid references app_user(id),
  done_at timestamptz,
  check (kind <> 'process' or process_doc_id is not null),
  check (status <> 'DONE' or kind <> 'process' or new_owner_employee_id is not null)
);

do $$
declare t text;
begin
  foreach t in array array['process_doc','process_doc_version','handover','handover_item'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

create function process_doc_tenant_of(p_id uuid) returns uuid language sql stable security definer set search_path = public as $$
  select tenant_id from process_doc where id = p_id $$;
do $$ begin execute format('create policy owner_lookup on process_doc for select to %I using (true)', current_user); end $$;
revoke all on function process_doc_tenant_of(uuid) from public;

insert into permission (code, description) values ('process.manage', 'Gerir procedimentos de toda a organização e passagens de testemunho')
on conflict (code) do update set description = excluded.description;
insert into role_permission (tenant_id, role_id, permission_code, scope)
select r.tenant_id, r.id, g.perm, g.scope from role r
  join (values ('admin','process.manage','tenant'), ('hr','process.manage','tenant')) as g(role_key, perm, scope) on g.role_key = r.key
 where r.is_system
on conflict do nothing;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant select, insert, update on process_doc, handover, handover_item to tx_app;
    grant select, insert on process_doc_version to tx_app;
    grant usage on sequence process_doc_version_id_seq to tx_app;
    grant execute on function process_doc_tenant_of(uuid) to tx_app;
  end if;
end $$;
