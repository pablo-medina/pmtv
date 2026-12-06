import { invoke, isTauri } from '@tauri-apps/api/core';
import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { DEFAULT_PLAYLIST, defaultPreferences } from './types';
import supplement from './supplement.m3u?raw';
import excludedStreams from './excluded-streams.txt?raw';
import type { Bootstrap, Channel, Listing, Preferences } from './types';

/** Methods exposed by the Android activity (MainActivity.kt) to the webview. */
type AndroidHost = {
  isTelevision(): boolean;
  setKeepScreenOn(on: boolean): void;
  setImmersive(on: boolean): void;
};
const androidHost = (globalThis as { PmtvAndroid?: AndroidHost }).PmtvAndroid;

/** The Tauri application (desktop or Android), as opposed to the browser preview. */
export const nativeApp = isTauri();
export const android = nativeApp && /\bAndroid\b/i.test(navigator.userAgent);
/** Desktop app: libVLC playback, custom title bar, native menus and system media keys. */
export const desktop = nativeApp && !android;
export const television = android && callAndroid((host) => host.isTelevision(), false);

function callAndroid<T>(action: (host: AndroidHost) => T, fallback: T): T {
  try {
    return androidHost ? action(androidHost) : fallback;
  } catch {
    return fallback;
  }
}

export function keepScreenOn(on: boolean) {
  callAndroid((host) => host.setKeepScreenOn(on), undefined);
}

/** Hides the Android system bars (and prefers landscape on phones) for full-screen video. */
export function setImmersive(on: boolean) {
  callAndroid((host) => host.setImmersive(on), undefined);
}

const storageKey = 'pmtv.preview.preferences';

export async function bootstrap(): Promise<Bootstrap> {
  if (nativeApp) return invoke('bootstrap');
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
        audio: { ...defaultPreferences.audio, ...saved.audio },
      };
  } catch {
    /* Browser previews can run without storage access. */
  }
  return { systemLocale: navigator.language || 'en', preferences };
}

export async function savePreferences(preferences: Preferences): Promise<void> {
  if (nativeApp) return invoke('save_preferences', { preferences });
  localStorage.setItem(storageKey, JSON.stringify(preferences));
}

export async function loadPlaylist(url: string): Promise<Channel[]> {
  if (nativeApp) return invoke('load_playlist', { url });
  // Browser previews use an equivalent parser; the apps use the Rust parser.
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const channels = parsePlaylist(await response.text(), response.url);
  return url === DEFAULT_PLAYLIST ? curateDirectory(channels, response.url) : channels;
}

/** Excluded stream URLs: the first field of each non-comment line (a comment may follow). */
export const excluded = new Set(
  excludedStreams
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s/)[0])
    .filter((line) => line && !line.startsWith('#'))
    // Normalize like the parser does (trailing slash, percent-encoding) so URLs match.
    .map((line) => {
      try {
        return new URL(line).href;
      } catch {
        return line;
      }
    }),
);

/**
 * The current and upcoming programmes of a channel. Guides are optional: any failure, and the
 * browser preview (which has no guide service), resolve to null so nothing is shown.
 */
export async function lookupGuide(channel: Channel): Promise<Listing | null> {
  if (!nativeApp) return null;
  try {
    return await invoke<Listing | null>('epg_lookup', {
      tvgId: channel.tvgId ?? null,
      url: channel.url,
    });
  } catch {
    return null;
  }
}

/** Removes excluded streams and adds bundled channels the directory does not already list. */
export function curateDirectory(directory: Channel[], base: string): Channel[] {
  const channels = directory.filter((channel) => !excluded.has(channel.url));
  const known = new Set(channels.map((channel) => channel.url));
  return sortChannels([
    ...channels,
    ...parsePlaylist(supplement, base).filter((channel) => !known.has(channel.url)),
  ]);
}

function sortChannels(channels: Channel[]): Channel[] {
  return channels.sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1));
}

export function parsePlaylist(text: string, base: string): Channel[] {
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
        stream = new URL(line, base);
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
          const image = new URL(value, base);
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
        tvgId: metadata.attrs['tvg-id']?.trim() || null,
        url: stream.href,
      });
    }
  }
  if (!channels.length) throw new Error('The playlist contains no supported channels.');
  return sortChannels(channels);
}

export const mediaFetch: typeof fetch = nativeApp ? nativeFetch : globalThis.fetch.bind(globalThis);
