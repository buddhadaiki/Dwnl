import {activeStates, terminalStates, stateLabels, recentLimit, defaultBitrate, choiceLabel, choiceParts, itemKind, itemLabel, itemDetail, itemDefault, itemTitle, postTitle, postSelection, pickSummary, enqueueLabel, thumbnailSource, taskView, taskTitle, titleParts, postPending, retryPositions, bytes, clock, progressPercent, errorMessage, partitionTasks, newlyFinished, completionToast, listLayout, appendChoices, isVideoURL, pollDelay, capability, showExtensionCard, extensionView, retryLabel, updateView, downloadInProgress, waitingLabel, dependencySummary} from './model.mjs';

const $ = id => document.getElementById(id);
const state = {snapshot:null, analysis:null, ticked:new Set(), item:null, view:'queue', analyzing:false, enqueuing:false, loadingFormats:false, requestId:null, requestKey:null, failures:0, pollTimer:null, refreshing:false, selectionVersion:0, exiting:false, archiving:false, seen:null, toastTask:null, toastTimer:null, pastedWhileAnalyzing:false, analyzeWhenReady:false, retry:null, cancelingPosts:new Set(), extensionDismissed:false, copyTimer:null, removeId:null, removing:false, renameId:null, renaming:false, layout:null, finishing:new Set(), transition:null, landing:null};
// Remembered per WebView profile; the card is a nudge, Settings always keep the steps.
const extensionDismissKey = 'dwnl.extensionCardDismissed';
try { state.extensionDismissed = window.localStorage.getItem(extensionDismissKey) === '1'; } catch {}
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icons = {
  video:'<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9.5 4.5 2.5-4.5 2.5z"/>',
  photo:'<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m3.5 17.5 5-4.5 3.5 3 3.5-3.5 5 4.5"/>',
  gif:'<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 10.4a2 2 0 1 0 .2 3.1v-1.4H8.8M13 10v4M16 14v-4h2M16 12.1h1.6"/>',
  mp3:'<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  completed:'<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16.2 9.6"/>',
  failed:'<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/>',
  canceled:'<circle cx="12" cy="12" r="9"/><path d="M8.5 15.5l7-7"/>',
  folder:'<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  play:'<path d="M8 5.8v12.4a.8.8 0 0 0 1.2.7l9.6-6.2a.8.8 0 0 0 0-1.4L9.2 5.1A.8.8 0 0 0 8 5.8z"/>',
  pencil:'<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="m14 8 3 3"/>',
  close:'<path d="M7 7l10 10M17 7 7 17"/>',
  retry:'<path d="M20 11a8 8 0 0 0-14.3-4.6L4 8.5M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 14.3 4.6L20 15.5M20 20v-4.5h-4.5"/>',
};
const icon = name => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' + icons[name] + '</svg>';

// Layout changes play as view transitions: pages crossfade under the sidebar, rows
// glide to their new place, arrivals fade in and departures fade out. Without
// support, under reduced motion or while the window is hidden, they just happen.
const transitionNames = new Map();
const transitionName = id => {
  if (!transitionNames.has(id)) transitionNames.set(id, 'task-' + transitionNames.size);
  return transitionNames.get(id);
};
const still = () => typeof document.startViewTransition !== 'function' || document.hidden || Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
// Dialogs sit under the transition layer, so moving rows would draw over one
// that is open or still fading out.
const dialogShown = () => [...document.querySelectorAll('dialog')].some(dialog => window.getComputedStyle(dialog).display !== 'none');
function animate(kind, update) {
  // A list change never cuts a running transition short; it lands in its live view.
  if (still() || kind === 'list' && (state.transition || dialogShown())) { update(); return Promise.resolve(); }
  const root = document.documentElement;
  root.classList.remove('vt-tabs', 'vt-list');
  root.classList.add('vt-' + kind);
  const transition = document.startViewTransition(update);
  state.transition = transition;
  transition.ready.catch(() => {});
  const done = () => {
    if (state.transition !== transition) return;
    state.transition = null;
    root.classList.remove('vt-tabs', 'vt-list');
  };
  transition.finished.then(done, done);
  return transition.updateCallbackDone;
}
// Let a dialog fade out before the list behind it moves.
async function closeDialog(dialog) {
  dialog.close();
  if (!still()) await new Promise(resolve => setTimeout(resolve, 180));
}

async function call(method, payload = {}, timeout = 15000) {
  const bridge = window.go?.main?.App?.Call;
  if (typeof bridge !== 'function') throw new Error('A interface não conseguiu conectar ao aplicativo. Feche e abra o Dwnl novamente.');
  let timer;
  try {
    const result = await Promise.race([
      bridge(method, JSON.stringify(payload)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('O aplicativo demorou para responder. Tente novamente; sua fila permanece preservada.')), timeout); }),
    ]);
    const parsed = typeof result === 'string' ? JSON.parse(result) : result;
    // The native method returns data directly and rejects on operational errors.
    return parsed;
  } finally { clearTimeout(timer); }
}

function notice(id, value) {
  const element = $(id);
  element.textContent = value ? errorMessage(value) : '';
  element.hidden = !value;
}

const mode = () => document.querySelector('input[name="mode"]:checked')?.value ?? 'video';
function setMode(value) { $(value === 'mp3' ? 'mode-mp3' : 'mode-video').checked = true; }

// The sidebar's pages are peers: the page crossfades and the indicator slides.
const pages = [['nav-queue','queue','Downloads'],['nav-history','history','Histórico'],['nav-settings','settings','Configurações']];
function showView(view) {
  if (view === state.view) { renderView(); return Promise.resolve(); }
  return animate('tabs', () => { state.view = view; renderView(); });
}
function renderView() {
  const view = state.view;
  for (const [id, name, title] of pages) {
    $(id).classList.toggle('selected', view === name);
    if (view === name) { $(id).setAttribute('aria-current','page'); $(id).append($('nav-indicator')); $('page-title').textContent = title; }
    else $(id).removeAttribute('aria-current');
  }
  $('composer').hidden = view !== 'queue';
  $('transfers').hidden = view === 'settings';
  $('settings-page').hidden = view !== 'settings';
  $('queue-hint').hidden = view !== 'queue';
  renderTasks();
  renderExtension();
}

