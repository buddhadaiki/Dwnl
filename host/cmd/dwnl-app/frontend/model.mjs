export const terminalStates = new Set(['completed', 'canceled', 'failed']);
export const activeStates = new Set(['analyzing', 'downloading', 'muxing', 'converting', 'saving', 'canceling']);
export const stateLabels = {queued:'Na fila',analyzing:'Preparando',downloading:'Baixando',muxing:'Finalizando',converting:'Convertendo',saving:'Salvando',completed:'Concluído',canceling:'Cancelando',canceled:'Cancelado',failed:'Falhou',interrupted:'Interrompido'};
// The Downloads view keeps the latest finished items in reach of "Mostrar na pasta".
export const recentLimit = 5;
// Several items at once hide the bitrates, so their sound uses the usual one.
export const defaultBitrate = 192;

// The resolution people name, as the engine's namedSize computes it: 1080 for
// 1920×1080, a 1080×1920 Short or a 1920×800 crop; 720 and up snap to the
// standard names.
export function qualityPixels(choice) {
  const sides = [choice.width, choice.height].filter(n => Number.isFinite(n) && n > 0);
  if (!sides.length) return 0;
  const size = sides.length === 2 ? Math.max(Math.min(...sides), Math.max(...sides) * 9 / 16) : sides[0];
  return [2160, 1440, 1080, 720].find(standard => size >= standard) ?? Math.round(size);
}

export function defaultChoice(choices = []) {
  // Portrait Shorts use their shorter dimension, just like landscape videos.
  const ranked = choices.map((choice, index) => ({choice, index, quality: qualityPixels(choice)}));
  const bounded = ranked.filter(x => x.quality > 0 && x.quality <= 1080);
  const pool = bounded.length ? bounded : ranked.filter(x => x.quality > 0).sort((a, b) => a.quality - b.quality).slice(0, 1);
  pool.sort((a, b) => b.quality - a.quality || Number(b.choice.hasAudio) - Number(a.choice.hasAudio) || a.index - b.index);
  return (pool[0]?.choice ?? choices[0])?.optionId ?? '';
}

export function bytes(value) {
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < 1024) return Math.round(value) + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let amount = value / 1024, unit = 0;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit++; }
  return new Intl.NumberFormat('pt-BR', {maximumFractionDigits: amount < 10 ? 1 : 0}).format(amount) + ' ' + units[unit];
}

// Names people know from TVs and phones; codecs and containers stay internal.
export function qualityName(choice) {
  const pixels = qualityPixels(choice);
  return {0:'Qualidade padrão', 2160:'4K', 1080:'1080p Full HD', 720:'720p HD'}[pixels] ?? pixels + 'p';
}

export function clock(duration) {
  if (!Number.isFinite(duration) || duration < 0) return '';
  const seconds = Math.floor(duration);
  const rest = String(Math.floor(seconds % 3600 / 60)) + ':' + String(seconds % 60).padStart(2, '0');
  return seconds >= 3600 ? Math.floor(seconds / 3600) + ':' + rest.padStart(5, '0') : rest;
}

const photoContainers = ['jpg', 'png'], imageContainers = [...photoContainers, 'gif'];
export function choiceLabel(choice) {
  if (imageContainers.includes(choice.container)) return Object.values(choiceParts(choice)).filter(Boolean).join(' · ');
  const parts = [qualityName(choice)];
  if (choice.sizeBytes) parts.push((choice.sizeEstimated ? '≈ ' : '') + bytes(choice.sizeBytes));
  if (!choice.hasAudio && !choice.audioUnknown) parts.push('sem som');
  return parts.join(' · ');
}

// A quality chip: the resolution people name, then what it costs. The full
// label (choiceLabel) stays the chip's tip. Beside a .gif file, a video says
// that it is an MP4 rather than that it has no sound.
export function choiceParts(choice, kind) {
  if (choice.container === 'gif') return {name:'GIF', detail:'Arquivo .gif'};
  if (photoContainers.includes(choice.container)) {
    const format = choice.container.toUpperCase();
    return choice.width && choice.height ? {name:choice.width + ' × ' + choice.height, detail:format} : {name:format, detail:''};
  }
  const pixels = qualityPixels(choice);
  const name = pixels === 0 ? 'Padrão' : pixels === 2160 ? '4K' : pixels + 'p';
  const size = choice.sizeBytes ? (choice.sizeEstimated ? '≈ ' : '') + bytes(choice.sizeBytes) : '';
  const silent = !choice.hasAudio && !choice.audioUnknown;
  const detail = (kind === 'gif' && silent ? ['MP4', size] : [size, silent ? 'sem som' : '']).filter(Boolean).join(' · ');
  return {name, detail};
}

