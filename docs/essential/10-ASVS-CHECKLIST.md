# 10 · Checklist OWASP ASVS 5.0 — nível 2 (produto Essential, `app/`)

> **Natureza deste documento:** auto-avaliação interna, feita a partir do código e dos testes automatizados. **Não é uma certificação.** A verificação independente acontece no pentest externo ([11](11-PENTEST-SCOPE.md)), obrigatório antes do piloto.
> **Estados:** ✅ Cumprido (com evidência) · 🟡 Parcial · ⏳ Pendente · — Não aplicável (sem interface web nesta fase).
> **Evidência:** os testes `app/test/security.test.ts` percorrem o inventário real de rotas, por isso uma rota nova fica coberta automaticamente.

## V1 Codificação e sanitização
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Queries parametrizadas, sem SQL dinâmico com dados do utilizador | ✅ | `pg` com `$n` em todo o código. Os nomes de tabela dinâmicos vêm só de listas fixas (`src/onboarding/service.ts`, `scripts/ops/backup.ts`). |
| Exportações sem injecção de fórmulas | ✅ | `cell()` em `src/reports/build.ts`. A importação rejeita fórmulas. Testes: `reports.test.ts`, `people.test.ts`. |
| Codificação de saída na UI | — | Ainda não há UI. A API devolve só JSON, com `nosniff`. |

## V2 Validação e lógica de negócio
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Validação de esquema em todas as entradas | ✅ | zod (`strict` nas configurações); erros 400 sem detalhes internos (`security.test.ts`). |
| Regras de negócio no servidor | ✅ | Saldos com `FOR UPDATE`; sobreposições bloqueadas na BD (`EXCLUDE`); ninguém aprova o próprio pedido; contratos imutáveis (trigger). |
| Protecção contra repetição de pedidos e concorrência | ✅ | `Idempotency-Key` (férias, convites, exportações); optimistic locking (`version`, `If-Match`) com 409 `stale`. |
| Limites contra abuso | 🟡 | Rate limit em memória (login, MFA, signup, convites). **Lacuna:** passar para Redis/WAF antes de haver várias instâncias. |

## V3 Segurança web (frontend)
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Cabeçalhos: CSP, HSTS, nosniff, XFO, Referrer-Policy, Permissions-Policy, COOP | ✅ | Hook `onSend` em `src/http/app.ts`; o teste confirma-os também em respostas de erro. |
| CSRF | ✅ | Cookie `SameSite=Strict` mais cabeçalho `X-TX-Request` obrigatório; o teste percorre todas as rotas de escrita. |
| Ficheiros de utilizador servidos em isolamento | 🟡 | CSP `sandbox`, `attachment`, CORP e `no-store`. **Lacuna:** domínio isolado sem cookies em produção. |

## V4 API
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Nenhuma rota sem política (default deny) | ✅ | O servidor recusa arrancar se houver uma rota sem política (`enforcePolicyRegistration`); o inventário é testado. |
| Rotas autenticadas sem sessão → 401 | ✅ | Teste a todas as rotas. |
| Paginação e limites de tamanho | ✅ | `limit` máximo de 200 a 500; corpo de 10 MB para ficheiros e 2 MB para CSV. |
| Contrato OpenAPI publicado | ⏳ | A gerar a partir dos esquemas zod, junto com a UI. |

## V6 Autenticação
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Palavras-passe com scrypt (parâmetros OWASP), mínimo de 12 caracteres e lista de comuns | ✅ | `src/auth/password.ts`. |
| Bloqueio após falhas e respostas iguais (sem enumeração) | ✅ | 5 falhas → 15 min; o login, o signup e os convites dão respostas idênticas (testes). |
| MFA TOTP com anti-replay, obrigatório para acções privilegiadas | ✅ | `mfa_last_step`; `mfa: 'required'` nas rotas de gestão. |
| Segredo MFA cifrado em repouso | ✅ | `mfa_secret_enc` (AES-256-GCM, AAD tenant\|campo); migração lazy dos valores antigos (teste). |
| Re-autenticação para acções críticas | ✅ | Janela de 10 min: activação, funções, desactivação de utilizadores. |
| IdP gerido (OIDC) e WebAuthn | ⏳ | Previsto em 07-SECURITY; fora do MVP. |
| Recuperação de conta e perda de MFA | 🟡 | Processo manual com verificação de identidade ([runbook](../runbooks/ACCOUNT-RECOVERY.md)); fluxo self-service por fazer. |
| Verificação de email no signup | ⏳ | Depende do fornecedor de email transaccional. |