function renderExtension() {
  const extension = state.snapshot?.extension;
  $('extension-card').hidden = state.view !== 'queue' || !showExtensionCard(state.snapshot, state.extensionDismissed);
  $('extension-setting').hidden = !extension;
  $('nav-extension').hidden = !extension;
  if (!extension) return;
  $('nav-extension').classList.toggle('connected', Boolean(extension.connected));
  $('nav-extension').title = 'Extensão do Chrome: ' + (extension.connected ? 'conectada' : 'não conectada');
  // Long paths wrap after a separator, never inside a folder name; <wbr> adds no copied text.
  const folder = $('extension-folder');
  if (folder.dataset.path !== extension.folder) {
    folder.dataset.path = extension.folder;
    folder.replaceChildren(...extension.folder.split(/(?<=\\)/).flatMap((part, index) => index ? [document.createElement('wbr'), part] : [part]));
  }
  const view = extensionView(extension);
  $('extension-setting-status').textContent = view.setting;
  $('extension-setting-button').textContent = view.button;
  $('extension-wait').textContent = view.wait;
  $('extension-wait').classList.toggle('connected', view.connected);
}

function openExtensionSteps() {
  notice('extension-error', null);
  $('extension-dialog').showModal();
  schedulePoll();
}

// These run in the window only; the extension bridge cannot reach them.
async function windowAction(button, name) {
  const run = window.go?.main?.App?.[name];
  button.disabled = true;
  notice('extension-error', null);
  try {
    if (typeof run !== 'function') throw new Error('Esta ação não está disponível. Feche e abra o Dwnl novamente.');
    await run();
  } catch (error) { notice('extension-error', error); }
  finally { button.disabled = false; }
}

const copyButtons = ['extension-copy-address','extension-copy'];
async function copyText(button, text) {
  if (!text) return;
  notice('extension-error', null);
  try {
    const copied = await (window.runtime?.ClipboardSetText?.(text) ?? navigator.clipboard.writeText(text));
    if (copied === false) throw new Error('clipboard');
    for (const id of copyButtons) $(id).textContent = 'Copiar';
    button.textContent = 'Copiado';
    clearTimeout(state.copyTimer);
    state.copyTimer = setTimeout(() => { for (const id of copyButtons) $(id).textContent = 'Copiar'; }, 2000);
  } catch { notice('extension-error', 'Não foi possível copiar. Selecione o texto e use Ctrl+C.'); }
}

function renderReadiness() {
  const snapshot = state.snapshot;
  const ready = snapshot?.readiness === 'ready';
  const preparing = !snapshot || snapshot.readiness === 'preparing';
  const service = $('service-status');
  service.className = 'service-status ' + (state.failures ? 'failed' : ready ? 'ready' : '');
  $('service-label').textContent = state.failures ? 'Reconectando…' : ready ? 'Pronto' : preparing ? 'Preparando…' : 'Requer atenção';
  service.title = $('service-label').textContent;
  $('nav-version').textContent = snapshot?.version ? 'Dwnl ' + snapshot.version : '';
  $('version-label').textContent = snapshot?.version ? 'Dwnl ' + snapshot.version + ' para Windows' : 'Dwnl para Windows';
  const folder = snapshot?.destination?.label;
  $('destination-label').textContent = folder || 'Escolha uma pasta para salvar';
  $('destination-label').title = folder || '';
  $('settings-destination-label').textContent = folder || 'Nenhuma pasta escolhida.';
  $('start-at-login').checked = Boolean(snapshot?.startAtLogin);
  const serviceError = snapshot?.error || (snapshot?.readiness === 'degraded' ? 'Alguns componentes não estão disponíveis. Veja em Configurações.' : '');
  notice('service-notice', serviceError);
  // A search reads no queue state, so the app answers it while it prepares.
  const canAnalyze = Boolean(snapshot) && state.failures === 0 && capability(snapshot, 'networkAccess');
  $('analyze-button').disabled = state.analyzing || !canAnalyze;
  $('analyze-button').textContent = state.analyzing ? 'Buscando…' : 'Buscar';
  $('source-hint').textContent = preparing ? 'Preparando os componentes de download. Pode colar o link: a busca já funciona.' : 'YouTube, TikTok, Instagram e X. Ao colar, a busca começa na hora.';
  // A link pasted while the app was preparing keeps the paste promise once it is ready.
  if (canAnalyze && state.analyzeWhenReady && !state.analyzing) { state.analyzeWhenReady = false; queueMicrotask(analyzeIfLink); }
  const dependencies = snapshot?.dependencies ?? [];
  $('dependency-summary').textContent = dependencySummary(dependencies);
  $('dependency-list').innerHTML = dependencies.length ? dependencies.map(dep => '<li><span>' + escapeHTML(dep.name) + '</span><span>' + escapeHTML(dep.available ? dep.version || 'Disponível' : 'Indisponível') + '</span></li>').join('') : '<li>Aguardando verificação dos componentes.</li>';
  updateSelection();
}

// Each row has one worded way forward (the folder, starting over, or
// cancelling what runs now); the rest are icons whose tip names the action.
// left counts what a post still has to do, on the one row that speaks for it.
function taskActions(task, left) {
  if (!terminalStates.has(task.state)) return [
    ...(left > 1 ? [{name:'cancelPost', label:state.cancelingPosts.has(task.postId) ? 'Cancelando…' : 'Cancelar os ' + left + ' itens do post', busy:state.cancelingPosts.has(task.postId)}] : []),
    activeStates.has(task.state) ? {name:'cancel', label:'Cancelar', style:'outline'} : {name:'cancel', icon:'close', tip:'Cancelar'},
  ];
  const remove = {name:'remove', icon:'close', tip:'Apagar do histórico'};
  if (task.state !== 'completed' || !task.completedFile) {
    const retry = retryLabel(task);
    return retry ? [{name:'retry', label:retry, icon:'retry'}, remove] : [remove];
  }
  const media = taskView(task).the;
  return [{name:'openFolder', label:'Mostrar na pasta', icon:'folder'}, {name:'openFile', icon:'play', tip:'Abrir ' + media}, {name:'rename', icon:'pencil', tip:'Renomear ' + media}, remove];
}
function actionButton(task, {name, label, icon: iconName, tip, style, busy}) {
  const attributes = ' data-action="' + name + '" data-id="' + escapeHTML(task.id) + '"' + (busy || name === 'cancel' && task.state === 'canceling' ? ' disabled' : '');
  if (label) return '<button type="button"' + (style ? ' class="' + style + '"' : '') + attributes + '>' + (iconName ? icon(iconName) : '') + escapeHTML(label) + '</button>';
  return '<button type="button" class="icon-only"' + attributes + ' data-tip="' + escapeHTML(tip) + '" aria-label="' + escapeHTML(tip) + '">' + icon(iconName) + '</button>';
}