const capital = text => text.charAt(0).toUpperCase() + text.slice(1);

// What an item of a post is, told by what it can be saved as. The extension
// follows the same rule.
export function itemKind(item) {
  const choices = item.videoChoices ?? [];
  if (choices.length && choices.every(c => photoContainers.includes(c.container))) return 'photo';
  if (choices.some(c => c.container === 'gif')) return 'gif';
  return !choices.length && (item.hasAudio || item.audioUnknown) ? 'audio' : 'video';
}

const kindNames = {photo:'Foto', gif:'GIF', audio:'Som', video:'Vídeo'};
export function itemLabel(item, position) {
  const kind = itemKind(item);
  return kind === 'audio' ? kindNames.audio : kindNames[kind] + ' ' + position;
}

// What is saved when the person changes nothing: a photo as it was posted, a
// video up to 1080p and a GIF as MP4.
export function itemDefault(item) {
  const choices = item.videoChoices ?? [];
  if (itemKind(item) === 'photo') return choices[0];
  const clips = choices.filter(c => c.container !== 'gif');
  const pool = clips.length ? clips : choices;
  return pool.find(c => c.optionId === defaultChoice(pool));
}

export function itemDetail(item) {
  if (itemKind(item) === 'audio') return 'MP3';
  const choice = itemDefault(item);
  // X states no size for the clip of a GIF.
  if (choice && itemKind(item) === 'gif' && !qualityPixels(choice)) return 'MP4';
  return choice ? choiceParts(choice).name : 'Indisponível';
}

// The items of enqueueItems, in the post's order. An item with nothing to save
// is left out, so it cannot be ticked either.
export function postSelection(items, ticked, bitrateKbps) {
  return items.filter(item => ticked.has(item.itemId)).flatMap(item => {
    const choice = itemDefault(item);
    if (choice) return [{itemId:item.itemId, mode:'video', videoOptionId:choice.optionId}];
    return itemKind(item) === 'audio' ? [{itemId:item.itemId, mode:'mp3', bitrateKbps}] : [];
  });
}

// One line in place of the options when several items go together.
export function pickSummary(items, ticked) {
  const picked = items.filter(item => ticked.has(item.itemId));
  const large = picked.some(item => itemKind(item) === 'video' && qualityPixels(itemDefault(item) ?? {}) > 1080);
  const plans = [
    ['photo', 'foto no tamanho original', 'fotos no tamanho original'],
    ['video', 'vídeo em MP4', 'vídeos em MP4', large ? '' : ' até 1080p'],
    ['gif', 'GIF em MP4', 'GIFs em MP4'],
    ['audio', 'som em MP3', 'sons em MP3'],
  ];
  const parts = plans.flatMap(([kind, one, many, limit = '']) => {
    const count = picked.filter(item => itemKind(item) === kind).length;
    return count ? [(count === 1 ? one : many) + limit] : [];
  });
  return parts.length ? capital(new Intl.ListFormat('pt-BR').format(parts)) + '.' : '';
}

export function enqueueLabel(items, ticked) {
  const chosen = postSelection(items, ticked);
  if (chosen.length > 1) return 'Baixar selecionados (' + chosen.length + ')';
  const item = items.find(i => i.itemId === chosen[0]?.itemId);
  return item && itemKind(item) === 'photo' ? 'Baixar foto' : 'Baixar';
}

// Previews come from the app as JPEG data; anything else keeps the kind's icon.
export function thumbnailSource(item) {
  const source = item?.thumbnail;
  return typeof source === 'string' && source.startsWith('data:image/jpeg;base64,') ? source : '';
}

export function itemTitle(item) {
  return item.title || kindNames[itemKind(item)] + ' sem título';
}

