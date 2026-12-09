# Tursiops X Essential — aplicação (E0 Fundação · E1 Pessoas · E2 Férias e ausências)

Código do produto SaaS. Vive em `app/` e **não** faz parte do site estático (excluído do deploy via `.vercelignore`).
Especificação: [`docs/essential/`](../docs/essential/README.md).

## O que o E0 entrega
| História | Estado | Onde |
|---|---|---|
| E0-1 Multiempresa + RLS | ✅ | `db/migrations/001_foundation.sql` — `FORCE RLS` em todas as tabelas de negócio; `app.tenant_id` por transacção (`src/db.ts`) |
| E0-2 Identidade, sessões, MFA | ✅ (local, OIDC-ready) | scrypt (OWASP), TOTP RFC 6238 com anti-replay, sessões opacas com hash, inactividade 30 min, rotação após MFA, bloqueio após 5 falhas, re-autenticação para acções sensíveis |
| E0-3 RBAC + escopo, default deny, testes IDOR | ✅ | `src/authz/`, `src/http/policy.ts` — rota sem política **não arranca**; cross-tenant → 404 + `security_event` |
| E0-4 Auditoria append-only | ✅ | triggers bloqueiam UPDATE/DELETE/TRUNCATE; hash SHA-256 encadeado por tenant; `GET /v1/audit/verify` |
| E0-6 CI com SAST, SCA, secrets, SBOM | ✅ | `.github/workflows/app-ci.yml` |
| E0-5 Design system da app | ⏭ E4 (reutiliza tokens do protótipo) | — |
| E0-7 Observabilidade | 🟡 parcial | logs estruturados com redacção, `x-request-id`; OpenTelemetry na escolha do fornecedor cloud |

## O que o E1 entrega
| História | Estado | Notas |
|---|---|---|
| E1-1 Estrutura sem ciclos | ✅ | trigger com CTE recursiva; nomes únicos sem distinção de maiúsculas; controlo de versão (409 `stale`) |
| E1-2 Criar colaborador | ✅ | validação zod (datas reais, NUIT 9 dígitos, E.164); `Idempotency-Key`; estado `DRAFT` se a admissão for futura |
| E1-3 Histórico efectivo | ✅ | `employment_record` com `EXCLUDE` (sem sobreposição de períodos); o passado nunca é reescrito; bloqueio de ciclo de chefias |
| E1-4 Importação CSV | ✅ | validar → relatório → confirmar; **tudo ou nada**; idempotente por SHA-256; cria unidades em falta (aviso); recusa fórmulas |
| E1-5 Perfil, completude, mascaramento | ✅ | NUIT/BI/contacto de emergência cifrados AES-256-GCM (AAD = tenant+campo); NUIT mascarado; revelar exige `employee.read_sensitive` e é auditado |
| E1-6 Portal do colaborador | ✅ (API) | o próprio altera só telefone e contacto de emergência |

Escopos de leitura: RH/Admin = organização · Gestor = equipa directa e indirecta (vista reduzida, sem dados sensíveis) · Colaborador = o próprio. Cessação (`TERMINATED`) desactiva o utilizador ligado e revoga sessões.

## O que o E2 entrega
| História | Estado | Notas |
|---|---|---|
| E2-1 Políticas versionadas + feriados | ✅ | regras validadas (zod, `strict`); versões imutáveis na BD (trigger); feriados por organização; aviso "não valida conformidade legal" |
| E2-2 Saldos no servidor | ✅ | atribuído / ajustado / usado / reservado com `SELECT … FOR UPDATE`; ajustes só pelo RH, com motivo e histórico; ninguém ajusta o próprio saldo |
| E2-3 Pedido e aprovação | ✅ | `Idempotency-Key` obrigatório; sobreposição impedida pela BD (`EXCLUDE … WHERE status vivo`); antecedência, máximo consecutivo, meio dia, ano cruzado; motivo obrigatório para rejeitar/devolver; **ninguém decide o próprio pedido**; aprovador sem conta → escala para RH; cancelamento de férias aprovadas exige decisão e devolve dias |
| E2-4 Delegação | ✅ | até 90 dias, revogável, auditada; o delegado vê e decide a equipa do delegante só no período |
| E2-5 Ausências e confidencialidade | ✅ | categorias interno / confidencial / altamente restrito; justificativo cifrado; gestor vê apenas "Ausência" + estado; altamente restrito só com perfil `hr_medical`; acesso ao justificativo auditado sem conteúdo clínico na auditoria |
| E2-6 Calendário da equipa | ✅ | escopo por função; colegas vêem apenas "Ausente"; feriados incluídos; máx. 62 dias |
| E2-7 Notificações | ✅ | in-app + email via outbox; preferências por tipo; retries 30s·2ⁿ; DLQ após 5 tentativas; recuperação de envios presos; textos sem dados sensíveis |

