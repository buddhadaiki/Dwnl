import type { BrowserAPI, BrowserPort } from '../src/browser.js';
import { registerDesktopWorker } from '../src/desktop-worker.js';
import { DESKTOP_PORT, type DesktopRequest, type DesktopSnapshot, type DesktopTask, type EnqueueItemsPayload } from '../src/desktop-client.js';
import type { VideoChoice } from '../src/protocol.js';
import { analysis } from './fixtures.js';
export function channel(sender?: BrowserPort['sender']) {
  const messages = [new Set<(value: unknown) => void>(), new Set<(value: unknown) => void>()], disconnects = [new Set<() => void>(), new Set<() => void>()];
  let closed = false;
  const ports = [0, 1].map(index => ({
    name: DESKTOP_PORT, ...(index === 1 ? { sender } : {}),
    postMessage(value: unknown) { if (closed) throw new Error('closed'); messages[1-index].forEach(fn => fn(value)); },
    disconnect() { if (closed) return; closed = true; disconnects.forEach(list => list.forEach(fn => fn())); },
    onMessage: { addListener(fn: (value: unknown) => void) { messages[index].add(fn); }, removeListener(fn: (value: unknown) => void) { messages[index].delete(fn); } },
    onDisconnect: { addListener(fn: () => void) { disconnects[index].add(fn); }, removeListener(fn: () => void) { disconnects[index].delete(fn); } },
  } satisfies BrowserPort));
  return { ui: ports[0], worker: ports[1], closed: () => closed };
}
export function environment() {
  const onConnect = new Set<(port: BrowserPort) => void>(), requests: DesktopRequest[] = [], nativeChannels: ReturnType<typeof channel>[] = [];
  const storage: Record<string, unknown> = {}, session: Record<string, unknown> = {};
  const snapshot: DesktopSnapshot = { version: '0.2.0', readiness: 'ready', capabilities: { video: true, mp3: true, networkAccess: true }, dependencies: [], destination: { destinationId: 'destination-a', label: 'Downloads' }, paused: false, tasks: [] };
  // The app keeps its searches in memory: clearing `analyses` plays an app restart.
  const env = { snapshot, storage, session, requests, nativeChannels, defer: '' as string, enqueueError: '' as string, analyzeError: '' as string, folderError: '' as string, tabReads: 0, media: analysis(), formats: [] as VideoChoice[], analyses: new Set<string>(), storageError: false };
  // Like the app, every search answered is kept until a restart.
  const reply = (port: BrowserPort, request: DesktopRequest, result: unknown) => {
    if (request.method === 'analyze') env.analyses.add((result as { analysisId: string }).analysisId);
    port.postMessage({ version: 2, id: request.id, result });
  };
  // Like the app, a batch is queued once however often it is asked for.
  const queueItems = (request: DesktopRequest): DesktopTask[] => {
    const { requestId, items } = request.payload as EnqueueItemsPayload;
    if (!snapshot.tasks.some(task => task.postId === requestId)) snapshot.tasks.push(...items.map((picked, index): DesktopTask => {
      const item = env.media.items.find(item => item.itemId === picked.itemId)!, container = picked.mode === 'video' ? item.videoChoices.find(choice => choice.optionId === picked.videoOptionId)!.container : undefined;
      return { id: 'job-' + (snapshot.tasks.length + index), requestId: requestId + '-' + (index + 1), postId: requestId, position: env.media.items.indexOf(item) + 1, ...(container && container !== 'mp4' ? { container } : {}), url: '', title: item.title, mode: picked.mode, state: 'queued', createdAt: new Date().toISOString() };
    }));
    return snapshot.tasks.filter(task => task.postId === requestId);
  };
  const refuse = (port: BrowserPort, request: DesktopRequest, code: string, message = 'Falha de teste') => port.postMessage({ version: 2, id: request.id, error: { code, message } });
  const browser: BrowserAPI = {
    runtime: {
      id: 'extension-a', getManifest: () => ({ version: '0.2.0' }), getURL: path => 'chrome-extension://extension-a/' + path,
      onConnect: { addListener(fn) { onConnect.add(fn); }, removeListener(fn) { onConnect.delete(fn); } },
      connect: () => { const pair = channel({ id: 'extension-a', url: 'chrome-extension://extension-a/desktop-popup.html' }); onConnect.forEach(fn => fn(pair.worker)); return pair.ui; },
      connectNative: () => {
        const pair = channel(); nativeChannels.push(pair);
        pair.worker.onMessage.addListener(value => {
          const request = value as DesktopRequest; requests.push(request);
          if (env.defer === request.method) return;
          if (request.method === 'snapshot') reply(pair.worker, request, structuredClone(snapshot));
          else if (request.method === 'analyze') { if (env.analyzeError) refuse(pair.worker, request, env.analyzeError); else reply(pair.worker, request, structuredClone(env.media)); }
          else if (request.method === 'listFormats') {
            const payload = request.payload as { analysisId: string; itemId: string };
            if (!env.analyses.has(payload.analysisId)) refuse(pair.worker, request, 'APP_ERROR', 'Analise a página novamente.');
            else reply(pair.worker, request, { analysisId: payload.analysisId, itemId: payload.itemId, choices: structuredClone(env.formats), omittedMetadata: false });
          }
          else if (request.method === 'openFolder') { if (env.folderError) refuse(pair.worker, request, 'APP_ERROR', env.folderError); else reply(pair.worker, request, { ok: true }); }
          else if (request.method === 'enqueue') {
            if (env.enqueueError) { pair.worker.postMessage({ version: 2, id: request.id, error: { code: env.enqueueError, message: 'Falha de teste' } }); return; }
            const payload = request.payload as { requestId: string; mode: 'video' | 'mp3' };
            let task = snapshot.tasks.find(task => task.requestId === payload.requestId);
            if (!task) { task = { id: 'job-' + snapshot.tasks.length, requestId: payload.requestId, url: env.media.sourceUrl, title: env.media.items[0].title, mode: payload.mode, state: 'queued', createdAt: new Date().toISOString() }; snapshot.tasks.push(task); }
            reply(pair.worker, request, structuredClone(task));
          } else if (request.method === 'enqueueItems') {
            if (env.enqueueError) { refuse(pair.worker, request, env.enqueueError); return; }
            reply(pair.worker, request, { tasks: structuredClone(queueItems(request)) });
          } else if (request.method === 'chooseDestination') reply(pair.worker, request, { destinationId: 'new-destination', label: 'Vídeos', canceled: false });
          else if (request.method === 'continue') { snapshot.paused = false; reply(pair.worker, request, snapshot); }
          else reply(pair.worker, request, {});
        });
        return pair.ui;
      },
    },
    tabs: { query: async () => { env.tabReads++; return [{ url: 'https://www.youtube.com/shorts/public' }]; } },
    storage: {
      local: { get: async key => ({ [key]: storage[key] }), set: async values => { if (env.storageError) throw new Error('storage failed'); Object.assign(storage, structuredClone(values)); } },
      session: { get: async key => (key in session ? { [key]: structuredClone(session[key]) } : {}), set: async values => { Object.assign(session, structuredClone(values)); }, remove: async key => { delete session[key]; } },
    },
  };
  registerDesktopWorker(browser);
  return { ...env, state: env, browser, connectPort: (port: BrowserPort) => onConnect.forEach(fn => fn(port)), reply, refuse, queueItems };
}