// Items that share a title are numbered; the post itself is not.
export function postTitle(items) {
  const [first, ...rest] = items.map(item => item.title ?? '');
  const base = first.replace(/ #1$/, '');
  return (rest.some(title => title.startsWith(base + ' #')) ? base : first) || 'Post sem título';
}

// Waiting rows say where they stand: the first one after the running download
// is next, the rest count on. Other rows keep their state's name.
export function waitingLabel(queue, task) {
  if (task.state === 'converting') return stateLabels.converting + ' para ' + taskView(task).format;
  const label = stateLabels[task.state] || task.state;
  if (task.state !== 'queued') return label;
  const place = queue.filter(t => !activeStates.has(t.state)).indexOf(task);
  if (place < 0) return label;
  return place === 0 ? 'Próximo' : (place + 1) + 'º na fila';
}

// How a row speaks of its file. The saved file wins over the choice: the
// extension follows the real content.
export function taskView(task) {
  if (task.mode === 'mp3') return {icon:'mp3', format:'MP3', ...(task.postId ? {the:'o som', name:'som'} : {the:'o áudio', name:'áudio'})};
  const format = task.completedFile?.format ?? task.container;
  if (photoContainers.includes(format)) return {icon:'photo', format:format.toUpperCase(), the:'a foto', name:'foto'};
  if (format === 'gif') return {icon:'gif', format:'GIF', the:'o GIF', name:'GIF'};
  return {icon:'video', format:'MP4', the:'o vídeo', name:'vídeo'};
}

export function taskTitle(task) {
  return task.title || task.url || capital(taskView(task).name);
}

// A long title is cut on screen, but not the end that tells the items of a post
// apart.
export function titleParts(task) {
  const title = taskTitle(task);
  const mark = task.position ? title.match(/ (?:#\d+|\(som\))$/)?.[0] ?? '' : '';
  return [title.slice(0, title.length - mark.length), mark];
}

// What canceling a post stops, in order. The running item goes last: ending it
// first would start the next one.
export function postPending(tasks, postId) {
  const pending = tasks.filter(t => postId && t.postId === postId && !terminalStates.has(t.state) && t.state !== 'canceling');
  return [...pending.filter(t => !activeStates.has(t.state)), ...pending.filter(t => activeStates.has(t.state))];
}

// The places in the post that "Tentar de novo" ticks: the row's own item and
// what the post still owes. Files in the queue or saved by another attempt stay
// out; the MP3 of a video is another file, and so is the same place in a search
// that found another number of items. Null when the task is not part of a post.
export function retryPositions(tasks, task) {
  if (!task.position) return null;
  const file = t => [t.position, t.mode, t.container].join();
  const settled = new Set(tasks.filter(t => t.url === task.url && t.postItems === task.postItems && (t.state === 'completed' || !terminalStates.has(t.state))).map(file));
  const owed = tasks.filter(t => task.postId && t.postId === task.postId && !settled.has(file(t)));
  return new Set([task.position, ...owed.map(t => t.position)]);
}

// The Componentes de download row, folded: one line about the whole check.
export function dependencySummary(dependencies = []) {
  if (!dependencies.length) return 'Aguardando verificação.';
  const missing = dependencies.filter(dep => !dep.available).length;
  if (!missing) return 'Todos disponíveis.';
  return missing === 1 ? '1 indisponível.' : missing + ' indisponíveis.';
}

export function progressPercent(progress) {
  if (!progress) return null;
  let percent = progress.percent;
  if (!Number.isFinite(percent) && progress.totalBytes > 0) percent = progress.completedBytes / progress.totalBytes * 100;
  if (!Number.isFinite(percent) && progress.durationSeconds > 0) percent = progress.processedSeconds / progress.durationSeconds * 100;
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : null;
}

export function errorMessage(error) {
  if (typeof error === 'string' && error.trim()) return error;
  if (error?.message) return error.message;
  return 'Não foi possível concluir esta ação. Tente novamente.';
}

export function partitionTasks(tasks = []) {
  return {queue: tasks.filter(t => !terminalStates.has(t.state)), history: tasks.filter(t => terminalStates.has(t.state)).slice().reverse()};
}

// Tasks seen running before that are now completed: the moments worth a toast.
export function newlyCompleted(previous, tasks = []) {
  return newlyFinished(previous, tasks).filter(t => t.state === 'completed');
}

// Tasks seen running before that have now ended in any way: their icon changes.
export function newlyFinished(previous, tasks = []) {
  return tasks.filter(t => terminalStates.has(t.state) && previous.has(t.id) && !terminalStates.has(previous.get(t.id)));
}

// The notice for what just ended: one per download, and one per post once its
// last item ends. Null when nothing new was saved.
export function completionToast(previous, tasks = []) {
  for (const task of newlyFinished(previous, tasks).reverse()) {
    if (!task.postId) {
      if (task.state === 'completed') return {id:task.id, text:taskTitle(task)};
      continue;
    }
    const post = tasks.filter(t => t.postId === task.postId), saved = post.filter(t => t.state === 'completed');
    if (task.state === 'canceled' || !saved.length || post.some(t => !terminalStates.has(t.state))) continue;
    return {id:saved.at(-1).id, text:saved.length === 1 ? '1 item salvo' : saved.length + ' itens salvos'};
  }
  return null;
}

// What a view lays out: which rows, in which order and state. Progress alone
// leaves it unchanged, so only a row arriving, leaving or changing shape moves
// the list.
export function listLayout(snapshot, view) {
  const {queue, history} = partitionTasks(snapshot?.tasks);
  const rows = view === 'queue' ? [...queue, ...history.slice(0, recentLimit)] : history;
  return [view, snapshot?.paused ? 'paused' : '', snapshot?.legacyHistory?.length ?? 0, ...rows.map(t => t.id + ':' + t.state + (t.error ? '!' : ''))].join('|');
}

export function appendChoices(existing, incoming) {
  const ids = new Set(existing.map(c => c.optionId));
  return [...existing, ...incoming.filter(c => !ids.has(c.optionId) && ids.add(c.optionId))];
}

export function isVideoURL(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password; }
  catch { return false; }
}

export function pollDelay(snapshot, failures = 0, waitingForExtension = false) {
  if (failures) return Math.min(30000, 2000 * 2 ** Math.min(failures, 4));
  // Preparing takes seconds at most; following it closely unlocks Baixar at once.
  if (snapshot?.readiness === 'preparing') return 250;
  if (snapshot?.tasks?.some(t => activeStates.has(t.state))) return 1000;
  return waitingForExtension ? 2000 : 8000;
}

// While the app prepares, its capabilities are not known yet rather than
// missing: a search that finishes first must not pick MP3 or report "no video".
export function capability(snapshot, name) {
  return snapshot?.readiness === 'preparing' || Boolean(snapshot?.capabilities?.[name]);
}

// A failed or canceled download can start over from its link; '' when it cannot.
export function retryLabel(task) {
  if (!isVideoURL(task?.url ?? '')) return '';
  return {failed:'Tentar de novo', canceled:'Baixar de novo'}[task.state] ?? '';
}

// The setup ships the extension; the app reports it only when it is installed.
// The card nudges only someone whose extension never reached the app.
export function showExtensionCard(snapshot, dismissed) {
  const extension = snapshot?.extension;
  return Boolean(extension && !extension.connected && !extension.lastSeen && !dismissed);
}

// "connected" is a contact in this run of the app. An earlier contact is only
// dated: the extension may have been removed from Chrome since.
export function extensionView(extension) {
  if (extension?.connected) return {setting:'Conectada.', button:'Ver passos', wait:'Extensão conectada. Já pode baixar pelo Chrome.', connected:true};
  const seen = extension?.lastSeen ? new Date(extension.lastSeen) : null;
  const setting = seen && !Number.isNaN(seen.getTime()) ? `Última conexão em ${seen.toLocaleDateString('pt-BR')}.` : 'Ainda não conectada.';
  return {setting, button:'Conectar', wait:'Aguardando a extensão… Ao terminar, clique no ícone do Dwnl no Chrome.', connected:false};
}

// What the Atualizações row shows after a check. Without a check it only offers one.
export function updateView(info) {
  if (!info) return {status: 'Confira se há uma versão nova no GitHub.', action: 'check', notes: false};
  if (!info.available) return {status: `Você está na versão mais recente (${info.current}).`, action: 'check', notes: false};
  if (info.canInstall) return {status: `Dwnl ${info.latest} disponível.`, action: 'install', notes: true};
  return {status: `Dwnl ${info.latest} disponível. ${info.blocked ?? ''}`.trim(), action: 'check', notes: true};
}

export function downloadInProgress(snapshot) {
  return (snapshot?.tasks ?? []).some(task => activeStates.has(task.state));
}
