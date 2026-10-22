import type { Channel, Language, Preferences } from './types';
export interface PlayerProps {
  channel: Channel | null;
  language: Language;
  preferences: Preferences;
  isFavorite: boolean;
  canExplore: boolean;
  onFavorite: () => void;
  onExplore: () => void;
  onStep: (direction: number) => void;
  onVolume: (volume: number, muted: boolean) => void;
  onStarted: (id: string) => void;
}
export interface PlaybackDiagnostic {
  kind:
    | 'runtime'
    | 'surface'
    | 'connection'
    | 'timeout'
    | 'http'
    | 'tls'
    | 'codec'
    | 'format'
    | 'playback';
  message: string;
  httpStatus: number | null;
  details: string[];
}
export interface NativeSnapshot {
  sessionId: string;
  status: 'idle' | 'connecting' | 'buffering' | 'reconnecting' | 'playing' | 'paused' | 'error';
  engine: string;
  version: string | null;
  timeMs: number;
  width: number;
  height: number;
  error: PlaybackDiagnostic | null;
  hasVideo: boolean;
  reconnectAttempt: number;
  retryInMs: number;
}