## V7 Sessões
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Token opaco aleatório, só o hash na BD | ✅ | `src/auth/session.ts`. |
| Rotação depois do MFA; revogação no logout e ao desactivar | ✅ | Testes do E0. |
| Expiração absoluta de 12 h; inactividade de 30 min (15 min para Administrador) | ✅ | `find_session.privileged`; teste com o relógio da sessão recuado 16 min. |
| Cookie `HttpOnly`, `SameSite=Strict`, `Secure` | ✅ | Em produção, `COOKIE_SECURE` é obrigatório (config). |

## V8 Autorização
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Isolamento multiempresa na BD | ✅ | `FORCE RLS` em todas as tabelas com `tenant_id`; o role de runtime não tem BYPASSRLS (teste e verificação após restauro). |
| IDOR entre organizações | ✅ | O teste percorre todas as rotas com `:id` usando ids reais de outra organização: 0 respostas 2xx e 0 respostas 5xx; os dados ficam inalterados; `security_event` registado. |
| Escopos própria / equipa / organização | ✅ | Testes do E1 ao E4 (gestor vê só a equipa; dados clínicos só com `hr_medical`). |

## V9/V11 Criptografia
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Cifra de campo para NUIT, BI, contactos e justificativos | ✅ | `FieldCipher` com AAD. |
| Chaves em KMS com rotação | ⏳ | Hoje vêm de `FIELD_KEY` (variável de ambiente). **Antes do piloto:** KMS com envelope encryption. |
| Tokens assinados (links de ficheiros) com chave derivada | ✅ | HKDF a partir da chave mestra; validade de 5 min. |
| TLS 1.2+ | ⏳ | Depende do alojamento; obrigatório no runbook de [deploy](../runbooks/DEPLOY.md). |

## V12 Ficheiros
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Quarentena, tipo real, antivírus, hash e duplicados | ✅ | `src/files/*`, 34 testes. |
| Limpeza de ficheiros órfãos | ✅ | `cleanupOrphanFiles` no job diário (teste). |
| Object storage com cifra no servidor | ⏳ | Hoje o armazenamento é local; S3 ou equivalente a escolher. |

## V13/V14 Configuração e protecção de dados
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Segredos fora do repositório; validação de configuração no arranque | ✅ | zod em `src/config.ts`; gitleaks no CI. |
| Minimização: relatórios sem dados sensíveis | ✅ | Whitelist de colunas (teste). |
| Backups cifrados e restauro testado | ✅ | `scripts/ops/backup.ts` com `age`; o teste restaura e verifica ([runbook](../runbooks/BACKUP-RESTORE.md)). |
| Retenção e eliminação por política | ⏳ | Prazos a confirmar com o jurista ([pacote](../legal/REVIEW-PACK.md)). |

## V16 Registo e auditoria
| Requisito | Estado | Evidência / lacuna |
|---|---|---|
| Auditoria append-only e encadeada por organização | ✅ | Triggers e `verifyChain`; o teste confirma a integridade depois de toda a suite; uma adulteração é detectada após o restauro. |
| Eventos de segurança sobrevivem ao rollback | ✅ | Escritos pelo pool (autocommit). |
| Logs sem PII | 🟡 | O `logSender` regista só o domínio do destinatário. **Lacuna:** revisão completa dos logs de produção no pentest. |

## Lacunas que bloqueiam o piloto (gate)
1. Pentest externo sem vulnerabilidades críticas ou altas abertas.
2. KMS para as chaves (`FIELD_KEY`).
3. Object storage, ClamAV e domínio isolado em produção.
4. Rate limit partilhado se houver mais de uma instância.
5. Revisão jurídica concluída.
