# 00 · Estratégia do Essential (Zabataina 3000)

## Tese
O Essential vence se resolver **cinco acontecimentos diários** melhor do que Excel + papel + WhatsApp:

| # | Circuito | Dor actual | Resultado-alvo (hipótese a medir no piloto) |
|---|---|---|---|
| C1 | Entrada de colaborador | Ficha em papel, dados espalhados | Perfil completo em < 10 min |
| C2 | Actualização do histórico | Alterações sobrescritas, sem rasto | 100% das alterações com autor, data e motivo |
| C3 | Pedido e aprovação de férias | WhatsApp, saldos em Excel | Pedido < 90 s; aprovação < 45 s |
| C4 | Registo de ausência | Sem comprovativo, sem padrão | Ausência registada com estado e evidência |
| C5 | Contratos e documentos | Pastas, vencimentos esquecidos | Zero contratos expirados sem alerta prévio |

Tudo o resto (Payroll, ATS, IA) é **expansão** para Professional — só depois de adopção medida.

## ICP (perfil de cliente ideal)
- 5–50 colaboradores (suporta até 100 sem migração), 1–3 locais.
- Sem RH dedicado ou com 1 pessoa a acumular RH/administração.
- Decisor: proprietário / director geral; utilizador diário: RH ou administrativo.
- Sectores iniciais sugeridos: serviços, retalho, logística ligeira, hotelaria, ONG pequenas.
- **Sinais de compra:** férias geridas por WhatsApp; contratos a termo a vencer; auditoria/inspecção recente.

## Posicionamento
"A fonte única, segura e rastreável sobre a sua equipa — no telemóvel." Não competimos em profundidade (enterprise) mas em **tempo até valor** (onboarding < 30 min) e **adequação local** (pt-MZ, Africa/Maputo, feriados configuráveis, redes lentas).

## Escada de valor
`Essential` (operação) → `Professional` (+ Payroll, INSS, IRPS, dashboards) → `Enterprise` (multiempresa, API, IA, BI).
Gatilhos de expansão a instrumentar: ≥ 20 colaboradores activos; pedidos de exportação para salários; ≥ 2 locais.

## Métricas
- **North Star (activação):** % de empresas que, em 14 dias, têm ≥ 5 colaboradores activos **e** ≥ 1 pedido de férias aprovado digitalmente.
- **Activação:** % onboarding concluído; mediana até ACTIVE; % com política de férias.
- **Adopção:** WAU por empresa; % pedidos de férias digitais; % perfis completos; contratos com alertas.
- **Qualidade:** incidentes de acesso (alvo 0); falhas de notificação; sucesso de restauro.
- **Negócio:** trial→pago; retenção 90 dias; expansão para Professional. *(Sem metas numéricas até haver dados de piloto.)*

## Piloto (fase 5 do roadmap)
- 3–5 empresas parceiras de design, contrato de piloto e acordo de tratamento de dados.
- Duração 6 semanas: semana 1 onboarding assistido; semanas 2–6 uso real com entrevista quinzenal.
- Critério de saída: North Star atingida em ≥ 3 empresas; zero incidentes de acesso; NPS qualitativo.

## Riscos e mitigação
| Risco | Mitigação |
|---|---|
| Dados de origem sujos atrasam onboarding | Importação com pré-validação + modo assistido |
| Interpretação legal das férias varia | Motor configurável; política validada pelo cliente/assessor |
| Dados sensíveis (médicos) | Categoria altamente restrita, gestor vê só estado |
| Conectividade limitada | PWA, payloads leves, filas de reenvio |
| Scope creep para Payroll | Regra: nada Professional no Essential sem aprovação |
