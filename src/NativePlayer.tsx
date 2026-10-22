import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AlertCircle, Heart, LoaderCircle, RotateCw } from 'lucide-react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { categoryName, countryName, translator } from './i18n';
import type { TranslationKey } from './i18n';
import { ChannelLogo } from './ChannelLogo';
import type { NativeSnapshot, PlaybackDiagnostic, PlayerProps } from './player-types';
import { playerCommandEvent } from './media-controls';
import type { PlayerCommand } from './media-controls';
import { PlaybackOsd } from './PlaybackOsd';
import type { NativeOsdAction, NativeOsdView } from './native-osd';

const errorKeys: Record<PlaybackDiagnostic['kind'], TranslationKey> = {
  runtime: 'nativeRuntimeError',
  surface: 'nativeSurfaceError',
  http: 'nativeHttpError',
  connection: 'nativeConnectionError',
  timeout: 'nativeTimeoutError',
  tls: 'nativeTlsError',
  codec: 'nativeCodecError',
  format: 'nativeFormatError',
  playback: 'streamError',
};

export function NativePlayer(props: PlayerProps) {
  const { channel, preferences, language } = props;
  const t = useMemo(() => translator(language), [language]);
  const viewport = useRef<HTMLDivElement>(null);
  const session = useRef('');
  const onStarted = useRef(props.onStarted);
  onStarted.current = props.onStarted;
  const settings = useRef(preferences);
  settings.current = preferences;
  const [snapshot, setSnapshot] = useState<NativeSnapshot | null>(null);
  const [diagnostic, setDiagnostic] = useState<PlaybackDiagnostic | null>(null);
  const [retry, setRetry] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenRef = useRef(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const playing = snapshot?.status === 'playing';
  const paused = snapshot?.status === 'paused';
  const hasVideo = snapshot?.hasVideo ?? false;
  const reconnecting = snapshot?.status === 'reconnecting';
  const error = diagnostic ?? snapshot?.error ?? null;
  const hasError = snapshot?.status === 'error' || (!!diagnostic && !snapshot);
  const [osdError, setOsdError] = useState(false);
  const osdView = useMemo<NativeOsdView>(
    () => ({
      sessionId: snapshot?.sessionId ?? '',
      channelName: channel?.name ?? '',
      language,
      volume: preferences.volume,
      muted: preferences.muted,
      fullscreen,
      paused: paused || hasError,
      playing,
      buffering: snapshot?.status === 'buffering',
      width: snapshot?.width ?? 0,
      height: snapshot?.height ?? 0,
    }),
    [
      snapshot?.sessionId,
      channel?.name,
      language,
      preferences.volume,
      preferences.muted,
      fullscreen,
      paused,
      hasError,
      playing,
      snapshot?.status,
      snapshot?.width,
      snapshot?.height,
    ],
  );

  useEffect(() => {
    if (osdView.sessionId && osdView.sessionId === session.current)
      void invoke('player_osd_update', { view: osdView })
        .then(() => setOsdError(false))
        .catch(() => setOsdError(true));
  }, [osdView]);

  useEffect(() => {
    if (!channel) return;
    const id = crypto.randomUUID();
    session.current = id;
    const request = {
      sessionId: id,
      url: channel.url,
      userAgent: channel.userAgent ?? null,
      referer: channel.referer ?? null,
      volume: settings.current.volume,
      muted: settings.current.muted,
    };
    let active = true;
    let recorded = false;
    let diagnosed = '';
    let currentFailure = '';
    let timer: ReturnType<typeof setTimeout>;
    setSnapshot(null);
    setDiagnostic(null);
    const poll = async () => {
      try {
        const state = await invoke<NativeSnapshot>('player_status');
        if (!active) return;
        if (state.sessionId === id) {
          setSnapshot(state);
          if (state.hasVideo && state.status === 'playing' && !recorded) {
            recorded = true;
            onStarted.current(channel.id);
          }
          currentFailure = state.error ? `${state.reconnectAttempt}:${state.error.message}` : '';
          if (!state.error) {
            setDiagnostic(null);
            diagnosed = '';
          }
          if (
            currentFailure &&
            diagnosed !== currentFailure &&
            !['runtime', 'surface'].includes(state.error?.kind ?? '')
          ) {
            const failure = currentFailure;
            diagnosed = failure;
            void invoke<PlaybackDiagnostic | null>('player_diagnose', { request })
              .then((result) => {
                if (active && result && currentFailure === failure) setDiagnostic(result);
              })
              .catch(() => {});
          }
        }
      } catch (reason) {
        if (active) {
          setSnapshot(null);
          setDiagnostic({
            kind: 'runtime',
            message: String(reason),
            httpStatus: null,
            details: [],
          });
        }
      }
      if (active) timer = setTimeout(() => void poll(), 200);
    };
    void invoke('player_play', { request })
      .then(() => {
        if (active) void poll();
      })
      .catch((reason) => {
        if (active)
          setDiagnostic({
            kind: 'playback',
            message: String(reason),
            httpStatus: null,
            details: [],
          });
      });
    return () => {
      active = false;
      clearTimeout(timer);
      void invoke('player_stop', { sessionId: id }).catch(() => {});
    };
  }, [channel?.url, retry]);

  useEffect(() => {
    const reconnect = () => {
      if (session.current)
        void invoke('player_reconnect', { sessionId: session.current }).catch(() => {});
    };
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, []);

  const mediaStatus = paused ? 'paused' : channel && !hasError ? 'playing' : 'stopped';
  useEffect(() => {
    void invoke('media_update', { title: channel?.name ?? 'PMTV', status: mediaStatus }).catch(
      () => {},
    );
  }, [channel?.name, mediaStatus]);
  useEffect(
    () => () => {
      void invoke('media_update', { title: 'PMTV', status: 'stopped' }).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    if (session.current)
      void invoke('player_volume', {
        sessionId: session.current,
        volume: preferences.volume,
        muted: preferences.muted,
      }).catch(() => {});
  }, [preferences.volume, preferences.muted, channel?.url]);

  useEffect(() => {
    let last = '';
    const update = () => {
      const rect = viewport.current?.getBoundingClientRect();
      if (!rect) return;
      const scale = window.devicePixelRatio || 1;
      const visible =
        hasVideo &&
        !hasError &&
        !document.hidden &&
        !document.querySelector('dialog[open]') &&
        rect.bottom > 0 &&
        rect.top < window.innerHeight;
      const bounds = {
        x: rect.left * scale,
        y: rect.top * scale,
        width: rect.width * scale,
        height: rect.height * scale,
        visible,
      };
      const serialized = JSON.stringify(bounds);
      if (serialized === last) return;
      last = serialized;
      void invoke('player_surface', { bounds }).catch(() => {});
    };
    update();
    const observer = new ResizeObserver(update);
    if (viewport.current) observer.observe(viewport.current);
    const modalObserver = new MutationObserver(update);
    modalObserver.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    document.addEventListener('visibilitychange', update);
    const timer = setInterval(update, 250);
    return () => {
      observer.disconnect();
      modalObserver.disconnect();
      clearInterval(timer);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      document.removeEventListener('visibilitychange', update);
    };
  }, [hasVideo, hasError, fullscreen]);

  const setNativeFullscreen = useCallback(async (value: boolean) => {
    try {
      await invoke('player_fullscreen', { fullscreen: value });
      fullscreenRef.current = value;
      setFullscreen(value);
      setFullscreenError(false);
    } catch {
      setFullscreenError(true);
    }
  }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (fullscreenRef.current)
        void emitTo('player-osd', 'player-osd-activity').catch(() => setOsdError(true));
      if (event.key === 'Escape' && fullscreenRef.current) {
        event.preventDefault();
        void setNativeFullscreen(false);
      } else if (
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
          void setNativeFullscreen(!fullscreenRef.current);
        } else if (event.code === 'Space' && !(event.target instanceof HTMLButtonElement)) {
          event.preventDefault();
          control.current('toggle');
        }
      }
    };
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('keydown', escape);
      if (fullscreenRef.current)
        void invoke('player_fullscreen', { fullscreen: false }).catch(() => {});
      void invoke('player_surface', {
        bounds: { x: 0, y: 0, width: 0, height: 0, visible: false },
      }).catch(() => {});
    };
  }, [setNativeFullscreen]);

  const controlPlayback = (command: PlayerCommand) => {
    if (command === 'pause' && paused) return;
    if (command === 'play' && !paused && !hasError) return;
    if (hasError && command !== 'pause') {
      setRetry((value) => value + 1);
      return;
    }
    const shouldPause = command === 'pause' || (command === 'toggle' && !paused);
    void invoke('player_pause', { sessionId: session.current, paused: shouldPause }).catch(
      (reason) =>
        setDiagnostic({ kind: 'playback', message: String(reason), httpStatus: null, details: [] }),
    );
  };
  const control = useRef(controlPlayback);
  control.current = controlPlayback;
  useEffect(() => {
    const listener = (event: Event) =>
      control.current((event as CustomEvent<PlayerCommand>).detail);
    window.addEventListener(playerCommandEvent, listener);
    return () => window.removeEventListener(playerCommandEvent, listener);
  }, []);
  const overlayAction = useRef<(action: NativeOsdAction) => void>(() => {});
  overlayAction.current = (action) => {
    if (action.sessionId !== session.current) return;
    if (action.kind === 'toggle') control.current('toggle');
    else if (action.kind === 'previous') props.onStep(-1);
    else if (action.kind === 'next') props.onStep(1);
    else if (action.kind === 'volume') props.onVolume(action.volume, action.muted);
    else if (action.kind === 'fullscreen') void setNativeFullscreen(action.fullscreen);
  };
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<NativeOsdAction>('player-osd-action', (event) =>
      overlayAction.current(event.payload),
    )
      .then((cleanup) => {
        if (active) unlisten = cleanup;
        else cleanup();
      })
      .catch(() => setOsdError(true));
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
  if (!channel) return null;

  return (
    <section className="watch-section">
      <div className={`player native-player ${fullscreen ? 'native-fullscreen' : ''}`}>
        <div className="native-viewport" ref={viewport} aria-label={channel.name}>
          {(!hasVideo || hasError) && (
            <div className="playback-overlay native-overlay" role="status" aria-live="polite">
              {hasError ? <AlertCircle size={34} /> : <LoaderCircle size={31} className="spin" />}
              <p>
                {hasError
                  ? t(errorKeys[error?.kind ?? 'playback']).replace(
                      '{status}',
                      String(error?.httpStatus ?? ''),
                    )
                  : paused
                    ? t('paused')
                    : reconnecting
                      ? t('reconnecting').replace('{attempt}', String(snapshot.reconnectAttempt))
                      : t(snapshot?.status === 'buffering' ? 'buffering' : 'connecting')}
              </p>
              {reconnecting && snapshot.retryInMs > 0 && (
                <span className="native-retry-delay">
                  {t('retryIn').replace('{seconds}', String(Math.ceil(snapshot.retryInMs / 1000)))}
                </span>
              )}
              {(hasError || reconnecting) && (
                <>
                  <button
                    className="button secondary"
                    onClick={() => setRetry((value) => value + 1)}
                  >
                    <RotateCw size={15} />
                    {t(reconnecting ? 'retryNow' : 'retry')}
                  </button>
                  <details className="native-diagnostics">
                    <summary>{t('errorDetails')}</summary>
                    <p>{error?.message}</p>
                    <pre>
                      {[
                        snapshot?.version ? `libVLC ${snapshot.version}` : null,
                        ...(error?.details ?? []),
                      ]
                        .filter(Boolean)
                        .join('\n')}
                    </pre>
                  </details>
                </>
              )}
            </div>
          )}
        </div>
        {(!hasVideo || hasError) && (
          <PlaybackOsd
            view={osdView}
            onToggle={() => controlPlayback('toggle')}
            onStep={props.onStep}
            onVolume={props.onVolume}
            onFullscreen={(value) => void setNativeFullscreen(value)}
          />
        )}
        {fullscreenError && (
          <span className="fullscreen-message" role="status">
            {t('fullscreenError')}
          </span>
        )}
      </div>
      <div className="now-watching">
        <ChannelLogo key={channel.id} channel={channel} large />
        <div className="watching-copy">
          <span className="eyebrow">{t('nowWatching')}</span>
          <h3>{channel.name}</h3>
          {osdError && (
            <p className="input-error" role="alert">
              {t('playerControlError')}
            </p>
          )}
          <p>
            {countryName(channel.country, language)}
            <span>·</span>
            {channel.group
              .split(';')
              .map((group) => categoryName(group, language))
              .join(' / ')}
          </p>
        </div>
        <button
          className={`icon-button favorite-large ${props.isFavorite ? 'is-favorite' : ''}`}
          onClick={props.onFavorite}
          aria-label={props.isFavorite ? t('removeFavorite') : t('addFavorite')}
        >
          <Heart size={21} fill={props.isFavorite ? 'currentColor' : 'none'} />
        </button>
      </div>
    </section>
  );
}
