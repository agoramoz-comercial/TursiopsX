# 01 · PRD — Onboarding da empresa (Tursiops X Essential)

Formato A–T do prompt mestre. Versão 1.0 · rascunho.

## A. Objectivo
Levar uma pequena empresa de **"conta criada"** a **"operação pronta" (ACTIVE)** em < 30 min (excluindo limpeza dos dados de origem), sem assistência técnica.

## B. Personas
| Persona | Papel no onboarding |
|---|---|
| Proprietário / Administrador | Cria a conta, configura, activa. Dono dos dados. |
| Responsável de RH | Pode concluir passos 4–8 se convidado cedo. |
| Operador de suporte Tursiops | Só na importação assistida, com acesso temporário autorizado e auditado. |

## C. Job to Be Done
"Quando decido deixar o Excel e o WhatsApp, quero pôr a minha empresa a funcionar num sistema fiável numa tarde, para que a equipa comece a pedir férias e eu deixe de perder contratos."

## D. Pré-condições
- Visitante com email profissional acessível e telefone.
- Termos e Aviso de Privacidade publicados e versionados.
- Provedor de identidade configurado (MFA disponível).

## E. Fluxo clique a clique

### Passo 0 — Conta
1. "Começar configuração" → formulário: nome, email, telefone, empresa, n.º aproximado de colaboradores.
2. Aceita Termos + Aviso de Privacidade (versão registada).
3. "Criar espaço da empresa" → `Tenant(status=NOT_STARTED)` + utilizador PENDING_VERIFICATION.
4. Email "Confirmar conta" (link de uso único, expira 24 h) → define palavra-passe forte **ou** IdP aprovado.
5. Ecrã recomenda MFA (obrigatório antes de activar — ver passo 9). → Assistente (`IN_PROGRESS`).

### Passo 1 — Empresa
Campos: nome legal*, nome comercial, NUIT, sector*, n.º colaboradores*, província*, distrito/cidade*, morada, email institucional, telefone (E.164), logótipo (opcional), fuso (default `Africa/Maputo`), idioma (default pt-MZ).
Validações: nome legal obrigatório; NUIT por **regra configurável** (default 9 dígitos); email RFC; telefone E.164; aviso de possível duplicado (nome legal/NUIT iguais noutro tenant → revisão manual, sem revelar o outro tenant).
"Guardar e continuar".

### Passo 2 — Estrutura
Escolha: simples · departamentos · filiais + departamentos. Por unidade: nome*, código, responsável, unidade superior. Pré-visualização do organograma. **Regra:** sem auto-subordinação nem ciclos (validação no servidor).

### Passo 3 — Funções e permissões
Perfis prontos: Administrador, RH, Gestor, Colaborador. Duplicar/personalizar. **Bloqueios:** remover último administrador; permissão global por acidente (confirmação explícita); acesso a confidenciais por herança implícita.

### Passo 4 — Férias
Perguntas → `LeavePolicy` versionada: ciclo; atribuição anual/acumulada; aprovador; saldo insuficiente permitido?; antecedência mínima; substituto; meio dia; fins de semana; feriados; períodos de bloqueio; limite de acumulação; saldo negativo.
**Aviso fixo:** "A política é definida pela sua organização. O Tursiops X não valida conformidade legal."

### Passo 5 — Ausências
Categorias iniciais (editáveis): justificada, injustificada, doença, licença, assistência familiar, autorizada, outro. Por categoria: exige justificativo, quem regista, quem aprova, afecta férias, comentário obrigatório, visível ao gestor, **confidencialidade** (interno/confidencial/altamente restrito), retenção.

### Passo 6 — Colaboradores
A) manual (≤10) · B) CSV/Excel: modelo → upload → pré-validação (válidos/avisos/erros/duplicados) → corrigir no ecrã ou descarregar relatório → "Confirmar importação" (**idempotente**, chave = hash do ficheiro + tenant) → relatório final · C) assistida (canal seguro, acesso de suporte temporário, ficheiros temporários eliminados por política).
**Regra:** se houver erros impeditivos, **nenhum** registo inválido é importado.

### Passo 7 — Contratos e documentos
Categorias sugeridas com: obrigatório, validade, ver/carregar/substituir, aprovação, alerta (dias), classificação.

### Passo 8 — Convites
Seleccionar → função → email/telefone → pré-visualizar → enviar. Expiração configurável (default 7 dias), reenvio limitado (3). Estados: enviado, aberto, aceite, expirado, revogado.

### Passo 9 — Revisão e activação
Checklist (empresa, **MFA do administrador**, estrutura, política activa, categorias, colaboradores, contratos, permissões, convites, contacto de suporte). "Activar" → resumo → confirmação → snapshot de configuração → `AuditEvent(tenant.activated)` → notificações ligadas → dashboard.

