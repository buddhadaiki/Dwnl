import { describe, expect, it } from 'vitest';
import { DesktopClient, SEARCH_KEY } from '../src/desktop-client.js';
import { channel, environment } from './desktop-fixtures.js';
describe('desktop worker ownership', () => {
  it('closes bridge after popup closes without requesting task cancellation', async () => {
    const host = environment(), client = new DesktopClient(() => host.browser.runtime.connect({ name: 'dwnl-desktop-v2' }));
    await client.request('snapshot', {}); expect(host.nativeChannels[0].closed()).toBe(false);
    client.disconnect(); expect(host.nativeChannels[0].closed()).toBe(true);
    expect(host.requests.map(request => request.method)).toEqual(['snapshot']);
  });
  it('keeps in-flight operation until its response even when popup has closed', async () => {
    const host = environment(); host.state.defer = 'analyze';
    const client = new DesktopClient(() => host.browser.runtime.connect({ name: 'dwnl-desktop-v2' }));
    const pending = client.request('analyze', { url: 'https://youtu.be/public' }).catch(error => error);
    client.disconnect(); await pending;
    // The worker relays once what the last copy carried is back in place.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.nativeChannels[0].closed()).toBe(false);
    host.reply(host.nativeChannels[0].worker, host.requests[0], host.state.media);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.nativeChannels[0].closed()).toBe(true); expect(host.requests.some(request => request.method === 'cancel')).toBe(false);
  });
  it.each([
    { id: 'foreign', url: 'chrome-extension://extension-a/desktop-popup.html' },
    { id: 'extension-a', url: 'https://example.com' },
    { id: 'extension-a', url: 'chrome-extension://extension-a/popup.html' },
  ])('rejects a sender outside the desktop popup: %j', sender => {
    const host = environment(), ports = channel(sender); host.connectPort(ports.worker);
    expect(ports.closed()).toBe(true); expect(host.nativeChannels).toHaveLength(0);
  });
});
describe('desktop worker search outcome', () => {
  const connect = (host: ReturnType<typeof environment>) => new DesktopClient(() => host.browser.runtime.connect({ name: 'dwnl-desktop-v2' }));
  const searches = (host: ReturnType<typeof environment>) => host.requests.filter(request => request.method === 'analyze');
  it('answers a repeated search from its saved outcome without asking the app again', async () => {
    const host = environment(), first = connect(host);
    const found = await first.request('analyze', { url: 'https://youtu.be/public' }, 'search-1');
    first.disconnect(); await new Promise(resolve => setTimeout(resolve, 0));
    const second = connect(host);
    expect(await second.request('analyze', { url: 'https://youtu.be/public' }, 'search-1')).toEqual(found);
    expect(searches(host)).toHaveLength(1);
    // Another link or another id is a new search.
    await second.request('analyze', { url: 'https://youtu.be/other' }, 'search-1');
    await second.request('analyze', { url: 'https://youtu.be/public' }, 'search-2');
    expect(searches(host)).toHaveLength(3);
    second.disconnect();
  });
  // The app keeps searches in memory only, so one from before it restarted is gone.
  it('searches again when the app no longer has the saved search', async () => {
    const host = environment(), first = connect(host);
    await first.request('analyze', { url: 'https://youtu.be/public' }, 'search-1');
    first.disconnect(); await new Promise(resolve => setTimeout(resolve, 0));
    host.state.analyses.clear();
    const second = connect(host);
    expect(await second.request('analyze', { url: 'https://youtu.be/public' }, 'search-1')).toEqual(host.state.media);
    expect(searches(host)).toHaveLength(2);
    expect(host.requests.filter(request => request.method === 'listFormats').map(request => request.payload)).toEqual([{ analysisId: 'analysis-a', itemId: 'item-a' }]);
    second.disconnect();
  });
  it('never replays a failed search', async () => {
    const host = environment(); host.state.analyzeError = 'NETWORK_ERROR';
    const client = connect(host);
    await expect(client.request('analyze', { url: 'https://youtu.be/public' }, 'search-1')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    host.state.analyzeError = '';
    await client.request('analyze', { url: 'https://youtu.be/public' }, 'search-1');
    expect(searches(host)).toHaveLength(2);
    client.disconnect();
  });
  // A lost connection says nothing about the video: the next panel searches again.
  it('keeps why the app refused a search, but not a lost connection', async () => {
    const host = environment(); host.state.defer = 'analyze';
    const client = connect(host);
    const lost = client.request('analyze', { url: 'https://youtu.be/public' }, 'search-1').catch(error => error);
    await new Promise(resolve => setTimeout(resolve, 0));
    host.nativeChannels[0].worker.disconnect();
    expect(await lost).toMatchObject({ code: 'DISCONNECTED' });
    expect(host.session).not.toHaveProperty(SEARCH_KEY);
    host.state.defer = ''; host.state.analyzeError = 'ACCESS_RESTRICTED';
    await expect(client.request('analyze', { url: 'https://youtu.be/public' }, 'search-2')).rejects.toMatchObject({ code: 'ACCESS_RESTRICTED' });
    expect(host.session[SEARCH_KEY]).toMatchObject({ id: 'search-2', error: { code: 'ACCESS_RESTRICTED' } });
    client.disconnect();
  });
});
