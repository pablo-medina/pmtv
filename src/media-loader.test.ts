import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoaderContextType } from 'hls.js';
import type { LoaderCallbacks, LoaderConfiguration, LoaderContext } from 'hls.js';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('./bridge', () => ({ mediaFetch: fetchMock }));
import { MediaLoader } from './media-loader';

const context: LoaderContext = {
  url: 'https://example.com/live.m3u8',
  responseType: 'text',
  type: LoaderContextType.MANIFEST,
};
const config = { timeout: 1000 } as LoaderConfiguration;
function callbacks(): LoaderCallbacks<LoaderContext> {
  return { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() };
}
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('native HLS transport', () => {
  it('delivers text manifests and byte statistics', async () => {
    fetchMock.mockResolvedValue(new Response('#EXTM3U'));
    const handlers = callbacks();
    const loader = new MediaLoader();
    loader.load(context, config, handlers);
    await vi.waitFor(() => expect(handlers.onSuccess).toHaveBeenCalled());
    expect(vi.mocked(handlers.onSuccess).mock.calls[0][0].data).toBe('#EXTM3U');
    expect(loader.stats.loaded).toBe(7);
    loader.destroy();
  });
  it('passes byte ranges and binary segments', async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    const handlers = callbacks();
    const loader = new MediaLoader();
    loader.load(
      { ...context, responseType: 'arraybuffer', rangeStart: 10, rangeEnd: 13 },
      config,
      handlers,
    );
    await vi.waitFor(() => expect(handlers.onSuccess).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][1].headers.get('Range')).toBe('bytes=10-12');
    expect(vi.mocked(handlers.onSuccess).mock.calls[0][0].data).toBeInstanceOf(ArrayBuffer);
    loader.destroy();
  });
  it('reports HTTP failures without claiming successful playback', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 403, statusText: 'Forbidden' }));
    const handlers = callbacks();
    const loader = new MediaLoader();
    loader.load(context, config, handlers);
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalled());
    expect(handlers.onSuccess).not.toHaveBeenCalled();
    loader.destroy();
  });
  it('aborts when switching channels and suppresses late responses', async () => {
    let resolve!: (value: Response) => void;
    fetchMock.mockReturnValue(
      new Promise<Response>((done) => {
        resolve = done;
      }),
    );
    const handlers = callbacks();
    const loader = new MediaLoader();
    loader.load(context, config, handlers);
    loader.abort();
    resolve(new Response('#EXTM3U'));
    await new Promise((done) => setTimeout(done, 10));
    expect(handlers.onAbort).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    expect(handlers.onSuccess).not.toHaveBeenCalled();
  });
  it('times out stalled requests', async () => {
    vi.useFakeTimers();
    fetchMock.mockReturnValue(new Promise(() => {}));
    const handlers = callbacks();
    const loader = new MediaLoader();
    loader.load(context, config, handlers);
    await vi.advanceTimersByTimeAsync(1000);
    expect(handlers.onTimeout).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    loader.destroy();
  });
});
