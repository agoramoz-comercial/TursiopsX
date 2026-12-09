# 13 · Recrutamento, integração, avaliação justa e passagem de testemunho (E6)

> Estado: **implementado em código e testado** (`app/`). Nenhuma empresa usa ainda estes módulos. Os dados dos exemplos e capturas são sintéticos.
> A revisão jurídica destes tratamentos está pendente (ver `docs/legal/REVIEW-PACK.md`, perguntas 10–14).

## 1. Porquê
O TursiopsX liga num só registo o que hoje está espalhado:
**candidatura → contratação → plano do dia 1 → avaliação → saída com passagem de testemunho.**
O objectivo é que uma PME:
- receba candidaturas de qualquer canal;
- integre bem quem entra;
- avalie com regras que protegem o trabalhador de avaliações desleais;
- não perca o conhecimento de quem sai.

## 2. LinkedIn: o que é verdade hoje
Verificado em 2026-12-08 nas páginas oficiais do LinkedIn e da Microsoft Learn:
- A **Job Posting API** não aceita novos parceiros.
- O **Apply Connect** exige aprovação como parceiro, num processo de 4–6 meses. Exige também que **cada cliente** tenha uma licença LinkedIn Recruiter.

Por isso o TursiopsX **não tem integração automática com o LinkedIn** e não a anuncia.

| Nível | O que existe | Estado |
|---|---|---|
| **N1 — Partilha + link** | Cada vaga aberta tem uma página pública em `/carreiras/<empresa>/<vaga>`. O botão "Publicar no LinkedIn" abre a partilha do LinkedIn com o link `?src=linkedin`. O mesmo link serve na vaga gratuita do LinkedIn ("candidatar no site da empresa"), no WhatsApp e no email. Cada candidatura guarda a origem, e o RH vê as candidaturas por origem. | ✅ E6 |
| **N2 — Importação assistida** | Importação de candidatos a partir de um CSV exportado pelo cliente (`POST /v1/jobs/:id/candidate-imports`). O candidato pode anexar o PDF "Guardar em PDF" do seu perfil LinkedIn (secção 9). **Sem scraping**, porque viola os termos do LinkedIn. | ✅ CSV · ✅ PDF (E7) |
| **N3 — Parceria oficial** | Candidatura ao Apply Connect quando houver clientes com licença Recruiter. | Opção futura, não é funcionalidade |

## 3. Mapa de ecrãs (web `app/`)
| Grupo | Ecrã (rota) | Quem |
|---|---|---|
| Público | `/carreiras/<empresa>` e `/carreiras/<empresa>/<vaga>`: candidatura com CV e consentimento | candidato, sem conta |
| Eu | **O meu plano** (`#/meu-plano`), **Avaliações** (`#/avaliacoes`) | colaborador |
| Equipa | **Integração** (`#/integracao`), **Passagens** (`#/passagens`) | chefia, RH |
| Empresa | **Recrutamento** (`#/recrutamento`: vagas, candidaturas, scorecard, contratar), **Procedimentos** (`#/procedimentos`, cada pessoa documenta os seus), **Ciclos de avaliação** (`#/ciclos`) | RH, admin (`job.manage`, `learning.manage`, `process.manage`, `review.manage`) |

## 4. Fluxos
**F1 Vaga → LinkedIn**
1. O RH cria a vaga (rascunho) e define os critérios de avaliação.
2. O RH abre a vaga. Sem critérios, não é possível abri-la.
3. O RH escolhe "Publicar no LinkedIn", "Copiar link", "WhatsApp" ou "Email".

**F2 Candidatura**
1. A página pública funciona bem no telemóvel.
2. O candidato envia nome, contactos, CV (PDF, quarentena e antivírus), respostas e consentimento com o prazo de retenção.
3. A resposta é sempre igual, para não revelar se o email já existe.
4. Há limite de pedidos por IP e um honeypot contra spam.

