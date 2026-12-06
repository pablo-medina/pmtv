import { memo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Heart } from 'lucide-react';
import { categoryName, countryName, translator } from './i18n';
import type { Channel, Language } from './types';

function monogram(name: string) {
  return name.replace(/^\W+/, '').slice(0, 2).toUpperCase();
}

interface TileProps {
  channel: Channel;
  language: Language;
  playing: boolean;
  favorite: boolean;
  onPlay: (channel: Channel) => void;
  onFavorite: (id: string) => void;
}

/**
 * A 16:9 channel card. Directories provide logos, not thumbnails, so the artwork is the logo
 * on a color derived from the channel, never a picture of the programme.
 */
export const ChannelTile = memo(function ChannelTile({
  channel,
  language,
  playing,
  favorite,
  onPlay,
  onFavorite,
}: TileProps) {
  const t = translator(language);
  const [failed, setFailed] = useState(false);
  const hue = parseInt(channel.id.slice(0, 4), 16) % 360;
  return (
    <div
      className={`tile ${playing ? 'is-playing' : ''}`}
      data-channel-id={channel.id}
      style={{ '--tile-hue': hue } as React.CSSProperties}
    >
      <button
        className="tile-select"
        onClick={() => onPlay(channel)}
        aria-label={`${t('play')} ${channel.name}`}
        aria-pressed={playing}
      >
        <span className="tile-art" aria-hidden="true">
          {channel.logo && !failed ? (
            <img
              src={channel.logo}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setFailed(true)}
            />
          ) : (
            <span className="tile-monogram">{monogram(channel.name)}</span>
          )}
        </span>
        {playing && (
          <span className="tile-live">
            <span />
            {t('live')}
          </span>
        )}
        <span className="tile-caption">
          <strong>{channel.name}</strong>
          <span>
            {countryName(channel.country, language)}
            <i />
            {categoryName(channel.group.split(';')[0], language)}
          </span>
        </span>
      </button>
      <button
        className={`tile-favorite ${favorite ? 'is-favorite' : ''}`}
        tabIndex={-1}
        onClick={() => onFavorite(channel.id)}
        aria-label={`${favorite ? t('removeFavorite') : t('addFavorite')}: ${channel.name}`}
        title={favorite ? t('removeFavorite') : t('addFavorite')}
      >
        <Heart size={14} fill={favorite ? 'currentColor' : 'none'} />
      </button>
    </div>
  );
});

interface RailProps {
  title: string;
  count?: string;
  action?: { label: string; onClick: () => void };
  children: React.ReactNode;
}

/** A horizontally scrolling row of tiles. Arrow buttons are for pointers; keys move focus. */
export function Rail({ title, count, action, children }: RailProps) {
  const track = useRef<HTMLDivElement>(null);
  const page = (direction: number) =>
    track.current?.scrollBy({
      left: direction * track.current.clientWidth * 0.85,
      behavior: 'smooth',
    });
  return (
    <section className="rail">
      <header className="rail-header">
        <h3>{title}</h3>
        {count && <small>{count}</small>}
        {action && (
          <button className="rail-action" onClick={action.onClick}>
            {action.label}
            <ChevronRight size={14} />
          </button>
        )}
      </header>
      <div className="rail-body">
        <button
          className="rail-arrow previous"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => page(-1)}
        >
          <ChevronLeft size={26} />
        </button>
        <div className="rail-track" ref={track}>
          {children}
        </div>
        <button
          className="rail-arrow next"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => page(1)}
        >
          <ChevronRight size={26} />
        </button>
      </div>
    </section>
  );
}
