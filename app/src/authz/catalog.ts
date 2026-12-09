/** Catálogo de permissões e perfis de sistema (docs/essential/05-PERMISSIONS.md). */
export type Scope = 'own' | 'team' | 'tenant';

export const PERMISSIONS = {
  'tenant.read': 'Ver dados da organização',
  'tenant.configure': 'Configurar a organização',
  'users.read': 'Ver utilizadores',
  'users.manage': 'Criar e desactivar utilizadores',
  'roles.manage': 'Atribuir funções e permissões',
  'audit.read': 'Consultar auditoria',
  // reservadas para E1–E3 (o catálogo existe desde E0 para os testes de cobertura)
  'employee.read': 'Ver colaboradores',
  'employee.read_sensitive': 'Ver dados sensíveis de colaboradores',
  'employee.manage': 'Criar e editar colaboradores',
  'leave.request': 'Pedir férias',
  'leave.approve': 'Aprovar férias',
  'absence.read_restricted': 'Ver justificativos altamente restritos',
  'contract.manage': 'Gerir contratos',
  'document.manage': 'Gerir documentos',
  'report.export': 'Exportar relatórios',
  'leave.configure': 'Configurar políticas, feriados e categorias',
  'leave.adjust': 'Ajustar saldos de férias',
  'absence.manage': 'Registar e decidir ausências',
  'absence.read_confidential': 'Ver justificativos confidenciais',
  'document.read_restricted': 'Ver documentos altamente restritos',
  'job.manage': 'Criar e publicar vagas, gerir candidaturas',
  'candidate.read': 'Ver candidatos e avaliar (scorecard)',
  'learning.manage': 'Gerir modelos e planos de integração',
  'process.manage': 'Gerir procedimentos de toda a organização e passagens de testemunho',
  'review.manage': 'Gerir ciclos de avaliação, calibração e contestações',
  'payroll.manage': 'Gerir fichas salariais e preparar processamentos',
  'payroll.approve': 'Aprovar e marcar processamentos como pagos',
  'report.read_sensitive': 'Incluir dados sensíveis em relatórios (não atribuída por defeito)',
} as const;
export type Permission = keyof typeof PERMISSIONS;

type RoleDef = { name: string; grants: Partial<Record<Permission, Scope>> };

export const SYSTEM_ROLES: Record<'admin' | 'hr' | 'hr_medical' | 'manager' | 'employee' | 'auditor', RoleDef> = {
  admin: { name: 'Administrador', grants: {
    'tenant.read': 'tenant', 'tenant.configure': 'tenant', 'users.read': 'tenant', 'users.manage': 'tenant',
    'roles.manage': 'tenant', 'audit.read': 'tenant', 'employee.read': 'tenant', 'employee.manage': 'tenant', 'leave.request': 'own',
    'leave.approve': 'tenant', 'report.export': 'tenant', 'leave.configure': 'tenant', 'job.manage': 'tenant', 'candidate.read': 'tenant', 'learning.manage': 'tenant', 'process.manage': 'tenant', 'review.manage': 'tenant', 'payroll.manage': 'tenant', 'payroll.approve': 'tenant' } },
  hr: { name: 'RH', grants: {
    'tenant.read': 'tenant', 'users.read': 'tenant', 'employee.read': 'tenant', 'employee.read_sensitive': 'tenant',
    'employee.manage': 'tenant', 'leave.request': 'own', 'leave.approve': 'tenant', 'contract.manage': 'tenant',
    'document.manage': 'tenant', 'report.export': 'tenant', 'leave.configure': 'tenant', 'leave.adjust': 'tenant', 'absence.manage': 'tenant', 'absence.read_confidential': 'tenant', 'job.manage': 'tenant', 'candidate.read': 'tenant', 'learning.manage': 'tenant', 'process.manage': 'tenant', 'review.manage': 'tenant', 'payroll.manage': 'tenant' } },
  hr_medical: { name: 'RH (dados de saúde)', grants: { 'absence.read_restricted': 'tenant', 'document.read_restricted': 'tenant' } },
  manager: { name: 'Gestor', grants: {
    'tenant.read': 'tenant', 'employee.read': 'team', 'leave.request': 'own', 'leave.approve': 'team', 'report.export': 'team', 'absence.manage': 'team', 'candidate.read': 'team' } },
  employee: { name: 'Colaborador', grants: { 'tenant.read': 'tenant', 'employee.read': 'own', 'leave.request': 'own' } },
  auditor: { name: 'Auditor', grants: { 'tenant.read': 'tenant', 'users.read': 'tenant', 'audit.read': 'tenant', 'employee.read': 'own' } },
};
export type RoleKey = keyof typeof SYSTEM_ROLES;
export const ROLE_KEYS = Object.keys(SYSTEM_ROLES) as RoleKey[];
