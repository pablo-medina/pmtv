export type Language = 'en' | 'es';
export type LanguagePreference = Language | 'system';
export type View = 'all' | 'favorites' | 'recent';
export type MediaAction = 'toggle' | 'next' | 'previous' | 'stop' | 'mute' | 'none';
export interface MediaKeyMappings {
  playPause: MediaAction;
  next: MediaAction;
  previous: MediaAction;
  stop: MediaAction;
}

export interface Channel {
  id: string;
  name: string;
  logo: string | null;
  group: string;
  country: string | null;
  url: string;
  userAgent?: string | null;
  referer?: string | null;
}

export interface Preferences {
  language: LanguagePreference;
  playlistUrl: string;
  favorites: string[];
  recent: string[];
  volume: number;
  muted: boolean;
  mediaKeys: MediaKeyMappings;
}

export interface Bootstrap {
  systemLocale: string;
  preferences: Preferences;
  configPath?: string;
  mediaControlsError?: string | null;
}

export const DEFAULT_PLAYLIST = 'https://iptv-org.github.io/iptv/index.m3u';

export const defaultPreferences: Preferences = {
  language: 'system',
  playlistUrl: DEFAULT_PLAYLIST,
  favorites: [],
  recent: [],
  volume: 0.8,
  muted: false,
  mediaKeys: { playPause: 'toggle', next: 'next', previous: 'previous', stop: 'stop' },
};
