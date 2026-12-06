import type { Language, Layout } from './types';

export interface NativeOsdView {
  sessionId: string;
  channelName: string;
  /** The current programme from the guide, or an empty string. */
  programme: string;
  language: Language;
  layout: Layout;
  volume: number;
  muted: boolean;
  fullscreen: boolean;
  paused: boolean;
  playing: boolean;
  buffering: boolean;
  width: number;
  height: number;
}

export interface NativeOsdPacket {
  revision: number;
  view: NativeOsdView | null;
}

export type NativeOsdAction = { sessionId: string } & (
  | { kind: 'toggle' | 'previous' | 'next' }
  | { kind: 'volume'; volume: number; muted: boolean }
  | { kind: 'fullscreen'; fullscreen: boolean }
);
