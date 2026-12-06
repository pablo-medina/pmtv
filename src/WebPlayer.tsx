import { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertCircle,
  LoaderCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCw,
  SkipBack,
  SkipForward,
  TvMinimalPlay,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useFullscreenOsd } from './useFullscreenOsd';
import { MediaLoader } from './media-loader';
import { translator } from './i18n';
import type { PlayerProps } from './player-types';
import {
  backEvent,
  markPlayerFullscreen,
  playerCommandEvent,
  playerFullscreenEvent,
} from './media-controls';
import { android, keepScreenOn, setImmersive } from './bridge';
import { applyWebAudio, resumeWebAudio } from './audio';
import type { PlayerCommand } from './media-controls';

type Status =
  | 'connecting'
  | 'buffering'
  | 'playing'
  | 'paused'
  | 'blocked'
  | 'reconnecting'
  | 'error'
  | 'unsupported';

/** No output yet after this long: the first connection failed (no automatic retry). */
const CONNECT_TIMEOUT_MS = 25_000;
/** A reconnection to a stream that already played gets more time. */
const RECONNECT_TIMEOUT_MS = 40_000;
/** Buffering this long after playback started counts as a dropped stream. */
const STALL_TIMEOUT_MS = 20_000;
const RETRY_DELAYS = [1, 2, 4, 8, 15, 30];