## F. Wireframe textual (passo genérico)
```
┌ Tursiops X · Configuração ───────────── 4/9 ─┐
│ ▓▓▓▓▓▓▓▓░░░░░░░░  Férias                      │
│ Como funcionam as férias na sua empresa?      │
│ (●) Saldo anual  ( ) Acumulado                │
│ Antecedência mínima [ 7 ] dias                │
│ ⚠ Política definida pela organização.         │
│ [← Voltar]                [Guardar e continuar]│
└───────────────────────────────────────────────┘
```

## G. Estados
`NOT_STARTED → IN_PROGRESS → (DATA_REQUIRED ⇄ IN_PROGRESS) → READY_FOR_REVIEW → ACTIVATION_PENDING → ACTIVE`; `BLOCKED` a partir de qualquer estado (fraude/pagamento/segurança). Detalhe em [04](04-STATE-MACHINES.md#onboarding).

## H. Regras de negócio
1. Progresso guardado por passo (retoma em qualquer dispositivo).
2. Passos 1, 2, 4, 9 obrigatórios; 5–8 podem usar defaults.
3. ACTIVE exige: ≥1 admin com MFA, 1 política de férias válida, permissões aplicadas.
4. Toda a configuração activada gera snapshot imutável (para auditoria e rollback manual).

## I. Permissões
Só Administrador da organização (ou RH com permissão `tenant.configure` delegada). Suporte: nenhum acesso, excepto importação assistida com concessão temporária. Ver [05](05-PERMISSIONS.md).

## J. Dados mínimos
Tenant, User, Department, Role/Permission, LeavePolicy, AbsenceCategory, DocumentCategory, Employee (import), Invitation, ConfigSnapshot, AuditEvent. Ver [06](06-DATA-MODEL.md).

## K. API (contratos indicativos)
`POST /v1/tenants` · `PATCH /v1/tenants/{id}` · `PUT /v1/onboarding/steps/{n}` · `POST /v1/imports` (multipart, `Idempotency-Key`) · `POST /v1/imports/{id}:confirm` · `POST /v1/invitations` · `POST /v1/onboarding:activate` (exige re-autenticação recente).

## L. Notificações
Confirmação de conta; convite; importação concluída/falhada; activação; lembrete de onboarding parado 48 h.

## M. Auditoria
`tenant.created`, `onboarding.step_saved{n}`, `structure.changed`, `role.changed`, `policy.versioned`, `import.validated/confirmed`, `invitation.sent/revoked`, `tenant.activated` (com id do snapshot).

## N. Segurança
MFA obrigatório para admin antes de ACTIVE; rate limit no registo e convites; tokens de confirmação de uso único; upload de importação na pipeline de ficheiros ([07](07-SECURITY.md#ficheiros)); sem enumeração de emails/tenants.

## O. Erros
- Importação: "Encontrámos 7 linhas que precisam de correção. Nenhum registo inválido foi importado." [Corrigir no ecrã] [Descarregar relatório] [Cancelar].
- Ciclo na estrutura: "Uma unidade não pode depender de si própria."
- Conflito: "Este registo foi alterado por outro utilizador. Reveja a versão mais recente antes de continuar."

## P. Critérios de aceitação (Gherkin)
```gherkin
Cenário: Activação completa
  Dado um novo administrador com MFA activo
  Quando conclui todos os passos obrigatórios e clica "Activar"
  Então a organização fica ACTIVE
  E existe uma política de férias válida
  E existe pelo menos um administrador
  E as permissões foram aplicadas
  E o evento tenant.activated foi auditado com o snapshot

Cenário: Activação sem MFA
  Dado um administrador sem MFA
  Quando clica "Activar"
  Então a activação é bloqueada com indicação para activar MFA

Cenário: Importação com erros
  Dado um CSV com 40 linhas válidas e 7 inválidas
  Quando confirma a importação
  Então nenhum registo inválido é importado
  E é apresentado o relatório das 7 linhas

Cenário: Importação repetida
  Dado uma importação já confirmada
  Quando o mesmo ficheiro é confirmado de novo
  Então não são criados duplicados

Cenário: Isolamento multiempresa
  Dado um utilizador da Empresa A
  Quando consulta um identificador da Empresa B
  Então a API responde 404 sem confirmar existência
  E regista um evento de segurança
```

## Q. Testes
Funcionais (cada passo, retoma, defaults), importação (válido/inválido/duplicado/idempotência/timeout), segurança (cross-tenant, enumeração, CSRF, upload malicioso, re-auth na activação), usabilidade (RH conclui sem ajuda; mobile 360 px; teclado).

## R. Métricas
% contas que chegam a ACTIVE; mediana até ACTIVE; abandono por passo; % importação vs manual; erros de importação por linha.

## S. Dependências
IdP com MFA; email transaccional; armazenamento de objectos + antimalware; termos/privacidade revistos por jurista moçambicano.

## T. Definition of Done
Critérios P verdes em CI; testes de segurança Q sem críticos/altos; auditoria verificada; textos revistos (pt-MZ); acessível (WCAG 2.2 AA alvo); telemetria das métricas R activa; runbook de suporte da importação assistida.
