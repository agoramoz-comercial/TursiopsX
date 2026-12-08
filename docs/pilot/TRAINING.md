# Guião de formação do piloto

> A formação usa a interface em `/app/`. Para demonstrar, usamos o protótipo `essential.html`, **com dados sintéticos e rotulado como tal**. Na conta real do cliente, nunca se usam dados de outra empresa.

## Administrador (60 min)
1. Criar conta e activar o MFA com uma app autenticadora. Explicar a perda do telemóvel (`docs/runbooks/ACCOUNT-RECOVERY.md`).
2. Assistente de onboarding:
   - dados da empresa e NUIT;
   - estrutura (simples ou por departamentos);
   - política de férias e calendário de feriados.
   O Tursiops X **não valida a conformidade legal** destas políticas.
3. Importar colaboradores com o modelo CSV e corrigir os erros indicados.
4. Convites, perfis e permissões: dar só o perfil necessário.
5. Activar a organização (pede confirmação da palavra-passe) e explicar a configuração registada.
6. Auditoria e métricas do piloto.

## RH (45 min)
1. Fichas de colaboradores: os campos confidenciais ficam cifrados e o acesso é auditado.
2. Ausências e justificativos médicos: acesso restrito.
3. Contratos e documentos: carregar e publicar (hoje pela API; o ecrã do RH é a próxima iteração).
4. Relatórios e exportações (expiram em 7 dias, não reenviar por email).

## Gestor (20 min)
1. Aprovar ou rejeitar pedidos de férias da equipa.
2. Calendário da equipa e conflitos.
3. Delegação durante as ausências do próprio gestor.

## Colaborador (15 min)
1. Aceitar o convite, definir a palavra-passe e o MFA.
2. Consultar o saldo, pedir férias e ver o estado do pedido.
3. Consultar e descarregar os seus documentos e contratos.
4. Ver os próprios dados e pedir rectificação ao RH.

## Boas práticas (todos)
- Nunca partilhar a palavra-passe nem o código MFA. O suporte nunca os pede.
- Comunicar acessos suspeitos ao Administrador.
