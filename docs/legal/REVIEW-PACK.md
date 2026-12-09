# Pacote para revisão jurídica (E5-4)

> **Estado: por enviar a um jurista moçambicano.** Nada neste pacote é parecer jurídico. Os modelos abaixo são **RASCUNHO — não usar sem revisão de jurista moçambicano**.
> O Tursiops X é uma empresa privada em fase de pré-seed avançado. É independente de qualquer entidade governamental e não presta serviços em nome do Estado.

## 1. Contexto para o jurista
- **Produto:** sistema de gestão de RH (SaaS) para PME em Moçambique. Cobre colaboradores, férias e ausências, contratos e documentos, onboarding e relatórios.
- **Papéis:** o cliente (empregador) é o **responsável pelo tratamento**; o Tursiops X é o **subcontratante**.
- O Tursiops X **não valida** a conformidade legal das políticas que o cliente configura, como os dias de férias ou o feriado aplicável.

## 2. Inventário de tratamento
Ver `docs/essential/09-PRIVACY-LABOUR.md`. Resumo técnico das medidas:

| Medida | Implementação |
|---|---|
| Isolamento entre clientes | Row-Level Security forçado em todas as tabelas, com testes automáticos de acesso cruzado |
| Cifra de campos | NUIT, documento de identificação, contacto de emergência e segredo MFA, com AES-256-GCM por campo e por cliente |
| Dados de saúde (justificativos) | papel dedicado; cada acesso fica auditado |
| Auditoria | registo encadeado por hash; a alteração é detectável |
| Retenção | exportações expiram em 7 dias, convites em 7 dias, ficheiros órfãos são apagados em 24 h; a retenção laboral está **por definir** |
| Backups | cifrados (age), com restauro testado |
| Localização | **a definir.** O alojamento ainda não está escolhido e pode ficar fora de Moçambique |

## 3. Subcontratantes ulteriores (por definir)
Alojamento e base de dados, armazenamento de objectos, envio de email e gestão de chaves (KMS). Precisamos de saber que garantias exigir a cada um.

## 4. Perguntas concretas
1. **Lei 13/2023 (Lei do Trabalho), arts. 7.º–11.º:**
   - Que dados pode o empregador recolher e com que finalidade?
   - O inventário acima é adequado?
2. **Dados de saúde:** quais são as condições para guardar justificativos médicos? Quem os pode ver? Durante quanto tempo?
3. **Retenção após a cessação do contrato:** que prazos se aplicam a contratos, registos de férias e auditoria?
4. **Transferência internacional:** é permitido alojar dados laborais fora de Moçambique? Em que condições? Que cláusulas são necessárias?
5. **Base legal:** para cada linha do inventário, é contrato, obrigação legal, interesse legítimo ou consentimento? O contacto de emergência exige consentimento?
6. **Notificação de incidentes:** existe um prazo legal para notificar o cliente, os titulares ou alguma autoridade?
7. **Direitos do titular:** acesso, rectificação, cópia dos próprios documentos e saber quem consultou dados confidenciais. Que prazos se aplicam?
8. **Assinatura electrónica:** que valor tem o aceite de documentos na plataforma, com registo de hora, IP e hash?
9. **Piloto gratuito:** que cláusulas mínimas são necessárias, incluindo responsabilidade, fim do piloto e devolução e eliminação dos dados?

**E6: recrutamento, integração e avaliação** (detalhe em `docs/essential/13-RECRUITING-DEVELOPMENT.md`)

10. **Candidatos:**
    - O consentimento na candidatura pública é a base legal certa?
    - Os 180 dias de retenção por omissão (configurável entre 30 e 730) são adequados para candidatos não seleccionados?
    - É possível guardar o CV para outras vagas, e com que consentimento?
11. **Origem e importação:**
    - Registar a origem (`linkedin`, `whatsapp`…) e importar candidatos a partir de um CSV exportado pelo cliente levanta questões?
    - Que garantias contratuais exigir ao cliente sobre a origem desses dados?
