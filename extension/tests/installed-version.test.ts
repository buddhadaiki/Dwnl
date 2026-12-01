import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserAPI } from '../src/browser.js';
import { DESKTOP_PORT, DRAFT_KEY, DesktopClient, SEARCH_KEY } from '../src/desktop-client.js';
import { registerDesktopWorker } from '../src/desktop-worker.js';
import { pendingReload } from '../src/installed-version.js';
import { channel } from './desktop-fixtures.js';
import { analysis } from './fixtures.js';

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

function fakeBrowser(running: string, withReload = true) {
  const storage: Record<string, unknown> = {}, connected = new Set<Parameters<BrowserAPI['runtime']['onConnect']['addListener']>[0]>();
  const state = { reloads: 0, storage, storageFails: false };
  const browser: BrowserAPI = {
    runtime: {
      id: 'extension-a', getManifest: () => ({ version: running }), getURL: path => 'chrome-extension://extension-a/' + path,
      ...(withReload ? { reload: () => { state.reloads++; } } : {}),
      onConnect: { addListener: fn => { connected.add(fn); }, removeListener: fn => { connected.delete(fn); } },
      connect: () => { const pair = channel({ id: 'extension-a', url: 'chrome-extension://extension-a/desktop-popup.html' }); connected.forEach(fn => fn(pair.worker)); return pair.ui; },
      connectNative: () => channel().ui,
    },
    tabs: { query: async () => [] },
    storage: { local: {
      get: async key => ({ [key]: storage[key] }),
      set: async values => { if (state.storageFails) throw new Error('storage failed'); Object.assign(storage, values); },
    } },
  };
  return { browser, state };
}
const manifest = (version: unknown) => async (url: string) => {
  expect(url).toBe('chrome-extension://extension-a/manifest.json');
  return JSON.stringify({ manifest_version: 3, version });
};

