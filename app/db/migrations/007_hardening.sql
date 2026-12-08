-- E5: hardening

-- segredo TOTP cifrado (FieldCipher na aplicação); a coluna em texto é esvaziada na primeira leitura
alter table app_user add column mfa_secret_enc text;

-- sessão: indica se o utilizador é Administrador (inactividade máxima mais curta: 15 min)
drop function find_session(bytea);
create function find_session(p_hash bytea)
returns table (session_id uuid, tenant_id uuid, user_id uuid, mfa_verified boolean,
               authenticated_at timestamptz, last_seen_at timestamptz, expires_at timestamptz, revoked_at timestamptz, privileged boolean)
language sql stable security definer set search_path = public as $$
  select s.id, s.tenant_id, s.user_id, s.mfa_verified, s.authenticated_at, s.last_seen_at, s.expires_at, s.revoked_at,
         exists (select 1 from user_role ur join role r on r.id = ur.role_id where ur.user_id = s.user_id and r.key = 'admin')
  from session s where s.token_hash = p_hash $$;
revoke all on function find_session(bytea) from public;
do $$ begin
  execute format('create policy owner_session_roles on user_role for select to %I using (true)', current_user);
  execute format('create policy owner_session_roles on role for select to %I using (true)', current_user);
end $$;

-- limpeza de ficheiros órfãos: saber se uma chave de armazenamento ainda é referida (sem revelar a quem)
create function storage_key_in_use(p_key text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from document where storage_key = p_key)
      or exists (select 1 from report_export where storage_key = p_key and status = 'READY') $$;
revoke all on function storage_key_in_use(text) from public;

-- índices identificados no teste de carga
create index if not exists leave_request_approver on leave_request (tenant_id, approver_employee_id, status);
create index if not exists leave_request_emp on leave_request (tenant_id, employee_id, start_date);
create index if not exists absence_period on absence (tenant_id, start_date, end_date);
create index if not exists employment_current on employment_record (tenant_id, employee_id) where effective_to is null;
create index if not exists employment_manager on employment_record (tenant_id, manager_employee_id) where effective_to is null;
create index if not exists notification_unread on notification (user_id) where read_at is null;
create index if not exists session_user_live on session (user_id) where revoked_at is null;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'tx_app') then
    grant execute on function find_session(bytea), storage_key_in_use(text) to tx_app;
  end if;
end $$;
