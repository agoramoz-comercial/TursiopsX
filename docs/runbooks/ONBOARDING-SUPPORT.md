# Runbook · Apoio ao onboarding (piloto)

## Caminho normal (sem acesso do suporte)
1. O Administrador cria a conta, activa o MFA e segue o assistente (`GET /v1/onboarding`).
2. Os passos 1, 2 e 4 são obrigatórios; os restantes podem ficar com os valores sugeridos.
3. Importação: o cliente descarrega o modelo CSV e corrige no ecrã os erros do relatório. Se houver erros, nada é importado.
4. O cliente envia os convites; cada convite expira em 7 dias e pode ser reenviado até 3 vezes.
5. Na activação, é preciso confirmar a palavra-passe nos últimos 10 minutos. A configuração fica num registo imutável.

## Importação assistida (só a pedido escrito do cliente)
1. O pedido por escrito do Administrador indica:
   - o âmbito (só a importação);
   - a duração máxima (48 h);
   - o ficheiro a importar.
2. O ficheiro chega por canal seguro: partilha cifrada com link expirável. **Nunca** por email em anexo.
3. Apoio por videochamada com partilha de ecrã: **quem executa a importação é o cliente**, na sua própria conta. O suporte não tem conta na organização do cliente.
4. O ficheiro temporário é apagado em 48 h, com registo da data de eliminação.
5. Fica um registo no relatório de suporte: quem, quando, o que foi feito e a confirmação de eliminação.

## Problemas frequentes
| Sintoma | Causa | Acção |
|---|---|---|
| "O NUIT não cumpre a regra configurada" | o NUIT não tem 9 dígitos | confirmar o NUIT; a regra só muda por decisão documentada |
| "Este NUIT pode já estar registado" | possível duplicado | escalar para revisão manual; não revelar qual é a outra organização |
| "Crie pelo menos uma unidade" | escolheu departamentos mas não criou nenhum | criar a unidade em `POST /v1/org-units` ou escolher "simples" |
| Activação devolve `checklist_incomplete` | falta um passo | o campo `missing` na resposta indica qual |
| Activação devolve `reauth_required` | passaram mais de 10 minutos desde a confirmação da palavra-passe | `POST /v1/auth/reauth` |
| Convite "inválido ou expirado" | expirado, revogado ou reenviado | reenviar, se ainda houver reenvios, ou criar um novo convite |
