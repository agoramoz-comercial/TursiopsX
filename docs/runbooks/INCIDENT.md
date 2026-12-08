# Runbook · Incidentes de segurança e disponibilidade

## Severidades
| Nível | Exemplos | Resposta | Comunicação ao cliente |
|---|---|---|---|
| **S1 crítico** | dados de uma organização visíveis a outra; fuga de credenciais ou chaves; cadeia de auditoria quebrada; indisponibilidade total | começa de imediato, a qualquer hora | em até 24 h, ou no prazo legal se for mais curto (a confirmar com o jurista) |
| **S2 alto** | falha num circuito principal (férias, aprovações); malware detectado num ficheiro de cliente; backup falhado 2 dias seguidos | ≤ 4 h úteis | no mesmo dia útil |
| **S3 médio** | degradação de desempenho; falha de envio de emails | ≤ 1 dia útil | se o cliente for afectado |
| **S4 baixo** | defeito sem impacto em dados | planeado | nota de versão |

## Sinais a vigiar
- `security_event` com `security.cross_tenant_attempt`: repetidos para o mesmo utilizador indicam reconhecimento.
- `auth.login_failed` ou `auth.locked` em massa: pode ser credential stuffing.
- `invitation.invalid_token` em massa.
- Notificações em `DEAD` no outbox.
- Exportações em `FAILED`.
- Resultado de `verifyChain` diferente de `ok`.

## Passos (S1/S2)
1. **Declarar:** abrir o registo do incidente (hora, quem detectou e sinal).
2. **Conter:**
   - revogar sessões (`update session set revoked_at = now() where …`);
   - desactivar contas;
   - rodar chaves: `FIELD_KEY` (exige recifra) e a chave dos links, que é derivada da mesma;
   - bloquear a organização afectada (`tenant.status = 'BLOCKED'`).
3. **Preservar evidência:**
   - exportar `audit_event` e `security_event` do período;
   - guardar um snapshot da BD antes de qualquer correcção.
4. **Corrigir e verificar:**
   - escrever um teste de regressão que reproduza o problema, antes da correcção;
   - correr a suite `security.test.ts`.
5. **Comunicar** ao cliente (responsável pelo tratamento), com factos e sem especulação: o que aconteceu, que dados, o que foi feito e o que o cliente deve fazer.
6. **Pós-mortem** em até 5 dias úteis, sem culpados, com acções e prazos.

## Contactos
Segurança: `hello@tursiopsx.com`, o contacto de `/.well-known/security.txt`. Os contactos internos de piquete ficam definidos no início do piloto.
