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
  /** The playlist's tvg-id, used only for programme guide lookups. */
  tvgId?: string | null;
  url: string;
  userAgent?: string | null;
  referer?: string | null;
}

/** Equalizer and loudness settings; `bands` are ten ISO octave bands (31 Hz–16 kHz) in dB. */
export interface AudioSettings {
  normalize: boolean;
  equalizer: boolean;
  preset: string;
  bands: number[];
  preamp: number;
}

export interface Programme {
  title: string;
  subtitle: string | null;
  description: string | null;
  category: string | null;
  /** Unix time in milliseconds. */
  start: number;
  stop: number;
}

export interface Listing {
  programmes: Programme[];
  source: string;
}

/** `classic`: directory beside the player. `streaming`: player on top, channel rows below. */
export type Layout = 'classic' | 'streaming';

export interface Preferences {
  language: LanguagePreference;
  layout: Layout;
  playlistUrl: string;
  favorites: string[];
  recent: string[];
  volume: number;
  muted: boolean;
  mediaKeys: MediaKeyMappings;
  audio: AudioSettings;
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
  layout: 'classic',
  playlistUrl: DEFAULT_PLAYLIST,
  favorites: [],
  recent: [],
  volume: 0.8,
  muted: false,
  mediaKeys: { playPause: 'toggle', next: 'next', previous: 'previous', stop: 'stop' },
  audio: {
    normalize: false,
    equalizer: false,
    preset: 'flat',
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    preamp: 0,
  },
};
