# TursiopsX — project guidance

- For any UI work in this repo (pages, sections, components), load the `tursiopsx-design` skill
  (`.claude/skills/tursiopsx-design/SKILL.md`) and reuse the tokens and components in `assets/css/main.css`.
- Static site (repo root), no build step. Exception: the SaaS product lives in `app/` (Node/TypeScript, see `app/README.md`) and is never deployed with the site (`.vercelignore`).
- Static site rules: Keep it dependency-free (exception: GSAP core + ScrollTrigger + SplitText vendored in `assets/vendor/gsap`, used only by `assets/js/motion.js`) and low-bandwidth (Lighthouse mobile ≥ 90).
- Copy rules: all copy in Portuguese (pt-MZ); no invented traction, claims as goals unless proven,
  no partner logos, no fake scarcity, synthetic demos must be labelled, keep the "advanced pre-seed" statement
  and the government-independence disclaimer.
- Operational rules (scoring, payload, emails, metrics, publication gate) live in `docs/WAITLIST-OPERATIONS.md`.
- Brand (logo + typography) is defined in `docs/BRAND-LOGO.md`; always follow it.
- Project skills (`.claude/skills/`): `zabataina-3000` (business strategy, growth, fundraising),
  `codeforge-3000` (software engineering & delivery), `wie-x` (planning, prompt architecture, templates).
  Load the relevant one for each task; this CLAUDE.md overrides them on copy and publication rules.
- Current site = HR OS landing (`index.html`, `assets/css/landing.css`, `assets/js/landing.js`). Old waitlist kept in `archive/`.
  Internal strategy: `docs/STRATEGY-HR-OS.md`. Demo-request payload: `docs/WAITLIST-OPERATIONS.md` §7.
- Essential package spec: `docs/essential/` (PRD onboarding, states, RBAC, data model, security, privacy). Clickable prototype with synthetic data: `essential.html` + `assets/js/essential.js` + `assets/css/essential.css`.
- Real payroll API in `app/` (migration 013, `app/src/payroll/engine.ts`, `app/src/http/routes/payroll.ts`); screens in `app/web/js/views/payroll.js` (Empresa → Payroll; Eu → Os meus recibos).
- Professional demo (synthetic): `professional.html` + `assets/js/professional.js` + `assets/js/payroll-engine.js` (pure INSS/IRPS engine, CIRPS art. 65-A table, to validate with an accountant) + `assets/css/professional.css`.
- The 3 demos share the app look via `assets/css/demo-app.css` (loaded last; paper, ink rail, signal green), same as `app/web/css/app.css`.
- Enterprise demo (synthetic): `enterprise.html` + `assets/js/enterprise.js` + `assets/css/enterprise.css` (multi-company, BI, API keys/webhooks, rule-based "AI" insights labelled as simulated, integrations, account manager). E2E tests in `tests/site/`, run by `.github/workflows/site-ci.yml`.