// Rows are updated in place, so progress bars animate between polls and
// hovered or focused buttons survive each refresh.
// The running download is tinted and leads with its percentage; waiting rows
// name their place in the line.
function updateRow(row, task, status, left) {
  const signature = JSON.stringify([task, status, left, state.cancelingPosts.has(task.postId)]);
  if (row.dataset.signature === signature) return;
  row.dataset.signature = signature;
  const active = activeStates.has(task.state);
  row.className = 'task ' + task.state + (active ? ' active' : '');
  const view = taskView(task);
  const kind = terminalStates.has(task.state) ? task.state : view.icon;
  if (row.dataset.icon !== kind) { row.querySelector('.task-icon').innerHTML = icon(kind); row.dataset.icon = kind; }
  const heading = row.querySelector('.task-title');
  heading.title = taskTitle(task);
  const [title, mark] = titleParts(task);
  heading.replaceChildren(...[title, mark].filter(Boolean).map(text => {
    const part = document.createElement('span');
    part.textContent = text;
    return part;
  }));
  const percent = progressPercent(task.progress);
  const percentLabel = row.querySelector('.task-percent');
  percentLabel.hidden = !active || percent === null;
  percentLabel.textContent = active && percent !== null ? Math.round(percent) + '%' : '';
  const received = bytes(task.progress?.completedBytes), total = bytes(task.progress?.totalBytes);
  const size = task.state === 'completed' ? bytes(task.completedFile?.sizeBytes) : received && total ? received + ' de ' + total : received;
  const meta = [status, view.format, size].filter(Boolean);
  row.querySelector('.task-meta').innerHTML = meta.map((text, index) => '<span' + (index === 0 ? ' class="task-status"' : '') + '>' + escapeHTML(text) + '</span>').join('');
  const progress = row.querySelector('.progress');
  progress.hidden = !active;
  progress.classList.toggle('indeterminate', percent === null);
  progress.setAttribute('aria-label', status);
  if (percent === null) progress.removeAttribute('aria-valuenow'); else progress.setAttribute('aria-valuenow', String(Math.round(percent)));
  progress.firstElementChild.style.transform = percent === null ? '' : 'scaleX(' + (percent / 100) + ')';
  const error = row.querySelector('.task-error');
  error.textContent = task.error ? errorMessage(task.error) : '';
  error.hidden = !task.error;
  const actions = taskActions(task, left);
  const actionKey = actions.map(a => a.name + ':' + (a.tip ?? a.label)).join() + (task.state === 'canceling' ? ':busy' : '');
  if (row.dataset.actions !== actionKey) {
    row.dataset.actions = actionKey;
    row.querySelector('.task-actions').innerHTML = actions.map(a => actionButton(task, a)).join('');
  }
}

function renderList(container, tasks) {
  const rows = new Map([...container.children].map(row => [row.dataset.id, row]));
  const posts = new Set();
  tasks.forEach((task, index) => {
    let row = rows.get(task.id);
    rows.delete(task.id);
    if (!row) {
      row = document.createElement('article');
      row.dataset.id = task.id;
      row.style.setProperty('--vt', transitionName(task.id));
      if (task.id === state.landing) row.style.setProperty('--vt-class', 'landing');
      row.innerHTML = '<span class="task-icon"></span><div class="task-body"><div class="task-head"><h3 class="task-title"></h3><span class="task-percent" hidden></span></div><div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" hidden><div class="progress-fill"></div></div><p class="task-meta"></p><p class="task-error" hidden></p></div><div class="task-actions"></div>';
    }
    const left = posts.has(task.postId) ? 0 : postPending(tasks, task.postId).length;
    if (left) posts.add(task.postId);
    updateRow(row, task, waitingLabel(tasks, task), left);
    if (state.finishing.has(task.id)) settleIcon(row.querySelector('.task-icon'));
    if (container.children[index] !== row) container.insertBefore(row, container.children[index] ?? null);
  });
  for (const row of rows.values()) row.remove();
}

// A download that just ended swaps its icon with a short reveal.
function settleIcon(element) {
  element.classList.remove('settled');
  void element.offsetWidth;
  element.classList.add('settled');
  element.addEventListener('animationend', () => element.classList.remove('settled'), {once:true});
}

