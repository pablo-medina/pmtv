import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { desktop } from './bridge';

export const OSD_IDLE_MS = 3200;

/** Decides whether full-screen controls should fade out. Hover alone never keeps them. */
export function shouldHideOsd(state: {
  idleFor: number;
  pinned: boolean;
  pressed: boolean;
  keyboardFocus: boolean;
}) {
  return !state.pinned && !state.pressed && !state.keyboardFocus && state.idleFor >= OSD_IDLE_MS;
}

export function useFullscreenOsd(fullscreen: boolean, pinned: boolean) {
  const [visible, setVisible] = useState(true);
  const lastActivity = useRef(performance.now());
  // A pointer pressed on the OSD (for example dragging the volume slider) keeps it visible.
  const pressed = useRef(false);
  const keyboardFocus = useRef(false);
  const keyboardMode = useRef(false);
  const lastPointer = useRef<[number, number] | undefined>(undefined);
  const reveal = useCallback(() => {
    lastActivity.current = performance.now();
    setVisible(true);
  }, []);
  // Hiding the controls changes what is under a resting pointer; browsers then send boundary
  // and synthetic move events. Only real movement counts as activity.
  const onPointerMove = useCallback(
    (event: React.PointerEvent) => {
      const position: [number, number] = [event.screenX, event.screenY];
      const previous = lastPointer.current;
      lastPointer.current = position;
      if (previous && previous[0] === position[0] && previous[1] === position[1]) return;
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
    if (!keyboardMode.current) return;
    keyboardFocus.current = true;
    reveal();
  }, [reveal]);
  const onBlur = useCallback((event: React.FocusEvent) => {
    // A focused button loses focus when the controls hide; that must not bring them back.
    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
      keyboardFocus.current = false;
  }, []);
  const onPointerDown = useCallback(
    (event: React.PointerEvent) => {
      pressed.current = event.button === 0;
      keyboardFocus.current = false;
      keyboardMode.current = false;
      reveal();
    },
    [reveal],
  );
  useEffect(() => {
    lastPointer.current = undefined;
    reveal();
    if (!fullscreen) {
      pressed.current = false;
      keyboardFocus.current = false;
      keyboardMode.current = false;
      return;
    }
    let active = true;
    let previous: [number, number] | undefined;
    let polling = false;
    const timer = setInterval(() => {
      // Native video is above the webview and does not emit DOM pointer events.
      if (desktop && !polling) {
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
        shouldHideOsd({
          idleFor: performance.now() - lastActivity.current,
          pinned,
          pressed: pressed.current,
          keyboardFocus: keyboardFocus.current,
        })
      )
        setVisible(false);
    }, 100);
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') keyboardMode.current = true;
      reveal();
    };
    window.addEventListener('keydown', onWindowKeyDown);
    window.addEventListener('wheel', reveal, { passive: true });
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('keydown', onWindowKeyDown);
      window.removeEventListener('wheel', reveal);
    };
  }, [fullscreen, pinned, reveal]);
  // Releases are tracked in windowed mode too: a click on the full-screen button starts in a
  // window, and a press without its release would otherwise keep full-screen controls pinned.
  useEffect(() => {
    const release = () => {
      pressed.current = false;
      reveal();
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    // A native menu or focus change can swallow the matching pointerup.
    window.addEventListener('blur', release);
    window.addEventListener('contextmenu', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', release);
      window.removeEventListener('contextmenu', release);
    };
  }, [reveal]);
  return {
    visible: !fullscreen || visible || pinned,
    reveal,
    onPointerMove,
    onKeyDown,
    onFocus,
    onBlur,
    onPointerDown,
  };
}
