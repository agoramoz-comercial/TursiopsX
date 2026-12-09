# 03 · Backlog priorizado

Prioridade MoSCoW · Estimativa relativa (pontos, Fibonacci) · Fase do roadmap.

## E0 — Fundação (Fase 0, 2–3 sem.)
| ID | História | P | Pts | Dep. |
|---|---|---|---|---|
| E0-1 | Modelo de tenant + RLS PostgreSQL + `tenant_id` obrigatório | M | 8 | — |
| E0-2 | Identidade (IdP), sessões revogáveis, MFA | M | 8 | — |
| E0-3 | Motor RBAC + escopo, default deny, testes IDOR em CI | M | 13 | E0-1 |
| E0-4 | Auditoria append-only + consulta | M | 5 | E0-1 |
| E0-5 | Design system (tokens do site, componentes, a11y) | M | 8 | — |
| E0-6 | CI/CD com SAST, SCA, secret scanning, SBOM | M | 5 | — |
| E0-7 | Observabilidade (OTel, erros, métricas) + threat model v1 | M | 5 | — |

## E1 — Pessoas (Fase 1, 3–4 sem.)
| E1-1 | Estrutura organizacional sem ciclos | M | 5 | E0-3 |
| E1-2 | Wizard adicionar colaborador (5 etapas) | M | 8 | E1-1 |
| E1-3 | Histórico efectivo (EmploymentRecord) | M | 5 | E1-2 |
| E1-4 | Importação CSV idempotente com relatório | M | 13 | E1-2 |
| E1-5 | Perfil com completude e mascaramento | S | 5 | E1-2 |
| E1-6 | Portal básico do colaborador | S | 5 | E1-5 |

## E2 — Férias e ausências (Fase 2, 3–4 sem.)
| E2-1 | Políticas de férias versionadas + calendário laboral + feriados configuráveis | M | 13 | E0 |
| E2-2 | Saldos (alocado/usado/reservado/ajustado) calculados no servidor | M | 8 | E2-1 |
| E2-3 | Pedido + aprovação com bloqueio de double-submit e auto-aprovação | M | 8 | E2-2 |
| E2-4 | Delegação de aprovação com período | S | 5 | E2-3 |
| E2-5 | Ausências por categoria com confidencialidade | M | 8 | E0-3 |
| E2-6 | Calendário da equipa | S | 5 | E2-3 |
| E2-7 | Notificações (fila, retries, DLQ, preferências) | M | 8 | E0 |

## E3 — Contratos e documentos (Fase 3, 3–4 sem.)
| E3-1 | Pipeline de upload (quarentena, MIME, AV, hash) | M | 13 | E0 |
| E3-2 | Categorias com classificação e permissões | M | 5 | E3-1 |
| E3-3 | Contratos versionados (prior_version_id, motivo) | M | 8 | E3-1 |
| E3-4 | Alertas de expiração 90/60/30/7 configuráveis | M | 5 | E3-3 |
| E3-5 | URLs assinadas temporárias + pré-visualização isolada | M | 5 | E3-1 |

## E4 — Onboarding, dashboard, relatórios (Fase 4, 2–3 sem.)
| E4-1 | Assistente de onboarding 0–9 com retoma | M | 13 | E1–E3 |
| E4-2 | Dashboards por função | M | 8 | E2, E3 |
| E4-3 | Relatórios + exportação assíncrona auditada | M | 8 | E0-4 |
| E4-4 | Estados vazios, ajuda contextual | S | 3 | — |

## E5 — Hardening e piloto (Fase 5, 3–4 sem.)
| E5-1 | Testes de segurança (ASVS L2 checklist), pentest externo | M | 13 | todos | ✅ código + suite; ⏳ pentest externo |
| E5-2 | Testes de carga (100 colaboradores × 50 tenants) | S | 5 | — | ✅ medido (12-LOAD-TEST) |
| E5-3 | Restauro de backup testado | M | 3 | — | ✅ testado em dev; ⏳ ambiente real |
| E5-4 | Revisão jurídica (termos, privacidade, modelos) | M | — | — | ⏳ pacote pronto, por enviar a jurista |
| E5-5 | Piloto 3–5 empresas, formação, runbooks | M | 8 | todos | ✅ plano/runbooks/métricas; ⏳ empresas piloto |

## E6 — Recrutamento, integração e desempenho justo
Detalhe em `13-RECRUITING-DEVELOPMENT.md`.

| ID | História | Esforço | Estado |
|---|---|---|---|
| E6-A | ATS leve: vagas, página pública, candidatura com CV e consentimento, fases, scorecard com evidência, contratar → ficha, convite e plano; partilha no LinkedIn (N1) e importação CSV (N2); retenção e eliminação de candidatos | L | ✅ |
| E6-B | Plano de integração 30-60-90: modelos, supervisor e mentor, tarefas com critério de "feito", testes com nota automática ou grelha, check-ins | M | ✅ |
| E6-D | Procedimentos versionados; passagem de testemunho que bloqueia `TERMINATED` | M | ✅ |
| E6-C | Avaliação justa: critérios fixos, evidência obrigatória, três vozes, calibração, contestação com revisor ≠ supervisor, sinais de viés | L | ✅ |
| E6-J | Revisão jurídica dos novos tratamentos (perguntas 10–14) | — | ⏳ |
| E7-1 | PDF do perfil LinkedIn anexado à candidatura, lido e confirmado pelo RH | M | ✅ |
| E7-2 | Nome do supervisor no sinal de retaliação | S | ✅ |
| E7-3 | Pesos por critério na avaliação (1–5, fixos ao abrir o ciclo, média ponderada) | S | ✅ |

**Nota:** a E6 traz para dentro do produto o ATS e o "desempenho avançado", que antes estavam excluídos do Essential. A decisão foi do fundador em 2026-12. A versão é deliberadamente leve: sem IA a decidir sobre pessoas e sem integração automática com o LinkedIn.

**Won't (Essential):** Payroll, IRPS/INSS, IA a decidir sobre pessoas, API pública, BI, biometria.
**Total indicativo:** 16–22 semanas com a equipa mínima do prompt.