function renderTasks() {
  const {queue, history} = partitionTasks(state.snapshot?.tasks);
  const queueView = state.view === 'queue';
  const tasks = queueView ? queue : history;
  const recent = queueView ? history.slice(0, recentLimit) : [];
  const historyView = state.view === 'history';
  $('archive-history').hidden = !historyView;
  $('history-count').hidden = !historyView || history.length === 0;
  $('history-count').textContent = history.length === 1 ? '1 item' : history.length + ' itens';
  $('history-hint').hidden = !historyView || history.length === 0;
  $('empty-sites').hidden = !queueView;
  $('archive-history').disabled = state.archiving || history.length === 0 || state.failures > 0;
  $('history-status').hidden = queueView || !$('history-status').textContent;
  const limitReached = (state.snapshot?.tasks?.length ?? 0) >= 200;
  $('queue-limit-notice').hidden = !limitReached;
  $('queue-limit-text').textContent = history.length ? 'Limite de 200 registros atingido. Limpe o histórico para liberar espaço na fila.' : 'Limite de 200 registros atingido. Depois de concluir ou cancelar downloads, limpe o histórico para liberar espaço na fila.';
  $('show-history-limit').hidden = !queueView;

  $('queue-count').textContent = queue.length;
  $('queue-count').hidden = queue.length === 0;
  // The page title already names the history; the queue has its own heading.
  $('task-count').textContent = tasks.length ? String(tasks.length) : '';
  $('list-heading').hidden = !queueView || queue.length === 0;
  $('paused-notice').hidden = !queueView || !state.snapshot?.paused || queue.length === 0;
  renderList($('task-list'), tasks);
  renderList($('recent-list'), recent);
  $('recent-section').hidden = recent.length === 0;

  const legacy = state.snapshot?.legacyHistory ?? [];
  $('legacy-section').hidden = !historyView || legacy.length === 0;
  const legacySignature = JSON.stringify(legacy);
  if (legacySignature !== state.legacySignature) {
    $('legacy-list').innerHTML = legacy.slice().reverse().map(record => {
      const file = record.completedFile;
      const name = file?.path ? file.path.replaceAll('\\','/').split('/').pop() : 'Download anterior';
      const status = stateLabels[record.state] || record.state;
      const kind = terminalStates.has(record.state) ? record.state : 'video';
      return '<article class="task ' + escapeHTML(record.state) + '"><span class="task-icon">' + icon(kind) + '</span><div><h3 class="task-title" title="' + escapeHTML(name) + '">' + escapeHTML(name) + '</h3><p class="task-meta"><span class="task-status">' + escapeHTML(status) + '</span>' + (file?.format ? '<span>' + escapeHTML(file.format.toUpperCase()) + '</span>' : '') + (file?.sizeBytes ? '<span>' + escapeHTML(bytes(file.sizeBytes)) + '</span>' : '') + '</p>' + (record.error ? '<p class="task-error">' + escapeHTML(errorMessage(record.error)) + '</p>' : '') + '</div></article>';
    }).join('');
    state.legacySignature = legacySignature;
  }
  const empty = tasks.length === 0 && recent.length === 0 && (queueView || legacy.length === 0);
  $('empty-state').hidden = !empty;
  $('empty-state').querySelector('h3').textContent = queueView ? 'Nenhum download na fila' : 'Nada no histórico ainda';
  $('empty-state').querySelector('p').textContent = queueView ? 'Cole um link acima para começar. Os downloads continuam mesmo com a janela fechada.' : 'Os arquivos baixados aparecem aqui, com atalho para a pasta.';
  state.layout = listLayout(state.snapshot, state.view);
}

function showToast({id, text}) {
  state.toastTask = id;
  $('toast-title').textContent = text;
  $('toast').classList.remove('leaving');
  $('toast').hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(hideToast, 8000);
}
// Fade out first; the 200ms matches the toast transition.
function hideToast() {
  clearTimeout(state.toastTimer);
  state.toastTask = null;
  $('toast').classList.add('leaving');
  state.toastTimer = setTimeout(() => { $('toast').hidden = true; $('toast').classList.remove('leaving'); }, 200);
}

// Quality and bitrate are radio chips; their checked value is the choice.
const picked = name => document.querySelector('input[name="' + name + '"]:checked')?.value ?? '';
function currentChoice() {
  return state.item?.videoChoices?.find(c => c.optionId === picked('quality'));
}

// An item can be ticked when it has something to save and the app can save it now.
function usable(item) {
  const [pick] = postSelection([item], new Set([item.itemId]));
  return Boolean(pick && capability(state.snapshot, pick.mode));
}
function tickedNow() {
  return new Set(state.analysis.items.filter(item => state.ticked.has(item.itemId) && usable(item)).map(item => item.itemId));
}

// A photo and a silent GIF have no sound to offer: their files are the only choice.
function filesOnly(item) {
  const kind = itemKind(item);
  return kind === 'photo' || kind === 'gif' && !item.hasAudio && !item.audioUnknown;
}

function updateSelection() {
  const analysis = state.analysis;
  $('selection').hidden = !analysis;
  $('enqueue-button').hidden = !analysis;
  // With something found, its options take the hint's place.
  $('source-hint').hidden = Boolean(analysis);
  // Once a link is found, Baixar is the one primary action; Buscar steps back.
  $('analyze-button').classList.toggle('primary', !analysis);
  if (!analysis) return;
  const items = analysis.items, post = items.length > 1;
  const ticked = post ? tickedNow() : new Set([items[0].itemId]);
  // One item has its own options; several follow the summary.
  const item = ticked.size === 1 ? items.find(i => ticked.has(i.itemId)) : null;
  if (item !== state.item) selectItem(item);
  $('media-meta').textContent = [new URL(analysis.sourceUrl).hostname.replace(/^www\./, ''), clock(item?.durationSeconds)].filter(Boolean).join(' · ');
  // A search can finish before the app is ready; the queue opens right after.
  const preparing = state.snapshot?.readiness === 'preparing';
  const preparingText = 'Preparando os componentes de download. Baixar libera em instantes.';
  if (post) {
    const usableItems = items.filter(usable);
    $('post-items').querySelectorAll('input').forEach((input, index) => {
      input.disabled = !usableItems.includes(items[index]);
      input.checked = ticked.has(items[index].itemId);
    });
    $('tick-all').disabled = !usableItems.length;
    $('tick-all').textContent = usableItems.length && ticked.size === usableItems.length ? 'Desmarcar todos' : 'Marcar todos';
    $('post-summary').hidden = Boolean(item);
    $('post-summary').textContent = !usableItems.length ? 'Nada deste post pode ser baixado agora.' : !ticked.size ? 'Marque pelo menos um item.' : preparing ? preparingText : pickSummary(items, ticked);
  }
  $('pick').hidden = !item;
  let ready = ticked.size > 1;
  if (item) {
    const kind = itemKind(item), mp3 = mode() === 'mp3';
    const videoAvailable = Boolean(capability(state.snapshot, 'video') && item.videoChoices?.length);
    const mp3Available = Boolean(capability(state.snapshot, 'mp3') && (item.hasAudio || item.audioUnknown));
    const silent = filesOnly(item);
    $('mode-label').hidden = $('mode-field').hidden = silent;
    $('quality-label').textContent = !silent ? 'Qualidade' : kind === 'photo' ? 'Tamanho' : 'Formato';
    $('quality-field').hidden = mp3;
    $('bitrate-field').hidden = !mp3;
    $('more-formats').hidden = mp3 || !item.formatsCursor;
    $('more-formats').disabled = state.loadingFormats;
    $('more-formats').textContent = state.loadingFormats ? 'Carregando…' : 'Mostrar mais qualidades';
    $('mode-video').disabled = !videoAvailable;
    $('mode-mp3').disabled = !mp3Available;
    const choice = currentChoice();
    ready = Boolean(mp3 ? mp3Available : videoAvailable && choice);
    $('format-hint').textContent = preparing ? preparingText : mp3 ? (mp3Available ? '' : kind === 'audio' ? 'Este som não pode ser baixado agora.' : 'Áudio indisponível para este vídeo.') : !videoAvailable ? (kind === 'photo' ? 'Esta foto não pode ser baixada agora.' : 'Nenhuma qualidade de vídeo disponível.') : silent || !choice || choice.hasAudio ? '' : choice.audioUnknown ? 'O som será confirmado durante o download.' : 'Este vídeo não tem som.';
  }
  $('enqueue-button').disabled = state.enqueuing || preparing || !ready || !state.snapshot?.destination?.destinationId || state.failures > 0;
  $('enqueue-label').textContent = state.enqueuing ? 'Adicionando…' : enqueueLabel(items, ticked);
}

