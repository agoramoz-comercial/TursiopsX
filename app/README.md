# Tursiops X Essential — aplicação (E0 Fundação · E1 Pessoas)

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

Pedidos de escrita exigem o cabeçalho `X-TX-Request: 1` (CSRF, junto com cookie `SameSite=Strict`).

## Limitações conhecidas (próximas iterações)
- Rate limit em memória → Redis/WAF antes de multi-instância.
- `mfa_secret` em texto na BD → migrar para `FieldCipher` (já usado nos dados sensíveis) e chave no KMS.
- Criação de utilizador com palavra-passe inicial → substituir por convite com link único (E4-1, passo 8).
- Verificação de email no signup → requer fornecedor de email transaccional.
