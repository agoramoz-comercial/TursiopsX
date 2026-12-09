# 04 · Máquinas de estado

Regra transversal: **toda a transição é executada no servidor**, verifica permissão + escopo + guarda, usa optimistic locking (`version`) e grava `AuditEvent` na mesma transacção.

## Onboarding
| De | Para | Actor | Guarda | Auditoria |
|---|---|---|---|---|
| NOT_STARTED | IN_PROGRESS | Admin | conta verificada | onboarding.started |
| IN_PROGRESS | DATA_REQUIRED | sistema | validação falhou | onboarding.data_required |
| DATA_REQUIRED | IN_PROGRESS | Admin | dados corrigidos | onboarding.step_saved |
| IN_PROGRESS | READY_FOR_REVIEW | sistema | passos obrigatórios completos | onboarding.ready |
| READY_FOR_REVIEW | ACTIVATION_PENDING | Admin | MFA + re-auth < 10 min | onboarding.activation_requested |
| ACTIVATION_PENDING | ACTIVE | sistema | snapshot gravado | tenant.activated |
| * | BLOCKED | segurança/plataforma | motivo obrigatório | tenant.blocked |

```mermaid
stateDiagram-v2
  [*] --> NOT_STARTED
  NOT_STARTED --> IN_PROGRESS
  IN_PROGRESS --> DATA_REQUIRED
  DATA_REQUIRED --> IN_PROGRESS
  IN_PROGRESS --> READY_FOR_REVIEW
  READY_FOR_REVIEW --> ACTIVATION_PENDING
  ACTIVATION_PENDING --> ACTIVE
  IN_PROGRESS --> BLOCKED
  ACTIVE --> BLOCKED
```

## Colaborador
| De | Para | Actor | Guarda |
|---|---|---|---|
| DRAFT | INVITED | RH | email válido |
| INVITED | ONBOARDING | Colaborador | convite aceite |
| DRAFT/ONBOARDING | ACTIVE | RH | dados mínimos + data de início ≤ hoje |
| ACTIVE | ON_LEAVE | sistema | férias aprovadas em curso |
| ON_LEAVE | ACTIVE | sistema | fim do período |
| ACTIVE | SUSPENDED | RH | motivo |
| SUSPENDED | ACTIVE | RH | motivo |
| ACTIVE | TERMINATION_PENDING | RH | data de saída futura |
| TERMINATION_PENDING | TERMINATED | sistema | data atingida; acessos revogados |
| TERMINATED | ARCHIVED | sistema | prazo de retenção |

Mudanças de função/departamento/gestor/salário **não alteram o estado**: criam `EmploymentRecord` com `effective_from`.

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> INVITED
  INVITED --> ONBOARDING
  DRAFT --> ACTIVE
  ONBOARDING --> ACTIVE
  ACTIVE --> ON_LEAVE
  ON_LEAVE --> ACTIVE
  ACTIVE --> SUSPENDED
  SUSPENDED --> ACTIVE
  ACTIVE --> TERMINATION_PENDING
  TERMINATION_PENDING --> TERMINATED
  TERMINATED --> ARCHIVED
```

## Pedido de férias
| De | Para | Actor | Guarda | Efeito no saldo |
|---|---|---|---|---|
| DRAFT | SUBMITTED | Colaborador | `Idempotency-Key`; dias > 0; sem sobreposição | reserva |
| SUBMITTED | PENDING_APPROVAL | sistema | aprovador resolvido | — |
| PENDING_APPROVAL | APPROVED | Aprovador | aprovador ≠ requerente; escopo | reservado → usado |
| PENDING_APPROVAL | REJECTED | Aprovador | motivo obrigatório | liberta reserva |
| PENDING_APPROVAL | RETURNED_FOR_CHANGES | Aprovador | comentário | mantém reserva |
| RETURNED_FOR_CHANGES | SUBMITTED | Colaborador | alterações | recalcula |
| SUBMITTED/PENDING | CANCELLED | Colaborador | antes da decisão | liberta |
| APPROVED | CANCELLATION_REQUESTED | Colaborador | antes do início | — |
| CANCELLATION_REQUESTED | CANCELLED | Aprovador | — | devolve dias |
| APPROVED | COMPLETED | sistema | fim do período | — |

Regras: rejeição/devolução sem motivo é bloqueada; decisão concorrente → 409 "alterado por outro utilizador"; ausência de aprovador → escala para RH.

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> SUBMITTED
  SUBMITTED --> PENDING_APPROVAL
  PENDING_APPROVAL --> APPROVED
  PENDING_APPROVAL --> REJECTED
  PENDING_APPROVAL --> RETURNED_FOR_CHANGES
  RETURNED_FOR_CHANGES --> SUBMITTED
  SUBMITTED --> CANCELLED
  PENDING_APPROVAL --> CANCELLED
  APPROVED --> CANCELLATION_REQUESTED
  CANCELLATION_REQUESTED --> CANCELLED
  APPROVED --> COMPLETED
```

