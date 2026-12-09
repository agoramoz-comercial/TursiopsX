# 08 · Arquitectura

## ADR-001 — Monólito modular
**Contexto:** equipa pequena, domínio ainda a estabilizar, clientes de 5–50 colaboradores, exigência alta de consistência (saldos, auditoria).
**Decisão:** um único serviço com módulos de fronteira clara (`identity`, `tenancy`, `people`, `time`, `contracts`, `documents`, `notifications`, `audit`, `reporting`), uma base PostgreSQL com RLS, fila de trabalhos para tarefas assíncronas.
**Alternativas rejeitadas:** microserviços (custo operacional e consistência distribuída prematuros); BaaS puro (RLS e auditoria difíceis de garantir com regras complexas).
**Consequências:** deploy simples, transacções ACID entre módulos; módulos comunicam por interfaces internas e eventos de domínio, permitindo extracção futura.

## Componentes
```
[Browser SPA] ──HTTPS──> [API / monólito modular] ──> [PostgreSQL + RLS]
                               │                  └─> [Object storage: quarentena | privado]
                               ├─> [Fila de trabalhos] ─> notificações, exportações, antimalware, alertas
                               └─> [IdP OIDC + MFA]   [KMS]   [Email transaccional]
Observabilidade: OpenTelemetry → logs/métricas/traces; alertas de erro e segurança
```

## Stack (critérios, não marcas fixas)
- Backend tipado (TypeScript/NestJS ou Python/Django) — escolha pela competência da equipa.
- Frontend SPA acessível, mobile-first, reutilizando tokens do site.
- Fornecedor cloud com região/localização de dados aceite pelo jurista ([09](09-PRIVACY-LABOUR.md)), backups cifrados, KMS, SLA documentado.

## Operação
| Item | Alvo inicial |
|---|---|
| RPO / RTO | 24 h / 8 h (rever com pilotos) |
| Backups | diários cifrados, retenção 30 d, restauro testado trimestralmente |
| Ambientes | dev, staging (dados sintéticos), produção |
| Deploy | CI/CD com gates de segurança, migrações reversíveis |
| Feriados | tabela configurável por tenant e ano (nunca codificados) |
| Notificações | fila com retries exponenciais, DLQ, preferências por utilizador |

## ADR-002 — Stack do E0
**Decisão:** Node 22 + TypeScript (strict) + Fastify 5 + PostgreSQL 16 + zod, sem ORM (SQL parametrizado), testes de integração Vitest contra Postgres real.
**Razões:** uma só linguagem com o protótipo; Fastify tem hooks para impor política por rota; RLS exige controlo fino de transacções que um ORM esconderia.
**Consequência:** o código vive em `app/` neste repositório; o site estático continua sem build e o deploy exclui `app/`.
