import { invoke, isTauri } from '@tauri-apps/api/core';
import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { defaultPreferences } from './types';
import type { Bootstrap, Channel, Preferences } from './types';

export const desktop = isTauri();
const storageKey = 'pmtv.preview.preferences';

export async function bootstrap(): Promise<Bootstrap> {
  if (desktop) return invoke('bootstrap');
  let preferences = { ...defaultPreferences };
  try {
    const saved = JSON.parse(
      localStorage.getItem(storageKey) ?? 'null',
    ) as Partial<Preferences> | null;
    if (saved)
      preferences = {
        ...preferences,
        ...saved,
        mediaKeys: { ...defaultPreferences.mediaKeys, ...saved.mediaKeys },
      };
  } catch {
    /* Browser previews can run without storage access. */
  }
  return { systemLocale: navigator.language || 'en', preferences };
}

export async function savePreferences(preferences: Preferences): Promise<void> {
  if (desktop) return invoke('save_preferences', { preferences });
  localStorage.setItem(storageKey, JSON.stringify(preferences));
}

export async function loadPlaylist(url: string): Promise<Channel[]> {
  if (desktop) return invoke('load_playlist', { url });
  // Browser previews use an equivalent parser; the desktop uses the Rust parser.
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (!text.trimStart().startsWith('#EXTM3U') || /#EXT-X-(TARGETDURATION|STREAM-INF):/.test(text)) {
    throw new Error('The source must be an extended M3U channel directory.');
  }
  const channels: Channel[] = [];
  const seen = new Set<string>();
  let pending: { name: string; attrs: Record<string, string> } | null = null;
  let extGroup = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) {
      const match = line.match(/^#EXTINF:((?:[^",]|"[^"]*")*),(.*)$/);
      if (!match) {
        pending = null;
        continue;
      }
      const attrs: Record<string, string> = {};
      for (const attr of match[1].matchAll(/([\w-]+)=(?:"([^"]*)"|([^\s]+))/g))
        attrs[attr[1].toLowerCase()] = attr[2] ?? attr[3];
      pending = { name: match[2].trim() || attrs['tvg-name'] || 'Unnamed channel', attrs };
      extGroup = '';
    } else if (line.startsWith('#EXTGRP:')) {
      extGroup = line.slice(8).trim();
    } else if (line && !line.startsWith('#') && pending) {
      const metadata = pending;
      pending = null;
      let stream: URL;
      try {
        stream = new URL(line, response.url);
      } catch {
        continue;
      }
      if (
        !['http:', 'https:'].includes(stream.protocol) ||
        stream.username ||
        stream.password ||
        seen.has(stream.href)
      )
        continue;
      seen.add(stream.href);
      let hash = 0xcbf29ce484222325n;
      for (const byte of new TextEncoder().encode(stream.href))
        hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
      const identifier = metadata.attrs['tvg-id']?.split('@')[0] ?? '';
      const inferred = identifier.includes('.') ? identifier.split('.').pop() : '';
      const country = (metadata.attrs['tvg-country'] || inferred || '').split(/[;, ]/)[0];
      let logo: string | null = null;
      try {
        const value = metadata.attrs['tvg-logo'];
        if (value) {
          const image = new URL(value, response.url);
          if (['http:', 'https:'].includes(image.protocol) && !image.username && !image.password)
            logo = image.href;
        }
      } catch {
        /* A missing or invalid logo uses a monogram. */
      }
      channels.push({
        id: hash.toString(16).padStart(16, '0'),
        name: metadata.name,
        logo,
        group: (metadata.attrs['group-title'] || extGroup || 'General').replace(
          /^undefined$/i,
          'General',
        ),
        country: /^[a-z]{2}$/i.test(country) ? country.toUpperCase() : null,
        url: stream.href,
      });
    }
  }
  if (!channels.length) throw new Error('The playlist contains no supported channels.');
  return channels.sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1));
}

export const mediaFetch: typeof fetch = desktop ? nativeFetch : globalThis.fetch.bind(globalThis);
