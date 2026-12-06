import type { ReactNode } from 'react';
import type { Channel, Language, Preferences } from './types';
export interface PlayerProps {
  channel: Channel | null;
  language: Language;
  preferences: Preferences;
  /** The current programme title from the guide, if one is known. */
  programme: string | null;
  canExplore: boolean;
  onExplore: () => void;
  onStep: (direction: number) => void;
  onVolume: (volume: number, muted: boolean) => void;
  onStarted: (id: string) => void;
  /** Shown below the video, outside full screen (the classic layout's channel summary). */
  footer?: ReactNode;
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
  audioEffects: boolean;
}
