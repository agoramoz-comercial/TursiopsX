# Runbook · Deploy da aplicação (`app/`)

> A aplicação **nunca** é publicada com o site estático (`.vercelignore`). Precisa de Node 22, PostgreSQL 16, armazenamento de objectos e clamd.

## Variáveis obrigatórias
| Variável | Notas |
|---|---|
| `DATABASE_URL` | role `tx_app`: sem BYPASSRLS e não é dono das tabelas |
| `MIGRATE_DATABASE_URL` | role `tx_owner`; usada só no passo de migração |
| `FIELD_KEY` | 32 bytes em base64. Em produção vem do KMS e nunca fica no repositório nem no `.env` versionado |
| `NODE_ENV=production` | obriga `COOKIE_SECURE=true` e `CLAMAV_HOST` |
| `CLAMAV_HOST` / `CLAMAV_PORT` | antivírus dos uploads |
| `PUBLIC_URL` | URL HTTPS pública, usada nos links de convite |
| `STORAGE_DIR` | só em dev; em produção é armazenamento de objectos (pendente) |
| `DB_POOL_MAX` | por defeito 20; medido em 12-LOAD-TEST |

## Passos
1. Rever o CI: `npx tsc --noEmit`, `npx vitest run` (inclui `security.test.ts` e `backup.test.ts`) e `npm audit --omit=dev`, sem vulnerabilidades altas.
2. **Fazer backup antes da migração**, seguindo `BACKUP-RESTORE.md`.
3. Migrar: `MIGRATE_DATABASE_URL=… npx tsx scripts/migrate.ts`. As migrações só acrescentam; nunca se editam migrações já aplicadas.
4. Fazer o deploy da nova versão (rolling) e confirmar que `GET /health` devolve 200.
5. Smoke test com uma conta interna:
   - login com MFA;
   - `GET /v1/dashboard`;
   - `GET /v1/onboarding`.
6. Vigiar `security_event`, 5xx e latência durante 30 minutos.

## Rollback
- **Código:** voltar à imagem anterior. As migrações são aditivas e o código anterior continua compatível.
- **Dados:** só por restauro (`BACKUP-RESTORE.md`), com decisão S1 registada em `INCIDENT.md`.