// What the search found: a post with several items opens as tiles, all ticked
// unless a retry only owes some; anything else opens at its own options. A post
// with another number of items gained or lost some, so the places a retry knows
// may now be other items: the person picks. The same goes for a task without a
// place, when the post has several. Older tasks do not have the number, only the
// last place that was asked for.
function openSelection() {
  const items = state.analysis.items, post = items.length > 1;
  const {positions, count, last} = state.retry ?? {}, asked = positions ?? (state.retry && post ? new Set() : null);
  const changed = asked && (count ? items.length !== count : !positions || items.length < last);
  if (state.retry) state.retry.changed = changed;
  const owed = items.filter((item, index) => asked?.has(index + 1) && !changed && usable(item));
  state.item = null;
  state.ticked = new Set((asked && post ? owed : items).map(item => item.itemId));
  if (asked && !owed.length) notice('analysis-error', !positions ? 'Este post tem vários itens. Marque o que quer baixar.' : changed ? 'Este post mudou desde a primeira busca. Confira o que falta antes de baixar.' : 'O item que faltava não pode ser baixado agora.');
  $('media-title').textContent = post ? postTitle(items) : itemTitle(items[0]);
  const photo = !post && itemKind(items[0]) === 'photo';
  $('media-thumb').hidden = !photo;
  $('media-thumb').replaceChildren(...(photo ? [preview(items[0])] : []));
  $('post-field').hidden = !post;
  $('post-count').textContent = items.length + ' itens neste post';
  $('post-items').replaceChildren(...(post ? items.map(tile) : []));
  $('post-omitted').hidden = !state.analysis.omittedMetadata;
  updateSelection();
  // The list starts at its top, or at the first item a retry owes.
  const list = $('post-items'), first = owed.length && list.querySelector('input:checked');
  list.scrollTop = first ? first.parentElement.offsetTop - list.offsetTop - 4 : 0;
}

// The app's own preview, or the kind's icon when there is none or it is broken.
function preview(item) {
  const holder = document.createElement('template');
  holder.innerHTML = icon({audio:'mp3'}[itemKind(item)] ?? itemKind(item));
  const placeholder = holder.content.firstChild, source = thumbnailSource(item);
  if (!source) return placeholder;
  const image = document.createElement('img');
  image.alt = '';
  image.addEventListener('error', () => image.replaceWith(placeholder));
  image.src = source;
  return image;
}

function tile(item, index) {
  const element = document.createElement('label');
  element.className = 'tile';
  element.innerHTML = '<input type="checkbox"><span class="thumb"></span><b></b><small></small>';
  const [input, thumb, name, detail] = element.children;
  name.textContent = itemLabel(item, index + 1);
  detail.textContent = itemDetail(item);
  input.value = item.itemId;
  input.setAttribute('aria-label', name.textContent + ', ' + detail.textContent);
  thumb.append(preview(item));
  return element;
}

// The options of the one item that goes. A retry brings back what was asked for.
function selectItem(item) {
  state.item = item;
  if (!item) return;
  const {items} = state.analysis, retry = state.retry;
  const again = retry && (items.length === 1 || retry.changed || items[retry.position - 1] === item) ? retry : null;
  const choice = again?.container === 'gif' && item.videoChoices.find(c => c.container === 'gif') || itemDefault(item);
  renderChoices(choice?.optionId);
  const videoAvailable = capability(state.snapshot, 'video') && item.videoChoices?.length;
  const mp3Available = capability(state.snapshot, 'mp3') && (item.hasAudio || item.audioUnknown);
  setMode(!filesOnly(item) && (again?.mode === 'mp3' && mp3Available || !videoAvailable) ? 'mp3' : 'video');
}

// Each quality is a chip: the resolution, then its size; the full label is the tip.
function renderChoices(selected) {
  $('quality-field').innerHTML = (state.item.videoChoices || []).map(choice => {
    const {name, detail} = choiceParts(choice, itemKind(state.item));
    return '<label class="chip" title="' + escapeHTML(choiceLabel(choice)) + '"><input type="radio" name="quality" value="' + escapeHTML(choice.optionId) + '"' + (choice.optionId === selected ? ' checked' : '') + '><span><b>' + escapeHTML(name) + '</b><small>' + escapeHTML(detail) + '</small></span></label>';
  }).join('');
}

async function analyze(event) {
  event?.preventDefault();
  if (state.analyzing || $('analyze-button').disabled) return;
  const url = $('source-url').value.trim();
  if (!isVideoURL(url)) { notice('analysis-error','Cole um link HTTP ou HTTPS válido, sem usuário ou senha.'); return; }
  state.analyzing = true;
  const version = ++state.selectionVersion;
  state.analysis = null;
  state.item = null;
  notice('analysis-error', null);
  notice('analysis-status', 'Buscando vídeos e fotos…');
  renderReadiness();
  try {
    const analysis = await call('analyze', {url}, 120000);
    if (version !== state.selectionVersion) return;
    if (!analysis?.items?.length) throw new Error('Nenhum vídeo ou foto foi encontrado neste link.');
    // The options open where the progress line was, and the lists glide down.
    let shown = false;
    await animate('list', () => {
      if (version !== state.selectionVersion) return;
      state.analysis = analysis;
      notice('analysis-status', null);
      openSelection();
      shown = true;
    });
    if (shown) $('enqueue-button').focus({preventScroll:true});
  } catch (error) { if (version === state.selectionVersion) notice('analysis-error',error); }
  finally {
    state.analyzing = false;
    notice('analysis-status',null);
    renderReadiness();
    if (state.pastedWhileAnalyzing) { state.pastedWhileAnalyzing = false; analyzeIfLink(); }
  }
}

