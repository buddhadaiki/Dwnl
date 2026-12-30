import { browserAPI, type BrowserAPI } from './browser.js';
import { pendingReload } from './installed-version.js';
import { DESKTOP_PORT, DRAFT_KEY, SEARCH_KEY, TRANSPORT_ERRORS, DesktopClient, DesktopError, analysisExpired, carrySession, forgottenByApp, desktopRequest, desktopResponse, searchOutcome, videoResolution, type DesktopSnapshot, type DesktopTask, type EnqueueItemsPayload, type EnqueuePayload, type SearchOutcome } from './desktop-client.js';
import { defaultChoice, itemDetail, itemKind, itemLabel, pickSummary, postSelection, postTitle, taskKind, type ItemKind } from './post.js';
import type { Analysis, MediaItem, MP3Bitrate, VideoChoice } from './protocol.js';
import { choiceName, isPhoto, qualityName, sizeName } from './quality.js';

// Holds one send, of a single item or of several items of a post.
const PENDING_KEY = 'dwnl-pending-enqueue-v2';
type PendingSend = EnqueuePayload | EnqueueItemsPayload;
// The app queues a post's items together, each with the send's requestId as its postId.
const queued = (tasks: DesktopTask[], sent: PendingSend): boolean => tasks.some(task => 'items' in sent ? task.postId === sent.requestId : task.requestId === sent.requestId);
const DEFAULT_BITRATE: MP3Bitrate = 192;
interface Draft { url: string; searchId?: string; analysis?: Analysis; ticked?: string[]; itemId?: string; mode?: 'video' | 'mp3'; quality?: string }
// One answer from the app lists at most 100 qualities per video; Mostrar mais
// qualidades adds the next pages to the kept search, so check it page by page.
const QUALITY_PAGE = 100;
function keptAnalysis(value: unknown): boolean {
  try {
    const kept = value as Analysis;
    desktopResponse({ version: 2, id: 'kept', result: { ...kept, items: kept.items.map(item => ({ ...item, videoChoices: item.videoChoices.slice(0, QUALITY_PAGE) })) } }, 'analyze');
    for (const item of kept.items) {
      if (new Set(item.videoChoices.map(choice => choice.optionId)).size !== item.videoChoices.length) return false;
      for (let start = QUALITY_PAGE; start < item.videoChoices.length; start += QUALITY_PAGE) desktopResponse({ version: 2, id: 'kept', result: { analysisId: kept.analysisId, itemId: item.itemId, choices: item.videoChoices.slice(start, start + QUALITY_PAGE), omittedMetadata: false } }, 'listFormats');
    }
    return true;
  } catch { return false; }
}
function draft(value: unknown): Draft | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { url, searchId, analysis, ticked, itemId, mode, quality } = value as Record<string, unknown>;
  if (typeof url !== 'string' || url.length > 8192) return undefined;
  if (searchId !== undefined && (typeof searchId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(searchId))) return undefined;
  if (analysis !== undefined && !keptAnalysis(analysis)) return { url };
  return { url, ...(typeof searchId === 'string' ? { searchId } : {}), ...(analysis !== undefined ? { analysis: analysis as Analysis, ...(Array.isArray(ticked) && ticked.every(id => typeof id === 'string') ? { ticked } : {}), ...(typeof itemId === 'string' ? { itemId } : {}), ...(mode === 'video' || mode === 'mp3' ? { mode } : {}), ...(typeof quality === 'string' ? { quality } : {}) } : {}) };
}
const RECENT_LIMIT = 3;
// The app's own glyphs (host/cmd/dwnl-app/frontend/app.js).
const KIND_ICONS: Record<ItemKind, string> = {
  video: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9.5 4.5 2.5-4.5 2.5z"/>',
  audio: '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  photo: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m3.5 17.5 5-4.5 3.5 3 3.5-3.5 5 4.5"/>',
  gif: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 10.4a2 2 0 1 0 .2 3.1v-1.4H8.8M13 10v4M16 14v-4h2M16 12.1h1.6"/>',
};
const icon = (kind: ItemKind): string => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' + KIND_ICONS[kind] + '</svg>';
export function mountDesktopPopup(doc: Document, browser: BrowserAPI, readManifest?: (url: string) => Promise<string>): () => void {
  const element = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T;
  const client = new DesktopClient(() => browser.runtime.connect({ name: DESKTOP_PORT }), () => browser.runtime.lastError?.message);
  const url = element<HTMLInputElement>('url'), quality = element<HTMLSelectElement>('quality'), mode = element<HTMLSelectElement>('mode');
  let snapshot: DesktopSnapshot | undefined, analysis: Analysis | undefined, pending: PendingSend | undefined, searchId: string | undefined;
  // The items of a post the person wants. A lone item needs no tick.
  let ticked = new Set<string>();
  // The format in use before a sound forced MP3; the next item gets it back.
  let modeBeforeSound: string | undefined;
  let busy = false, refreshing = false, stopped = false, connected = false, timer: ReturnType<typeof setTimeout> | undefined;
  // The readiness the quality block was drawn with: capabilities are known only after preparing.
  let qualityReadiness: DesktopSnapshot['readiness'] | undefined;
  const listeners: (() => void)[] = [];
  const on = (id: string, event: string, action: (event: Event) => void) => { const node = element(id); node.addEventListener(event, action); listeners.push(() => node.removeEventListener(event, action)); };
  const say = (id: string) => (text: string, error = false) => { const node = element(id); node.textContent = text; node.hidden = !text; node.dataset.error = String(error); };
  // The panel's general line sits at the top; the list answers under itself.
  const feedback = say('feedback'), recentStatus = say('recent-status');
  // Something to send that the app can make; what it can make is known only after preparing.
  const usable = (item: MediaItem): boolean => {
    const [entry] = postSelection([item], new Set([item.itemId]), DEFAULT_BITRATE);
    return !!entry && (!snapshot || snapshot.readiness === 'preparing' || snapshot.capabilities[entry.mode]);
  };
  const isPost = () => !!analysis && analysis.items.length > 1;
  const chosen = (): MediaItem[] => !isPost() ? analysis?.items ?? [] : analysis!.items.filter(item => ticked.has(item.itemId) && usable(item));
  // The one item whose format and quality are on show; several ticked items take the defaults.
  const current = (): MediaItem | undefined => { const items = chosen(); return items.length === 1 ? items[0] : undefined; };
  // 'degraded' still serves requests; the app checks each capability itself.
  const ready = () => connected && !!snapshot && snapshot.readiness !== 'preparing';
  // A search reads no queue state, so the app answers it while it prepares.
  const searchable = () => connected && !!snapshot;
  function controls(): void {
    const disabled = busy || !!pending;
    element<HTMLButtonElement>('analyze').disabled = !searchable() || disabled;
    element<HTMLButtonElement>('current-tab').disabled = disabled;
    element<HTMLButtonElement>('choose-destination').disabled = !connected || disabled;
    element<HTMLButtonElement>('more-formats').disabled = !searchable() || disabled;
    element<HTMLButtonElement>('open-app').disabled = busy;
    element<HTMLButtonElement>('continue').disabled = busy || !ready();
    url.disabled = disabled; mode.disabled = disabled; quality.disabled = disabled;
    const boxes = [...element('post-grid').querySelectorAll('input')], offered = (box: HTMLInputElement) => box.dataset.usable === 'true';
    for (const box of boxes) box.disabled = disabled || !offered(box);
    element<HTMLButtonElement>('post-toggle').disabled = disabled || !boxes.some(offered);
    const count = chosen().length;
    element('enqueue').textContent = count > 1 ? 'Adicionar selecionados (' + count + ')' : 'Adicionar à fila';
    element<HTMLButtonElement>('enqueue').disabled = !ready() || disabled || !count || count === 1 && (!quality.value || !(mode.value === 'mp3' ? snapshot?.capabilities.mp3 : snapshot?.capabilities.video));
    element<HTMLButtonElement>('retry-enqueue').hidden = !pending;
    element<HTMLButtonElement>('retry-enqueue').disabled = busy || !ready();
    element<HTMLButtonElement>('reconnect').hidden = connected;
    element<HTMLButtonElement>('reconnect').disabled = busy;
    for (const button of element('recent').querySelectorAll('button')) button.disabled = busy || !connected;
    // Once a video is found, "Adicionar à fila" is the one primary action.
    element('analyze').classList.toggle('primary', !analysis);
  }
  function renderSnapshot(): void {
    const status = element('status');
    status.textContent = connected ? snapshot?.readiness === 'preparing' ? 'App conectado · preparando ferramentas…' : snapshot?.readiness === 'degraded' ? 'App conectado · requer atenção' : 'App conectado · pronto' : 'Aplicativo desconectado';
    status.dataset.state = connected ? snapshot?.readiness ?? 'preparing' : 'disconnected';
    if (snapshot) {
      element('destination').textContent = snapshot.destination.label;
      element('destination').title = snapshot.destination.label;
      const tasks = snapshot.tasks, active = tasks.find(t => ['analyzing', 'downloading', 'processing', 'muxing', 'converting', 'saving', 'canceling'].includes(t.state));
      const waiting = tasks.filter(t => ['queued', 'interrupted'].includes(t.state)).length;
      const downloads = (n: number) => n === 1 ? '1 download' : n + ' downloads';
      const percent = active?.progress?.percent;
      element('queue').textContent = active ? active.title + (percent !== undefined ? ' · ' + Math.round(percent) + '%' : ' · em andamento') + (waiting ? ' · ' + waiting + ' na fila' : '') : snapshot.paused && waiting ? 'Fila pausada: ' + downloads(waiting) + (waiting === 1 ? ' espera' : ' esperam') + ' você continuar.' : waiting ? downloads(waiting) + ' na fila.' : 'Nenhum download pendente. Histórico completo no app.';
      const queueIcon = element('queue-icon'), kind = active && taskKind(active);
      queueIcon.hidden = !kind;
      if (kind && queueIcon.dataset.kind !== kind) { queueIcon.innerHTML = icon(kind); queueIcon.dataset.kind = kind; }
      const progress = element('queue-progress');
      progress.hidden = !active;
      progress.classList.toggle('indeterminate', percent === undefined);
      if (percent === undefined) progress.removeAttribute('aria-valuenow'); else progress.setAttribute('aria-valuenow', String(Math.round(percent)));
      (progress.firstElementChild as HTMLElement).style.transform = percent === undefined ? '' : 'scaleX(' + percent / 100 + ')';
      element('continue').hidden = !snapshot.paused || waiting === 0;
      renderRecent(tasks);
      if (snapshot.error && !busy) feedback(snapshot.error, true);
      // A search shown while the app prepared offers MP3 once it is known.
      if (analysis && qualityReadiness === 'preparing' && snapshot.readiness !== 'preparing') renderSelection(quality.value);
    }
    controls();
  }
  // The last completed downloads, newest first, as in the app's history; a post
  // is one row, whose button shows the last file saved from it.
  // Rows are rebuilt only when that list changes, so a focused button survives polls.
  let recentShown = '';
  function renderRecent(tasks: DesktopTask[]): void {
    const posts = new Map<string, DesktopTask[]>();
    for (const task of tasks.filter(task => task.state === 'completed').reverse()) {
      const key = task.postId ? 'post:' + task.postId : 'task:' + task.id;
      posts.set(key, [task, ...posts.get(key) ?? []]);
    }
    const done = [...posts.values()].slice(0, RECENT_LIMIT).map(files => ({
      id: files.at(-1)!.id, kind: taskKind(files[0]), title: postTitle(files.map(file => file.title)) || 'Download concluído', count: files.length > 1 ? ' (' + files.length + ' itens)' : '',
    }));
    element('recent-section').hidden = done.length === 0;
    const shown = JSON.stringify(done);
    if (shown === recentShown) return;
    recentShown = shown;
    element('recent').replaceChildren(...done.map(file => {
      const row = doc.createElement('li'); row.className = 'recent-row'; row.dataset.kind = file.kind;
      // Static markup only; the title goes in as text below.
      row.innerHTML = icon(file.kind) + '<span class="recent-title"><span></span><span class="recent-count"></span></span><button class="link-button" type="button">Mostrar na pasta</button>';
      const title = row.querySelector<HTMLElement>('.recent-title')!, button = row.querySelector('button')!;
      title.children[0].textContent = file.title; title.children[1].textContent = file.count;
      title.title = file.title + file.count; title.id = 'recent-' + file.id;
      button.dataset.id = file.id; button.setAttribute('aria-describedby', title.id);
      return row;
    }));
  }
  // The preview the app made, already checked to be an inline JPEG, or the icon of the kind.
  function renderPreview(frame: HTMLElement, item: MediaItem): void {
    if (!item.thumbnail) { frame.innerHTML = icon(itemKind(item)); return; }
    const image = doc.createElement('img');
    image.alt = ''; image.draggable = false; image.src = item.thumbnail;
    image.onerror = () => { frame.innerHTML = icon(itemKind(item)); };
    frame.replaceChildren(image);
  }
  function renderTiles(items: MediaItem[]): void {
    element('post-grid').replaceChildren(...items.map((item, index) => {
      const tile = doc.createElement('label'); tile.className = 'tile'; tile.title = item.title;
      // Static markup only; the names go in as text below.
      tile.innerHTML = '<input type="checkbox"><span class="preview"></span><span class="tile-name"></span><span class="tile-detail"></span>';
      const box = tile.querySelector('input')!, name = itemLabel(item, index + 1), detail = itemDetail(item);
      box.dataset.id = item.itemId; box.setAttribute('aria-label', name + ', ' + detail);
      renderPreview(tile.querySelector('.preview')!, item);
      tile.querySelector('.tile-name')!.textContent = name;
      tile.querySelector('.tile-detail')!.textContent = detail;
      return tile;
    }));
  }
  // The tiles stay in place while their ticks change, so the focused one keeps the focus.
  function renderPost(items: MediaItem[]): void {
    const picked = chosen(), offered = items.filter(usable), ids = new Set(picked.map(item => item.itemId));
    element('post-count').textContent = items.length + ' itens neste post';
    element('post-toggle').textContent = offered.length && picked.length === offered.length ? 'Desmarcar todos' : 'Marcar todos';
    element('post-summary').textContent = !offered.length ? 'Nada deste post pode ser baixado agora.' : picked.length ? pickSummary(items, ids) : 'Marque pelo menos um item.';
    element('post-summary').hidden = picked.length === 1;
    for (const [index, box] of [...element('post-grid').querySelectorAll('input')].entries()) {
      box.checked = ids.has(items[index].itemId); box.dataset.usable = String(offered.includes(items[index]));
    }
  }
  function renderSelection(selected?: string): void {
    const item = current(); quality.replaceChildren();
    qualityReadiness = snapshot?.readiness;
    if (isPost()) renderPost(analysis!.items);
    element('item-options').hidden = !item;
    if (!item) { controls(); return; }
    const kind = itemKind(item), audible = !!(item.hasAudio || item.audioUnknown);
    // A photo or a silent GIF has no format to choose, only its files; a sound is always MP3.
    const filesOnly = kind === 'photo' || kind === 'gif' && !audible;
    element('mode-field').hidden = filesOnly;
    const videoOption = mode.querySelector<HTMLOptionElement>('option[value="video"]')!, mp3Option = mode.querySelector<HTMLOptionElement>('option[value="mp3"]')!;
    videoOption.disabled = kind === 'audio';
    mp3Option.disabled = !snapshot?.capabilities.mp3 || !audible;
    if (kind === 'audio') { modeBeforeSound ??= mode.value; mode.value = 'mp3'; }
    else {
      if (modeBeforeSound) { mode.value = modeBeforeSound; modeBeforeSound = undefined; }
      if (mode.value === 'mp3' && mp3Option.disabled) mode.value = 'video';
    }
    element('quality-label').textContent = !filesOnly ? 'Qualidade' : kind === 'photo' ? 'Tamanho' : 'Formato';
    const add = (value: string, label: string) => { const option = doc.createElement('option'); option.value = value; option.textContent = label; quality.append(option); };
    if (mode.value === 'mp3') { for (const bitrate of [128, 192, 320]) add(String(bitrate), bitrate + ' kbps'); quality.value = selected && ['128','192','320'].includes(selected) ? selected : '192'; }
    else {
      for (const choice of item.videoChoices) add(choice.optionId, kind === 'gif' && choice.container !== 'gif' ? 'Vídeo MP4' + (videoResolution(choice) ? ' · ' + qualityName(choice) : '') : describeVideo(choice));
      quality.value = selected && item.videoChoices.some(c => c.optionId === selected) ? selected : defaultChoice(item)?.optionId ?? '';
      if (!quality.value) { const placeholder = doc.createElement('option'); placeholder.value = ''; placeholder.textContent = item.videoChoices.length ? 'Escolha uma qualidade' : 'Nenhum formato de vídeo'; placeholder.selected = true; quality.prepend(placeholder); }
    }
    element('more-formats').hidden = !item.formatsCursor || mode.value === 'mp3';
    const choice = item.videoChoices.find(c => c.optionId === quality.value);
    element('media-note').textContent = filesOnly ? '' : mode.value === 'video' && choice && !choice.hasAudio ? choice.audioUnknown ? 'O som será confirmado durante o download.' : 'Este vídeo não tem som.' : item.audioUnknown ? 'O som ainda não foi confirmado.' : '';
    controls();
  }
  const fail = (error: unknown) => {
    if (!(error instanceof DesktopError) || TRANSPORT_ERRORS.includes(error.code)) { connected = false; renderSnapshot(); }
    feedback(error instanceof Error ? error.message : 'Não foi possível concluir a ação.', true);
  };
  // Once the app has answered for a send, a browser that cannot forget the saved
  // intent is no lost app. Each snapshot tries again while that copy is still the
  // one saved and no newer send is under way; one left behind makes the next panel
  // ask again under the same requestId, which the app never queues twice.
  let unforgotten: string | undefined;
  async function forgetPending(requestId: string): Promise<void> { try { await browser.storage.local.set({ [PENDING_KEY]: null }); unforgotten = undefined; } catch { unforgotten = requestId; } }
  async function forgetAgain(stale: string): Promise<void> {
    try { if (((await browser.storage.local.get(PENDING_KEY))[PENDING_KEY] as { requestId?: unknown } | null | undefined)?.requestId !== stale) { unforgotten = undefined; return; } } catch { return; }
    // Checked again after the read: the write below goes out at once.
    if (!pending && !busy && unforgotten === stale) await forgetPending(stale);
  }
  async function refresh(): Promise<void> {
    if (refreshing || stopped || busy) return;
    refreshing = true;
    try { snapshot = await client.request('snapshot', {}); connected = true; if (unforgotten && !pending && !busy) await forgetAgain(unforgotten); if (pending && queued(snapshot.tasks, pending)) { await forgetPending(pending.requestId); settle(); feedback('Envio anterior confirmado na fila do app.'); } renderSnapshot(); }
    catch (error) { fail(error); }
    finally { refreshing = false; }
  }
  async function action(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true; controls(); feedback('');
    try { await work(); } catch (error) { if (!stopped) fail(error); } finally {
      busy = false;
      if (!stopped) {
        controls();
        // Under a long post the button is far below the line that answers it.
        if (!element('feedback').hidden) element('feedback').scrollIntoView?.({ block: 'nearest' });
      }
      if (connected) await refresh();
    }
  }
  // Once in the queue, what was sent leaves the panel, as in the app: the button
  // would add it all again, and a double-click presses it after the answer.
  function settle(): void { pending = undefined; forgetSearch(); }
  async function sendPending(): Promise<void> {
    if (!pending) return;
    const sent = pending, { requestId } = sent;
    try {
      let added: string;
      // Asked again, the app answers with the tasks it still lists, not always every item it took.
      if ('items' in sent) { await client.request('enqueueItems', sent); added = sent.items.length + ' itens adicionados à fila. O app cuida dos downloads.'; }
      else added = 'Adicionado à fila: ' + (await client.request('enqueue', sent)).title + '. O app cuida do download.';
      await forgetPending(requestId);
      settle();
      feedback(added);
    } catch (error) {
      if (error instanceof DesktopError && ['APP_ERROR', 'ANALYSIS_EXPIRED', 'INVALID_SELECTION', 'DESTINATION_ERROR', 'REQUEST_CONFLICT', 'DEPENDENCY_UNAVAILABLE', 'BUSY'].includes(error.code)) {
        // Reconcile with the source of truth before allowing a fresh intent.
        const confirmed = await client.request('snapshot', {});
        const accepted = queued(confirmed.tasks, sent);
        await forgetPending(requestId);
        if (accepted) { settle(); feedback('Envio confirmado na fila do app.'); return; }
        pending = undefined;
        // Refused: a reopened panel keeps the choices, if the app still has this search.
        if (analysis) keepCurrent();
      }
      throw error;
    }
  }
  // Chrome closes this panel whenever it loses focus. What the person picked is
  // kept in session storage after each of their actions, never from a render.
  const keep = (draft: Draft | null) => { const session = browser.storage.session; if (session) void (draft ? session.set({ [DRAFT_KEY]: draft }) : session.remove(DRAFT_KEY)).catch(() => undefined); };
  const keepCurrent = () => { const item = current(); keep({ url: url.value, ...(searchId ? { searchId } : {}), ...(analysis ? { analysis, ...(isPost() ? { ticked: [...ticked] } : {}), ...(item ? { itemId: item.itemId } : {}), mode: (modeBeforeSound ?? mode.value) as Draft['mode'], quality: quality.value } : {}) }); };
  const forgetSearch = () => { analysis = undefined; searchId = undefined; element('selection').hidden = true; };
  function show(result: Analysis, picked?: Pick<Draft, 'ticked' | 'itemId' | 'mode' | 'quality'>): void {
    analysis = result;
    // Everything starts ticked. A panel from before the ticks kept one item of the post.
    const ids = result.items.map(item => item.itemId), kept = picked?.ticked ?? (picked?.itemId && ids.includes(picked.itemId) ? [picked.itemId] : ids);
    ticked = new Set(ids.filter(id => kept.includes(id)));
    if (picked?.mode) mode.value = picked.mode;
    element('media-title').textContent = postTitle(result.items.map(item => item.title));
    element('media-preview').hidden = isPost() || itemKind(result.items[0]) !== 'photo'; renderPreview(element('media-preview'), result.items[0]);
    element('post').hidden = !isPost(); renderTiles(isPost() ? result.items : []);
    element('post-omitted').hidden = !result.omittedMetadata;
    element('selection').hidden = false; renderSelection(picked?.quality);
    // The list keeps the last post's scroll, and takes a new one only while on screen.
    element('post-grid').scrollTop = 0;
  }
  // The same id asks the worker for a search it may still be running or already have.
  async function search(target: string, id: string = crypto.randomUUID()): Promise<void> {
    forgetSearch(); searchId = id; keepCurrent();
    feedback('Analisando o link…');
    let result: Analysis;
    try { result = await client.request('analyze', { url: target }, id); }
    catch (error) {
      // Closing the panel ends its connection, not the search: the worker keeps it for the next panel.
      if (!stopped) { searchId = undefined; keepCurrent(); }
      throw error;
    }
    show(result); feedback(''); keepCurrent();
  }
  // The field takes the link exactly as sent, so the kept draft and the worker's
  // search name the same link (Chrome leaves a pasted non-breaking space in it).
  on('analyze-form', 'submit', event => { event.preventDefault(); url.value = url.value.trim(); void action(() => search(url.value)); });
  // A failure of the panel's own (reading the tab, saving the intent) says so and
  // leaves the connection alone: fail() reads any other error as a lost app.
  on('current-tab', 'click', () => { void action(async () => {
    let tab: { url?: string } | undefined;
    try { [tab] = await browser.tabs.query({ active: true, currentWindow: true }); } catch { tab = undefined; }
    if (!tab?.url) { feedback('Não foi possível ler esta aba. Cole o link aqui.', true); return; }
    url.value = tab.url; forgetSearch(); keepCurrent();
  }); });
  on('url', 'input', () => { forgetSearch(); keepCurrent(); controls(); });
  on('post-grid', 'change', event => {
    const { checked, dataset } = event.target as HTMLInputElement;
    if (checked) ticked.add(dataset.id!); else ticked.delete(dataset.id!);
    renderSelection(); keepCurrent();
  });
  on('post-toggle', 'click', () => {
    const offered = analysis?.items.filter(usable) ?? [];
    ticked = new Set(chosen().length === offered.length ? [] : offered.map(item => item.itemId));
    renderSelection(); keepCurrent();
  });
  on('mode', 'change', () => { renderSelection(); keepCurrent(); });
  on('quality', 'change', () => { renderSelection(quality.value); keepCurrent(); });
  on('more-formats', 'click', () => { void action(async () => {
    const item = current(); if (!item?.formatsCursor || !analysis) return;
    const selected = quality.value;
    const result = await client.request('listFormats', { analysisId: analysis.analysisId, itemId: item.itemId, cursor: item.formatsCursor });
    if (result.analysisId !== analysis.analysisId || result.itemId !== item.itemId) throw new DesktopError('INVALID_MESSAGE', 'As qualidades não pertencem a este vídeo.');
    item.videoChoices = [...item.videoChoices, ...result.choices.filter(c => !item.videoChoices.some(old => old.optionId === c.optionId))];
    if (result.nextCursor) item.formatsCursor = result.nextCursor; else delete item.formatsCursor;
    renderSelection(selected); keepCurrent();
  }); });
  on('enqueue', 'click', () => { void action(async () => {
    const items = chosen(), item = current(); if (!analysis || !snapshot || !items.length || item && !quality.value) return;
    const common = { requestId: crypto.randomUUID(), analysisId: analysis.analysisId, destinationId: snapshot.destination.destinationId };
    const payload: PendingSend = !item ? { ...common, items: postSelection(items, ticked, DEFAULT_BITRATE) } : mode.value === 'mp3' ? { ...common, itemId: item.itemId, mode: 'mp3', bitrateKbps: Number(quality.value) as MP3Bitrate } : { ...common, itemId: item.itemId, mode: 'video', videoOptionId: quality.value };
    // Persist the exact user intent before IPC; a lost acknowledgment must reuse it.
    try { await browser.storage.local.set({ [PENDING_KEY]: payload }); }
    catch { feedback('Não foi possível guardar o pedido no navegador, e nada foi enviado. Tente de novo.', true); return; }
    pending = payload;
    // From here the pending send stands for these items: a reopened panel must
    // not offer them again, or confirming the send and adding them anew would queue them twice.
    keep(null);
    await sendPending();
  }).then(() => { if (!stopped && !analysis) url.focus({ preventScroll: true }); }); });
  on('retry-enqueue', 'click', () => { void action(sendPending); });
  on('choose-destination', 'click', () => { void action(async () => { const result = await client.request('chooseDestination', {}); if (!result.canceled && snapshot) { snapshot.destination = result; renderSnapshot(); } }); });
  const open = () => { void action(async () => { await client.request('openApp', {}); }); };
  on('open-app', 'click', open); on('brand', 'click', event => { event.preventDefault(); open(); });
  on('continue', 'click', () => { void action(async () => { await client.request('continue', {}); feedback('Fila liberada para continuar.'); }); });
  // The app checks the file and opens Explorer with it selected. Explorer usually
  // takes the focus and Chrome closes this panel; if Windows keeps it behind
  // Chrome, the line under the list says where it went.
  on('recent', 'click', event => {
    const id = (event.target as Element).closest<HTMLButtonElement>('button[data-id]')?.dataset.id;
    if (id) void action(async () => {
      recentStatus('');
      try { await client.request('openFolder', { id }); }
      catch (error) {
        // The app's answer about the file belongs to the list; a lost connection to the panel's status.
        if (error instanceof DesktopError && !TRANSPORT_ERRORS.includes(error.code)) { recentStatus(error.message, true); return; }
        throw error;
      }
      recentStatus('Pasta aberta no Explorador de Arquivos.');
    });
  });
  on('reconnect', 'click', () => { client.disconnect(); void refresh().then(restore); });
  // What the last panel kept comes back once, after the app's first answer.
  let restorable = true;
  async function restore(): Promise<void> {
    if (!restorable || stopped) return;
    let kept: Draft | undefined, outcome: SearchOutcome | undefined;
    try {
      const session = browser.storage.session;
      kept = draft((await session?.get(DRAFT_KEY))?.[DRAFT_KEY]);
      if (kept?.searchId && !kept.analysis) outcome = searchOutcome((await session?.get(SEARCH_KEY))?.[SEARCH_KEY]);
    } catch { restorable = false; return; }
    if (stopped || !restorable) return;
    const link = kept?.url.trim();
    // Something typed while the panel was opening wins over the kept link.
    if (!kept || !link || url.value && url.value !== link) { restorable = false; return; }
    url.value = link;
    // Without the app's capabilities a kept MP3 choice would turn into video:
    // the link waits here, and the rest follows on Reconectar.
    if (!snapshot) { controls(); return; }
    restorable = false;
    if (kept.analysis && analysisExpired(kept.analysis)) {
      keep({ url: link });
      feedback('A busca expirou. Clique em Buscar para ver as qualidades de novo.');
    } else if (kept.analysis) {
      const gone = await forgottenByApp(client, kept.analysis, kept.itemId);
      // Closed meanwhile, or the person already typed another link.
      if (stopped || url.value !== link) return;
      if (gone) {
        keep({ url: link });
        feedback('O Dwnl foi reiniciado desde a busca. Clique em Buscar para ver as qualidades de novo.');
      } else { searchId = kept.searchId; show(kept.analysis, kept); }
    } else if (kept.searchId && outcome?.error && outcome.id === kept.searchId && outcome.url === link) {
      // Shown once: the kept link stays for another try.
      keep({ url: link });
      feedback(outcome.error.message, true);
    } else if (kept.searchId) {
      // The worker is still searching, or kept the result while the panel was closed.
      await action(() => search(link, kept.searchId));
      return;
    }
    controls();
  }
  async function initialize(): Promise<void> {
    busy = true; controls();
    // The installer replaces these files while Chrome keeps running the copy it
    // loaded, so this panel would talk to the old worker: the extension reloads
    // first, carrying what the last panel kept. Each version change is tried once.
    const update = await pendingReload(browser, readManifest);
    if (update && !stopped) {
      feedback('O Dwnl foi atualizado. Abra o painel de novo para usar a nova versão.');
      await carrySession(browser);
      // Long enough to read; Chrome closes this panel with the reload.
      if (!stopped) timer = setTimeout(() => { void update(); }, 1200);
      return;
    }
    try {
      const saved = (await browser.storage.local.get(PENDING_KEY))[PENDING_KEY];
      if (saved) { const request = desktopRequest({ version: 2, id: 'restore', method: 'items' in (saved as object) ? 'enqueueItems' : 'enqueue', payload: saved }); pending = request.payload as PendingSend; feedback('Um envio anterior aguarda confirmação. Use “Confirmar envio pendente” para consultar/enviar a mesma tarefa.'); }
    } catch (error) { feedback('Não foi possível recuperar o envio pendente. Abra o app para conferir a fila antes de adicionar outro.', true); stopped = true; }
    finally { busy = false; controls(); }
    if (stopped) return;
    // A pending send stands for the kept video; offering it too could queue it twice.
    // One the app already lists is a copy the last panel could not forget, which
    // stayed usable: what it kept since is newer and comes back, unless it is the
    // sent video itself, kept because the send could not drop its draft.
    const sent = pending;
    if (sent) restorable = false;
    await refresh();
    if (pending) keep(null);
    else if (sent) {
      let kept: Draft | undefined;
      try { kept = draft((await browser.storage.session?.get(DRAFT_KEY))?.[DRAFT_KEY]); } catch { kept = undefined; }
      if (kept?.analysis?.analysisId === sent.analysisId) keep(null); else restorable = true;
    }
    // After the first snapshot, so a kept MP3 choice meets the app's capabilities.
    await restore();
    // Preparing takes seconds at most; following it closely unlocks
    // "Adicionar à fila" as soon as the app is ready.
    const preparing = () => snapshot?.readiness === 'preparing';
    const poll = async () => { if (stopped) return; if (connected && !busy) await refresh(); timer = setTimeout(() => { void poll(); }, preparing() ? 250 : 2500); };
    timer = setTimeout(() => { void poll(); }, preparing() ? 250 : 1000);
  }
  void initialize();
  return () => { stopped = true; if (timer) clearTimeout(timer); client.disconnect(); for (const remove of listeners) remove(); };
}
// The same label as the app's quality menu: "1080p Full HD · ≈ 256 MB".
export function describeVideo(choice: VideoChoice): string {
  const parts = [choiceName(choice)];
  // The size known for a .gif is the one of the video it is made from.
  if (choice.container === 'gif') return parts[0];
  if (choice.sizeBytes) parts.push((choice.sizeEstimated ? '≈ ' : '') + sizeName(choice.sizeBytes));
  if (!isPhoto(choice.container) && !choice.hasAudio && !choice.audioUnknown) parts.push('sem som');
  return parts.join(' · ');
}
const browser = browserAPI();
if (browser && typeof document !== 'undefined') {
  const unmount = mountDesktopPopup(document, browser);
  window.addEventListener('pagehide', unmount, { once: true });
}
