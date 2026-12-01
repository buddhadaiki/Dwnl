import { browserAPI, type BrowserAPI } from './browser.js';
import { DESKTOP_PORT, SEARCH_KEY, TRANSPORT_ERRORS, analysisExpired, carrySession, desktopRequest, dropCarried, forgottenByApp, nativeDesktopClient, restoreCarried, searchOutcome, DesktopError, type DesktopMethod, type SearchOutcome } from './desktop-client.js';
import type { Analysis } from './protocol.js';
import { pendingReload } from './installed-version.js';

export function registerDesktopWorker(browser: BrowserAPI, readManifest?: (url: string) => Promise<string>): void {
  const native = nativeDesktopClient(name => browser.runtime.connectNative(name), () => browser.runtime.lastError?.message);
  // Best effort: without session storage a reopened panel just searches again.
  const remember = async (outcome: SearchOutcome) => { try { await browser.storage.session?.set({ [SEARCH_KEY]: outcome }); } catch { /* Not kept. */ } };
  const remembered = async (id: string, url: string): Promise<Analysis | undefined> => {
    try {
      const outcome = searchOutcome((await browser.storage.session?.get(SEARCH_KEY))?.[SEARCH_KEY]);
      return outcome?.analysis && outcome.id === id && outcome.url === url && !analysisExpired(outcome.analysis) ? outcome.analysis : undefined;
    } catch { return undefined; }
  };
  // A search outlives the panel that asked for it: its outcome is kept for the
  // next panel, and the same search asked again is answered without the app.
  const analyze = async (id: string, payload: { url: string }): Promise<Analysis> => {
    const known = await remembered(id, payload.url);
    // After the app restarted, the same search runs again under the same id.
    if (known && !(await forgottenByApp(native, known))) return known;
    try {
      const analysis = await native.request('analyze', payload, id);
      await remember({ id, url: payload.url, analysis });
      return analysis;
    } catch (error) {
      // Only the app's answer is kept; a lost connection says nothing about the video.
      if (error instanceof DesktopError && !TRANSPORT_ERRORS.includes(error.code)) await remember({ id, url: payload.url, error: { code: error.code, message: error.message } });
      throw error;
    }
  };
  // What the copy before an update reload carried comes back before any relay.
  const ready = restoreCarried(browser);
  let panels = 0, relaying = 0;
  // After an update the reload waits until no panel is open and no request is in flight.
  let reload: (() => Promise<void>) | undefined;
  const release = () => {
    if (panels !== 0 || relaying !== 0 || native.busy) return;
    native.disconnect();
    const run = reload; reload = undefined;
    if (run) void carrySession(browser).then(() => {
      // A panel that opened meanwhile keeps this copy until it closes, and its close carries afresh.
      if (panels !== 0 || relaying !== 0) { reload = run; return dropCarried(browser); }
      return run();
    });
  };
  void pendingReload(browser, readManifest).then(found => { reload = found; release(); });
  browser.runtime.onConnect.addListener(port => {
    if (port.name !== DESKTOP_PORT || port.sender?.id !== browser.runtime.id || port.sender.url !== browser.runtime.getURL('desktop-popup.html')) { port.disconnect(); return; }
    panels++;
    let closed = false;
    const post = (value: unknown) => { if (!closed) try { port.postMessage(value); } catch { /* Panel already closed; app owns the operation. */ } };
    const onMessage = async (value: unknown) => {
      let id: string | undefined;
      relaying++;
      try {
        // The panel reads what it kept once its first request is answered.
        await ready;
        const request = desktopRequest(value); id = request.id;
        const result = request.method === 'analyze' ? await analyze(request.id, request.payload as { url: string }) : await native.request(request.method as DesktopMethod, request.payload, request.id);
        post({ version: 2, id, result });
      } catch (error) {
        if (!id && value && typeof value === 'object' && 'id' in value && typeof value.id === 'string') id = value.id;
        post({ version: 2, id: id ?? 'invalid', error: { code: error instanceof DesktopError ? error.code : 'INVALID_MESSAGE', message: error instanceof Error ? error.message : 'Solicitação inválida.' } });
      } finally { relaying--; release(); }
    };
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(() => { if (closed) return; closed = true; panels--; port.onMessage.removeListener(onMessage); release(); });
  });
}
const browser = browserAPI();
if (browser) registerDesktopWorker(browser);