// A pasted link is analyzed right away; typing still waits for Buscar/Enter.
function analyzeIfLink() {
  if (!isVideoURL($('source-url').value.trim())) return;
  if (state.analyzing) state.pastedWhileAnalyzing = true;
  else if ($('analyze-button').disabled) state.analyzeWhenReady = true;
  else void analyze();
}

async function pasteLink() {
  let text = '';
  try { text = await (window.runtime?.ClipboardGetText?.() ?? navigator.clipboard?.readText?.()) ?? ''; } catch {}
  text = text.trim();
  if (!isVideoURL(text)) { $('source-url').focus(); notice('analysis-error', text ? 'A área de transferência não contém um link.' : 'Não foi possível ler a área de transferência. Use Ctrl+V no campo do link.'); return; }
  $('source-url').value = text;
  $('source-url').dispatchEvent(new Event('input'));
  analyzeIfLink();
}

async function enqueue() {
  if (state.enqueuing || $('enqueue-button').disabled || !state.analysis) return;
  const method = state.item ? 'enqueue' : 'enqueueItems';
  const payload = {analysisId:state.analysis.analysisId,destinationId:state.snapshot.destination.destinationId};
  if (!state.item) payload.items = postSelection(state.analysis.items, tickedNow(), defaultBitrate);
  else {
    payload.itemId = state.item.itemId;
    payload.mode = mode();
    if (payload.mode === 'mp3') payload.bitrateKbps = Number(picked('bitrate'));
    else payload.videoOptionId = picked('quality');
  }
  const key = JSON.stringify(payload);
  // A retry after an ambiguous timeout must reuse the same idempotency key.
  if (key !== state.requestKey) { state.requestKey = key; state.requestId = crypto.randomUUID(); }
  payload.requestId = state.requestId;
  state.enqueuing = true;
  notice('analysis-error',null);
  updateSelection();
  const media = $('selection').querySelector('.media');
  try {
    const answer = await call(method,payload);
    const task = method === 'enqueueItems' ? answer?.tasks?.[0] : answer;
    state.analysis = null; state.item = null;
    $('source-url').value = '';
    $('source-url').focus({preventScroll:true});
    // The chosen title travels down into the queue and becomes its row.
    if (task?.id && ![...document.querySelectorAll('.task')].some(row => row.dataset.id === task.id)) {
      state.landing = task.id;
      media.style.setProperty('--vt', transitionName(task.id));
      media.style.setProperty('--vt-class', 'landing');
    }
    await refresh();
  } catch (error) {
    notice('analysis-error',error);
    // Under a long post the button is far below the message.
    $('analysis-error').scrollIntoView?.({block:'nearest'});
  } finally {
    // The marks stay until the transition has captured the new row.
    const unmark = () => {
      media.style.removeProperty('--vt');
      for (const element of [media, ...document.querySelectorAll('.task')]) element.style.removeProperty('--vt-class');
    };
    if (state.transition) state.transition.finished.then(unmark, unmark); else unmark();
    state.landing = null;
    state.enqueuing = false;
    updateSelection();
  }
}

async function loadMore() {
  if (state.loadingFormats || !state.item?.formatsCursor) return;
  const item = state.item;
  const analysis = state.analysis;
  state.loadingFormats = true;
  updateSelection();
  try {
    const result = await call('listFormats',{analysisId:analysis.analysisId,itemId:item.itemId,cursor:item.formatsCursor},30000);
    if (state.item !== item || state.analysis !== analysis) return;
    const selected = picked('quality');
    item.videoChoices = appendChoices(item.videoChoices,result.choices || []);
    item.formatsCursor = result.nextCursor || '';
    renderChoices(selected);
  } catch (error) { notice('analysis-error',error); }
  finally { state.loadingFormats = false; updateSelection(); }
}

function schedulePoll() {
  clearTimeout(state.pollTimer);
  const waitingForExtension = $('extension-dialog').open && !state.snapshot?.extension?.connected;
  if (!document.hidden && !state.exiting) state.pollTimer = setTimeout(refresh, pollDelay(state.snapshot,state.failures,waitingForExtension));
}

async function refresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const snapshot = await call('snapshot',{},10000);
    if (!snapshot || !Array.isArray(snapshot.tasks)) throw new Error('O aplicativo retornou um estado de fila inválido.');
    // The first snapshot only records states; tasks finished before it are not news.
    const finished = state.seen ? newlyFinished(state.seen, snapshot.tasks) : [];
    const toast = state.seen && completionToast(state.seen, snapshot.tasks);
    state.seen = new Map(snapshot.tasks.map(task => [task.id, task.state]));
    const render = () => {
      state.snapshot = snapshot;
      state.failures = 0;
      state.finishing = new Set(finished.map(task => task.id));
      notice('global-error',null);
      renderReadiness();
      renderTasks();
      renderExtension();
      state.finishing.clear();
      if (toast) showToast(toast);
    };
    // Progress repaints in place; only rows arriving, leaving or changing shape animate.
    await (state.layout && listLayout(snapshot, state.view) !== state.layout ? animate('list', render) : render());
  } catch (error) {
    state.failures++;
    notice('global-error',error);
    renderReadiness();
  } finally { state.refreshing = false; schedulePoll(); }
}

async function action(button, method, payload = {}) {
  if (button.disabled) return;
  button.disabled = true;
  notice('global-error',null);
  // openFile re-hashes the media first; wait as long as the native call allows.
  try { await call(method,payload,method === 'chooseDestination' ? 300000 : method === 'openFile' ? 130000 : 15000); await refresh(); }
  catch (error) { notice('global-error',error); }
  finally { button.disabled = false; }
}

