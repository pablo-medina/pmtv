import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { PlaybackOsd } from './PlaybackOsd';
import { translator } from './i18n';
import { useFullscreenOsd } from './useFullscreenOsd';
import type { NativeOsdAction, NativeOsdPacket } from './native-osd';
import { popupMenu } from './native-menus';
import { applyLayout } from './layout-styles';

export function NativeOsdWindow() {
  const [packet, setPacket] = useState<NativeOsdPacket>({ revision: -1, view: null });
  const [controlError, setControlError] = useState(false);
  const view = packet.view;
  const osd = useFullscreenOsd(view?.fullscreen ?? false, view?.paused ?? false);
  const action = (
    command:
      | Omit<Extract<NativeOsdAction, { kind: 'volume' }>, 'sessionId'>
      | Omit<Extract<NativeOsdAction, { kind: 'fullscreen' }>, 'sessionId'>
      | { kind: 'toggle' | 'next' | 'previous' },
  ) => {
    if (!view) return;
    void invoke('player_osd_action', {
      action: { ...command, sessionId: view.sessionId },
    })
      .then(() => setControlError(false))
      .catch(() => setControlError(true));
  };
  const actionRef = useRef(action);
  actionRef.current = action;

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen('player-osd-activity', osd.reveal)
      .then((cleanup) => {
        if (active) unlisten = cleanup;
        else cleanup();
      })
      .catch(() => {
        if (active) setControlError(true);
      });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [osd.reveal]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    const receive = (next: NativeOsdPacket) => {
      if (active) setPacket((current) => (next.revision >= current.revision ? next : current));
    };
    void listen<NativeOsdPacket>('player-osd-state', (event) => receive(event.payload))
      .then(async (cleanup) => {
        if (!active) {
          cleanup();
          return;
        }
        unlisten = cleanup;
        receive(await invoke<NativeOsdPacket>('player_osd_ready'));
      })
      .catch(() => {
        if (active) setControlError(true);
      });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (view) applyLayout(view.layout);
  }, [view?.layout]);

  useEffect(() => {
    if (!view) return;
    document.documentElement.lang = view.language;
    osd.reveal();
  }, [view?.sessionId, view?.fullscreen, view?.language, osd.reveal]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && view?.fullscreen) {
        event.preventDefault();
        actionRef.current({ kind: 'fullscreen', fullscreen: false });
      } else if (
        view &&
        !event.repeat &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !(event.target instanceof HTMLInputElement) &&
        !(event.target instanceof HTMLSelectElement) &&
        !(event.target instanceof HTMLTextAreaElement)
      ) {
        if (event.key.toLowerCase() === 'f') {
          event.preventDefault();
          actionRef.current({ kind: 'fullscreen', fullscreen: !view.fullscreen });
        } else if (event.code === 'Space' && !(event.target instanceof HTMLButtonElement)) {
          event.preventDefault();
          actionRef.current({ kind: 'toggle' });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view?.fullscreen]);

  return (
    <div
      className={`player-osd-layer ${view?.fullscreen ? 'fullscreen-osd' : ''} ${!osd.visible ? 'osd-hidden' : ''}`}
      onPointerMove={osd.onPointerMove}
      onPointerDown={osd.onPointerDown}
      onKeyDownCapture={osd.onKeyDown}
      onFocusCapture={osd.onFocus}
      onBlurCapture={osd.onBlur}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!view) return;
        const t = translator(view.language);
        osd.reveal();
        void popupMenu(event, [
          {
            text: t(view.paused ? 'play' : 'pause'),
            action: () => action({ kind: 'toggle' }),
          },
          { text: t('previous'), action: () => action({ kind: 'previous' }) },
          { text: t('next'), action: () => action({ kind: 'next' }) },
          { item: 'Separator' },
          {
            text: t(view.muted ? 'unmute' : 'mute'),
            action: () => action({ kind: 'volume', volume: view.volume, muted: !view.muted }),
          },
          {
            text: t(view.fullscreen ? 'exitFullscreen' : 'fullscreen'),
            action: () => action({ kind: 'fullscreen', fullscreen: !view.fullscreen }),
          },
        ]).catch(() => setControlError(true));
      }}
    >
      {view && (
        <PlaybackOsd
          view={view}
          onToggle={() => action({ kind: 'toggle' })}
          onStep={(direction) => action({ kind: direction < 0 ? 'previous' : 'next' })}
          onVolume={(volume, muted) => action({ kind: 'volume', volume, muted })}
          onFullscreen={(fullscreen) => action({ kind: 'fullscreen', fullscreen })}
        />
      )}
      {controlError && (
        <span className="fullscreen-message" role="alert">
          {translator(view?.language ?? 'en')('playerControlError')}
        </span>
      )}
    </div>
  );
}
