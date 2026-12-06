# 02 · Mapa de ecrãs

Legenda funções: **A** Administrador · **R** RH · **G** Gestor · **C** Colaborador · **U** Auditor (leitura).

| Área | Ecrã | Rota | A | R | G | C | U | Estado vazio |
|---|---|---|---|---|---|---|---|---|
| Início | Dashboard (variante por função) | `/` | ✔ | ✔ | ✔ | ✔ | ✔ | "Configure a empresa para ver indicadores." |
| Onboarding | Assistente passos 0–9 | `/setup/:step` | ✔ | (delegado) | | | | — |
| Pessoas | Lista de colaboradores | `/people` | ✔ | ✔ | equipa | | ✔ | "Comece por adicionar o primeiro colaborador ou importe a sua equipa a partir de Excel." |
| | Adicionar (wizard 5 etapas) | `/people/new` | ✔ | ✔ | | | | — |
| | Perfil + histórico | `/people/:id` | ✔ | ✔ | equipa (limitado) | próprio | ✔ | — |
| | Organograma | `/people/org` | ✔ | ✔ | ✔ | ✔ | | "Sem estrutura definida." |
| | Importar | `/people/import` | ✔ | ✔ | | | | — |
| Tempo | Férias (saldo + pedidos) | `/time/leave` | ✔ | ✔ | equipa | próprio | ✔ | "Ainda não há pedidos." |
| | Novo pedido | `/time/leave/new` | | | ✔ (próprio) | ✔ | | — |
| | Rever pedido | `/time/leave/:id` | ✔ | ✔ | aprovador | próprio | ✔ | — |
| | Faltas e ausências | `/time/absences` | ✔ | ✔ | estado | próprio | limitado | "Sem ausências registadas." |
| | Calendário | `/time/calendar` | ✔ | ✔ | equipa | próprio | | — |
| | Políticas | `/time/policies` | ✔ | ✔ | | leitura | ✔ | — |
| Contratos | Activos / A terminar / Modelos / Histórico | `/contracts/*` | ✔ | ✔ | | próprios publicados | ✔ | "Nenhum contrato registado." |
| Documentos | Todos / Por colaborador / A expirar / Categorias | `/documents/*` | ✔ | por categoria | limitado | próprios publicados | limitado | "Sem documentos." |
| Relatórios | Colaboradores · Férias · Ausências · Contratos | `/reports/*` | ✔ | ✔ | equipa | | ✔ | — |
| Notificações | Centro | `/notifications` | ✔ | ✔ | ✔ | ✔ | ✔ | "Está tudo em dia." |
| Definições | Empresa · Estrutura · Utilizadores · Funções · Políticas · Categorias · Segurança · Auditoria | `/settings/*` | ✔ | parcial | | | auditoria | — |

**Regra dos 3 cliques:** a partir do Dashboard, qualquer acção principal (pedir férias, aprovar, adicionar colaborador, encontrar contrato) está a ≤ 3 cliques — verificado no protótipo.
