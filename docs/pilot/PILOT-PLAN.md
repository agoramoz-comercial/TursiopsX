# Plano de piloto (E5-5)

> **Estado: planeado. Ainda não há empresas piloto.** As métricas abaixo são **hipóteses a medir**, não resultados. O Tursiops X está em pré-seed avançado e é independente de qualquer entidade governamental.

## Gates de entrada (todos obrigatórios)
| Gate | Evidência | Estado |
|---|---|---|
| Pentest externo sem achados críticos ou altos em aberto | relatório do fornecedor (`docs/essential/11-PENTEST-SCOPE.md`) | pendente: falta contratar |
| Restauro testado no ambiente real | registo em `docs/runbooks/BACKUP-RESTORE.md` | testado só em dev |
| Revisão jurídica assinada | `docs/legal/REVIEW-PACK.md`, com as respostas | pendente: falta enviar |
| Produção com KMS, armazenamento de objectos, ClamAV e email transaccional | `docs/runbooks/DEPLOY.md` | pendente |
| Interface web mínima (entrada, colaborador, gestor, RH/Admin) | `app/web/`, `app/scripts/e2e/ui-smoke.ts` | feita e testada em browser; falta teste com utilizadores reais |

## Selecção (3 a 5 empresas)
O perfil de cliente ideal está em `00-STRATEGY.md`:
- PME formal em Moçambique, com 20 a 150 colaboradores;
- gere hoje o RH em folhas de cálculo ou papel;
- tem uma pessoa de RH ou administrativa disponível 2 horas por semana;
- tem um patrocinador na direcção.

O grupo deve ter diversidade de sector e de cidade, e pelo menos uma empresa com várias unidades. Excluem-se entidades públicas.

## Calendário (8 semanas)
| Semana | Actividade |
|---|---|
| 0 | assinatura dos termos e do acordo de tratamento de dados; kick-off; formação do Administrador |
| 1 | onboarding, importação de colaboradores e convites |
| 2–3 | uso em paralelo: férias e ausências |
| 4 | contratos e documentos; sessão de feedback |
| 5–7 | uso normal, relatórios e sessões de feedback quinzenais |
| 8 | revisão final; decisão de continuar ou sair; exportação ou eliminação dos dados |

## Métricas (hipóteses, calculadas a partir de `GET /v1/admin/pilot-metrics`, só com agregados)
- **H1:** a organização chega a ACTIVE em ≤ 7 dias depois do registo.
- **H2:** ≥ 80 % dos colaboradores convidados aceitam o convite em 14 dias.
- **H3:** pelo menos 1 pedido de férias é aprovado nos primeiros 14 dias depois de a organização ficar activa (North Star de activação).
- **H4:** o tempo do RH em pedidos de férias cai, segundo o próprio cliente, medido em entrevista.
- **Segurança:** zero incidentes S1 e zero acessos entre organizações.

## Feedback
- Sessão quinzenal de 30 minutos com o Administrador e um gestor.
- Registo de problemas com severidade.
- Sem gravação sem consentimento.

## Critérios de saída
- **Sucesso:** H1 e H3 em ≥ 3 empresas e intenção declarada de pagar.
- **Paragem imediata:** um incidente S1 com dados.
- Em qualquer saída, a empresa exporta os seus dados e a eliminação é confirmada por escrito.
