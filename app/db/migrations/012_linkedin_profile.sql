-- E7: PDF do perfil LinkedIn anexado à candidatura, com resumo extraído e confirmado pelo RH.
-- O resumo só organiza o texto enviado pelo candidato: não há pontuação nem decisão automática.
alter table application
  add column linkedin_document_id uuid references document(id),
  add column linkedin_status text check (linkedin_status in ('PARSED','UNRECOGNIZED')),
  add column linkedin_profile jsonb,
  add column linkedin_confirmed_at timestamptz,
  add column linkedin_confirmed_by uuid references app_user(id),
  add constraint application_linkedin_consistent check (
    (linkedin_document_id is null and linkedin_status is null and linkedin_profile is null and linkedin_confirmed_at is null)
    or (linkedin_document_id is not null and linkedin_status is not null
        and (linkedin_status = 'PARSED') = (linkedin_profile is not null)
        and (linkedin_confirmed_at is null or linkedin_status = 'PARSED'))
  );

alter table application_event drop constraint application_event_kind_check,
  add constraint application_event_kind_check check (kind in ('received','stage','note','scorecard','cv','linkedin'));