describe('following the version the installer put on disk', () => {
  it('offers a reload only when the manifest on disk names another version', async () => {
    const { browser, state } = fakeBrowser('0.3.0');
    expect(await pendingReload(browser, manifest('0.3.0'))).toBeUndefined();
    const reload = await pendingReload(browser, manifest('0.4.0'));
    expect(reload).toBeTypeOf('function');
    expect(state.reloads).toBe(0);
    await reload!();
    expect(state.reloads).toBe(1);
    expect(state.storage.reloadedForVersion).toBe('0.3.0->0.4.0');
  });

  it('tries each change once, so a copy Chrome cannot load never loops', async () => {
    const { browser, state } = fakeBrowser('0.3.0');
    await (await pendingReload(browser, manifest('0.4.0')))!();
    expect(await pendingReload(browser, manifest('0.4.0'))).toBeUndefined();
    // A later update is a new change and reloads again.
    await (await pendingReload(browser, manifest('0.4.1')))!();
    expect(state.reloads).toBe(2);
  });

  it.each([
    ['an unreadable manifest', async () => { throw new Error('missing'); }],
    ['a manifest that is not JSON', async () => 'not json'],
    ['a version that is not MAJOR.MINOR.PATCH', manifest('0.4')],
    ['no version', manifest(undefined)],
  ])('does nothing with %s', async (_, read) => {
    const { browser } = fakeBrowser('0.3.0');
    expect(await pendingReload(browser, read)).toBeUndefined();
  });

  it('does not reload when the reload cannot be remembered, or without the reload API', async () => {
    const { browser, state } = fakeBrowser('0.3.0');
    state.storageFails = true;
    await (await pendingReload(browser, manifest('0.4.0')))!();
    expect(state.reloads).toBe(0);
    let reads = 0;
    expect(await pendingReload(fakeBrowser('0.3.0', false).browser, async () => { reads++; return '{}'; })).toBeUndefined();
    expect(reads).toBe(0);
  });

  it('reloads at once when the worker starts idle', async () => {
    const { browser, state } = fakeBrowser('0.3.0');
    registerDesktopWorker(browser, manifest('0.4.0'));
    await flush();
    expect(state.reloads).toBe(1);
  });

  it('waits for an open panel to close before reloading', async () => {
    const { browser, state } = fakeBrowser('0.3.0');
    registerDesktopWorker(browser, manifest('0.4.0'));
    const panel = browser.runtime.connect({ name: DESKTOP_PORT });
    await flush();
    expect(state.reloads).toBe(0);
    panel.disconnect();
    await flush();
    expect(state.reloads).toBe(1);
  });

  describe('the kept search across the reload, which empties session storage', () => {
    const kept = { [DRAFT_KEY]: { url: 'https://youtu.be/public', searchId: 'search-1' }, [SEARCH_KEY]: { id: 'search-1', url: 'https://youtu.be/public', error: { code: 'ACCESS_RESTRICTED', message: 'Privado.' } } };
    function withSession(running: string, local?: Record<string, unknown>) {
      const fake = fakeBrowser(running), session: Record<string, unknown> = {};
      if (local) Object.assign(fake.state.storage, local);
      fake.browser.storage.session = { get: async key => (key in session ? { [key]: session[key] } : {}), set: async values => { Object.assign(session, values); }, remove: async key => { delete session[key]; } };
      fake.browser.runtime.reload = () => { fake.state.reloads++; for (const key of Object.keys(session)) delete session[key]; };
      return { ...fake, session };
    }
    afterEach(() => { vi.useRealTimers(); });
    it('gives the reloaded worker the draft and search the panel kept', async () => {
      const before = withSession('0.3.0'); Object.assign(before.session, structuredClone(kept));
      registerDesktopWorker(before.browser, manifest('0.4.0'));
      await flush();
      expect(before.state.reloads).toBe(1);
      // Chrome starts the new copy on its next event.
      const after = withSession('0.4.0', before.state.storage);
      registerDesktopWorker(after.browser, manifest('0.4.0'));
      await flush();
      expect(after.session).toEqual(kept);
      expect(after.state.storage['dwnl-desktop-carry-v1']).toBeNull();
    });
    // The panel reads what it kept once its first request is answered.
    it('answers a panel only after the kept search is back', async () => {
      const found = { [SEARCH_KEY]: { id: 'search-1', url: 'https://youtu.be/public', analysis: analysis() } };
      const before = withSession('0.3.0'); Object.assign(before.session, structuredClone(found));
      registerDesktopWorker(before.browser, manifest('0.4.0'));
      await flush();
      const after = withSession('0.4.0', before.state.storage);
      const get = after.browser.storage.local.get;
      after.browser.storage.local.get = async key => { await flush(); return get(key); };
      // An app that still knows the search but refuses to search: only the carried outcome can answer.
      after.browser.runtime.connectNative = () => {
        const pair = channel();
        pair.worker.onMessage.addListener(value => {
          const request = value as { id: string; method: string; payload: { analysisId: string; itemId: string } };
          pair.worker.postMessage(request.method === 'listFormats'
            ? { version: 2, id: request.id, result: { analysisId: request.payload.analysisId, itemId: request.payload.itemId, choices: [], omittedMetadata: false } }
            : { version: 2, id: request.id, error: { code: 'APP_ERROR', message: 'Sem app.' } });
        });
        return pair.ui;
      };
      registerDesktopWorker(after.browser, manifest('0.4.0'));
      const client = new DesktopClient(() => after.browser.runtime.connect({ name: DESKTOP_PORT }));
      expect(await client.request('analyze', { url: 'https://youtu.be/public' }, 'search-1')).toEqual(analysis());
      client.disconnect();
    });
    it('drops a carried search from long ago, as from a past browser session', async () => {
      const before = withSession('0.3.0'); Object.assign(before.session, structuredClone(kept));
      registerDesktopWorker(before.browser, manifest('0.4.0'));
      await flush();
      vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      const after = withSession('0.4.0', before.state.storage);
      registerDesktopWorker(after.browser, manifest('0.4.0'));
      await flush();
      expect(after.session).toEqual({});
      expect(after.state.storage['dwnl-desktop-carry-v1']).toBeNull();
    });
    // Reconectar closes the panel's port and opens another at once: the reload waits
    // for that panel, and what it carried must not outlive the moment it was for.
    it('drops what it carried when a panel opens before the reload', async () => {
      const before = withSession('0.3.0'); Object.assign(before.session, structuredClone(kept));
      registerDesktopWorker(before.browser, manifest('0.4.0'));
      let panel = before.browser.runtime.connect({ name: DESKTOP_PORT });
      await flush();
      panel.disconnect(); panel = before.browser.runtime.connect({ name: DESKTOP_PORT });
      await flush();
      expect(before.state.reloads).toBe(0);
      expect(before.state.storage['dwnl-desktop-carry-v1'] ?? null).toBeNull();
      // The panel adds the video to the queue, which removes the draft; this copy then stops without reloading.
      delete before.session[DRAFT_KEY];
      const after = withSession('0.3.0', before.state.storage); Object.assign(after.session, before.session);
      registerDesktopWorker(after.browser, manifest('0.3.0'));
      await flush();
      expect(after.session).not.toHaveProperty(DRAFT_KEY);
      panel.disconnect();
    });
    // Chrome closes the panel the moment it loses focus, often right after Buscar.
    it('waits for a search the panel sent just before closing', async () => {
      const fake = withSession('0.3.0'), asked: string[] = [];
      let app: ReturnType<typeof channel> | undefined;
      fake.browser.runtime.connectNative = () => { const pair = channel(); app = pair; pair.worker.onMessage.addListener(value => { asked.push((value as { method: string }).method + ' at reload ' + fake.state.reloads); }); return pair.ui; };
      registerDesktopWorker(fake.browser, manifest('0.4.0'));
      const panel = fake.browser.runtime.connect({ name: DESKTOP_PORT });
      await flush();
      panel.postMessage({ version: 2, id: 'search-1', method: 'analyze', payload: { url: 'https://youtu.be/public' } }); panel.disconnect();
      await flush();
      expect(asked).toEqual(['analyze at reload 0']);
      expect(fake.state.reloads).toBe(0);
      app!.worker.postMessage({ version: 2, id: 'search-1', result: analysis() });
      await flush();
      expect(fake.state.reloads).toBe(1);
      expect(fake.session[SEARCH_KEY]).toBeUndefined();
      expect(fake.state.storage['dwnl-desktop-carry-v1']).toMatchObject({ values: { [SEARCH_KEY]: { id: 'search-1', url: 'https://youtu.be/public' } } });
    });
    it('leaves alone what a panel kept after the restart', async () => {
      const before = withSession('0.3.0'); Object.assign(before.session, structuredClone(kept));
      registerDesktopWorker(before.browser, manifest('0.4.0'));
      await flush();
      const after = withSession('0.4.0', before.state.storage);
      after.session[DRAFT_KEY] = { url: 'https://youtu.be/newer' };
      registerDesktopWorker(after.browser, manifest('0.4.0'));
      await flush();
      expect(after.session[DRAFT_KEY]).toEqual({ url: 'https://youtu.be/newer' });
      expect(after.session[SEARCH_KEY]).toEqual(kept[SEARCH_KEY]);
    });
  });

  it('keeps running when the installed version is the running one', async () => {
    const { browser, state } = fakeBrowser('0.3.0');
    registerDesktopWorker(browser, manifest('0.3.0'));
    await flush();
    expect(state.reloads).toBe(0);
  });
});
