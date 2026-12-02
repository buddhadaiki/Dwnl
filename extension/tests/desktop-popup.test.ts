// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAFT_KEY, type DesktopTask } from '../src/desktop-client.js';
import { mountDesktopPopup } from '../src/desktop-popup.js';
import { environment } from './desktop-fixtures.js';
const html = readFileSync('extension/desktop-popup.html', 'utf8');
const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).forEach(fn => fn()); document.body.innerHTML = ''; vi.useRealTimers(); });
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function mount(host = environment(), readManifest?: (url: string) => Promise<string>) { document.body.innerHTML = /<body>([\s\S]*?)<\/body>/.exec(html)![1].replace(/<script[\s\S]*?<\/script>/g, ''); cleanup.push(mountDesktopPopup(document, host.browser, readManifest)); await tick(); return host; }
async function analyze() { element<HTMLInputElement>('url').value = 'https://www.youtube.com/shorts/public'; element('analyze-form').dispatchEvent(new Event('submit', { cancelable: true })); await tick(); }
// Chrome closes the popup when it loses focus; the next click on the icon mounts a new one.
async function reopen(host: ReturnType<typeof environment>) { cleanup.pop()!(); document.body.innerHTML = ''; return mount(host); }
const choose = (id: string, value: string) => { element<HTMLSelectElement>(id).value = value; element(id).dispatchEvent(new Event('change')); };
const searches = (host: ReturnType<typeof environment>) => host.requests.filter(request => request.method === 'analyze');
// The app sends 100 qualities per page; Mostrar mais qualidades adds the next one.
const qualities = (from: number, count: number) => Array.from({ length: count }, (_, n) => ({ optionId: 'option' + (from + n), container: 'mp4' as const, width: 640, height: 360, videoCodec: 'h264', audioCodec: 'aac', hasAudio: true, sizeEstimated: false }));
const completed = (n: number, overrides: Partial<DesktopTask> = {}): DesktopTask => ({ id: 'done-' + n, requestId: 'request-' + n, url: '', title: 'Concluído ' + n, mode: 'video', state: 'completed', createdAt: new Date(Date.UTC(2026, 10, n)).toISOString(), ...overrides });
const recentTitles = () => [...element('recent').querySelectorAll('li')].map(row => row.querySelector('.recent-title')!.textContent);
const folderButtons = () => [...element('recent').querySelectorAll<HTMLButtonElement>('button')];
describe('desktop quick panel', () => {
  it('reads active tab only on explicit gesture, then analyzes and sends exact quality', async () => {
    const host = await mount(); expect(host.state.tabReads).toBe(0);
    element<HTMLButtonElement>('current-tab').click(); await tick(); expect(host.state.tabReads).toBe(1);
    expect(element<HTMLInputElement>('url').value).toContain('/shorts/');
    await analyze(); expect(element<HTMLSelectElement>('quality').value).toBe('mp41080');
    element<HTMLButtonElement>('enqueue').click(); element<HTMLButtonElement>('enqueue').click(); await tick();
    expect(host.requests.filter(request => request.method === 'enqueue')).toHaveLength(1);
    expect(host.requests.find(request => request.method === 'enqueue')?.payload).toMatchObject({ mode: 'video', videoOptionId: 'mp41080' });
    expect(host.snapshot.tasks).toHaveLength(1);
    expect(host.storage['dwnl-pending-enqueue-v2']).toBeNull();
  });
  // Regression: "Buscar" stayed disabled for the whole dependency check.
  it('searches while the app prepares and adds to the queue once it is ready', async () => {
    const host = environment(), known = host.snapshot.capabilities;
    host.snapshot.readiness = 'preparing'; host.snapshot.capabilities = { video: false, mp3: false, networkAccess: false }; await mount(host);
    expect(element('status').textContent).toContain('preparando');
    expect(element<HTMLButtonElement>('analyze').disabled).toBe(false);
    expect(element('reconnect').hidden).toBe(true);
    expect(element<HTMLButtonElement>('open-app').disabled).toBe(false);
    await analyze();
    expect(host.requests.some(request => request.method === 'analyze')).toBe(true);
    expect(element<HTMLButtonElement>('enqueue').disabled).toBe(true);
    const mp3 = () => element('mode').querySelector<HTMLOptionElement>('option[value="mp3"]')!;
    expect(mp3().disabled).toBe(true);
    host.snapshot.readiness = 'ready'; host.snapshot.capabilities = known;
    for (let i = 0; i < 200 && element<HTMLButtonElement>('enqueue').disabled; i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(element('status').textContent).toContain('pronto');
    expect(element<HTMLButtonElement>('enqueue').disabled).toBe(false);
    expect(mp3().disabled).toBe(false);
  });
  // Regression: a link the panel refuses to send was shown as "Aplicativo desconectado".
  it.each(['https://vimeo.com/123', 'http://www.youtube.com/watch?v=public', 'https://www.youtube.com:8443/watch?v=public', 'https://user@www.youtube.com/watch?v=public'])('explains an unsupported link and stays connected: %s', async link => {
    const host = await mount(), snapshots = () => host.requests.filter(request => request.method === 'snapshot').length, before = snapshots();
    element<HTMLInputElement>('url').value = link; element('analyze-form').dispatchEvent(new Event('submit', { cancelable: true })); await tick(); await tick();
    expect(element('feedback').textContent).toBe('O Dwnl não aceita este link. Cole o link https do YouTube, TikTok, Instagram ou X como aparece na barra de endereços.');
    expect(element('feedback').dataset.error).toBe('true');
    expect(host.requests.some(request => request.method === 'analyze')).toBe(false);
    expect(element('status').dataset.state).toBe('ready');
    expect(element('reconnect').hidden).toBe(true);
    expect(element<HTMLButtonElement>('analyze').disabled).toBe(false);
    // The panel keeps following the app instead of waiting for Reconectar.
    expect(snapshots()).toBeGreaterThan(before);
  });
  // Regression: a tab the panel could not read was shown as "Aplicativo desconectado".
  it.each([['a tab without a link', async () => [{}]], ['no active tab', async () => []], ['a failed read', async () => { throw new Error('No current window'); }], ['a read that throws at once', () => { throw new Error('No current window'); }]])('explains %s on Usar aba and stays connected', async (_, query) => {
    const host = environment(); host.browser.tabs = { query }; await mount(host);
    const snapshots = () => host.requests.filter(request => request.method === 'snapshot').length, before = snapshots();
    element<HTMLButtonElement>('current-tab').click(); await tick(); await tick();
    expect(element('feedback').textContent).toBe('Não foi possível ler esta aba. Cole o link do vídeo.');
    expect(element('feedback').dataset.error).toBe('true');
    expect(element('status').dataset.state).toBe('ready');
    expect(element('reconnect').hidden).toBe(true);
    expect(element<HTMLButtonElement>('analyze').disabled).toBe(false);
    expect(snapshots()).toBeGreaterThan(before);
  });
  it('offers MP3 128/192/320 and never silently changes selected bitrate', async () => {
    const host = await mount(); await analyze();
    element<HTMLSelectElement>('mode').value = 'mp3'; element('mode').dispatchEvent(new Event('change'));
    expect([...element<HTMLSelectElement>('quality').options].map(option => option.value)).toEqual(['128', '192', '320']);
    expect(element<HTMLSelectElement>('quality').value).toBe('192');
    element<HTMLSelectElement>('quality').value = '320'; element('quality').dispatchEvent(new Event('change'));
    element<HTMLButtonElement>('enqueue').click(); await tick();
    expect(host.requests.find(request => request.method === 'enqueue')?.payload).toMatchObject({ mode: 'mp3', bitrateKbps: 320 });
  });
  it('restores uncertain intent across reopening and retries with the same requestId', async () => {
    const host = environment(); host.state.enqueueError = 'APP_UNAVAILABLE'; await mount(host); await analyze();
    element<HTMLButtonElement>('enqueue').click(); await tick();
    const original = host.requests.find(request => request.method === 'enqueue')!.payload;
    expect(host.storage['dwnl-pending-enqueue-v2']).toEqual(original);
    cleanup.pop()!(); host.state.enqueueError = ''; await mount(host);
    expect(element('retry-enqueue').hidden).toBe(false);
    element<HTMLButtonElement>('retry-enqueue').click(); await tick();
    expect(host.requests.filter(request => request.method === 'enqueue').map(request => request.payload)).toEqual([original, original]);
    expect(host.snapshot.tasks).toHaveLength(1); expect(element('retry-enqueue').hidden).toBe(true);
  });
  it('reconciles an already accepted pending intent without sending it again', async () => {
    const host = environment();
    host.storage['dwnl-pending-enqueue-v2'] = { requestId: 'intent', analysisId: 'a', itemId: 'i', mode: 'mp3', bitrateKbps: 192, destinationId: 'destination-a' };
    host.snapshot.tasks.push({ id: 'job', requestId: 'intent', url: 'https://youtu.be/public', title: 'Video', mode: 'mp3', state: 'queued', createdAt: new Date().toISOString() });
    await mount(host); expect(host.storage['dwnl-pending-enqueue-v2']).toBeNull();
    expect(host.requests.some(request => request.method === 'enqueue')).toBe(false); expect(element('feedback').textContent).toContain('confirmado');
  });
  // Regression: a browser that could not forget a send the app had confirmed left the panel "desconectado", even after Reconectar.
  it('confirms an accepted pending intent even when the browser cannot forget it', async () => {
    const host = environment(); host.state.storageError = true;
    host.storage['dwnl-pending-enqueue-v2'] = { requestId: 'intent', analysisId: 'a', itemId: 'i', mode: 'mp3', bitrateKbps: 192, destinationId: 'destination-a' };
    host.snapshot.tasks.push({ id: 'job', requestId: 'intent', url: 'https://youtu.be/public', title: 'Video', mode: 'mp3', state: 'queued', createdAt: new Date().toISOString() });
    await mount(host);
    expect(element('feedback').textContent).toBe('Envio anterior confirmado na fila do app.');
    expect(element('status').dataset.state).toBe('ready');
    expect(element('retry-enqueue').hidden).toBe(true);
    expect(host.requests.some(request => request.method === 'enqueue')).toBe(false);
  });
  it.each([['accepts', '', 'Adicionado à fila: Um vídeo público. O app cuida do download.'], ['refuses', 'APP_ERROR', 'Falha de teste']])('shows what the app said when it %s a send the browser then cannot forget', async (_, enqueueError, message) => {
    const host = await mount(); await analyze(); host.state.enqueueError = enqueueError;
    const save = host.browser.storage.local.set;
    host.browser.storage.local.set = async values => { if (Object.values(values).includes(null)) throw new Error('IO error: disk full'); return save(values); };
    element<HTMLButtonElement>('enqueue').click(); await tick(); await tick();
    expect(element('feedback').textContent).toBe(message);
    expect(element('status').dataset.state).toBe('ready');
    expect(element('reconnect').hidden).toBe(true);
    expect(element('retry-enqueue').hidden).toBe(true);
  });
  it.each([['accepts', ''], ['refuses', 'APP_ERROR']])('forgets a send the app %s once the browser can write again', async (_, enqueueError) => {
    const host = await mount(); await analyze(); host.state.enqueueError = enqueueError;
    const save = host.browser.storage.local.set; let failed = 0;
    host.browser.storage.local.set = async values => { if (Object.values(values).includes(null) && !failed) { failed++; throw new Error('IO error: busy'); } return save(values); };
    element<HTMLButtonElement>('enqueue').click(); await tick(); await tick();
    expect(failed).toBe(1);
    expect(host.storage['dwnl-pending-enqueue-v2']).toBeNull();
  });
  it('leaves alone a send saved since, when it tries again to forget one', async () => {
    const host = await mount(); await analyze();
    const save = host.browser.storage.local.set; let failing = true;
    host.browser.storage.local.set = async values => { if (failing && Object.values(values).includes(null)) throw new Error('IO error: busy'); return save(values); };
    element<HTMLButtonElement>('enqueue').click(); await tick(); await tick();
    // Another panel (desktop-popup.html open in a tab) saves its own send meanwhile.
    const other = { requestId: 'other-panel', analysisId: 'analysis-a', itemId: 'item-a', mode: 'mp3', bitrateKbps: 192, destinationId: 'destination-a' };
    host.storage['dwnl-pending-enqueue-v2'] = other; failing = false;
    element<HTMLButtonElement>('continue').click(); await tick(); await tick();
    expect(host.storage['dwnl-pending-enqueue-v2']).toEqual(other);
  });
  it('never offers again a sent video whose draft the browser could not drop', async () => {
    const host = await mount(); await analyze();
    const session = host.browser.storage.session!, remove = session.remove;
    session.remove = async () => { throw new Error('busy'); };
    // The panel closes before the app's answer arrives; the app queued it anyway.
    host.state.defer = 'enqueue'; element<HTMLButtonElement>('enqueue').click(); await tick();
    const sent = host.storage['dwnl-pending-enqueue-v2'] as { requestId: string };
    host.snapshot.tasks.push({ id: 'job-sent', requestId: sent.requestId, url: host.state.media.sourceUrl, title: 'Um vídeo público', mode: 'video', state: 'queued', createdAt: new Date().toISOString() });
    session.remove = remove; host.state.defer = '';
    await reopen(host);
    expect(element('selection').hidden).toBe(true);
    expect(element('feedback').textContent).toBe('Envio anterior confirmado na fila do app.');
    expect(host.session['dwnl-desktop-draft-v1']).toBeUndefined();
  });
  // The panel stays usable after such a send, so the next one may hold a newer search.
  it('keeps a newer search when the last panel could not forget a send the app had queued', async () => {
    const host = await mount(); await analyze();
    const save = host.browser.storage.local.set; let failing = true;
    host.browser.storage.local.set = async values => { if (failing && Object.values(values).includes(null)) throw new Error('IO error: busy'); return save(values); };
    element<HTMLButtonElement>('enqueue').click(); await tick(); await tick();
    // Like the app, every search gets its own analysisId.
    host.state.media = { ...host.state.media, analysisId: 'analysis-b' };
    element<HTMLInputElement>('url').value = 'https://youtu.be/second'; element('analyze-form').dispatchEvent(new Event('submit', { cancelable: true })); await tick();
    expect(host.storage['dwnl-pending-enqueue-v2']).not.toBeNull();
    failing = false; await reopen(host);
    expect(element<HTMLInputElement>('url').value).toBe('https://youtu.be/second');
    expect(element('selection').hidden).toBe(false);
    expect(element('retry-enqueue').hidden).toBe(true);
    expect(host.storage['dwnl-pending-enqueue-v2']).toBeNull();
  });
  it('does not send enqueue if saving the intent fails, and says so while staying connected', async () => {
    const host = await mount(); await analyze(); host.state.storageError = true;
    element<HTMLButtonElement>('enqueue').click(); await tick(); await tick();
    expect(host.requests.some(request => request.method === 'enqueue')).toBe(false);
    expect(element('feedback').textContent).toBe('Não foi possível guardar o pedido no navegador, e nada foi enviado. Tente de novo.');
    expect(element('status').dataset.state).toBe('ready');
    expect(element('reconnect').hidden).toBe(true);
    expect(element<HTMLButtonElement>('enqueue').disabled).toBe(false);
  });
  it('allows reanalysis after a definitive rejection and confirms no task was accepted', async () => {
    const host = await mount(); await analyze(); host.state.enqueueError = 'APP_ERROR';
    element<HTMLButtonElement>('enqueue').click(); await tick();
    expect(host.storage['dwnl-pending-enqueue-v2']).toBeNull();
    expect(element<HTMLButtonElement>('analyze').disabled).toBe(false);
    expect(element('feedback').textContent).toContain('Falha de teste');
  });
});
describe('recent downloads in the panel', () => {
  it('lists the three latest completed downloads, newest first', async () => {
    const host = environment();
    host.snapshot.tasks.push(completed(1), completed(2), completed(3, { state: 'failed' }), completed(4), completed(5, { mode: 'mp3' }), completed(6, { state: 'queued' }));
    await mount(host);
    expect(element('recent-section').hidden).toBe(false);
    expect(recentTitles()).toEqual(['Concluído 5', 'Concluído 4', 'Concluído 2']);
    expect(folderButtons().map(button => button.textContent)).toEqual(['Mostrar na pasta', 'Mostrar na pasta', 'Mostrar na pasta']);
  });
  it('shows a completed download in its folder through the app', async () => {
    const host = environment(); host.snapshot.tasks.push(completed(1), completed(2));
    await mount(host);
    folderButtons()[1].click(); await tick();
    expect(host.requests.filter(request => request.method === 'openFolder').map(request => request.payload)).toEqual([{ id: 'done-1' }]);
    // Windows may keep Explorer behind Chrome; the panel then says where it went.
    expect(element('recent-status').hidden).toBe(false);
    expect(element('recent-status').textContent).toBe('Pasta aberta no Explorador de Arquivos.');
    expect(element('recent-status').dataset.error).toBe('false');
    expect(element('feedback').hidden).toBe(true);
  });
  // Shown under the list, where the person clicked, not at the top of a scrolled panel.
  it('explains under the list when the file is no longer in its folder and stays connected', async () => {
    const host = environment(); host.snapshot.tasks.push(completed(1));
    host.state.folderError = 'O arquivo mudou ou não está mais disponível';
    await mount(host);
    folderButtons()[0].click(); await tick();
    expect(element('recent-status').textContent).toBe('O arquivo mudou ou não está mais disponível');
    expect(element('recent-status').dataset.error).toBe('true');
    expect(element('feedback').hidden).toBe(true);
    expect(element('status').textContent).toContain('pronto');
    host.state.folderError = '';
    folderButtons()[0].click(); await tick();
    expect(element('recent-status').dataset.error).toBe('false');
  });
  it('reports a lost app connection as a connection problem', async () => {
    const host = environment(); host.snapshot.tasks.push(completed(1));
    await mount(host);
    host.state.defer = 'openFolder';
    folderButtons()[0].click(); await tick();
    host.nativeChannels.at(-1)!.worker.disconnect(); await tick();
    expect(element('status').textContent).toBe('Aplicativo desconectado');
    expect(element('feedback').dataset.error).toBe('true');
    expect(element('recent-status').hidden).toBe(true);
  });
  it('stays hidden until a download completes', async () => {
    const host = environment(); host.snapshot.tasks.push(completed(1, { state: 'downloading' }), completed(2, { state: 'canceled' }));
    await mount(host);
    expect(element('recent-section').hidden).toBe(true);
    host.snapshot.tasks[0].state = 'completed';
    for (let i = 0; i < 200 && element('recent-section').hidden; i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(recentTitles()).toEqual(['Concluído 1']);
  });
  it('keeps the same buttons across polls so focus survives', async () => {
    const host = environment(); host.snapshot.tasks.push(completed(1));
    await mount(host);
    const button = folderButtons()[0]; button.focus();
    const polls = () => host.requests.filter(request => request.method === 'snapshot').length, before = polls();
    for (let i = 0; i < 200 && polls() === before; i++) await new Promise(resolve => setTimeout(resolve, 10));
    await tick();
    expect(folderButtons()[0]).toBe(button);
    expect(document.activeElement).toBe(button);
  });
});
describe('a search survives the panel closing', () => {
  it('keeps the found video and the chosen format and quality', async () => {
    const host = await mount(); await analyze();
    choose('mode', 'mp3'); choose('quality', '320');
    await reopen(host);
    expect(element<HTMLInputElement>('url').value).toBe('https://www.youtube.com/shorts/public');
    expect(element('selection').hidden).toBe(false);
    expect(element('media-title').textContent).toBe('Um vídeo público');
    expect(element<HTMLSelectElement>('mode').value).toBe('mp3');
    expect(element<HTMLSelectElement>('quality').value).toBe('320');
    expect(searches(host)).toHaveLength(1);
    element<HTMLButtonElement>('enqueue').click(); await tick();
    expect(host.requests.find(request => request.method === 'enqueue')?.payload).toMatchObject({ analysisId: 'analysis-a', itemId: 'item-a', mode: 'mp3', bitrateKbps: 320 });
  });
  it('shows the result of a search that finished while the panel was closed', async () => {
    const host = environment(); host.state.defer = 'analyze'; await mount(host); await analyze();
    expect(element('feedback').textContent).toContain('Analisando');
    cleanup.pop()!(); document.body.innerHTML = '';
    host.reply(host.nativeChannels[0].worker, searches(host)[0], host.state.media); await tick();
    host.state.defer = '';
    await mount(host);
    expect(element('selection').hidden).toBe(false);
    expect(element('media-title').textContent).toBe('Um vídeo público');
    expect(element<HTMLSelectElement>('quality').value).toBe('mp41080');
    expect(searches(host)).toHaveLength(1);
  });
  it('waits for a search that is still running when the panel reopens', async () => {
    const host = environment(); host.state.defer = 'analyze'; await mount(host); await analyze();
    await reopen(host);
    expect(element<HTMLInputElement>('url').value).toBe('https://www.youtube.com/shorts/public');
    expect(element('feedback').textContent).toContain('Analisando');
    expect(searches(host)).toHaveLength(1);
    host.reply(host.nativeChannels[0].worker, searches(host)[0], host.state.media); await tick();
    expect(element('selection').hidden).toBe(false);
    expect(searches(host)).toHaveLength(1);
  });
  it('shows once why a search failed while the panel was closed', async () => {
    const host = environment(); host.state.defer = 'analyze'; await mount(host); await analyze();
    cleanup.pop()!(); document.body.innerHTML = '';
    host.refuse(host.nativeChannels[0].worker, searches(host)[0], 'ACCESS_RESTRICTED', 'Este vídeo é privado.'); await tick();
    host.state.defer = '';
    await mount(host);
    expect(element('feedback').textContent).toBe('Este vídeo é privado.');
    expect(element('feedback').dataset.error).toBe('true');
    expect(element('selection').hidden).toBe(true);
    expect(element<HTMLInputElement>('url').value).toBe('https://www.youtube.com/shorts/public');
    await reopen(host);
    expect(element('feedback').hidden).toBe(true);
    expect(element<HTMLInputElement>('url').value).toBe('https://www.youtube.com/shorts/public');
    expect(searches(host)).toHaveLength(1);
  });
  it('keeps only the link once the app has let the search expire', async () => {
    const host = await mount(); await analyze();
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2099-01-01T00:00:01Z'));
    await reopen(host);
    expect(element<HTMLInputElement>('url').value).toBe('https://www.youtube.com/shorts/public');
    expect(element('selection').hidden).toBe(true);
    expect(element('feedback').textContent).toContain('expirou');
    expect(element<HTMLButtonElement>('analyze').disabled).toBe(false);
    expect(searches(host)).toHaveLength(1);
  });
  it('keeps a pasted link that was not searched yet', async () => {
    const host = await mount();
    element<HTMLInputElement>('url').value = 'https://youtu.be/pasted'; element('url').dispatchEvent(new Event('input'));
    await reopen(host);
    expect(element<HTMLInputElement>('url').value).toBe('https://youtu.be/pasted');
    expect(element('selection').hidden).toBe(true);
    expect(searches(host)).toHaveLength(0);
  });
  it('forgets the video once it is in the queue', async () => {
    const host = await mount(); await analyze();
    element<HTMLButtonElement>('enqueue').click(); await tick();
    expect(host.snapshot.tasks).toHaveLength(1);
    await reopen(host);
    expect(element<HTMLInputElement>('url').value).toBe('');
    expect(element('selection').hidden).toBe(true);
  });
  // The app took the video but the panel closed before hearing back: offering it
  // again after the pending send is confirmed would add it twice.
  it('never offers again a video whose sending was not yet confirmed', async () => {
    const host = environment(); host.state.defer = 'enqueue'; await mount(host); await analyze();
    element<HTMLButtonElement>('enqueue').click(); await tick();
    const sent = host.requests.find(request => request.method === 'enqueue')!.payload as { requestId: string };
    cleanup.pop()!(); document.body.innerHTML = '';
    host.snapshot.tasks.push({ id: 'job-0', requestId: sent.requestId, url: 'https://www.youtube.com/shorts/public', title: 'Um vídeo público', mode: 'video', state: 'queued', createdAt: new Date().toISOString() });
    host.state.defer = '';
    await mount(host);
    expect(element('feedback').textContent).toContain('confirmado');
    expect(element('selection').hidden).toBe(true);
    expect(element<HTMLInputElement>('url').value).toBe('');
    await reopen(host);
    expect(element('selection').hidden).toBe(true);
    expect(host.requests.filter(request => request.method === 'enqueue')).toHaveLength(1);
  });
  // Until the app answers, its capabilities are unknown, so the kept MP3 choice waits for them.
  it('keeps the chosen MP3 when the reopened panel only connects on Reconectar', async () => {
    const host = await mount(); await analyze();
    choose('mode', 'mp3'); choose('quality', '320');
    cleanup.pop()!(); document.body.innerHTML = '';
    host.state.defer = 'snapshot'; await mount(host);
    host.refuse(host.nativeChannels.at(-1)!.worker, host.requests.filter(request => request.method === 'snapshot').at(-1)!, 'APP_UNAVAILABLE', 'O aplicativo não respondeu.'); await tick();
    expect(element('status').textContent).toBe('Aplicativo desconectado');
    expect(element<HTMLInputElement>('url').value).toBe('https://www.youtube.com/shorts/public');
    host.state.defer = '';
    element<HTMLButtonElement>('reconnect').click();
    for (let i = 0; i < 200 && element('selection').hidden; i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(element<HTMLSelectElement>('mode').value).toBe('mp3');
    expect(element<HTMLSelectElement>('quality').value).toBe('320');
    expect(element('mode').querySelector<HTMLOptionElement>('option[value="mp3"]')!.disabled).toBe(false);
    element<HTMLButtonElement>('enqueue').click(); await tick();
    expect(host.requests.find(request => request.method === 'enqueue')?.payload).toMatchObject({ mode: 'mp3', bitrateKbps: 320 });
  });
  // Chrome keeps a non-breaking space that came with a pasted link; the app never sees it.
  it('resumes a search for a link pasted with a trailing non-breaking space', async () => {
    const host = environment(); host.state.defer = 'analyze'; await mount(host);
    // happy-dom trims a URL field like String.prototype.trim; Chrome strips only
    // ASCII whitespace, as a text field does here.
    element('url').setAttribute('type', 'text');
    element<HTMLInputElement>('url').value = 'https://www.youtube.com/shorts/public '; element('url').dispatchEvent(new Event('input'));
    element('analyze-form').dispatchEvent(new Event('submit', { cancelable: true })); await tick();
    expect(searches(host)[0].payload).toEqual({ url: 'https://www.youtube.com/shorts/public' });
    cleanup.pop()!(); document.body.innerHTML = '';
    host.reply(host.nativeChannels[0].worker, searches(host)[0], host.state.media); await tick();
    host.state.defer = '';
    await mount(host);
    expect(element('status').textContent).toContain('pronto');
    expect(element('selection').hidden).toBe(false);
    expect(element<HTMLInputElement>('url').value).toBe('https://www.youtube.com/shorts/public');
    expect(searches(host)).toHaveLength(1);
  });
  // The app keeps searches in memory only: after it restarts, the kept video cannot be sent.
  it('keeps only the link when the app restarted since the search', async () => {
    const host = await mount(); await analyze();
    choose('mode', 'mp3'); choose('quality', '320');
    host.state.analyses.clear();
    await reopen(host);
    expect(element<HTMLInputElement>('url').value).toBe('https://www.youtube.com/shorts/public');
    expect(element('selection').hidden).toBe(true);
    expect(element('feedback').textContent).toContain('reiniciado');
    expect(element<HTMLButtonElement>('analyze').disabled).toBe(false);
    await reopen(host);
    expect(element('feedback').hidden).toBe(true);
    expect(element('selection').hidden).toBe(true);
    expect(searches(host)).toHaveLength(1);
  });
  // The app may have dropped the search it refused, so the panel offers to search again.
  it('keeps only the link when the app refuses to add the video', async () => {
    const host = environment(); host.state.enqueueError = 'APP_ERROR'; await mount(host); await analyze();
    element<HTMLButtonElement>('enqueue').click(); await tick();
    expect(element('feedback').textContent).toContain('Falha de teste');
    await reopen(host);
    expect(element<HTMLInputElement>('url').value).toBe('https://www.youtube.com/shorts/public');
    expect(element('selection').hidden).toBe(true);
  });
  it('keeps the qualities loaded by Mostrar mais qualidades', async () => {
    const host = environment(); host.state.media.items[0].formatsCursor = 'cursor-1';
    host.state.formats = [{ optionId: 'mp42160', container: 'mp4', width: 3840, height: 2160, videoCodec: 'h264', audioCodec: 'aac', hasAudio: true, sizeEstimated: false }];
    await mount(host); await analyze();
    element<HTMLButtonElement>('more-formats').click(); await tick();
    choose('quality', 'mp42160');
    await reopen(host);
    expect([...element<HTMLSelectElement>('quality').options].map(option => option.value)).toContain('mp42160');
    expect(element<HTMLSelectElement>('quality').value).toBe('mp42160');
  });
  it('keeps a video with more qualities than the app sends at once', async () => {
    const host = environment(); host.state.media.items[0].videoChoices = qualities(0, 100); host.state.media.items[0].formatsCursor = 'cursor-1'; host.state.formats = qualities(100, 1);
    await mount(host); await analyze();
    element<HTMLButtonElement>('more-formats').click(); await tick();
    choose('quality', 'option100');
    await reopen(host);
    expect(element('selection').hidden).toBe(false);
    expect(element<HTMLSelectElement>('quality').value).toBe('option100');
    expect(searches(host)).toHaveLength(1);
  });
  it.each([['a malformed quality', { container: 'avi' }], ['a quality already on the first page', { optionId: 'option0' }]])('keeps only the link when a later page of the kept video holds %s', async (_, change) => {
    const host = environment(), media = host.state.media; host.state.analyses.add(media.analysisId);
    host.session[DRAFT_KEY] = { url: 'https://youtu.be/kept', analysis: { ...media, items: [{ ...media.items[0], videoChoices: [...qualities(0, 100), { ...qualities(100, 1)[0], ...change }] }] }, itemId: 'item-a', mode: 'video', quality: 'option99' };
    await mount(host);
    expect(element<HTMLInputElement>('url').value).toBe('https://youtu.be/kept');
    expect(element('selection').hidden).toBe(true);
  });
});
// The installer replaces the extension's files while Chrome keeps the old copy
// running: a new panel would talk to the old worker, which knows neither
// "Mostrar na pasta" nor how to keep a search across its own reload.
describe('a panel newer than the running extension', () => {
  it('reloads into the version on disk first, carrying what the last panel kept', async () => {
    const host = environment(); let reloads = 0;
    host.browser.runtime.reload = () => { reloads++; };
    host.session['dwnl-desktop-draft-v1'] = { url: 'https://youtu.be/kept' };
    await mount(host, async () => JSON.stringify({ manifest_version: 3, version: '0.9.0' }));
    for (let i = 0; i < 300 && reloads === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(element('feedback').textContent).toBe('O Dwnl foi atualizado. Abra o painel de novo para usar a nova versão.');
    expect(element<HTMLButtonElement>('analyze').disabled).toBe(true);
    expect(host.requests).toHaveLength(0);
    expect(reloads).toBe(1);
    expect(host.storage['dwnl-desktop-carry-v1']).toMatchObject({ values: { 'dwnl-desktop-draft-v1': { url: 'https://youtu.be/kept' } } });
    expect(host.storage.reloadedForVersion).toBe('0.2.0->0.9.0');
  });
  it('works as usual when the files on disk are the running version', async () => {
    const host = environment(); let reloads = 0;
    host.browser.runtime.reload = () => { reloads++; };
    await mount(host, async () => JSON.stringify({ manifest_version: 3, version: '0.2.0' }));
    for (let i = 0; i < 200 && element('status').textContent !== 'App conectado · pronto'; i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(element('status').textContent).toBe('App conectado · pronto');
    expect(reloads).toBe(0);
  });
});
