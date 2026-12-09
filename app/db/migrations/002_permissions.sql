-- Catálogo de permissões (espelha src/authz/catalog.ts; teste garante sincronização).
insert into permission (code, description) values
  ('tenant.read', 'Ver dados da organização'),
  ('tenant.configure', 'Configurar a organização'),
  ('users.read', 'Ver utilizadores'),
  ('users.manage', 'Criar e desactivar utilizadores'),
  ('roles.manage', 'Atribuir funções e permissões'),
  ('audit.read', 'Consultar auditoria'),
  ('employee.read', 'Ver colaboradores'),
  ('employee.read_sensitive', 'Ver dados sensíveis de colaboradores'),
  ('employee.manage', 'Criar e editar colaboradores'),
  ('leave.request', 'Pedir férias'),
  ('leave.approve', 'Aprovar férias'),
  ('absence.read_restricted', 'Ver justificativos altamente restritos'),
  ('contract.manage', 'Gerir contratos'),
  ('document.manage', 'Gerir documentos'),
  ('report.export', 'Exportar relatórios')
on conflict (code) do update set description = excluded.description;