## O que o E3 entrega
| História | Estado | Notas |
|---|---|---|
| E3-1 Pipeline de upload | ✅ | quarentena → extensão permitida (pdf, png, jpg, docx) → tipo real por assinatura mágica (tem de coincidir com a extensão) → antivírus (política de conteúdo + ClamAV `INSTREAM`, falha fechada) → SHA-256 → duplicados → promoção para armazenamento privado; qualquer falha → `REJECTED` com motivo e ficheiro apagado; máx. 10 MB; substituição liga versões (`REPLACED`) |
| E3-2 Categorias e permissões | ✅ | classificação interno / confidencial / altamente restrito; visibilidade para colaborador e gestor por categoria (gestor só em categorias internas); altamente restrito exige `document.read_restricted` (perfil `hr_medical`); documento invisível → 404 |
| E3-3 Contratos versionados | ✅ | `DRAFT` editável; após activação os termos são imutáveis (trigger na BD); nova versão exige motivo, a anterior passa a `SUPERSEDED` e fica ligada; um único contrato `ACTIVE` por colaborador (índice único); histórico completo |
| E3-4 Alertas de expiração | ✅ | limiares 90/60/30/7 configuráveis por organização; job diário idempotente (`expiry_alert_sent`); notifica RH e gestor; contratos vencidos passam a `EXPIRED` com auditoria; documentos usam os limiares da categoria |
| E3-5 URLs assinadas e pré-visualização isolada | ✅ | HMAC (chave derivada por HKDF), validade 5 min, emissão auditada; o link deixa de funcionar se o utilizador for desactivado; resposta com CSP `sandbox`, `default-src 'none'`, CORP e `no-store` |

## O que o E4 entrega (só API; a interface web fica para um épico próprio)
| História | Estado | Notas |
|---|---|---|
| E4-1 Assistente de onboarding com retoma | ✅ | 8 passos guardados por organização (retoma em qualquer dispositivo); `If-Match` com versão do passo (409 `stale`); passos 1, 2, 4 obrigatórios, 3 e 5–8 podem usar valores sugeridos; NUIT por regra configurável e aviso de possível duplicado sem revelar a outra organização; activação exige MFA + re-autenticação < 10 min + checklist completa → snapshot imutável (trigger append-only, SHA-256) e `tenant.activated` auditado |
| E4-1 Convites (passo 8) | ✅ | token aleatório de 256 bits, só o hash na BD (cópia cifrada até o email sair); expira em 7 dias; até 3 reenvios, cada um invalida o link anterior; revogação; aceitação pública com rate limit e resposta genérica (sem enumeração); liga o colaborador à nova conta |
| E4-2 Dashboards por função | ✅ | organização (RH/Admin), equipa (gestor: só contagens, sem categorias de ausência) e pessoal (saldo, próximas férias, contrato publicado); blocos dependem das permissões |
| E4-3 Relatórios + exportação assíncrona | ✅ | colaboradores, férias, ausências, contratos; `Idempotency-Key`; escopo e visibilidade congelados no pedido; colunas em whitelist (NUIT, BI, NIB, salário e justificativos nunca saem); ausências não autorizadas aparecem como "Ausência"; CSV com BOM, `;` e neutralização de fórmulas; link assinado de 5 min; ficheiro apagado após 24 h; pedido/geração/link/download auditados |
| E4-4 Estados vazios e ajuda contextual | ✅ | `emptyState` em cada bloco do dashboard e resumo; `GET /v1/help?screen=` com textos pt-MZ, aviso fixo da política de férias e aviso de independência do Governo |