12. **Avaliação de desempenho:**
    - Que direitos tem o trabalhador na Lei 13/2023 (conhecer os critérios, ver a fundamentação, contestar)?
    - Prazo e efeitos de uma avaliação que fica "final" quando o trabalhador não responde?
    - Durante quanto tempo guardar as avaliações e as notas, que são imutáveis?
13. **Sinais de viés:**
    - Mostrar ao RH estatísticas agregadas por supervisor (desvio em relação ao revisor independente, descida de notas depois de uma contestação) é tratamento de dados do supervisor? Que base legal e que limites se aplicam?
    - Confirmar que não constituem decisão automatizada, já que nenhuma decisão é automática.
14. **Integração e passagem de testemunho:**
    - Os resultados dos testes do plano do dia 1 podem ser usados no período experimental?
    - Que informação deve ser dada ao trabalhador sobre isso?
    - Bloquear a cessação no sistema até a passagem estar concluída cria algum risco, sabendo que não impede a cessação legal e apenas atrasa o registo?

15. **Perfil LinkedIn em PDF (E7):** o candidato envia o PDF e o sistema organiza o texto para o RH confirmar. O consentimento da candidatura cobre este tratamento? Há alguma objecção a guardar o resumo extraído pelo mesmo prazo que o CV?

## 5. Modelos em rascunho

### 5.1 Termos do piloto — RASCUNHO — não usar sem revisão de jurista moçambicano
1. **Objecto:** uso gratuito do Tursiops X por [N] semanas, para avaliação.
2. **Natureza:** produto em desenvolvimento, sem garantia de disponibilidade. Durante o piloto, o cliente mantém os seus processos actuais em paralelo.
3. **Dados:** o cliente é o responsável pelo tratamento. Aplica-se o Acordo de Tratamento de Dados (5.2).
4. **Feedback:** o cliente aceita dar feedback em sessões quinzenais. O Tursiops X só usa o nome do cliente publicamente com autorização escrita.
5. **Fim:** quando o piloto termina, o cliente pode exportar os seus dados durante 30 dias. Depois disso, os dados são eliminados e a eliminação é confirmada por escrito.
6. **Responsabilidade:** [a definir pelo jurista].
7. **Lei aplicável:** a lei moçambicana; foro: [a definir].

### 5.2 Acordo de tratamento de dados — RASCUNHO — não usar sem revisão de jurista moçambicano
1. O subcontratante trata os dados só segundo as instruções documentadas do responsável, ou seja, a configuração do produto e este acordo.
2. **Confidencialidade:** o acesso do pessoal do Tursiops X está limitado a incidentes e a suporte pedido por escrito (`docs/runbooks/ONBOARDING-SUPPORT.md`).
3. **Medidas de segurança:** as da secção 2, que podem ser revistas para melhor.
4. **Subcontratantes ulteriores:** lista no anexo, com aviso prévio de [30] dias antes de qualquer alteração.
5. **Incidentes:** notificação ao responsável sem demora injustificada e no máximo em [24/48] h (`docs/runbooks/INCIDENT.md`).
6. **Apoio ao responsável** no exercício dos direitos dos titulares.
7. **Devolução e eliminação** dos dados no fim do contrato, incluindo backups, até [90] dias.
8. **Auditoria:** o responsável pode pedir evidência das medidas, incluindo o relatório de pentest resumido.

### 5.3 Aviso de privacidade (para colaboradores) — RASCUNHO — não usar sem revisão de jurista moçambicano
> A [Empresa] usa o Tursiops X para gerir dados de recursos humanos. A [Empresa] é responsável pelos seus dados; o Tursiops X trata-os em seu nome. Recolhemos [lista] para [finalidades]. Os dados sensíveis são cifrados e cada acesso fica registado. Pode ver os seus dados no seu perfil e pedir a sua rectificação ao RH. Conservamos os dados durante [prazo]. Contacto: [RH da Empresa].

## 6. Entregável esperado do jurista
Respostas por escrito às perguntas da secção 4 e modelos 5.1 a 5.3 revistos. Sem esse parecer assinado, **o piloto não começa** (gate em `docs/pilot/PILOT-PLAN.md`).
