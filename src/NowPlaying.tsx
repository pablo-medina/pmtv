import { Heart, Play, SlidersHorizontal, Sparkles } from 'lucide-react';
import { ChannelLogo } from './ChannelLogo';
import { categoryName, countryName, translator } from './i18n';
import { currentProgramme, useNow } from './useGuide';
import type { Channel, Language, Listing } from './types';

interface Props {
  channel: Channel | null;
  listing: Listing | null;
  language: Language;
  favorite: boolean;
  stats: { channels: string; countries: string };
  canStart: boolean;
  onFavorite: () => void;
  onAudio: () => void;
  onStart: () => void;
}

function clock(time: number, language: Language) {
  return new Date(time).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
}

/** The hero panel beside the player: channel details and, when a guide exists, its schedule. */
export function NowPlaying(props: Props) {
  const { channel, listing, language } = props;
  const t = translator(language);
  const now = useNow();
  if (!channel)
    return (
      <aside className="hero-info is-idle">
        <span className="hero-eyebrow">
          <Sparkles size={14} />
          {t('idleEyebrow')}
        </span>
        <h1 className="hero-title">{t('idleTitle')}</h1>
        <p className="hero-description">{t('idleDescription')}</p>
        <div className="hero-actions">
          <button className="button primary" onClick={props.onStart} disabled={!props.canStart}>
            <Play size={16} fill="currentColor" />
            {t('startWatching')}
          </button>
        </div>
        <dl className="hero-stats">
          <div>
            <dt>{t('channelsAvailable')}</dt>
            <dd>{props.stats.channels}</dd>
          </div>
          <div>
            <dt>{t('countriesAvailable')}</dt>
            <dd>{props.stats.countries}</dd>
          </div>
        </dl>
      </aside>
    );

  const current = currentProgramme(listing, now);
  const upcoming = (listing?.programmes ?? []).filter((programme) => programme.start > now);
  const progress = current
    ? Math.min(100, Math.max(0, ((now - current.start) / (current.stop - current.start)) * 100))
    : 0;
  const remaining = current ? Math.max(1, Math.round((current.stop - now) / 60_000)) : 0;
  return (
    <aside className="hero-info">
      <div className="hero-channel">
        <ChannelLogo key={channel.id} channel={channel} large />
        <div>
          <span className="hero-eyebrow">
            <span className="live-dot" />
            {t('nowWatching')}
          </span>
          <h2 className="hero-channel-name">{channel.name}</h2>
          <p className="hero-meta">
            {countryName(channel.country, language)}
            <i />
            {channel.group
              .split(';')
              .map((group) => categoryName(group, language))
              .join(' / ')}
          </p>
        </div>
      </div>
      {current && (
        <div className="hero-programme">
          <span className="programme-label">{t('nowOn')}</span>
          <h3>{current.title}</h3>
          {current.subtitle && <p className="programme-subtitle">{current.subtitle}</p>}
          <div className="programme-time">
            <span>
              {clock(current.start, language)} – {clock(current.stop, language)}
            </span>
            <span className="programme-progress" aria-hidden="true">
              <span style={{ width: `${progress}%` }} />
            </span>
            <span>{t('minutesLeft').replace('{minutes}', String(remaining))}</span>
          </div>
          {current.description && <p className="programme-description">{current.description}</p>}
        </div>
      )}
      {current && upcoming.length > 0 && (
        <div className="hero-upcoming">
          <span className="programme-label">{t('upNext')}</span>
          <ol>
            {upcoming.slice(0, 3).map((programme) => (
              <li key={`${programme.start}-${programme.title}`}>
                <time>{clock(programme.start, language)}</time>
                <span>{programme.title}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="hero-actions">
        <button
          className={`button secondary ${props.favorite ? 'is-favorite' : ''}`}
          onClick={props.onFavorite}
          aria-pressed={props.favorite}
        >
          <Heart size={16} fill={props.favorite ? 'currentColor' : 'none'} />
          {props.favorite ? t('inFavorites') : t('addFavorite')}
        </button>
        <button className="button secondary" onClick={props.onAudio}>
          <SlidersHorizontal size={16} />
          {t('audio')}
        </button>
      </div>
      {current && listing?.source && (
        <span className="guide-source">{t('guideSource').replace('{source}', listing.source)}</span>
      )}
    </aside>
  );
}
