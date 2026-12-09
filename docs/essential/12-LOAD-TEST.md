# 12 · Teste de carga (E5-2)

> Resultados medidos num ambiente de desenvolvimento, **não** em produção. Servem para detectar regressões e gargalos, não para prometer capacidade. O teste deve ser repetido no ambiente de staging do alojamento escolhido.

## Cenário
- **Dados:** 50 organizações × 100 colaboradores, todos sintéticos, criados pela própria API (signup, MFA, importação CSV de 98 pessoas, mais gestor e colaborador com conta, política de férias e 3 unidades). O seed demorou 126 s.
- **Mistura de pedidos por função:**
  - RH/Admin: dashboard, lista de colaboradores, calendário mensal, resumo de relatório, auditoria e pedido de exportação;
  - Gestor: dashboard e pedidos da equipa;
  - Colaborador: dashboard, simulação de férias e pedido de férias.
- **Isolamento verificado durante a carga:** cada lista de colaboradores devolvida é confirmada como pertencendo só à organização da sessão.
- **Ambiente:** 1 processo Node 22 (sem cluster) e PostgreSQL 16 na mesma máquina (4 vCPU Intel Xeon a 2,1 GHz, 15 GB RAM), pool de 20 ligações e worker de exportações activo.
- **Ferramentas:** `app/scripts/load/seed.ts` e `app/scripts/load/run.ts`, sem dependências externas.

## Resultados (60 s por corrida)
| Concorrência | Pedidos | Débito | p50 | p95 | p99 | Erros | Fugas entre organizações |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 50 | 39 029 | 650 pedidos/s | 75 ms | 106 ms | 125 ms | 0 (0,00 %) | 0 em 6 418 respostas verificadas |
| 100 | 39 970 | 665 pedidos/s | 147 ms | 192 ms | 217 ms | 0 (0,00 %) | 0 em 6 485 respostas verificadas |

**Por operação (concorrência 50):**

| Operação | p50 | p95 | p99 |
|---|---:|---:|---:|
| Dashboard RH/Admin (o mais pesado: ~10 contagens) | 89 ms | 116 ms | 137 ms |
| Dashboard Gestor | 88 ms | 112 ms | 134 ms |
| Lista de colaboradores | 67 ms | 92 ms | 112 ms |
| Calendário (mês) | 71 ms | 96 ms | 116 ms |
| Simular férias | 72 ms | 93 ms | 109 ms |
| Pedir férias | 72 ms | 97 ms | 128 ms |

Os "pedidos de férias" recusados (409/422) são regras de negócio correctas: sobreposição com pedidos anteriores e saldo esgotado. Não contam como erros. Numa primeira corrida, o gerador escolhia períodos só com fim-de-semana e o servidor respondia correctamente `no_working_days`; o gerador passou a usar dias úteis.

## Leitura
- **Saturação:** o débito estabiliza perto de **650 pedidos/s** com um único processo. De 50 para 100 pedidos em simultâneo, a latência duplica e o débito quase não sobe: o limite é a CPU do processo Node, que corre numa só thread.
- **Sem erros nem fugas** sob carga: as RLS, a idempotência e os locks aguentam a concorrência.
- **Índices** acrescentados na migração `007_hardening.sql`: aprovador, períodos de ausência, registo de emprego corrente, notificações não lidas e sessões vivas.

## Próximos passos
1. Repetir no staging real, com a BD num servidor separado.
2. Correr várias instâncias com rate limit partilhado (requisito do [ASVS](10-ASVS-CHECKLIST.md)) e voltar a medir.
3. Juntar ao cenário o upload de documentos com ClamAV real.

## Como repetir
```bash
# BD vazia migrada; FIELD_KEY igual no seed e no servidor
DATABASE_URL=… FIELD_KEY=… STORAGE_DIR=… npx tsx scripts/load/seed.ts 50 100 var/load-sessions.json
DATABASE_URL=… FIELD_KEY=… STORAGE_DIR=… PORT=3000 DB_POOL_MAX=20 npx tsx src/server.ts &
npx tsx scripts/load/run.ts http://localhost:3000 var/load-sessions.json 50 60
```
O script termina com código ≠ 0 se a taxa de erro for superior a 1 % ou se houver qualquer fuga entre organizações.