## O que o E5 entrega (hardening e piloto)
| História | Estado | Notas |
|---|---|---|
| E5-1 Segurança | ✅ código / ⏳ pentest | `mfa_secret` cifrado com `FieldCipher` (migração preguiçosa do valor antigo); inactividade de 15 min para administradores; cabeçalhos `Permissions-Policy` e COOP; limpeza diária de ficheiros órfãos; `test/security.test.ts` (IDOR entre organizações em todas as rotas `:id`, CSRF em todas as escritas, cookies, erros sem detalhe interno, enumeração, RLS, cadeia de auditoria); checklist em `docs/essential/10-ASVS-CHECKLIST.md`; âmbito do pentest em `11-PENTEST-SCOPE.md` |
| E5-2 Carga | ✅ | `scripts/load/seed.ts` + `run.ts`: 50 organizações × 100 colaboradores; resultados reais em `docs/essential/12-LOAD-TEST.md`; índices em `007_hardening.sql`; `DB_POOL_MAX` |
| E5-3 Backup e restauro | ✅ dev | `scripts/ops/backup.ts backup|restore|verify` (pg_dump, ficheiros, manifesto SHA-256, cifra age opcional); `test/backup.test.ts`; runbook `docs/runbooks/BACKUP-RESTORE.md` |
| E5-4 Jurídico | ⏳ | pacote em `docs/legal/REVIEW-PACK.md` (perguntas e rascunhos), por enviar a um jurista moçambicano |
| E5-5 Piloto | ✅ plano / ⏳ empresas | `GET /v1/admin/pilot-metrics` (só agregados); `docs/pilot/` (plano com gates, formação); `docs/runbooks/` (incidentes, onboarding, recuperação de conta, deploy) |

## O que o E6 entrega (recrutamento, integração, avaliação justa)
Detalhe em `docs/essential/13-RECRUITING-DEVELOPMENT.md`. Migrações 008–011.

| Peça | Estado | O que contém |
|---|---|---|
| A Recrutamento | ✅ | `/v1/jobs`, `/v1/applications`, página pública `/carreiras/<empresa>/<vaga>`, partilha no LinkedIn com `?src=linkedin` (**partilha mais link, não é API**), importação CSV, retenção e eliminação de candidatos; `test/recruiting.test.ts` |
| B Integração | ✅ | `/v1/learning-templates`, `/v1/learning-plans`, `/v1/me/learning-plan`; ecrãs "O meu plano" e "Integração"; `test/learning.test.ts` |
| D Conhecimento | ✅ | `/v1/processes` (versões), `/v1/handovers`; a cessação fica bloqueada sem passagem; `test/knowledge.test.ts` |
| C Avaliação justa | ✅ | `/v1/review-cycles`, `/v1/reviews` (notas, calibração, aceitar, contestar, decidir, sinais); ecrãs "Avaliações" e "Ciclos de avaliação"; `test/development.test.ts` |

## Interface web mínima (piloto)
HTML + JS sem build e sem dependências em `web/`, servido pelo próprio Fastify em `/app/` (mesmo domínio: cookie `__Host-`, CSRF e CSP `script-src 'self'` sem inline). Lista fechada de ficheiros lida no arranque (sem path traversal). Navegação por hash; todo o conteúdo dinâmico entra como texto (sem `innerHTML`).
| Bloco | Ecrãs |
|---|---|
| Entrada | entrar, código MFA, criar conta de empresa, aceitar convite (`/aceitar-convite#token`, token nunca chega ao servidor nem fica no URL) |
| Colaborador | início (saldo, próximas férias, contrato), pedir férias com simulação de dias úteis, corrigir/cancelar, os meus documentos e contratos (link assinado de 5 min), a minha conta (MFA, notificações) |
| Gestor | aprovações (aprovar/devolver/rejeitar com motivo, cancelamentos), calendário mensal da equipa |
| RH/Admin | assistente de 8 passos + activação, colaboradores (lista, ficha, criar, importar CSV com relatório), convites, relatórios (resumo + exportação CSV) |

Acções sensíveis pedem a palavra-passe num diálogo (`reauth_required`) e repetem o pedido. Teste de fumo num browser real:
```bash
TEST_ADMIN_URL=postgres://postgres@localhost:5433/postgres npx tsx scripts/e2e/ui-smoke.ts /tmp/capturas
```
Percorre registo → MFA → 8 passos → activação → convites → pedido de férias (telemóvel 390 px) → aprovação → exportação, e falha com erros de JS, violações de CSP ou respostas 5xx. `test/web.test.ts` cobre CSP, ETag, traversal e 404.

## Arquitectura
Monólito modular (ADR-001). Node 22 + TypeScript + Fastify 5 + PostgreSQL 16 + zod. Sem ORM: SQL parametrizado.

Duas roles de base de dados:
- `tx_owner`: dona das tabelas, só para migrações e para 5 funções `SECURITY DEFINER` estreitas (signup, login, sessão).
- `tx_app`: runtime, `NOBYPASSRLS`, não-dona. Sem `app.tenant_id` não vê **nenhuma** linha.