$('analyze-form').addEventListener('submit',analyze);
$('enqueue-button').addEventListener('click',enqueue);
$('more-formats').addEventListener('click',loadMore);
$('post-items').addEventListener('change',event => {
  const {value, checked} = event.target;
  if (checked) state.ticked.add(value); else state.ticked.delete(value);
  updateSelection();
});
$('tick-all').addEventListener('click',() => {
  if (!state.analysis) return;
  const ids = state.analysis.items.filter(usable).map(item => item.itemId);
  state.ticked = new Set(tickedNow().size === ids.length ? [] : ids);
  updateSelection();
});
for (const input of document.querySelectorAll('input[name="mode"]')) input.addEventListener('change',updateSelection);
$('quality-field').addEventListener('change',updateSelection);
$('source-url').addEventListener('input',() => {
  state.selectionVersion++;
  state.analyzeWhenReady = false;
  state.retry = null;
  if (state.analysis) { state.analysis = null; state.item = null; updateSelection(); notice('analysis-status',null); }
});
$('source-url').addEventListener('paste',() => setTimeout(analyzeIfLink,0));
$('paste-button').addEventListener('click',pasteLink);
$('nav-queue').addEventListener('click',() => showView('queue'));
$('nav-history').addEventListener('click',() => showView('history'));
$('nav-settings').addEventListener('click',() => showView('settings'));
$('nav-extension').addEventListener('click',openExtensionSteps);
$('show-history').addEventListener('click',() => showView('history'));
$('destination-button').addEventListener('click',() => action($('destination-button'),'chooseDestination'));
$('settings-destination-button').addEventListener('click',() => action($('settings-destination-button'),'chooseDestination'));
$('continue-button').addEventListener('click',() => action($('continue-button'),'continue'));
for (const list of ['task-list','recent-list']) $(list).addEventListener('click',event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const {action: name, id} = button.dataset;
  if (name === 'remove') openRemove(id);
  else if (name === 'rename') openRename(id);
  else if (name === 'retry') retryTask(id);
  else if (name === 'cancelPost') cancelPost(id);
  else action(button,name,{id});
});
$('toast-folder').addEventListener('click',() => { const id = state.toastTask; hideToast(); if (id) action($('toast-folder'),'openFolder',{id}); });
$('toast-close').addEventListener('click',hideToast);
$('toast').addEventListener('mouseenter',() => clearTimeout(state.toastTimer));
$('toast').addEventListener('mouseleave',() => { if (!$('toast').hidden) state.toastTimer = setTimeout(hideToast, 4000); });
$('extension-connect').addEventListener('click',openExtensionSteps);
$('extension-setting-button').addEventListener('click',openExtensionSteps);
$('extension-dismiss').addEventListener('click',() => {
  state.extensionDismissed = true;
  try { window.localStorage.setItem(extensionDismissKey,'1'); } catch {}
  animate('list', renderExtension);
});
$('extension-open-chrome').addEventListener('click',() => windowAction($('extension-open-chrome'),'OpenChrome'));
$('extension-open-folder').addEventListener('click',() => windowAction($('extension-open-folder'),'OpenExtensionFolder'));
$('extension-copy-address').addEventListener('click',() => copyText($('extension-copy-address'),$('extension-address').textContent));
$('extension-copy').addEventListener('click',() => copyText($('extension-copy'),state.snapshot?.extension?.folder));
$('start-at-login').addEventListener('change', async () => {
  const input = $('start-at-login');
  input.disabled = true;
  const selected = input.checked;
  notice('settings-error',null);
  try { await call('settings',{startAtLogin:selected}); await refresh(); }
  catch (error) { input.checked = Boolean(state.snapshot?.startAtLogin); notice('settings-error',error); }
  finally { input.disabled = false; }
});
document.addEventListener('visibilitychange',() => { clearTimeout(state.pollTimer); if (!document.hidden) refresh(); });
window.addEventListener('focus',() => { if (!document.hidden && state.failures) refresh(); });

$('exit-button').addEventListener('click', async () => {
  const button = $('exit-button');
  if (state.exiting) return;
  state.exiting = true;
  clearTimeout(state.pollTimer);
  button.disabled = true;
  button.textContent = 'Saindo…';
  notice('settings-error',null);
  try {
    const exit = window.go?.main?.App?.Exit;
    if (typeof exit !== 'function') throw new Error('Não foi possível encerrar o aplicativo. Use Sair no menu da bandeja.');
    await exit();
  } catch (error) {
    state.exiting = false;
    button.disabled = false;
    button.textContent = 'Sair';
    notice('settings-error',error);
    schedulePoll();
  }
});


// Updates run in the window only: GitHub is asked when the person clicks.
const updates = {info: null};
function renderUpdate() {
  const view = updateView(updates.info), button = $('update-button');
  $('update-status').textContent = view.status;
  $('update-notes').hidden = !view.notes;
  button.textContent = view.action === 'install' ? 'Atualizar' : 'Buscar atualizações';
  button.classList.toggle('primary', view.action === 'install');
}
$('update-button').addEventListener('click', async () => {
  if (updateView(updates.info).action === 'install') {
    $('update-title').textContent = `Atualizar para o Dwnl ${updates.info.latest}?`;
    $('update-busy').hidden = !downloadInProgress(state.snapshot);
    notice('update-error', null);
    $('update-dialog').showModal();
    return;
  }
  const button = $('update-button');
  button.disabled = true;
  button.textContent = 'Buscando…';
  notice('settings-error', null);
  try {
    const check = window.go?.main?.App?.CheckForUpdate;
    if (typeof check !== 'function') throw new Error('Esta ação não está disponível. Feche e abra o Dwnl novamente.');
    updates.info = await check();
  } catch (error) { updates.info = null; notice('settings-error', error); }
  finally { button.disabled = false; renderUpdate(); }
});
$('update-notes').addEventListener('click', async () => {
  notice('settings-error', null);
  try {
    const open = window.go?.main?.App?.OpenUpdatePage;
    if (typeof open !== 'function') throw new Error('Esta ação não está disponível. Feche e abra o Dwnl novamente.');
    await open();
  } catch (error) { notice('settings-error', error); }
});
$('update-cancel').addEventListener('click', () => closeDialog($('update-dialog')));
$('update-dialog').addEventListener('cancel', event => { if ($('update-confirm').disabled) event.preventDefault(); });
$('update-confirm').addEventListener('click', async () => {
  const confirm = $('update-confirm'), cancel = $('update-cancel');
  confirm.disabled = cancel.disabled = true;
  confirm.textContent = 'Baixando…';
  notice('update-error', null);
  try {
    const install = window.go?.main?.App?.InstallUpdate;
    if (typeof install !== 'function') throw new Error('Esta ação não está disponível. Feche e abra o Dwnl novamente.');
    await install(updates.info.latest);
    // The app closes now and the installer opens it again when it finishes.
    state.exiting = true;
    clearTimeout(state.pollTimer);
    confirm.textContent = 'Abrindo o instalador…';
  } catch (error) {
    notice('update-error', error);
    confirm.disabled = cancel.disabled = false;
    confirm.textContent = 'Atualizar';
  }
});

