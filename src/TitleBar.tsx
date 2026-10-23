import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { Minus, Square, Copy, X, TvMinimalPlay } from 'lucide-react';
import { desktop } from './bridge';
import { translator } from './i18n';
import { popupMenu } from './native-menus';
import type { Language } from './types';

export function TitleBar({ language }: { language: Language }) {
  const [maximized, setMaximized] = useState(true);
  const [focused, setFocused] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [failed, setFailed] = useState(false);
  const t = translator(language);
  useEffect(() => {
    if (!desktop) return;
    const win = getCurrentWindow();
    let active = true;
    const sync = () => {
      void Promise.all([win.isMaximized(), win.isFullscreen()])
        .then(([maximized, fullscreen]) => {
          if (active) {
            setMaximized(maximized);
            setFullscreen(fullscreen);
          }
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    };
    sync();
    const listeners = [
      win.onResized(sync),
      win.onFocusChanged(({ payload }) => {
        if (active) setFocused(payload);
        sync();
      }),
    ];
    return () => {
      active = false;
      for (const listener of listeners)
        void listener.then((off) => off()).catch(() => {});
    };
  }, []);
  if (!desktop) return null;
  const win = getCurrentWindow();
  const run = (operation: Promise<unknown>) => {
    void operation.then(() => setFailed(false)).catch(() => setFailed(true));
  };
  return (
    <>
      {!maximized && !fullscreen && (
        <div className="window-resize-frame" aria-hidden="true">
          {(
            [
              'North',
              'South',
              'East',
              'West',
              'NorthEast',
              'NorthWest',
              'SouthEast',
              'SouthWest',
            ] as const
          ).map((direction) => (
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
      )}
      <div
        className={`titlebar ${focused ? '' : 'titlebar-inactive'}`}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          run(
            invoke<boolean>('window_system_menu', {
              x: event.clientX,
              y: event.clientY,
            }).then(async (shown) => {
              if (!shown)
                await popupMenu(event, [
                  {
                    text: t('windowRestore'),
                    enabled: maximized,
                    action: () => run(win.unmaximize()),
                  },
                  { text: t('windowMinimize'), action: () => run(win.minimize()) },
                  {
                    text: t('windowMaximize'),
                    enabled: !maximized,
                    action: () => run(win.maximize()),
                  },
                  { item: 'Separator' },
                  { text: t('close'), action: () => run(win.close()) },
                ]);
            }),
          );
        }}
      >
        <div
          className="titlebar-drag"
          onMouseDown={(event) => {
            if (event.button === 0 && event.detail === 1) run(win.startDragging());
          }}
          onDoubleClick={() => run(win.toggleMaximize())}
        >
          <TvMinimalPlay size={15} />
          <span>PMTV</span>
          {failed && (
            <span className="titlebar-error" role="alert">
              {t('windowControlError')}
            </span>
          )}
        </div>
        <div className="window-controls">
          <button
            aria-label={t('windowMinimize')}
            title={t('windowMinimize')}
            onClick={() => run(win.minimize())}
          >
            <Minus />
          </button>
          <button
            aria-label={t(maximized ? 'windowRestore' : 'windowMaximize')}
            title={t(maximized ? 'windowRestore' : 'windowMaximize')}
            onClick={() => run(win.toggleMaximize())}
          >
            {maximized ? <Copy /> : <Square />}
          </button>
          <button
            className="window-close"
            aria-label={t('close')}
            title={t('close')}
            onClick={() => run(win.close())}
          >
            <X />
          </button>
        </div>
      </div>
    </>
  );
}
