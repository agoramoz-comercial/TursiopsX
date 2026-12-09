/**
 * Ajuda contextual e estados vazios (E4-4), em pt-MZ. Textos estáticos por ecrã (docs/essential/02-SCREEN-MAP.md).
 * Sem promessas legais: a política é sempre da organização.
 */
export const DISCLAIMER = 'A TursiopsX é uma empresa independente, não afiliada ao Governo de Moçambique.';
export const LEAVE_POLICY_NOTE = 'A política é definida pela sua organização. O Tursiops X não valida conformidade legal.';

export interface HelpEntry { title: string; body: string; steps?: string[]; emptyState?: string }

export const HELP: Record<string, HelpEntry> = {
  dashboard: { title: 'Início', body: 'Resumo do que precisa de atenção hoje: aprovações, ausências, contratos e documentos a expirar.', emptyState: 'Configure a empresa para ver indicadores.' },
  onboarding: { title: 'Configuração da empresa', body: 'Os passos 1, 2 e 4 são obrigatórios; os restantes podem usar valores sugeridos. O progresso fica guardado e pode continuar noutro dispositivo.',
    steps: ['Dados da empresa', 'Estrutura', 'Funções', 'Férias', 'Ausências', 'Colaboradores', 'Contratos e documentos', 'Convites', 'Revisão e activação'] },
  'onboarding.leave': { title: 'Política de férias', body: LEAVE_POLICY_NOTE },
  'onboarding.activate': { title: 'Activar a organização', body: 'Para activar precisa de verificação em dois passos e de confirmar a palavra-passe nos últimos 10 minutos. A configuração activada fica guardada num registo que não pode ser alterado.' },
  people: { title: 'Colaboradores', body: 'Lista de pessoas da organização. Os dados sensíveis (NUIT, contactos de emergência) só são visíveis a quem tem permissão.', emptyState: 'Ainda não há colaboradores. Adicione manualmente ou importe um ficheiro CSV.' },
  'people.import': { title: 'Importar colaboradores', body: 'Descarregue o modelo, preencha e carregue. Se houver erros, nenhum registo inválido é importado e recebe o relatório das linhas a corrigir.' },
  leave: { title: 'Férias', body: 'O saldo é calculado no servidor: atribuído + ajustado − usado − reservado. Pedidos pendentes reservam dias.', emptyState: 'Ainda não há pedidos de férias.' },
  approvals: { title: 'Aprovações', body: 'Ninguém aprova o próprio pedido. Rejeitar ou devolver exige motivo.', emptyState: 'Não tem aprovações pendentes.' },
  absences: { title: 'Ausências', body: 'Justificativos confidenciais e clínicos só são visíveis a perfis autorizados. O gestor vê apenas o estado.', emptyState: 'Sem ausências registadas.' },
  contracts: { title: 'Contratos', body: 'Depois de activado, um contrato não é alterado: crie uma nova versão com motivo. Os alertas de fim saem aos 90, 60, 30 e 7 dias (configurável).', emptyState: 'Ainda não há contratos.' },
  documents: { title: 'Documentos', body: 'Os ficheiros passam por verificação (tipo real e antivírus) antes de ficarem disponíveis. Links de acesso expiram em 5 minutos.', emptyState: 'Ainda não há documentos nesta categoria.' },
  reports: { title: 'Relatórios', body: 'As exportações são geradas em segundo plano, ficam disponíveis 24 horas e são registadas na auditoria. Dados sensíveis nunca são exportados.', emptyState: 'Ainda não há dados para este relatório no período escolhido.' },
  invitations: { title: 'Convites', body: 'Cada convite expira em 7 dias e pode ser reenviado até 3 vezes. O link anterior deixa de funcionar a cada reenvio.', emptyState: 'Ainda não enviou convites.' },
  audit: { title: 'Auditoria', body: 'Registo só de leitura e encadeado: qualquer alteração ao histórico é detectável.' },
};
