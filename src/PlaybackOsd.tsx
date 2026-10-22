import {
  Maximize,
  Minimize,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { translator } from './i18n';
import type { NativeOsdView } from './native-osd';

interface Props {
  view: NativeOsdView;
  onToggle: () => void;
  onStep: (direction: number) => void;
  onVolume: (volume: number, muted: boolean) => void;
  onFullscreen: (fullscreen: boolean) => void;
  onHold?: (held: boolean) => void;
}

export function PlaybackOsd({ view, onToggle, onStep, onVolume, onFullscreen, onHold }: Props) {
  const t = translator(view.language);
  return (
    <>
      <div className="player-top">
        <span className={`live-badge ${!view.playing ? 'inactive' : ''}`}>
          <span />
          {t('live')}
        </span>
        <span className="player-channel-name">{view.channelName}</span>
      </div>
      <div
        className="player-controls"
        onPointerEnter={() => onHold?.(true)}
        onPointerLeave={() => onHold?.(false)}
      >
        <button
          className="icon-button"
          onClick={onToggle}
          aria-label={view.paused ? t('play') : t('pause')}
          title={view.paused ? t('play') : t('pause')}
        >
          {view.paused ? (
            <Play size={19} fill="currentColor" />
          ) : (
            <Pause size={19} fill="currentColor" />
          )}
        </button>
        <button
          className="icon-button channel-step"
          onClick={() => onStep(-1)}
          aria-label={t('previous')}
          title={t('previous')}
        >
          <SkipBack size={17} />
        </button>
        <button
          className="icon-button channel-step"
          onClick={() => onStep(1)}
          aria-label={t('next')}
          title={t('next')}
        >
          <SkipForward size={17} />
        </button>
        <span className="control-divider" />
        <button
          className="icon-button"
          onClick={() => onVolume(view.volume, !view.muted)}
          aria-label={view.muted ? t('unmute') : t('mute')}
          title={view.muted ? t('unmute') : t('mute')}
        >
          {view.muted || view.volume === 0 ? <VolumeX size={19} /> : <Volume2 size={19} />}
        </button>
        <input
          className="volume"
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={view.volume}
          aria-label={t('volume')}
          onChange={(event) => onVolume(Number(event.target.value), false)}
        />
        <span className="controls-spacer" />
        {view.buffering && (
          <span className="native-resolution" role="status">
            {t('buffering')}
          </span>
        )}
        {view.height > 0 && (
          <span className="native-resolution">
            {view.width} × {view.height}
          </span>
        )}
        {view.paused && <span className="native-resolution">{t('paused')}</span>}
        <button
          className="icon-button"
          onClick={() => onFullscreen(!view.fullscreen)}
          aria-label={t(view.fullscreen ? 'exitFullscreen' : 'fullscreen')}
          title={t(view.fullscreen ? 'exitFullscreen' : 'fullscreen')}
        >
          {view.fullscreen ? <Minimize size={19} /> : <Maximize size={19} />}
        </button>
      </div>
    </>
  );
}
