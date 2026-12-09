-- E6-C: avaliação justa — critérios fixos, evidência, três vozes, calibração, contestação, registo imutável

create table review_cycle (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  name text not null check (length(name) between 3 and 120),
  period_start date not null,
  period_end date not null check (period_end > period_start),
  -- [{key,label,description}] escala 1–5; 3 = "cumpre"
  criteria jsonb not null default '[]',
  contest_days int not null default 10 check (contest_days between 5 and 30),
  status text not null default 'DRAFT' check (status in ('DRAFT','OPEN','CLOSED')),
  opened_at timestamptz,
  created_by uuid not null references app_user(id),
  version int not null default 1,
  created_at timestamptz not null default now()
);

create table review (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  cycle_id uuid not null references review_cycle(id),
  employee_id uuid not null references employee(id),
  supervisor_employee_id uuid not null references employee(id),
  reviewer_employee_id uuid not null references employee(id),
  status text not null default 'IN_PROGRESS' check (status in ('IN_PROGRESS','CALIBRATION','PUBLISHED','CONTESTED','FINAL')),
  final jsonb,
  calibration_note text check (length(calibration_note) <= 2000),
  calibrated_by uuid references app_user(id),
  published_at timestamptz,
  contest_deadline date,
  accepted_at timestamptz,
  version int not null default 1,
  created_at timestamptz not null default now(),
  unique (cycle_id, employee_id),
  -- três pessoas diferentes: o revisor independente não é a chefia nem o próprio
  check (supervisor_employee_id <> employee_id and reviewer_employee_id <> employee_id and reviewer_employee_id <> supervisor_employee_id)
);

-- cada voz submete uma vez; depois é imutável
create table review_rating (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  review_id uuid not null references review(id),
  voice text not null check (voice in ('self','supervisor','independent')),
  ratings jsonb not null,
  author_id uuid not null references app_user(id),
  submitted_at timestamptz not null default now(),
  unique (review_id, voice)
);
create function review_rating_immutable() returns trigger language plpgsql as $$
begin raise exception 'review ratings are immutable once submitted'; end $$;
create trigger review_rating_no_rewrite before update or delete on review_rating for each row execute function review_rating_immutable();

create table review_contest (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant(id),
  review_id uuid not null references review(id) unique,
  reason text not null check (length(reason) between 20 and 2000),
  opened_by uuid not null references app_user(id),
  opened_at timestamptz not null default now(),
  contest_reviewer_employee_id uuid references employee(id),
  decision text check (decision in ('upheld','changed')),
  decision_note text check (length(decision_note) <= 2000),
  previous_final jsonb,
  decided_by uuid references app_user(id),
  decided_at timestamptz
);

do $$
declare t text;
begin
  foreach t in array array['review_cycle','review','review_rating','review_contest'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = app_tenant()) with check (tenant_id = app_tenant())', t);
  end loop;
end $$;

create function review_tenant_of(p_id uuid) returns uuid language sql stable security definer set search_path = public as $$
  select tenant_id from review where id = p_id $$;
do $$ begin execute format('create policy owner_lookup on review for select to %I using (true)', current_user); end $$;
revoke all on function review_tenant_of(uuid) from public;

insert into permission (code, description) values ('review.manage', 'Gerir ciclos de avaliação, calibração e contestações')
on conflict (code) do update set description = excluded.description;
insert into role_permission (tenant_id, role_id, permission_code, scope)
select r.tenant_id, r.id, g.perm, g.scope from role r
  join (values ('admin','review.manage','tenant'), ('hr','review.manage','tenant')) as g(role_key, perm, scope) on g.role_key = r.key
 where r.is_system
on conflict do nothing;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant select, insert, update on review_cycle, review, review_contest to tx_app;
    grant select, insert on review_rating to tx_app;
    grant execute on function review_tenant_of(uuid) to tx_app;
  end if;
end $$;