## Correr localmente
```bash
cp .env.example .env            # preencher; criar roles com db/bootstrap-roles.sql
npm ci
npm run migrate
npm run dev
```

Testes de integração (precisam de um Postgres descartável com superutilizador):
```bash
TEST_ADMIN_URL=postgres://postgres:...@localhost:5432/postgres npm test
```

## API (v1)
| Método | Rota | Política |
|---|---|---|
| POST | `/v1/signup` | pública, rate limit; resposta igual se o email existir |
| POST | `/v1/auth/login` | pública, rate limit IP+email, bloqueio |
| POST | `/v1/auth/mfa/setup` · `/enable` · `/verify` | sessão |
| POST | `/v1/auth/reauth` · `/logout` | sessão |
| GET | `/v1/me` | sessão |
| GET | `/v1/users` | `users.read` |
| GET | `/v1/users/:id` | próprio ou `users.read` |
| POST | `/v1/users` | `users.manage` + MFA |
| PUT | `/v1/users/:id/roles` | `roles.manage` + MFA + re-auth ≤10 min; protege último admin |
| POST | `/v1/users/:id/disable` | `users.manage` + MFA + re-auth; revoga sessões |
| GET | `/v1/audit` · `/v1/audit/verify` | `audit.read` |

| GET/POST | `/v1/org-units` · PATCH `/v1/org-units/:id` | `tenant.read` / `tenant.configure` + MFA |
| GET/POST | `/v1/employees` · GET/PATCH `/v1/employees/:id` | `employee.read` (por escopo) / `employee.manage` + MFA |
| GET | `/v1/employees/:id/history` | `employee.read` (por escopo) |
| POST | `/v1/employees/:id/assignments` · `/status` | `employee.manage` + MFA |
| GET/PATCH | `/v1/me/employee` | o próprio |
| POST | `/v1/employee-imports` · `/:id/confirm` | `employee.manage` + MFA |

| GET/POST | `/v1/leave/policy` · GET/PUT/DELETE `/v1/holidays[/:day]` | `tenant.read` / `leave.configure` + MFA |
| GET | `/v1/leave/balance` · POST `/v1/leave/balance/adjustments` | próprio ou escopo / `leave.adjust` + MFA |
| POST | `/v1/leave/quote` · `/v1/leave/requests` (Idempotency-Key) | `leave.request` |
| GET/PUT | `/v1/leave/requests[/:id]` · POST `/:id/decision` · `/:id/cancel` · `/:id/cancellation-decision` | por escopo / aprovador (nunca o próprio) |
| GET/POST | `/v1/leave/delegations` · POST `/:id/revoke` | `leave.approve` |
| GET/POST | `/v1/absence-categories` · `/v1/absences` · GET `/:id` · POST `/:id/proof` · `/:id/decision` | por relação e confidencialidade |
| GET | `/v1/calendar?from&to` | por escopo |
| GET/POST/PUT | `/v1/notifications` · `/:id/read` · `/v1/notification-preferences` | o próprio |
| GET/POST | `/v1/document-categories` | `document.manage` (MFA para criar) |
| POST | `/v1/documents?categoryId&employeeId&fileName&expiresOn&published` (corpo `application/octet-stream`) · `/v1/documents/:id/replace` | `document.manage` |
| GET | `/v1/documents` · `/v1/documents/:id` | por classificação e escopo |
| POST | `/v1/documents/:id/link` → GET `/v1/files/:token` | quem pode ver o documento |
| GET/POST/PATCH | `/v1/contracts` (`?expiringWithinDays`) · `/:id` · `/:id/history` | `contract.manage` / próprio publicado |
| POST | `/v1/contracts/:id/activate` · `/:id/versions` · `/:id/terminate` | `contract.manage` |
| GET/PUT | `/v1/settings/alerts` | Admin/RH |
| GET | `/v1/onboarding` · `/v1/onboarding/snapshots` | `tenant.configure` |
| PUT/POST | `/v1/onboarding/steps/:n` (`If-Match`) · `/:n/skip` | `tenant.configure` + MFA |
| POST | `/v1/onboarding/activate` | `tenant.configure` + MFA + re-autenticação |
| GET/POST | `/v1/invitations` (`Idempotency-Key`) · `/:id/resend` · `/:id/revoke` | `users.manage` + MFA |
| POST | `/v1/invitations/accept` | público (token) |
| GET | `/v1/dashboard` · `/v1/help?screen=` | autenticado (variante por permissões) |
| GET | `/v1/reports/:type/summary` | `report.export` (organização ou equipa) |
| GET/POST | `/v1/reports/exports` (`Idempotency-Key`) · `/:id` · `/:id/link` → GET `/v1/report-files/:token` | `report.export`, só quem pediu |

