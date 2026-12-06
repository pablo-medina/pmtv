import { describe, expect, it } from 'vitest';
import { parsePlaylist, withSupplement } from './bridge';
import supplement from './supplement.m3u?raw';

const base = 'https://example.com/lists/world.m3u';

describe('playlist parsing in the browser preview', () => {
  it('resolves relative URLs and infers the country from the identifier', () => {
    const [channel] = parsePlaylist(
      '#EXTM3U\n#EXTINF:-1 tvg-id="News.ar@HD" group-title="News",Noticias\n../live/index.m3u8',
      base,
    );
    expect(channel.url).toBe('https://example.com/live/index.m3u8');
    expect(channel.country).toBe('AR');
  });

  it('adds only supplementary channels the directory does not already list', () => {
    const extra = parsePlaylist(supplement, base);
    expect(extra.length).toBeGreaterThan(0);
    expect(extra.every((channel) => channel.url.startsWith('https://'))).toBe(true);
    expect(withSupplement([], base)).toHaveLength(extra.length);
    expect(withSupplement([...extra], base)).toHaveLength(extra.length);
  });
});
