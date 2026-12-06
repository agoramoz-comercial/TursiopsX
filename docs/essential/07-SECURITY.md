# 07 · Segurança (OWASP ASVS 5.0 L2 · NIST SSDF)

> Mapeamento de intenção para orientar o desenho; a verificação formal ASVS será feita por equipa independente antes do piloto.

## Threat model (STRIDE resumido)
| Módulo | Ameaça | Controlo |
|---|---|---|
| Multiempresa | **I**nformation disclosure cross-tenant (IDOR) | RLS + verificação de tenant no serviço + testes automáticos IDOR em CI; 404 genérico |
| Autenticação | **S**poofing, credential stuffing | IdP, MFA obrigatório admin/RH, rate limit, detecção de passwords comprometidas, sessões revogáveis |
| Férias | **T**ampering (aprovar o próprio, saldo no cliente) | saldo calculado no servidor; regra anti-auto-aprovação; optimistic locking |
| Ausências | Divulgação de dados de saúde | classificação `highly_restricted`, papel dedicado, cifra de campo, logs de acesso |
| Documentos | Upload malicioso, path traversal | pipeline abaixo |
| Auditoria | **R**epudiation | append-only, hash encadeado, retenção |
| Exportação | Exfiltração | export assíncrono, auditado, campos sensíveis excluídos por defeito, link expira 15 min |
| API | **D**oS | rate limits por tenant/utilizador, limites de tamanho, timeouts |
| Funções | **E**levation of privilege | re-auth, diff auditado, último-admin protegido |

## Controlos por capítulo ASVS 5.0 (L2)
| Área | Implementação |
|---|---|
| Arquitectura/documentação de segurança | este pacote + ADR + threat model revisto por release |
| Autenticação | IdP gerido (OIDC), MFA TOTP/WebAuthn, recuperação segura |
| Sessões | cookies `HttpOnly; Secure; SameSite=Lax`, rotação no login, expiração ociosa 30 min (admin 15) |
| Autorização | middleware central `allow()`; nenhum endpoint sem política (teste falha build) |
| Validação/codificação | schemas de entrada (zod/pydantic), queries parametrizadas, encoding contextual na UI |
| Ficheiros | pipeline abaixo |
| Web frontend | CSP estrita sem `unsafe-inline`, HSTS, frame-ancestors none, Trusted Types onde possível |
| API | contratos OpenAPI, `Idempotency-Key`, paginação limitada, erros sem stack |
| Criptografia | TLS 1.2+; dados em repouso cifrados; cifra de campo para NUIT/BI/saúde via KMS |
| Registo | logs estruturados sem PII; auditoria separada |
| Dados | minimização, classificação, retenção ([09](09-PRIVACY-LABOUR.md)) |
| Configuração | segredos em cofre, nada no repositório; ambientes isolados |

## Pipeline de ficheiros {#ficheiros}
1. Upload para bucket de **quarentena** via URL pré-assinada (tamanho máx. 10 MB, tipo declarado).
2. Nome gerado pelo servidor (uuid); nome original só como metadado escapado.
3. Detecção de MIME por **assinatura mágica**; lista branca (PDF, PNG, JPEG, DOCX). Extensão ≠ assinatura → rejeitado.
4. Antimalware; PDFs com JavaScript/embedded → rejeitados ou sanitizados.
5. SHA-256 registado; duplicados detectados.
6. Promoção para bucket privado; acesso apenas por URL assinada temporária (≤5 min) após `allow()`.
7. Pré-visualização em domínio isolado/sandbox, `Content-Disposition: attachment` por defeito.

## NIST SSDF (SP 800-218) no ciclo
| Prática | Como |
|---|---|
| PO — preparar organização | papéis de segurança, formação, este pacote |
| PS — proteger software | branch protection, revisão obrigatória, commits assinados, segredos fora do repo |
| PW — produzir bem | threat model por épico, SAST, SCA, secret scanning, testes de autorização, SBOM por release |
| RV — responder a vulnerabilidades | `security.txt`, processo de triagem SLA (crítica 48 h), registo de incidentes |

## Gates de release
Sem vulnerabilidades críticas/altas abertas · testes IDOR verdes · SBOM gerado · restauro de backup testado no trimestre · pentest externo antes do piloto.