Pedidos de escrita exigem o cabeçalho `X-TX-Request: 1` (CSRF, junto com cookie `SameSite=Strict`).

## Limitações conhecidas (próximas iterações)
- E6: LinkedIn só com partilha mais link (N1) e CSV (N2); emails a candidatos pelo `logSender`; revisão jurídica das perguntas 10–14 por fazer.
- Interface web mínima: sem carregamento de documentos/contratos pelo RH, ausências, delegações, auditoria nem ajustes de saldo (continuam disponíveis na API). Sem QR code para o MFA (chave introduzida manualmente).
- Fonte Inter Tight vem do Google Fonts (CSP permite `fonts.googleapis.com`/`fonts.gstatic.com`); auto-alojar antes de produção.
- Emails de convite saem pelo `logSender` (não envia) até escolher o fornecedor de email transaccional; `PUBLIC_URL` define o link.
- Lembrete de onboarding parado há 48 h e métricas de abandono por passo: a acrescentar.
- `report.read_sensitive` existe mas não está ligada: nenhum relatório inclui dados sensíveis.
- Exportações limitadas a 50 000 linhas por ficheiro.
- Armazenamento local (`STORAGE_DIR`) → migrar para object storage (S3 ou equivalente) com cifra no servidor antes de produção.
- ClamAV é obrigatório em produção (`CLAMAV_HOST`); sem ele o servidor não arranca.
- Ficheiros devem ser servidos a partir de um domínio isolado (sem cookies) em produção.
- O estado "a expirar" é derivado (dias até ao fim), não guardado.
- Email: `logSender` não envia; ligar o fornecedor de email transaccional quando escolhido.
- Estado `COMPLETED` dos pedidos e ON_LEAVE do colaborador: job diário a acrescentar (os dados já permitem calculá-lo).
- Justificativos de ausência continuam como texto cifrado; ligá-los ao pipeline de documentos é a próxima iteração.
- Atribuição anual não é proporcional à data de admissão nem transita saldo entre ciclos: regra a definir com os pilotos.
- Rate limit em memória → Redis/WAF antes de multi-instância.
- `FIELD_KEY` (cifra de campos e MFA) ainda vem de variável de ambiente → KMS antes de produção.
- Pentest externo e revisão jurídica por fazer (gates do piloto).
- Reposição de MFA pelo Administrador (`mfa.reset`) a desenvolver.
- Criação de utilizador com palavra-passe inicial continua disponível para administradores; o caminho recomendado passa a ser o convite (E4).
- Verificação de email no signup → requer fornecedor de email transaccional.

## Payroll (Professional)

Migração `013_payroll.sql`, motor `src/payroll/engine.ts`, rotas `src/http/routes/payroll.ts`, testes `test/payroll.test.ts`.

- Ficha salarial `PUT/GET /v1/employees/:id/pay`: o NIB é cifrado e nunca é devolvido (só os últimos 4 dígitos). A auditoria não regista nem salário nem NIB.
- Processamento mensal `/v1/payroll-runs`: DRAFT → CALCULATED → SUBMITTED → APPROVED → PAID, com devolução (`/return`) de SUBMITTED para CALCULATED.
  - Separação de funções: `payroll.approve` só para o admin, e quem submeteu não aprova. A regra é aplicada na API e com `check` na BD.
  - Depois de aprovado, o processamento é imutável (triggers).
  - As regras usadas ficam guardadas em `payroll_run.rules`, para o processamento ser reprodutível.
- Exportações:
  - `bank.csv`, só para aprovadores, auditado e com neutralização de fórmulas;
  - `declarations`: folha de INSS (3% + 4%) e retenções de IRPS, com prazo no dia 10 do mês seguinte.
- Portal do colaborador: `GET /v1/me/payslips` e `/v1/me/payslips/:id`, que mostram só recibos aprovados ou pagos.
- Ecrãs: `web/js/views/payroll.js`. Em Empresa → Payroll há fichas salariais, processamentos, variáveis do mês, aprovação, ficheiro do banco e declarações. Em Eu → Os meus recibos, o recibo pode ser impresso.
- Tabela de IRPS (CIRPS art. 65-A) e taxas: **a validar com contabilista antes de uso em produção.**