## Ausência
`REPORTED → (JUSTIFICATION_REQUIRED →) UNDER_REVIEW → JUSTIFIED | UNJUSTIFIED → CLOSED`. `UNDER_REVIEW → RETURNED → UNDER_REVIEW`. Decisão por RH (ou gestor se a categoria o permitir); justificativos de categoria **altamente restrita** nunca visíveis ao gestor — vê apenas o estado.

```mermaid
stateDiagram-v2
  [*] --> REPORTED
  REPORTED --> JUSTIFICATION_REQUIRED
  REPORTED --> UNDER_REVIEW
  JUSTIFICATION_REQUIRED --> UNDER_REVIEW
  UNDER_REVIEW --> RETURNED
  RETURNED --> UNDER_REVIEW
  UNDER_REVIEW --> JUSTIFIED
  UNDER_REVIEW --> UNJUSTIFIED
  JUSTIFIED --> CLOSED
  UNJUSTIFIED --> CLOSED
```

## Contrato
`DRAFT → PENDING_REVIEW → ACTIVE → EXPIRING (janela de alerta) → EXPIRED | RENEWED | TERMINATED`; `ACTIVE → SUPERSEDED` quando nova versão é activada (motivo obrigatório, `prior_version_id`). Versões nunca são apagadas; `ARCHIVED` por retenção.

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> PENDING_REVIEW
  PENDING_REVIEW --> ACTIVE
  ACTIVE --> EXPIRING
  EXPIRING --> RENEWED
  EXPIRING --> EXPIRED
  ACTIVE --> SUPERSEDED
  ACTIVE --> TERMINATED
  EXPIRED --> ARCHIVED
  SUPERSEDED --> ARCHIVED
```

## Documento (pipeline)
`UPLOADED → QUARANTINED → SCANNING → (CLEAN → AVAILABLE) | REJECTED`; `AVAILABLE → EXPIRING → EXPIRED`; `AVAILABLE → REPLACED` (nova versão).

## Recrutamento, integração, conhecimento e avaliação (E6)
Detalhe e regras em `13-RECRUITING-DEVELOPMENT.md`.

| Objecto | Transições | Guardas |
|---|---|---|
| Vaga | `DRAFT → OPEN → CLOSED` | só abre com critérios de avaliação; candidaturas só com a vaga `OPEN` |
| Candidatura | `RECEIVED → SCREENING → INTERVIEW → OFFER → HIRED`; `REJECTED` ou `WITHDRAWN` a partir de qualquer fase aberta | `HIRED` cria a ficha e o convite; cada mudança fica num evento append-only |
| Plano de integração | `ACTIVE → COMPLETED \| CANCELLED` | um plano activo por colaborador; supervisor ≠ mentor ≠ colaborador; fica `COMPLETED` quando todas as tarefas estão confirmadas |
| Tarefa do plano | `TODO → SUBMITTED → CONFIRMED`; `SUBMITTED → REVISION → SUBMITTED` | quem confirma é o supervisor; o pedido de revisão exige um motivo |
| Procedimento | `ACTIVE → ARCHIVED` | cada edição cria uma versão append-only |
| Passagem de testemunho | `OPEN → DONE \| WAIVED \| CANCELLED` | abre com `TERMINATION_PENDING`; `DONE` exige um novo dono para cada procedimento; `WAIVED` exige um motivo (≥10 caracteres); `CANCELLED` se o colaborador voltar a `ACTIVE`; **`TERMINATED` fica bloqueado enquanto a passagem estiver `OPEN`** |
| Ciclo de avaliação | `DRAFT → OPEN → CLOSED` | os critérios só mudam em `DRAFT`; para abrir são precisos ≥3 critérios |
| Avaliação | `IN_PROGRESS → PUBLISHED` ou `IN_PROGRESS → CALIBRATION → PUBLISHED`; `PUBLISHED → FINAL` (aceite ou fim do prazo); `PUBLISHED → CONTESTED → FINAL` | três pessoas diferentes; nota ≠ 3 exige evidência; notas submetidas imutáveis; divergência ≥2 entre supervisor e revisor leva a `CALIBRATION`; o revisor da contestação não pode ser o supervisor |
