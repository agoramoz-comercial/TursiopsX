# 05 · Permissões (RBAC + escopo)

**Princípios:** default deny · menor privilégio · avaliação **no servidor** a cada pedido (a UI só esconde) · escopo = `own` | `team` (subordinados directos e indirectos via estrutura) | `unit` | `tenant` · classificação do dado sobrepõe-se à função.

## Matriz
| Recurso · acção | Admin | RH | Gestor | Colaborador | Auditor |
|---|---|---|---|---|---|
| Empresa · configurar | tenant | — (delegável) | — | — | ler |
| Utilizadores/funções · gerir | tenant | — | — | — | ler |
| Colaborador · ver básico | tenant | tenant | team | own | tenant |
| Colaborador · ver sensível (NUIT, BI, contacto emergência, banco) | tenant¹ | tenant | — | own | — |
| Colaborador · criar/editar | tenant | tenant | — | own (campos limitados) | — |
| Férias · pedir | own | own | own | own | — |
| Férias · aprovar | tenant | tenant | team | — | — |
| Férias · ajustar saldo | — | tenant (motivo) | — | — | ler |
| Ausência · registar | tenant | tenant | team | own | — |
| Ausência · ver justificativo confidencial | — | tenant | — | own | — |
| Ausência · ver justificativo altamente restrito | — | papel `rh.medico` | — | own | — |
| Contrato · ver | tenant | tenant | — | own publicados | ler metadados |
| Contrato · criar/versionar | — | tenant | — | — | — |
| Documento · ver | por categoria | por categoria | categoria pública da equipa | own publicados | metadados |
| Relatórios · exportar | tenant | tenant | team (sem sensíveis) | — | tenant |
| Auditoria · ler | tenant | — | — | — | tenant |

¹ Admin vê sensíveis apenas com permissão explícita `pii.read` (desligada por defeito se o admin não for RH).

## Regras invioláveis
1. Ninguém aprova o próprio pedido (nem Admin) → escala para o nível seguinte ou RH.
2. Não é possível remover/despromover o último Administrador.
3. Alterar funções ou permissões exige re-autenticação e gera auditoria com diff.
4. Gestor com subordinação alterada perde acesso no mesmo instante (escopo calculado, não copiado).
5. Utilizador desactivado → sessões e tokens revogados imediatamente.
6. Pedido a recurso de outro tenant → **404** genérico + `security.cross_tenant_attempt`.

## Acesso de suporte (Tursiops)
- Sem acesso por defeito. Pedido pelo suporte → **aprovação do Admin do cliente** → concessão com escopo (ex.: `import.assist`), duração máx. 72 h, revogável.
- Todas as acções sob concessão marcadas `actor_type=support` e visíveis ao cliente na auditoria.
- Sem acesso a justificativos confidenciais nem exportações.

## Avaliação (pseudocódigo)
```
allow(user, action, resource):
  if resource.tenant_id != user.tenant_id: deny(404)
  perm = user.roles.permissions[action] or deny(403)
  if not in_scope(perm.scope, user, resource): deny(403)
  if resource.classification > perm.max_classification: deny(403)
  if action == 'leave.approve' and resource.requester == user.employee: deny(409,'self_approval')
  allow
```
