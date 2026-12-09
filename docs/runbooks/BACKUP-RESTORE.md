# Runbook · Backup e restauro (E5-3)

Ferramenta: `app/scripts/ops/backup.ts`. Teste automatizado: `app/test/backup.test.ts`, que corre em cada CI.

## Objectivos (a confirmar com o alojamento escolhido)
| Métrica | Objectivo |
|---|---|
| RPO (dados perdidos no pior caso) | ≤ 24 h com o dump diário; ≤ 5 min com PITR/WAL do fornecedor gerido |
| RTO (tempo até voltar a funcionar) | ≤ 4 h |
| Retenção | 7 diários, 4 semanais, 12 mensais |
| Teste de restauro | trimestral, obrigatório (gate de release em 07-SECURITY) |

## Pré-requisitos
- **Role de backup:** só leitura, com `BYPASSRLS`. Sem ele, o FORCE RLS faria o `pg_dump` exportar tabelas vazias.
  ```sql
  create role tx_backup login bypassrls password '…';
  grant pg_read_all_data to tx_backup;
  ```
- **Chave `age`:** a pública está no servidor de backup (`BACKUP_AGE_RECIPIENT`). A privada fica **offline**, num cofre com acesso de duas pessoas, e só é usada no restauro (`BACKUP_AGE_IDENTITY`).
- **Destino:** um bucket noutra conta ou região, com object lock (imutável) durante o período de retenção.

## Backup
```bash
BACKUP_AGE_RECIPIENT=age1… npx tsx scripts/ops/backup.ts backup "$BACKUP_DATABASE_URL" "$STORAGE_DIR" /backups
```
Produz uma pasta `tx-backup-<data>/` com:
- `db.dump.age`: o dump `pg_dump -Fc`, cifrado e consistente (`--serializable-deferrable`);
- `storage/private/`: os ficheiros, cópia do armazenamento privado;
- `manifest.json`: SHA-256 do dump, contagens por tabela, organizações e hash de cada ficheiro.

## Restauro
```bash
BACKUP_AGE_IDENTITY=/caminho/chave.txt npx tsx scripts/ops/backup.ts restore /backups/tx-backup-… "$ADMIN_URL" tx_restore_YYYYMMDD /srv/storage-restore
npx tsx scripts/ops/backup.ts verify /backups/tx-backup-… "postgres://…/tx_restore_YYYYMMDD" /srv/storage-restore
```
- O restauro recusa um dump cujo SHA-256 não confira.
- A verificação termina com código ≠ 0 se alguma das seguintes falhar:
  1. Contagens por tabela iguais às do manifesto.
  2. Cadeia de auditoria íntegra em todas as organizações.
  3. FORCE RLS em todas as tabelas com `tenant_id`.
  4. Role `tx_app` sem BYPASSRLS nem superutilizador.
  5. SHA-256 de cada documento igual ao valor guardado na BD.
  6. Migrações registadas.
- Só depois de a verificação passar é que a aplicação é apontada para a BD restaurada: muda o `DATABASE_URL` e reinicia.

## Registo de testes de restauro
| Data | Ambiente | Volume | Backup | Restauro | Verificação | Responsável |
|---|---|---|---|---|---|---|
| 2026-12-08 | dev (4 vCPU, PG 16) | 50 organizações, 5 000 colaboradores, 4 127 eventos de auditoria, 1 317 exportações; dump cifrado de 18 MB | 2 s | 1 s | 6/6 OK | equipa de engenharia (teste inicial) |

Os testes seguintes têm de ser feitos no ambiente real e acrescentados a esta tabela.
