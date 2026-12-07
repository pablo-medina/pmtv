import { useSyncExternalStore, type MouseEvent } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { desktop } from './bridge';
import { translator } from './i18n';
import { popupMenu } from './native-menus';
import type { Language } from './types';

// Desktop windows are frameless: the application header doubles as the title bar.
// Its empty areas move the window, double-click toggles maximize and right-click
// opens the system menu, while its own buttons and links keep working normally.

interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
  failed: boolean;
}

let state: WindowState = { maximized: true, fullscreen: false, focused: true, failed: false };
const listeners = new Set<() => void>();
let stopTracking: (() => void) | null = null;

function update(patch: Partial<WindowState>) {
  const next = { ...state, ...patch };
  if ((Object.keys(next) as (keyof WindowState)[]).every((key) => next[key] === state[key])) return;
  state = next;
  document.documentElement.classList.toggle('window-inactive', !state.focused);
  document.documentElement.classList.toggle('window-maximized', state.maximized);
  for (const listener of listeners) listener();
}

function startTracking() {
  const win = getCurrentWindow();
  let active = true;
  const sync = () => {
    void Promise.all([win.isMaximized(), win.isFullscreen()])
      .then(([maximized, fullscreen]) => {
        if (active) update({ maximized, fullscreen });
      })
      .catch(() => {
        if (active) update({ failed: true });
      });
  };
  sync();
  const unlisteners = [
    win.onResized(sync),
    win.onFocusChanged(({ payload }) => {
      if (active) update({ focused: payload });
      sync();
    }),
  ];
  return () => {
    active = false;
    for (const unlisten of unlisteners) void unlisten.then((off) => off()).catch(() => {});
  };
}

function subscribe(listener: () => void) {
  if (!desktop) return () => {};
  listeners.add(listener);
  if (listeners.size === 1) stopTracking = startTracking();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stopTracking?.();
      stopTracking = null;
    }
  };
}

function useWindowState() {
  return useSyncExternalStore(subscribe, () => state);
}

function run(operation: Promise<unknown>) {
  void operation.then(() => update({ failed: false })).catch(() => update({ failed: true }));
}

// Elements inside a drag region that must keep their own mouse behavior.
const interactive =
  'button, a, input, select, textarea, label, summary, [role="button"], [role="group"], [data-no-drag]';

export function isInteractive(target: EventTarget) {
  return target instanceof Element && !!target.closest(interactive);
}

/** Mouse handlers that turn an element's empty areas into a window title bar. */
export function windowDragHandlers(language: Language) {
  if (!desktop) return {};
  const win = getCurrentWindow();
  return {
    onMouseDown(event: MouseEvent) {
      if (event.button !== 0 || event.detail !== 1 || isInteractive(event.target)) return;
      run(win.startDragging());
    },
    onDoubleClick(event: MouseEvent) {
      if (event.button !== 0 || isInteractive(event.target)) return;
      run(win.toggleMaximize());
    },
    onContextMenu(event: MouseEvent) {
      if (isInteractive(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      const t = translator(language);
      const { clientX: x, clientY: y } = event;
      run(
        invoke<boolean>('window_system_menu', { x, y }).then(async (shown) => {
          if (shown) return;
          const maximized = await win.isMaximized();
          await popupMenu(event, [
            { text: t('windowRestore'), enabled: maximized, action: () => run(win.unmaximize()) },
            { text: t('windowMinimize'), action: () => run(win.minimize()) },
            { text: t('windowMaximize'), enabled: !maximized, action: () => run(win.maximize()) },
            { item: 'Separator' },
            { text: t('close'), action: () => run(win.close()) },
          ]);
        }),
      );
    },
  };
}

/** Minimize, maximize/restore and close buttons, sized to the surrounding title bar. */
export function WindowControls({ language }: { language: Language }) {
  const { maximized, failed } = useWindowState();
  if (!desktop) return null;
  const t = translator(language);
  const win = getCurrentWindow();
  const toggleLabel = t(maximized ? 'windowRestore' : 'windowMaximize');
  return (
    <div className="window-controls">
      {failed && (
        <span className="window-error" role="alert">
          {t('windowControlError')}
        </span>
      )}
      <button
        type="button"
        aria-label={t('windowMinimize')}
        title={t('windowMinimize')}
        onClick={() => run(win.minimize())}
      >
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0 5.5h10" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={toggleLabel}
        title={toggleLabel}
        onClick={() => run(win.toggleMaximize())}
      >
        {maximized ? (
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <rect x="0.5" y="2.5" width="7" height="7" rx="1" />
            <path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />
          </svg>
        ) : (
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <rect x="0.5" y="0.5" width="9" height="9" rx="1" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="window-close"
        aria-label={t('close')}
        title={t('close')}
        onClick={() => run(win.close())}
      >
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
        </svg>
      </button>
    </div>
  );
}

const edges = [
  'North',
  'South',
  'East',
  'West',
  'NorthEast',
  'NorthWest',
  'SouthEast',
  'SouthWest',
] as const;

/** Invisible borders that resize a restored frameless window. */
export function WindowResizeFrame() {
  const { maximized, fullscreen } = useWindowState();
  if (!desktop || maximized || fullscreen) return null;
  const win = getCurrentWindow();
  return (
    <div className="window-resize-frame" aria-hidden="true">
      {edges.map((direction) => (
        <div
          key={direction}
          className={`window-resize-edge resize-${direction}`}
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            run(win.startResizeDragging(direction));
          }}
        />
      ))}
    </div>
  );
}
