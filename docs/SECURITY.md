# Segurança — site estático (Codeforge)

Headers (`vercel.json`, espelhados em `.htaccess`): CSP estrita (`script-src 'self'`, sem scripts inline em `index.html`), HSTS 1 ano, nosniff, X-Frame-Options DENY + `frame-ancestors 'none'`, Referrer-Policy, Permissions-Policy, COOP. `welcome.html` e `archive/` (legado com script inline) têm CSP com `'unsafe-inline'` e `noindex`.

Formulário: honeypot, tempo mínimo 3 s, throttle 30 s, `maxlength`, remoção de caracteres de controlo e `<>` no payload.

Quando o endpoint for ligado: adicionar o host a `connect-src`, e no servidor validar o esquema, aplicar rate-limit por IP, recalcular qualquer score e nunca confiar no cliente.

Outros: `/.well-known/security.txt`, `robots.txt` (bloqueia dashboard/archive), `sitemap.xml`.

# Segurança — produto (`app/`)

- **Controlos e evidência:**
  - `docs/essential/07-SECURITY.md` define os controlos;
  - `docs/essential/10-ASVS-CHECKLIST.md` faz o mapeamento ASVS L2, com o estado honesto de cada requisito;
  - `app/test/security.test.ts` é a suite de regressão (IDOR entre organizações em todas as rotas `:id`, CSRF, cabeçalhos, cookies, enumeração, RLS e auditoria).
- **Pentest externo:** ainda não foi realizado. O âmbito está pronto em `docs/essential/11-PENTEST-SCOPE.md`.
- **Runbooks:** `docs/runbooks/` (incidentes, backup e restauro, recuperação de conta, deploy).

## Divulgação responsável
Contacto: o indicado em `/.well-known/security.txt`. Pedimos que não acedam a dados de terceiros, não degradem o serviço e nos dêem um prazo razoável antes de qualquer divulgação pública.

| Severidade | Confirmação | Correcção (objectivo) |
|---|---|---|
| Crítica | 24 h | 48 h |
| Alta | 2 dias úteis | 7 dias |
| Média | 5 dias úteis | 30 dias |
| Baixa | 10 dias úteis | 90 dias |
