# Tursiops X Essential — Pacote de especificação v1.0

> **Estado:** rascunho para revisão (produto, engenharia, segurança, jurídico). Nada aqui é aconselhamento jurídico.
> **Protótipo clicável:** [`/essential.html`](../../essential.html) — dados sintéticos, sem backend.

| # | Documento | Skill | Conteúdo |
|---|---|---|---|
| 00 | [STRATEGY](00-STRATEGY.md) | Zabataina 3000 | Tese, ICP, 5 circuitos, métricas, piloto, riscos |
| 01 | [PRD-ONBOARDING](01-PRD-ONBOARDING.md) | WIE-X | PRD A–T do onboarding (primeira entrega pedida) |
| 02 | [SCREEN-MAP](02-SCREEN-MAP.md) | WIE-X | Todos os ecrãs, rotas, funções, estados vazios |
| 03 | [BACKLOG](03-BACKLOG.md) | WIE-X | Épicos E0–E5, histórias priorizadas, dependências |
| 04 | [STATE-MACHINES](04-STATE-MACHINES.md) | Codeforge | Estados e transições com guardas e auditoria |
| 05 | [PERMISSIONS](05-PERMISSIONS.md) | Codeforge | RBAC + escopo, default deny, acesso de suporte |
| 06 | [DATA-MODEL](06-DATA-MODEL.md) | Codeforge | Entidades, DDL PostgreSQL, RLS por tenant |
| 07 | [SECURITY](07-SECURITY.md) | Codeforge | STRIDE, ASVS 5.0 L2, NIST SSDF, pipeline de ficheiros |
| 08 | [ARCHITECTURE](08-ARCHITECTURE.md) | Codeforge | ADR monólito modular, stack, operações |
| 13 | [RECRUITING-DEVELOPMENT](13-RECRUITING-DEVELOPMENT.md) | ZABATAINA + Codeforge | E6: recrutamento, LinkedIn (honesto), integração, avaliação justa, passagem de testemunho |
| 09 | [PRIVACY-LABOUR](09-PRIVACY-LABOUR.md) | Codeforge + jurídico | Inventário de dados, retenção, pontos a validar |

**Ordem de decisão (regra do prompt mestre):** estados (04) → permissões (05) → regras (01) estáveis **antes** de código de produção.

**Fora do Essential (não adicionar sem aprovação):** Payroll, IRPS/INSS, (ATS leve e avaliação justa aprovados na E6, doc 13), IA preditiva, benchmark salarial, API pública, multiempresa avançada, BI, assinatura qualificada, disciplinar avançado, biometria.
