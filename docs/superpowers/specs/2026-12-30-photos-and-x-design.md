# Dwnl: X de volta, fotos com seleção, GIF e vídeos infantis

Data: 2026-12-30. Estado: aprovado pelo usuário ("Fazer tudo — Rota anônima no X, fotos com seleção, GIF e vídeos infantis do YouTube"). Referência de uso: DLPanda.

## Por quê

- O X parou: `cdn.syndication.twimg.com/tweet-result`, a única rota que o Dwnl usava, responde 403 para todo mundo desde 18/12/2026. Atualizar o yt-dlp não resolve.
- Posts de foto e carrosséis do TikTok e do Instagram falham inteiros, até quando têm um vídeo no meio.
- Vídeos do YouTube marcados como infantis falham.

## Decisões do usuário

1. **X** pelo acesso de visitante do próprio site, sem conta nem cookies. O usuário foi avisado de que os termos do X não permitem, de que isso envia um código público do X que o app bloqueava, e de que o X pode fechar essa porta de novo.
2. **Fotos e carrosséis**: lista com caixas de seleção e miniaturas, tudo marcado por padrão; o usuário desmarca o que não quer. Um arquivo por item na pasta, **sem ZIP**. O som do slideshow do TikTok sai em MP3. Se o site começar a recusar no meio, a fila daquele post para.
3. **GIF do X**: MP4 por padrão, com opção `.gif`.
4. **Vídeos infantis do YouTube**: aceitar mais um modo de acesso, sem login.

Ficam para depois: slideshow como vídeo com som, 1080p só em HEVC no TikTok, atualização do yt-dlp.

## Caminhos considerados

| Caminho | A favor | Contra |
|---|---|---|
| **Um download por item (escolhido)** | reaproveita fila, histórico, verificação e recuperação | um post de 9 fotos ocupa 9 registros e lê a página 9 vezes (~4 s por foto) |
| Um download por post | uma linha no histórico | estados parciais, tipo novo de arquivo, fila e recuperação refeitas |
| ZIP por post | um arquivo só | o usuário não quer descompactar nada |

Uma foto é **mais uma escolha em `videoChoices`**, com `container` `jpg` ou `png`. O modo continua `"video"`. O som é um item sem escolhas de vídeo e com áudio.

## Limites que não mudam

- Só hosts da lista do adaptador, IP público fixado, HTTPS, sem cookies, sem conta, sem captcha, sem serviço de terceiros. 401, 403 e 429 encerram. Isso vale também para as miniaturas: a primeira recusa acaba com elas, sem derrubar a busca.
- Um post do X que cita outro traz só a própria mídia. A do post citado entra quando o post não tem nenhuma. Se ele também não tem texto, o nome do arquivo é o de quem fez a mídia citada.
- `tiktokcdn-eu.com` entra na lista de hosts: é o servidor de fotos do TikTok para a Europa, ao lado do `-us` que já estava lá.
- O único `Authorization` aceito é o valor público fixo do yt-dlp (`TwitterIE._AUTH`), e só em dois endereços: `POST https://api.x.com/1.1/guest/activate.json` e `GET https://x.com/i/api/graphql/<TwitterIE._GRAPHQL_ENDPOINT>`. O `x-guest-token` só vai no segundo. Um redirecionamento para fora deles perde os dois.
- A identidade salva de vídeos e MP3 já na fila não muda. Todo campo novo salvo é opcional.

## Comportamento

### Posts
- `x.com/…/photo/2` e `/video/2` valem pelo post inteiro.
- Cartões de link (`summary`, `summary_large_image`, `player`) são ignorados: não derrubam o post e não levam a outro site.
- Post sensível, protegido ou retido: "A plataforma bloqueou o acesso a este conteúdo."
- Post sem mídia ou apagado: "Este post não tem vídeo nem foto, ou não existe mais."
- Item que não dá para ler fica de fora; os outros continuam, e a tela avisa.
- Títulos repetidos no mesmo post ganham ` #N`, com a posição do item na lista que a pessoa vê (a mesma de "Foto N"). Sem legenda, o nome é `Foto de <usuário>` ou `Vídeo de <usuário>`.

### Foto
- O arquivo é salvo byte a byte como veio, sem recompressão. Antes disso o app decodifica a imagem inteira, em até 1 minuto: arquivo cortado ou que não é JPEG nem PNG não é salvo. A extensão segue o conteúdo real.
- WebP e HEIC ficam de fora por enquanto.

### Vídeo
- O tamanho anunciado pela página pode diferir do arquivo em até 10% de cada lado, com a mesma proporção. O TikTok anuncia 576 × 1024 para arquivos de 540 × 960. Outra proporção ou outra qualidade continua sendo recusada.

### Seleção
- Post com 2 ou mais itens: grade com miniatura, caixa e nome (`Foto 1`, `Vídeo 10`, `GIF 2`, `Som`), com `1080 × 1350`, `1080p` ou `MP3` embaixo. Tudo marcado. Um botão marca ou desmarca todos.
- 2 ou mais marcados: botão `Baixar selecionados (N)` (na extensão, `Adicionar selecionados (N)`). Fotos no tamanho original, vídeos em MP4 na melhor qualidade até 1080p, GIF em MP4, som em MP3 na taxa padrão.
- 1 marcado: aparecem as opções daquele item (qualidade, MP3, `.gif`), como num vídeo sozinho.
- Nada marcado: botão desativado.
- Sem miniatura: quadro com o ícone do tipo.
- O envio é um pedido só: entram todos ou nenhum. Repetir o mesmo pedido não duplica.

### Fila
- Depois de reabrir o app, os itens de um post que ainda esperam usam uma busca só, em vez de repetir a busca a cada item.
- Os itens de um envio compartilham `postId`. Se um deles falha porque o site recusou, os que ainda esperam falham juntos, com uma mensagem que diz isso.
- Uma ação cancela os itens do post que ainda esperam. "Tentar de novo" busca o link e marca os itens daquele post que não foram baixados. Se o post tiver agora outro número de itens, nada vem marcado e a tela avisa. O mesmo vale quando a primeira busca só achou um item e a nova acha vários.
- Um aviso por post quando o último item termina, não um por arquivo.

### Miniaturas
- Buscadas pelo mesmo transporte, no fim da análise, em até 8 s e 4 por vez. O que não chegar a tempo fica com o ícone.
- O app reduz para no máximo 160 px, em JPEG. Total por análise: 256 KiB.
- Só para posts com 2 ou mais itens e para foto sozinha.

## Contrato

- `VideoChoice.container` e `CompletedFile.format`: ganham `jpg`, `png`, `gif`.
- `MediaItem.thumbnail` (opcional): `data:image/jpeg;base64,…`, até 16.384 caracteres.
- Código de erro novo: `NO_MEDIA`.
- Método novo `enqueueItems`: `{requestId, analysisId, destinationId, items: [{itemId, mode: "video", videoOptionId} | {itemId, mode: "mp3", bitrateKbps}]}`, de 1 a 100 itens sem repetir `itemId`, `requestId` de até 120 caracteres. Resposta: `{tasks: [...]}`.
- `Task` ganha `postId`, `position` (a partir de 1), `postItems` (quantos itens a busca achou) e `container`, todos opcionais.

## Compatibilidade

- Extensão antiga: continua funcionando para vídeo sozinho. Posts com fotos exigem a versão nova; as extensões 0.4.0 em diante se recarregam sozinhas.
- Voltar para uma versão antiga do app depois de salvar uma foto faz a fila ser recusada. Vai nas notas da versão.
- A versão sobe para 0.5.0.
