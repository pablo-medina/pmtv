import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';

export const OSD_IDLE_MS = 3200;
export const OSD_TRANSITION_MS = 480;

export function useFullscreenOsd(fullscreen: boolean, pinned: boolean) {
  const [visible, setVisible] = useState(true);
  const lastActivity = useRef(performance.now());
  const held = useRef(false);
  const keyboardFocus = useRef(false);
  const keyboardMode = useRef(false);
  const reveal = useCallback(() => {
    lastActivity.current = performance.now();
    setVisible(true);
  }, []);
  const hold = useCallback(
    (value: boolean) => {
      held.current = value;
      reveal();
    },
    [reveal],
  );
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === 'Tab') {
        keyboardMode.current = true;
        keyboardFocus.current = true;
      }
      reveal();
    },
    [reveal],
  );
  const onFocus = useCallback(() => {
    if (keyboardMode.current) keyboardFocus.current = true;
    reveal();
  }, [reveal]);
  const onBlur = useCallback(
    (event: React.FocusEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        keyboardFocus.current = false;
        reveal();
      }
    },
    [reveal],
  );
  const onPointerDown = useCallback(() => {
    keyboardFocus.current = false;
    keyboardMode.current = false;
    reveal();
  }, [reveal]);
  useEffect(() => {
    reveal();
    if (!fullscreen) {
      held.current = false;
      keyboardFocus.current = false;
      keyboardMode.current = false;
      return;
    }
    let active = true;
    let previous: [number, number] | undefined;
    let polling = false;
    const timer = setInterval(() => {
      // Native video is above the webview and does not emit DOM pointer events.
      if (isTauri() && !polling) {
        polling = true;
        void invoke<[number, number]>('player_cursor')
          .then((position) => {
            if (!active) return;
            if (previous && (position[0] !== previous[0] || position[1] !== previous[1])) reveal();
            previous = position;
          })
          .catch(() => {})
          .finally(() => {
            polling = false;
          });
      }
      if (
        !pinned &&
        !held.current &&
        !keyboardFocus.current &&
        performance.now() - lastActivity.current >= OSD_IDLE_MS
      )
        setVisible(false);
    }, 100);
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') keyboardMode.current = true;
      reveal();
    };
    window.addEventListener('keydown', onWindowKeyDown);
    window.addEventListener('pointerup', reveal);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('keydown', onWindowKeyDown);
      window.removeEventListener('pointerup', reveal);
    };
  }, [fullscreen, pinned, reveal]);
  return {
    visible: !fullscreen || visible || pinned,
    reveal,
    hold,
    onKeyDown,
    onFocus,
    onBlur,
    onPointerDown,
  };
}
