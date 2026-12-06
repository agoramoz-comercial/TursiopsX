# Segurança — site estático (Codeforge)

Headers (`vercel.json`, espelhados em `.htaccess`): CSP estrita (`script-src 'self'`, sem scripts inline em `index.html`), HSTS 1 ano, nosniff, X-Frame-Options DENY + `frame-ancestors 'none'`, Referrer-Policy, Permissions-Policy, COOP. `welcome.html` e `archive/` (legado com script inline) têm CSP com `'unsafe-inline'` e `noindex`.

Formulário: honeypot, tempo mínimo 3 s, throttle 30 s, `maxlength`, remoção de caracteres de controlo e `<>` no payload.

Quando o endpoint for ligado: adicionar o host a `connect-src`, e no servidor validar o esquema, aplicar rate-limit por IP, recalcular qualquer score e nunca confiar no cliente.

Outros: `/.well-known/security.txt`, `robots.txt` (bloqueia dashboard/archive), `sitemap.xml`.