**F3 Triagem → contratação**
1. A candidatura passa pelas fases `RECEIVED → SCREENING → INTERVIEW → OFFER → HIRED`, ou termina em `REJECTED` ou `WITHDRAWN`.
2. Cada avaliador preenche um scorecard com evidência.
3. "Contratar" cria a ficha e o convite do colaborador e, se for escolhido um modelo, inicia o plano de integração com supervisor e mentor.

**F4/F5 Plano do dia 1**
1. O modelo fica copiado no plano, por isso alterar o modelo não altera planos já em curso.
2. O plano tem fases (Semana 1, 30, 60 e 90 dias). Cada tarefa tem um **critério de "feito"**.
3. Os testes de escolha múltipla são corrigidos automaticamente. As respostas curtas são corrigidas pelo supervisor, seguindo uma grelha.
4. O número de tentativas é limitado.
5. Há check-ins aos 30, 60 e 90 dias.
6. O supervisor, o mentor e o colaborador têm de ser pessoas diferentes.

**F6 Avaliação justa** (secção 5)

**F7 Saída**
1. Quando o colaborador passa a `TERMINATION_PENDING`, abre-se uma passagem de testemunho com os procedimentos de que ele é dono.
2. Cada procedimento precisa de um novo dono, e os documentos e as tarefas em curso ficam marcados como entregues.
3. A passagem a `TERMINATED` fica **bloqueada** até a passagem estar concluída ou dispensada pelo RH, com um motivo de pelo menos 10 caracteres, que fica auditado.

## 5. Avaliação justa: regras impostas pelo sistema
| # | Regra | Onde está |
|---|---|---|
| C1 | Os critérios (3–8, cada um com a descrição de "cumpre" e um peso de 1 a 5) só mudam com o ciclo em `DRAFT`. Depois de aberto, ficam bloqueados (`criteria_locked`). | `routes/reviews.ts` |
| C2 | Uma nota diferente de 3 exige evidência com pelo menos 10 caracteres. Uma avaliação submetida não pode ser alterada nem apagada: um trigger na base de dados recusa UPDATE e DELETE. | `reviews/service.ts`, `011_reviews.sql` |
| C3 | Há três vozes: auto-avaliação, supervisor e revisor independente. Têm de ser **três pessoas diferentes** (CHECK na base de dados). O supervisor e o revisor só vêem as notas um do outro depois de ambos submeterem. A nota de cada critério é a média do supervisor e do revisor; o resultado global é a média ponderada pelos pesos do ciclo. **A auto-avaliação não conta**. | serviço + rotas |
| C4 | Se o supervisor e o revisor divergirem 2 níveis ou mais em algum critério, a avaliação vai para **calibração** e não é publicada automaticamente. O RH decide e regista o motivo (mínimo 20 caracteres). Quem calibra não pode ser o avaliado, o supervisor nem o revisor. | `advance()` |
| C5 | Depois de publicada, o trabalhador vê todas as notas, a evidência e quem avaliou. Pode **aceitar** ou **contestar** (motivo de pelo menos 20 caracteres) dentro do prazo definido no ciclo (5–30 dias). O RH nomeia o revisor da contestação, que **nunca é o supervisor**. Esse revisor decide se mantém ou altera a avaliação, e tem de fundamentar. Sem resposta no prazo, a avaliação fica `FINAL`. | rotas `contest*`, `expireContestWindows` |
| C6 | Cada passo fica na auditoria em cadeia de hash. Não há notas secretas. | `audit()` |
| C7 | O painel do RH mostra **sinais de viés**, não conclusões. Assinala um supervisor cuja média se afasta pelo menos 1 nível da do revisor independente, só a partir de 3 avaliações. Assinala também notas do supervisor que descem pelo menos 1 nível depois de a pessoa ter contestado no ciclo anterior (padrão de retaliação), com o nome do supervisor para o RH poder verificar. Os sinais usam médias simples por critério, não os pesos. **Nenhuma decisão é automática e não há IA a decidir sobre pessoas.** | `biasSignals()` |