export function WebPlayer(props: PlayerProps) {
  const { channel, language, preferences } = props;
  const t = useMemo(() => translator(language), [language]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>('connecting');
  // A manual retry starts the selection over; `attempt` reopens it after a drop.
  const [retry, setRetry] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [retryIn, setRetryIn] = useState(0);
  const selection = useRef('');
  const played = useRef(false);
  const failures = useRef(0);
  const reconnectNow = useRef<() => void>(() => {});
  const [fullscreenError, setFullscreenError] = useState(false);
  const [documentFullscreen, setDocumentFullscreen] = useState(false);
  // Android webviews cannot enter element full screen; the player covers the app instead and
  // the activity hides the system bars.
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const isFullscreen = documentFullscreen || pseudoFullscreen;
  const osd = useFullscreenOsd(isFullscreen, status !== 'playing');
  useEffect(() => markPlayerFullscreen(isFullscreen), [isFullscreen]);
  const onStarted = useRef(props.onStarted);
  onStarted.current = props.onStarted;

  useEffect(() => {
    const update = () => setDocumentFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.volume = preferences.volume;
      video.muted = preferences.muted;
    }
  }, [preferences.volume, preferences.muted, channel?.url]);

  useEffect(() => {
    const video = videoRef.current;
    if (video) applyWebAudio(video, preferences.audio);
  }, [preferences.audio, channel?.url]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !channel) return;
    const key = `${channel.url}\n${retry}`;
    if (selection.current !== key) {
      selection.current = key;
      played.current = false;
      failures.current = 0;
    }
    let active = true;
    let hls: Hls | null = null;
    let recoveries = 0;
    let connectTimer: ReturnType<typeof setTimeout> | undefined;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let stableTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const clearTimers = () => [connectTimer, stallTimer, stableTimer].forEach(clearTimeout);
    setStatus(played.current ? 'reconnecting' : 'connecting');
    setRetryIn(0);

    // A stream that never played stops with an error; one that dropped reconnects with backoff.
    const fail = () => {
      if (!active) return;
      clearTimers();
      hls?.destroy();
      hls = null;
      video.pause();
      if (!played.current) {
        setStatus('error');
        return;
      }
      const delay = RETRY_DELAYS[Math.min(failures.current, RETRY_DELAYS.length - 1)];
      failures.current += 1;
      setStatus('reconnecting');
      setRetryIn(delay);
      retryTimer = setTimeout(() => active && setAttempt((value) => value + 1), delay * 1000);
    };
    reconnectNow.current = () => {
      if (!active || !retryTimer) return;
      clearTimeout(retryTimer);
      setAttempt((value) => value + 1);
    };
    connectTimer = setTimeout(fail, played.current ? RECONNECT_TIMEOUT_MS : CONNECT_TIMEOUT_MS);

    const onPlaying = () => {
      clearTimers();
      played.current = true;
      setStatus('playing');
      setRetryIn(0);
      onStarted.current(channel.id);
      resumeWebAudio(video);
      // Twenty seconds of stable playback resets the reconnection backoff.
      stableTimer = setTimeout(() => (failures.current = 0), 20_000);
    };
    const onWaiting = () => {
      if (!played.current || video.paused) return;
      setStatus('buffering');
      clearTimeout(stallTimer);
      stallTimer = setTimeout(fail, STALL_TIMEOUT_MS);
    };
    const onPause = () => {
      clearTimeout(stallTimer);
      setStatus((current) =>
        current === 'playing' || current === 'buffering' ? 'paused' : current,
      );
    };
    const onError = () => {
      if (video.getAttribute('src')) fail();
    };
    const onEnded = () => (played.current ? fail() : setStatus('paused'));
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('pause', onPause);
    video.addEventListener('error', onError);
    video.addEventListener('ended', onEnded);

    const play = () => {
      resumeWebAudio(video);
      void video.play().catch(() => {
        if (!active) return;
        clearTimeout(connectTimer);
        setStatus('blocked');
      });
    };
    const isDirect = /\.(mp4|webm|ogg|ogv|mov)(?:[?#]|$)/i.test(channel.url);
    if (!isDirect && Hls.isSupported()) {
      hls = new Hls({
        loader: MediaLoader,
        enableWorker: true,
        backBufferLength: 30,
        maxBufferLength: 25,
        // An unreachable channel fails within seconds instead of retrying for a minute.
        manifestLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 10_000,
            maxLoadTimeMs: 20_000,
            timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
            errorRetry: { maxNumRetry: 1, retryDelayMs: 1000, maxRetryDelayMs: 2000 },
          },
        },
      });
      hls.on(Hls.Events.MANIFEST_PARSED, play);
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!active || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && recoveries++ < 2) hls?.recoverMediaError();
        else fail();
      });
      hls.loadSource(channel.url);
      hls.attachMedia(video);
    } else if (isDirect || video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = channel.url;
      play();
    } else {
      clearTimers();
      setStatus('unsupported');
    }
    return () => {
      active = false;
      clearTimers();
      clearTimeout(retryTimer);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('error', onError);
      video.removeEventListener('ended', onEnded);
      hls?.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [channel?.url, retry, attempt]);

  useEffect(() => {
    if (status !== 'reconnecting' || retryIn <= 0) return;
    const timer = setTimeout(() => setRetryIn((value) => Math.max(0, value - 1)), 1000);
    return () => clearTimeout(timer);
  }, [status, retryIn]);

  useEffect(() => {
    const online = () => reconnectNow.current();
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, []);

  const playPause = (command: PlayerCommand = 'toggle') => {
    const video = videoRef.current;
    if (!video || !channel) return;
    if (status === 'error' || status === 'unsupported') {
      setRetry((value) => value + 1);
      return;
    }
    if (status === 'reconnecting') {
      reconnectNow.current();
      return;
    }
    if (command === 'pause' || (command === 'toggle' && !video.paused)) video.pause();
    else {
      resumeWebAudio(video);
      void video.play().catch(() => setStatus('blocked'));
    }
  };
  const mediaHandler = useRef(playPause);
  mediaHandler.current = playPause;
  useEffect(() => {
    const handler = (event: Event) =>
      mediaHandler.current((event as CustomEvent<PlayerCommand>).detail);
    window.addEventListener(playerCommandEvent, handler);
    return () => window.removeEventListener(playerCommandEvent, handler);
  }, []);

  useEffect(() => {
    if (!android) return;
    setImmersive(pseudoFullscreen);
  }, [pseudoFullscreen]);
  useEffect(() => {
    if (!channel) setPseudoFullscreen(false);
  }, [channel]);
  useEffect(() => {
    if (android) keepScreenOn(status === 'playing' && !!channel);
  }, [status, channel]);
  useEffect(
    () => () => {
      if (!android) return;
      keepScreenOn(false);
      setImmersive(false);
    },
    [],
  );
  const fullscreenRef = useRef(pseudoFullscreen);
  fullscreenRef.current = pseudoFullscreen;
  useEffect(() => {
    if (!android) return;
    const onBack = (event: Event) => {
      if (!fullscreenRef.current) return;
      event.preventDefault();
      setPseudoFullscreen(false);
    };
    const onFullscreen = () => setPseudoFullscreen(true);
    window.addEventListener(backEvent, onBack);
    window.addEventListener(playerFullscreenEvent, onFullscreen);
    return () => {
      window.removeEventListener(backEvent, onBack);
      window.removeEventListener(playerFullscreenEvent, onFullscreen);
    };
  }, []);

  const fullscreen = async () => {
    if (android) {
      setPseudoFullscreen((current) => !current);
      return;
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await containerRef.current?.requestFullscreen();
    } catch {
      setFullscreenError(true);
      setTimeout(() => setFullscreenError(false), 3500);
    }
  };

  const hasError = status === 'error' || status === 'unsupported';
  const pending = status === 'connecting' || status === 'buffering' || status === 'reconnecting';

  return (
    <section className="watch-section">
      <div
        ref={containerRef}
        className={`player ${channel ? 'has-channel' : 'is-idle'} ${!osd.visible ? 'osd-hidden' : ''} ${pseudoFullscreen ? 'pseudo-fullscreen' : ''}`}
        onPointerMove={osd.onPointerMove}
        onPointerDown={osd.onPointerDown}
        onKeyDownCapture={osd.onKeyDown}
        onFocusCapture={osd.onFocus}
        onBlurCapture={osd.onBlur}
      >
        {channel ? (
          <>
            <video ref={videoRef} playsInline aria-label={channel.name} />
            <div className="player-top">
              <span className={`live-badge ${status !== 'playing' ? 'inactive' : ''}`}>
                <span />
                {t('live')}
              </span>
              <span className="player-channel-name">
                {channel.name}
                {props.programme && <small>{props.programme}</small>}
              </span>
            </div>
            {status !== 'playing' && (
              <div className="playback-overlay" role="status" aria-live="polite">
                {pending ? (
                  <LoaderCircle size={31} className="spin" />
                ) : hasError ? (
                  <AlertCircle size={34} />
                ) : (
                  <button className="big-play" onClick={() => playPause()} aria-label={t('play')}>
                    <Play fill="currentColor" size={25} />
                  </button>
                )}
                <p>
                  {status === 'reconnecting'
                    ? t('reconnecting').replace('{attempt}', String(failures.current))
                    : t(
                        hasError
                          ? status === 'unsupported'
                            ? 'unsupported'
                            : 'streamError'
                          : status === 'blocked'
                            ? 'playbackBlocked'
                            : status === 'paused'
                              ? 'paused'
                              : status === 'buffering'
                                ? 'buffering'
                                : 'connecting',
                      )}
                </p>
                {status === 'reconnecting' && retryIn > 0 && (
                  <span className="native-retry-delay">
                    {t('retryIn').replace('{seconds}', String(retryIn))}
                  </span>
                )}
                {(hasError || status === 'reconnecting') && (
                  <button
                    className="button secondary"
                    onClick={() =>
                      status === 'reconnecting'
                        ? reconnectNow.current()
                        : setRetry((value) => value + 1)
                    }
                  >
                    <RotateCw size={15} />
                    {t(status === 'reconnecting' ? 'retryNow' : 'retry')}
                  </button>
                )}
              </div>
            )}
            <div className="player-controls">
              <button
                className="icon-button"
                onClick={() => playPause()}
                aria-label={status === 'playing' ? t('pause') : t('play')}
              >
                {status === 'playing' ? (
                  <Pause size={19} fill="currentColor" />
                ) : (
                  <Play size={19} fill="currentColor" />
                )}
              </button>
              <button
                className="icon-button channel-step"
                onClick={() => props.onStep(-1)}
                aria-label={t('previous')}
              >
                <SkipBack size={17} />
              </button>
              <button
                className="icon-button channel-step"
                onClick={() => props.onStep(1)}
                aria-label={t('next')}
              >
                <SkipForward size={17} />
              </button>
              <span className="control-divider" />
              <button
                className="icon-button"
                onClick={() => props.onVolume(preferences.volume, !preferences.muted)}
                aria-label={preferences.muted ? t('unmute') : t('mute')}
              >
                {preferences.muted || preferences.volume === 0 ? (
                  <VolumeX size={19} />
                ) : (
                  <Volume2 size={19} />
                )}
              </button>
              <input
                className="volume"
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={preferences.volume}
                aria-label={t('volume')}
                onChange={(event) => props.onVolume(Number(event.target.value), false)}
              />
              <span className="controls-spacer" />
              <span className="live-label">
                <span />
                {t('live')}
              </span>
              <button
                className="icon-button"
                onClick={() => void fullscreen()}
                aria-label={t(isFullscreen ? 'exitFullscreen' : 'fullscreen')}
              >
                {isFullscreen ? <Minimize size={19} /> : <Maximize size={19} />}
              </button>
            </div>
            {fullscreenError && (
              <span className="fullscreen-message" role="status">
                {t('fullscreenError')}
              </span>
            )}
          </>
        ) : (
          <div className="idle-content">
            <span className="idle-symbol" aria-hidden="true">
              <TvMinimalPlay size={40} strokeWidth={1} />
            </span>
            <h2>{t('playerIdle')}</h2>
            <p>{t('playerIdleHint')}</p>
            <button
              className="button primary"
              onClick={props.onExplore}
              disabled={!props.canExplore}
            >
              <Play size={15} fill="currentColor" />
              {t('playerIdleAction')}
            </button>
          </div>
        )}
      </div>
      {props.footer}
    </section>
  );
}
