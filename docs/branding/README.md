# Logo Dwnl

Mão vermelha fazendo o sinal do rock e apontando para baixo, escolhida em 29/12/2026. A silhueta segue as alturas das letras de "dwnl": o d e o l são os dedos levantados, o w e o n são os dobrados, e a palma termina na ponta de uma seta.

- `dwnl-logo.svg`: o desenho mestre, numa grade de 48 unidades. Três unidades são um pixel no ícone de 16 px, então as bordas retas ficam nítidas.
- `dwnl-logo.png`: o mestre em 1536 × 1536, com fundo transparente. É dele que saem todos os ícones.
- Cor: `#e8202c`. O azul continua sendo o destaque dos botões; o vermelho na interface é só do logo e dos erros.

## Trocar o logo

1. Edite o SVG e exporte o PNG em 1536 × 1536.
2. Rode `python tools/logo-art.py` para refazer os ícones do Chrome, da bandeja e do instalador.
3. Rode `./.tools/go/bin/go.exe -C host generate ./cmd/dwnl-app` para refazer o ícone do programa. Um teste falha se ele ficar desatualizado.
4. Copie o desenho para cada `brand-mark` em `host/cmd/dwnl-app/frontend/index.html` (são dois), `extension/desktop-popup.html` e `extension/popup.html`.
5. Se a cor mudar, troque também `--brand` e `--brand-soft` em `host/cmd/dwnl-app/frontend/style.css` (claro e escuro), o `fill` de `.brand-mark` em `extension/desktop-popup.css` e `extension/popup.css`, e `PANELS` em `tools/logo-art.py`, antes do passo 2.

A chave e o ID da extensão não dependem do logo.
