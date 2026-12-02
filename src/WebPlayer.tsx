import { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertCircle,
  Heart,
  LoaderCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  Radio,
  TvMinimalPlay,
  RotateCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useFullscreenOsd } from './useFullscreenOsd';
import { ChannelLogo } from './ChannelLogo';
import { MediaLoader } from './media-loader';
import { categoryName, countryName, translator } from './i18n';
import type { PlayerProps } from './player-types';
import { backEvent, playerCommandEvent, playerFullscreenEvent } from './media-controls';
import { android, keepScreenOn, setImmersive } from './bridge';
import type { PlayerCommand } from './media-controls';

type Status =
  'connecting' | 'buffering' | 'playing' | 'paused' | 'blocked' | 'error' | 'unsupported';

export function WebPlayer(props: PlayerProps) {
  const { channel, language, preferences } = props;
  const t = useMemo(() => translator(language), [language]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>('connecting');
  const [retry, setRetry] = useState(0);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [documentFullscreen, setDocumentFullscreen] = useState(false);
  // Android webviews cannot enter element full screen; the player covers the app instead and
  // the activity hides the system bars.
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const isFullscreen = documentFullscreen || pseudoFullscreen;
  const osd = useFullscreenOsd(isFullscreen, status !== 'playing');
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
    if (!video || !channel) return;
    let active = true;
    let hls: Hls | null = null;
    let recoveries = 0;
    setStatus('connecting');
    const play = () => {
      void video.play().catch(() => {
        if (active) setStatus('blocked');
      });
    };
    const isDirect = /\.(mp4|webm|ogg|ogv|mov)(?:[?#]|$)/i.test(channel.url);
    if (!isDirect && Hls.isSupported()) {
      hls = new Hls({
        loader: MediaLoader,
        enableWorker: true,
        backBufferLength: 30,
        maxBufferLength: 25,
      });
      hls.on(Hls.Events.MANIFEST_PARSED, play);
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!active || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && recoveries++ < 2) hls?.recoverMediaError();
        else {
          setStatus('error');
          hls?.stopLoad();
        }
      });
      hls.loadSource(channel.url);
      hls.attachMedia(video);
    } else if (isDirect || video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = channel.url;
      play();
    } else setStatus('unsupported');
    return () => {
      active = false;
      hls?.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [channel?.url, retry]);

  const playPause = (command: PlayerCommand = 'toggle') => {
    const video = videoRef.current;
    if (!video || !channel) return;
    if (status === 'error' || status === 'unsupported') {
      setRetry((value) => value + 1);
      return;
    }
    if (command === 'pause' || (command === 'toggle' && !video.paused)) video.pause();
    else void video.play().catch(() => setStatus('blocked'));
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
  const pending = status === 'connecting' || status === 'buffering';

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
            <video
              ref={videoRef}
              playsInline
              aria-label={channel.name}
              onPlaying={() => {
                setStatus('playing');
                onStarted.current(channel.id);
              }}
              onWaiting={() =>
                setStatus((current) =>
                  current === 'error' || current === 'unsupported' ? current : 'buffering',
                )
              }
              onPause={() =>
                setStatus((current) =>
                  current === 'playing' || current === 'buffering' ? 'paused' : current,
                )
              }
              onError={() => {
                if (videoRef.current?.getAttribute('src')) setStatus('error');
              }}
              onEnded={() => setStatus('paused')}
            />
            <div className="player-top">
              <span className={`live-badge ${status !== 'playing' ? 'inactive' : ''}`}>
                <span />
                {t('live')}
              </span>
              <span className="player-channel-name">{channel.name}</span>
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
                  {t(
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
                {hasError && (
                  <button
                    className="button secondary"
                    onClick={() => setRetry((value) => value + 1)}
                  >
                    <RotateCw size={15} />
                    {t('retry')}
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
          <>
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
          </>
        )}
      </div>
      <div className="now-watching">
        {channel ? (
          <>
            <ChannelLogo key={channel.id} channel={channel} large />
            <div className="watching-copy">
              <span className="eyebrow">{t('nowWatching')}</span>
              <h3>{channel.name}</h3>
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
          </>
        ) : (
          <>
            <span className="ready-icon">
              <Radio size={24} />
            </span>
            <div className="watching-copy">
              <h3>{t('ready')}</h3>
              <p>{t('readyDescription')}</p>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
