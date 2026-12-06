# TursiopsX — Logotipo e tipografia (referência memorizada)

## Wordmark
- Texto: **TursiopsX** — uma palavra, "T" maiúsculo e "X" maiúsculo, sem símbolo/ícone.
- Tipografia: grotesca neo-geométrica sans-serif, peso Regular (≈400), tracking normal, x-height alto.
  Traços uniformes, terminais rectos; "i" com ponto circular; "p" com descendente recta; "s" aberto.
  Equivalentes web gratuitos: **Inter Tight / Inter** (fallback: Helvetica Neue, Arial).
- "Tursiops": gradiente horizontal cinza → branco (`#A8A8A8` → `#F5F5F5`), da esquerda para a direita.
- "X": gradiente diagonal (baixo-esq. → cima-dir.) de roxo quase-preto `#1A0B2E` para violeta `#A62BEB`;
  a perna inferior esquerda dissolve-se no fundo.

## Versões
1. **Primária:** fundo preto `#000000`.
2. **Clara:** fundo branco, letras com sombra suave difusa cinza para dar contraste ao cinza claro.

## Regras
- Não alterar proporções, cores ou espaçamento; não separar o "X"; área de respiro ≥ altura do "T".
- Na web, renderizar como texto CSS/SVG (sem PNG pesado) usando os tokens `--wordmark-*` e `--brand-x-*` de `assets/css/main.css`.
