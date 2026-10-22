import { LoadStats } from 'hls.js';
import type { Loader, LoaderCallbacks, LoaderConfiguration, LoaderContext } from 'hls.js';
import { mediaFetch } from './bridge';

// Native HTTP keeps HLS manifests, keys and segments independent of browser CORS.
export class MediaLoader implements Loader<LoaderContext> {
  context: LoaderContext | null = null;
  stats = new LoadStats();
  private controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private response: Response | null = null;
  private callbacks: LoaderCallbacks<LoaderContext> | null = null;
  private finished = false;

  load(
    context: LoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<LoaderContext>,
  ) {
    this.context = context;
    this.callbacks = callbacks;
    this.stats.loading.start = performance.now();
    const timeout = config.loadPolicy?.maxLoadTimeMs || config.timeout || 20_000;
    this.timer = setTimeout(() => {
      if (this.finished) return;
      this.finished = true;
      this.controller.abort();
      callbacks.onTimeout(this.stats, context, this.response);
    }, timeout);
    void this.fetch(context, callbacks);
  }

  private async fetch(context: LoaderContext, callbacks: LoaderCallbacks<LoaderContext>) {
    try {
      const url = new URL(context.url);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        throw new Error('Unsupported media URL');
      const headers = new Headers(context.headers);
      if (context.rangeEnd !== undefined)
        headers.set('Range', `bytes=${context.rangeStart ?? 0}-${context.rangeEnd - 1}`);
      const response = await mediaFetch(url.href, { signal: this.controller.signal, headers });
      this.response = response;
      this.stats.loading.first = performance.now();
      if (!response.ok) {
        this.finished = true;
        clearTimeout(this.timer);
        callbacks.onError(
          { code: response.status, text: response.statusText },
          context,
          response,
          this.stats,
        );
        return;
      }
      const bytes = await response.arrayBuffer();
      if (this.finished || this.stats.aborted) return;
      this.finished = true;
      clearTimeout(this.timer);
      this.stats.loading.end = performance.now();
      this.stats.loaded = this.stats.total = bytes.byteLength;
      this.stats.chunkCount = 1;
      this.stats.bwEstimate =
        (bytes.byteLength * 8000) / Math.max(1, this.stats.loading.end - this.stats.loading.start);
      const data = context.responseType === 'arraybuffer' ? bytes : new TextDecoder().decode(bytes);
      callbacks.onSuccess(
        { url: response.url || context.url, data, code: response.status },
        this.stats,
        context,
        response,
      );
    } catch (error) {
      if (this.finished || this.stats.aborted) return;
      this.finished = true;
      clearTimeout(this.timer);
      callbacks.onError({ code: 0, text: String(error) }, context, this.response, this.stats);
    }
  }

  abort() {
    if (this.finished) return;
    this.finished = true;
    this.stats.aborted = true;
    clearTimeout(this.timer);
    this.controller.abort();
    if (this.context) this.callbacks?.onAbort?.(this.stats, this.context, this.response);
  }

  destroy() {
    this.abort();
    this.callbacks = null;
    this.context = null;
  }
  getCacheAge() {
    return Number(this.response?.headers.get('age') ?? 0);
  }
  getResponseHeader(name: string) {
    return this.response?.headers.get(name) ?? null;
  }
}
