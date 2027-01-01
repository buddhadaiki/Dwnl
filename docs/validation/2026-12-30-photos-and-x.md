# Fotos, carrosséis, GIF e a volta do X — 30/12/2026

Pedido: o Twitter parou de baixar. Usar o DLPanda como referência e focar em TikTok, Instagram, X e YouTube.

O desenho está em [`docs/superpowers/specs/2026-12-30-photos-and-x-design.md`](../superpowers/specs/2026-12-30-photos-and-x-design.md).

## Como foi testado

Uma cópia do app compilada com o código final, em outra pasta, com estado e destino próprios. Tem a janela verdadeira (WebView2), a fila verdadeira e os binários da instalação (yt-dlp 2026.08.19, Deno e FFmpeg). O Dwnl instalado não foi fechado nem alterado.

A extensão foi testada de dois jeitos:
- o painel real num navegador, com cliques, teclado e rolagem de verdade, contra um app simulado;
- o cliente real da extensão falando com a cópia do app pela ponte real de Native Messaging.

Os arquivos salvos foram conferidos com o FFprobe.

## Downloads reais

| Post | Resultado |
|---|---|
| X, vídeo de 5:24 | 720p e 360p oferecidos. Salvo em 360p: H.264 + AAC, 324,5 s |
| X, 4 fotos | Escolhidas 2 de 4: 2048 × 1536 e 1536 × 2048 |
| X, GIF | Salvo como `.gif`: 1280 × 578, 8 quadros |
| X, post só de texto | "Este post não tem vídeo nem foto, ou não existe mais." |
| Instagram, carrossel de 9 fotos e 1 vídeo | 10 miniaturas. Baixados só os itens marcados, pela janela e pela extensão |
| TikTok, slideshow de 16 fotos | As 16 fotos e o som em MP3 |
| TikTok, 3 vídeos | Salvos em 540 × 960, 540 × 960 e 576 × 1024 |
| YouTube, vídeo comum | 240p: H.264 + AAC, 19 s |
| YouTube, vídeo infantil | 480p: H.264 + AAC, 136 s |

Também com o app de verdade:
- **Fechar no meio:** o app foi fechado no meio do slideshow e reaberto. A fila voltou pausada e "Continuar fila" salvou os 17 arquivos, sem repetir nenhum.
- **Cancelar o post:** "Cancelar os 16 itens do post" manteve a foto já salva e não deixou arquivo pela metade.
- **Baixar de novo:** a busca refeita marcou só a foto cancelada.
- **Pedido repetido:** o mesmo envio pela extensão, duas vezes, devolveu as mesmas tarefas.

## App instalado

A 0.5.0 foi instalada por cima da 0.4.100 neste PC, pelo instalador, sem forçar o app a fechar. Fila, histórico e preferências ficaram iguais. Depois, no app instalado:
- **Pela janela:** o vídeo do TikTok que a 0.4.100 recusou duas vezes baixou em 540 × 962, e só a foto 2 de um post do X com 4 foi salva.
- **Pela extensão instalada**, num Chrome com perfil temporário e a ponte real: busca nos quatro sites e download de uma foto do Instagram, uma do TikTok e um Short em 1080p. O Short foi buscado 6 vezes seguidas na versão final, sem falha.
- **No navegador pessoal (Vivaldi)**, em 31/12: a extensão que já estava carregada passou sozinha da 0.4.100 para a 0.5.0 ao abrir o painel. Um vídeo do X foi baixado em 1276 × 720, com áudio.

Uma atualização a partir da 0.4.1 pública não foi testada.

## Defeitos achados nesta validação

**Vídeo do TikTok recusado depois de baixar.** O app exigia o tamanho exato que a página anuncia. O TikTok anuncia 576 × 1024, mas parte dos arquivos tem 540 × 960. Dos 4 vídeos medidos, 2 eram assim, e falhariam em toda tentativa com "O arquivo não passou na verificação". A regra existia desde a primeira versão do download. Agora o app aceita até 10% de diferença com a mesma proporção. Outra proporção ou outra qualidade continua sendo recusada (`TestListedSizeMayDifferSlightlyFromTheFile`).

**Vídeo do TikTok sem legenda salvo como "Media".** Agora se chama `Vídeo de <usuário>`. Conferido na janela de verdade: `Vídeo de hankgreen1.mp4`.

**Uma busca por foto depois de reabrir o app.** Cada foto levava cerca de 13 s, porque repetia a busca do post. Agora os itens de um post dividem uma busca (`TestItemsOfAPostShareOneNewSearchAfterRestart`: 5 buscas para dois posts viraram 2). Medido na janela de verdade, com o app fechado depois da 3ª foto de 16: a primeira retomada levou 10 s, com a busca, e as seguintes de 4 a 6 s cada.

**Clique duplo na extensão.** Punha o post inteiro duas vezes na fila. Agora a seleção sai do painel depois do envio.

**GIF do X na extensão.** Abria sem nada escolhido, com o botão desligado. Agora abre em MP4.

**Short do YouTube bloqueado pelo próprio Dwnl, de vez em quando.** Achado no teste do app instalado: uma busca e um download falharam com "O acesso à rede foi bloqueado pela proteção do Dwnl", e o mesmo link passou depois. Às vezes o YouTube responde com um redirecionamento para o mesmo endereço em `http://`. Aconteceu em 5 de 39 buscas seguidas do mesmo Short. O app recusa conexão sem criptografia e desistia. Agora ele pede o mesmo endereço em `https`, como os navegadores. Redirecionamento em `http` para outro site ou outra porta continua recusado (`test_redirect_to_the_same_host_in_http_is_followed_over_tls_only`).