$('show-history-limit').addEventListener('click', async () => { await showView('history'); $('archive-history').focus(); });
$('archive-history').addEventListener('click', () => {
  notice('archive-error',null);
  $('archive-dialog').showModal();
});
$('archive-cancel').addEventListener('click', () => { if (!state.archiving) $('archive-dialog').close(); });
$('archive-dialog').addEventListener('cancel', event => { if (state.archiving) event.preventDefault(); });
$('archive-confirm').addEventListener('click', async () => {
  if (state.archiving) return;
  state.archiving = true;
  $('archive-confirm').disabled = true;
  $('archive-cancel').disabled = true;
  $('archive-confirm').textContent = 'Limpando…';
  notice('archive-error',null);
  try {
    // Each record gets its own receipt on disk: 200 of them took up to 40 s.
    const result = await call('archiveHistory',{},130000);
    if (!Number.isInteger(result?.archived) || result.archived < 0) throw new Error('Não foi possível confirmar a limpeza. Confira a lista antes de repetir.');
    notice('history-status',result.archived === 1 ? '1 registro removido da lista. O arquivo continua na pasta.' : result.archived + ' registros removidos da lista. Os arquivos continuam na pasta.');
    await closeDialog($('archive-dialog'));
    await refresh();
  } catch (error) { notice('archive-error',error); }
  finally {
    state.archiving = false;
    $('archive-confirm').disabled = false;
    $('archive-cancel').disabled = false;
    $('archive-confirm').textContent = 'Limpar histórico';
    renderTasks();
  }
});

const findTask = id => state.snapshot?.tasks?.find(task => task.id === id);

// Waiting items go one by one, the running one last: ending it first would start
// the next of the same post.
async function cancelPost(id) {
  const postId = findTask(id)?.postId;
  if (!postId || state.cancelingPosts.has(postId)) return;
  state.cancelingPosts.add(postId);
  notice('global-error',null);
  renderTasks();
  let failure = null;
  try { for (const task of postPending(state.snapshot.tasks, postId)) await call('cancel',{id:task.id}); }
  catch (error) { failure = error; }
  state.cancelingPosts.delete(postId);
  await refresh();
  renderTasks();
  if (failure) notice('global-error',failure);
}

// A failed or canceled download starts over in the composer: a fresh analysis
// shows the qualities available now, and an MP3 stays an MP3 at its bitrate. An
// item of a post brings back everything the post still owes.
async function retryTask(id) {
  const task = findTask(id);
  if (!retryLabel(task)) return;
  // From the history the page crossfades, so it jumps to the top first; in
  // Downloads it scrolls up to the link.
  const switching = state.view !== 'queue';
  $('page').scrollTo?.({top:0, behavior:switching || still() ? 'auto' : 'smooth'});
  await showView('queue');
  const input = $('source-url');
  input.value = task.url;
  input.dispatchEvent(new window.Event('input'));
  const {tasks} = state.snapshot;
  const last = Math.max(...tasks.filter(t => t.url === task.url).map(t => t.position ?? 0));
  state.retry = {mode:task.mode, container:task.container, position:task.position, positions:retryPositions(tasks, task), count:task.postItems, last};
  const bitrate = task.mode === 'mp3' && task.bitrateKbps && $('bitrate-' + task.bitrateKbps);
  if (bitrate) bitrate.checked = true;
  input.focus({preventScroll:true});
  analyzeIfLink();
}

function openRemove(id) {
  const task = findTask(id);
  if (!task) return;
  state.removeId = id;
  $('remove-description').textContent = (task.title ? '“' + task.title + '” sai desta lista.' : 'O registro sai desta lista.') + (task.state === 'completed' ? ' O arquivo continua na pasta.' : '');
  notice('remove-error',null);
  $('remove-dialog').showModal();
}
$('remove-cancel').addEventListener('click', () => { if (!state.removing) $('remove-dialog').close(); });
$('remove-dialog').addEventListener('cancel', event => { if (state.removing) event.preventDefault(); });
$('remove-confirm').addEventListener('click', async () => {
  if (state.removing || !state.removeId) return;
  state.removing = true;
  $('remove-confirm').disabled = true;
  $('remove-cancel').disabled = true;
  $('remove-confirm').textContent = 'Apagando…';
  notice('remove-error',null);
  try {
    const result = await call('archiveHistory',{id:state.removeId});
    if (result?.archived !== 1) throw new Error('Não foi possível confirmar. Confira a lista antes de repetir.');
    await closeDialog($('remove-dialog'));
    await refresh();
  } catch (error) { notice('remove-error',error); }
  finally {
    state.removing = false;
    $('remove-confirm').disabled = false;
    $('remove-cancel').disabled = false;
    $('remove-confirm').textContent = 'Apagar do histórico';
  }
});

function openRename(id) {
  const task = findTask(id);
  if (!task) return;
  state.renameId = id;
  $('rename-title').textContent = 'Renomear ' + taskView(task).name;
  $('rename-input').value = task.title || '';
  notice('rename-error',null);
  $('rename-dialog').showModal();
  $('rename-input').select();
}
$('rename-cancel').addEventListener('click', () => { if (!state.renaming) $('rename-dialog').close(); });
$('rename-dialog').addEventListener('cancel', event => { if (state.renaming) event.preventDefault(); });
$('rename-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.renaming || !state.renameId) return;
  const title = $('rename-input').value.trim();
  if (!title) { notice('rename-error','Digite um nome.'); $('rename-input').focus(); return; }
  state.renaming = true;
  $('rename-save').disabled = true;
  $('rename-cancel').disabled = true;
  $('rename-save').textContent = 'Salvando…';
  notice('rename-error',null);
  try {
    await call('renameTask',{id:state.renameId,title});
    $('rename-dialog').close();
    await refresh();
  } catch (error) { notice('rename-error',error); $('rename-input').focus(); }
  finally {
    state.renaming = false;
    $('rename-save').disabled = false;
    $('rename-cancel').disabled = false;
    $('rename-save').textContent = 'Salvar';
  }
});

window.addEventListener('beforeunload',() => { clearTimeout(state.pollTimer); clearTimeout(state.toastTimer); clearTimeout(state.copyTimer); });
refresh();
