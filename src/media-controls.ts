import { listen } from '@tauri-apps/api/event';
import { desktop } from './bridge';
import type { MediaKeyMappings } from './types';

export type PlayerCommand = 'play' | 'pause' | 'toggle';
export type MediaCommand = PlayerCommand | 'next' | 'previous' | 'stop' | 'mute' | 'none';
export const playerCommandEvent = 'pmtv-player-command';
/** Asks the web player to enter full screen (Android: selecting the playing channel again). */
export const playerFullscreenEvent = 'pmtv-player-fullscreen';
/**
 * Android back button. Cancelable: a handler that consumes it calls preventDefault(), and an
 * unhandled press leaves the app.
 */
export const backEvent = 'pmtv-back';

export function mapMediaKey(key: string, mappings: MediaKeyMappings): MediaCommand {
  const binding =
    key === 'play' || key === 'pause' || key === 'toggle'
      ? 'playPause'
      : key === 'next' || key === 'previous' || key === 'stop'
        ? key
        : null;
  if (!binding) return 'none';
  const action = mappings[binding];
  return binding === 'playPause' && action === 'toggle' && (key === 'play' || key === 'pause')
    ? key
    : action;
}

export async function listenMediaKeys(handler: (key: string) => void): Promise<() => void> {
  if (desktop) return listen<string>('media-key', (event) => handler(event.payload));
  const keys: Record<string, string> = {
    MediaPlayPause: 'toggle',
    MediaPlay: 'play',
    MediaPause: 'pause',
    MediaTrackNext: 'next',
    MediaTrackPrevious: 'previous',
    MediaStop: 'stop',
    // Android TV remotes.
    ChannelUp: 'next',
    ChannelDown: 'previous',
  };
  const onKey = (event: KeyboardEvent) => {
    if (!event.repeat && keys[event.key]) {
      event.preventDefault();
      handler(keys[event.key]);
    }
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}

export function sendPlayerCommand(command: PlayerCommand) {
  window.dispatchEvent(new CustomEvent(playerCommandEvent, { detail: command }));
}

/**
 * Marks the document while a player covers the window, so layouts can lift the player's
 * ancestors above sibling content such as the toolbar.
 */
export function markPlayerFullscreen(fullscreen: boolean): () => void {
  document.documentElement.classList.toggle('player-fullscreen', fullscreen);
  return () => document.documentElement.classList.remove('player-fullscreen');
}