**Limite de endereços apertado para o YouTube.** O app recusava um site com mais de 16 endereços. `www.youtube.com` respondia com exatamente 16 durante o teste, e o nome por trás dele, `youtube-ui.l.google.com`, com 20. Não foi a causa da falha acima. Agora o app confere todos os endereços e tenta os 16 primeiros; um endereço interno no meio da lista continua bloqueando (`test_long_public_answers_are_shortened_only_after_every_address_is_checked`).

Uma revisão independente também achou e confirmou problemas menores, todos corrigidos: foto JPEG progressiva válida recusada, miniatura maliciosa capaz de travar a busca, som com capa recusado, avisos fora da área visível e título comprido que escondia o número da foto.

## Revisão independente

Depois do commit das features, quatro revisores que não escreveram o código leram a mudança: três com a skill de code review (motor, app e extensão) e um com a de segurança. Outros quatro tentaram refutar cada achado. Nenhum achado foi alto ou médio.

| Achado | Veredicto | O que foi feito |
|---|---|---|
| "Tentar de novo" podia marcar outra foto, sem avisar, quando o post mudou e nem todos os itens tinham sido pedidos | Confirmado, leve | A tarefa guarda quantos itens o post tinha. Com outro número, nada vem marcado e a tela avisa |
| Post do X sem texto era salvo só com o nome do autor | Confirmado, leve | `Foto de <usuário>` ou `Vídeo de <usuário>`, como nos outros sites. Testado só com respostas simuladas |
| Título com quebra de linha salvo por versões antigas esticava a linha, na janela e no painel | Confirmado, leve | A linha volta a ter uma altura só. Medido nos dois |
| Uma foto feita de má-fé podia segurar a fila por muitos minutos ao ser conferida | Defeito provado no código; não se sabe se algum site entregaria o arquivo | A conferência para em 1 minuto e a foto é recusada |
| Um post apagado seria buscado de novo para cada item | Refutado | Nada. A recusa do site já para o post inteiro |

A revisão de segurança também leu a política de rede, os nomes de arquivo, os argumentos do yt-dlp e do FFmpeg, as mensagens da extensão e o que é mostrado na tela, sem outros achados.

Outro revisor leu depois só as correções acima, em duas passadas, e achou cinco pontos leves, todos corrigidos com teste:

- Post do X que só cita a foto de outra pessoa, sem escrever nada, saía como `Foto de <quem citou>`. Agora leva o nome de quem fez a foto. Visto só com respostas simuladas.
- "Tentar de novo" marcava tudo, sem avisar, quando a primeira busca só tinha achado um item e a nova acha vários. Agora nada vem marcado e a tela pede para escolher.
- Depois de um segundo envio com o post já diferente, um item que ainda faltava podia ficar desmarcado.
- Num post que mudou, um MP3 pedido de novo podia abrir como MP4.
- Uma condição do nome dos posts do X estava sem teste.

A revisão automática do Codex no PR 13 achou mais um, confirmado e corrigido: uma foto JPEG progressiva danificada podia ser salva como boa. O Go recusa um tipo válido desses arquivos (com marcadores de reinício e cor reduzida), e para eles o app só conferia a ordem dos marcadores. Trocando um byte por vez num arquivo de teste, 301 de 328 versões danificadas passavam. Agora cada cor é decodificada por inteiro, como nas outras fotos (`TestVerifyPhotoRejectsABrokenRestartedJPEG`).

Conferido com 291 arquivos feitos pelo Pillow, de 1 × 1 a 9248 × 6936: 195 aceitos, o maior em 2,4 s. Os outros 96 são CMYK com cor reduzida, que o Go não lê nem sem os marcadores. Um JPEG não tem soma de verificação: um dano que ainda forma uma imagem válida passa, nesta e em qualquer foto JPEG.

## Suítes automáticas

- Go, `go test -p 1 ./... -count=1`: todos os 14 pacotes com testes passaram, com e sem os binários reais. `go vet` limpo.
- Adaptador Python: 134 testes passaram.
- Janela: 53 testes passaram. Typecheck limpo.
- TypeScript: 355 passaram e 3 falharam. As falhas, e o arquivo `tests/integration/native.test.ts`, que não abre, dependem de arquivos ausentes nesta máquina: ZIPs do Deno e do FFmpeg, binários em `.tools/media` e `dwnl-test-harness.exe`. Com o computador muito carregado, os testes do instalador também estouram o limite de tempo; repetidos com folga, passaram.

## Limites

- **A rota do X pode fechar de novo.** O app usa o acesso de visitante do site, sem conta e sem cookies. O X não oferece isso como serviço, e os termos dele não permitem.
- Post protegido ou sensível do X só foi testado com respostas simuladas.
- Dois dos cinco vídeos do TikTok tentados para medir tamanho foram recusados pelo TikTok ao visitante. Não foi verificado se ainda existem.
- As fotos de um post são baixadas uma por vez.
- WebP e HEIC não são salvos.
- No navegador pessoal, só um vídeo do X foi baixado. Fotos, Instagram, TikTok e YouTube foram testados no perfil temporário.
