# Runbook · Recuperação de conta e perda de MFA

> **Regra:** o suporte Tursiops X **nunca** repõe o acesso por simples pedido por email ou telefone.

## Colaborador, gestor ou RH perdeu o telemóvel com o código
1. Pede ao **Administrador da sua organização**. O Administrador confirma a identidade pessoalmente ou por videochamada.
2. Hoje o Administrador:
   - desactiva o utilizador (`POST /v1/users/:id/disable`), o que revoga as sessões;
   - cria um novo convite (`POST /v1/invitations`).
   O convite gera uma nova conta e o histórico fica na auditoria.
3. **A desenvolver:** reposição de MFA pelo Administrador (`mfa.reset`), com re-autenticação e auditoria, sem perder o histórico do utilizador.

## O único Administrador perdeu o acesso
1. O pedido chega ao suporte por escrito, a partir do email institucional da organização registado no passo 1 do onboarding.
2. **Verificação em dois canais:**
   - documento da empresa (NUIT e certidão comercial), comparado com os dados do onboarding;
   - videochamada com o representante legal.
3. Duas pessoas da Tursiops X aprovam, com registo no `security_event` e no relatório interno.
4. A acção técnica (repor `mfa_enabled = false` e revogar sessões) é executada por script auditado e nunca por SQL manual. Fica registada na auditoria da organização como `actorType = 'support'`.
5. O utilizador tem de reactivar o MFA no login seguinte. A organização é notificada.

## Nunca
- Enviar palavras-passe ou códigos por email.
- Desactivar o MFA sem verificação em dois canais.
- Aceder a dados da organização durante a recuperação.