## 6. Máquinas de estados
Detalhe em `04-STATE-MACHINES.md`. Resumo:
- **Vaga:** `DRAFT → OPEN → CLOSED`.
- **Candidatura:** `RECEIVED → SCREENING → INTERVIEW → OFFER → HIRED`, com `REJECTED` ou `WITHDRAWN` a partir de qualquer fase aberta.
- **Plano:** `ACTIVE → COMPLETED | CANCELLED`.
- **Tarefa:** `TODO → SUBMITTED → CONFIRMED | REVISION → SUBMITTED`.
- **Passagem:** `OPEN → DONE | WAIVED | CANCELLED`. Fica `CANCELLED` se o colaborador voltar a `ACTIVE`.
- **Ciclo:** `DRAFT → OPEN → CLOSED`.
- **Avaliação:** `IN_PROGRESS → (CALIBRATION →) PUBLISHED → FINAL | CONTESTED → FINAL`.

## 7. Dados e privacidade
- **Migrações e isolamento:** 008–011, todas com RLS forçado por organização. As funções `*_tenant_of` são SECURITY DEFINER e servem só para lookup.
- **Retenção de candidatos:** prazo por organização (`candidate_retention_days`, 30–730 dias, 180 por omissão). Um job diário elimina os candidatos e os documentos que carregaram. O candidato pode pedir a eliminação antes do prazo (`POST /v1/candidates/:id/erase`).
- **Novas permissões:** `job.manage`, `candidate.read`, `learning.manage`, `process.manage` e `review.manage`. Só admin e RH as recebem por omissão.
- **Testes:**
  - `test/recruiting.test.ts`
  - `test/learning.test.ts`
  - `test/knowledge.test.ts`
  - `test/development.test.ts`
  - `scripts/e2e/ui-smoke.ts`, secções 8–10

## 8. Limitações conhecidas
- **LinkedIn:** a integração é partilha mais link (N1), CSV e PDF do perfil (N2). A leitura do PDF foi validada com PDFs sintéticos que imitam o layout do LinkedIn; falta validar com exportações reais.
- **Email:** os emails ao candidato saem pelo `logSender` e ainda não são enviados.
- **Escalas:** a escala é única (1–5) para toda a organização; os pesos são por critério e por ciclo.
- **Teste no browser:** pára depois da avaliação da supervisora. A calibração e a contestação estão cobertas pelos testes de API.
- **Validação jurídica:** a retenção de candidatos, a avaliação e contestação e os sinais de viés precisam de validação por jurista antes do piloto.

## 9. E7 · PDF do perfil LinkedIn
1. Na página pública, o candidato pode anexar o PDF do perfil (LinkedIn → Mais → Guardar em PDF), além do CV. É opcional e só aceita PDF até 5 MB.
2. O PDF passa pelo mesmo pipeline dos documentos (quarentena, assinatura, antivírus). Se for o mesmo ficheiro que o CV, é reutilizado.
3. O servidor lê o texto do PDF (`src/recruiting/pdf-text.ts`, sem bibliotecas externas e com limites de tamanho, descompressão e tempo) e organiza-o (`src/recruiting/linkedin.ts`): nome, título, localização, resumo, experiência, formação, competências, línguas e URL do perfil. Reconhece secções em português e inglês.
4. Se o formato não for reconhecido, o PDF fica só como anexo (`UNRECOGNIZED`).
5. O RH vê o resumo marcado "por confirmar", pode corrigi-lo e confirma (`PUT /v1/applications/:id/linkedin`, `job.manage`). A confirmação fica no histórico e na auditoria.
6. **Sem pontuação nem ordenação automática:** o resumo não entra no scorecard.
7. A eliminação do candidato (pedido ou prazo) apaga também o PDF e o resumo.

**Limitações:** validado com PDFs sintéticos; o layout real do LinkedIn pode mudar e a leitura pode falhar sem aviso, daí a confirmação obrigatória. O resumo não pré-preenche a ficha de colaborador, porque a ficha não tem campos de experiência ou formação.
