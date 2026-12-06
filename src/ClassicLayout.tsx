import type { ReactNode, Ref } from 'react';
import { ArrowDown, Heart, ListVideo, LoaderCircle, Radio } from 'lucide-react';
import { ChannelLogo } from './ChannelLogo';
import { categoryName, countryName, translator } from './i18n';
import type { Channel, Language } from './types';

// The classic layout: a numbered channel list beside the player, with a summary of the
// current channel below the video.

interface GuideProps {
  language: Language;
  channels: Channel[];
  limit: number;
  selectedId: string | null;
  favoriteIds: Set<string>;
  loading: boolean;
  /** Search and filters, above the list. */
  tools: ReactNode;
  /** Shown instead of the list while loading fails or nothing matches. */
  message: ReactNode;
  listRef: Ref<HTMLDivElement>;
  onPlay: (channel: Channel) => void;
  onFavorite: (id: string) => void;
  onShowMore: () => void;
}

export function ClassicGuide(props: GuideProps) {
  const { language, channels, limit, selectedId, favoriteIds } = props;
  const t = translator(language);
  return (
    <section className="channel-guide" aria-label={t('directory')}>
      <header className="guide-header">
        <div>
          <span className="guide-icon">
            <ListVideo size={17} />
          </span>
          <h2>{t('directory')}</h2>
        </div>
        <span className="guide-count">{channels.length.toLocaleString(language)}</span>
      </header>
      <div className="guide-tools">{props.tools}</div>
      <div className="guide-list" ref={props.listRef} aria-busy={props.loading}>
        {props.message ?? (
          <>
            {channels.slice(0, limit).map((channel, index) => {
              const selected = selectedId === channel.id;
              const favorite = favoriteIds.has(channel.id);
              return (
                <div
                  key={channel.id}
                  data-channel-id={channel.id}
                  className={`channel-row ${selected ? 'selected' : ''}`}
                >
                  <button
                    className="channel-select"
                    onClick={() => props.onPlay(channel)}
                    aria-label={`${t('play')} ${channel.name}`}
                    aria-pressed={selected}
                  >
                    <span className="channel-number" aria-hidden="true">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <ChannelLogo key={channel.id} channel={channel} />
                    <span className="channel-info">
                      <strong>{channel.name}</strong>
                      <span>
                        {countryName(channel.country, language)}
                        <i />
                        {categoryName(channel.group.split(';')[0], language)}
                      </span>
                    </span>
                    {selected && (
                      <span className="channel-selected-icon" aria-hidden="true">
                        <Radio size={15} />
                      </span>
                    )}
                  </button>
                  <button
                    className={`favorite-button ${favorite ? 'is-favorite' : ''}`}
                    data-nav-secondary
                    onClick={() => props.onFavorite(channel.id)}
                    aria-label={`${favorite ? t('removeFavorite') : t('addFavorite')}: ${channel.name}`}
                  >
                    <Heart size={15} fill={favorite ? 'currentColor' : 'none'} />
                  </button>
                </div>
              );
            })}
            {channels.length > limit && (
              <button className="load-more" onClick={props.onShowMore}>
                {t('showMore')}
                <ArrowDown size={14} />
              </button>
            )}
          </>
        )}
      </div>
      <footer className="guide-footer">
        <span />
        <span>{t('availability')}</span>
      </footer>
    </section>
  );
}

export function ClassicLoading({ language }: { language: Language }) {
  return (
    <div className="guide-empty loading-state" role="status">
      <LoaderCircle size={27} className="spin" />
      <p>{translator(language)('loading')}</p>
      {[0, 1, 2, 3].map((item) => (
        <div className="skeleton" key={item}>
          <span />
          <i />
        </div>
      ))}
    </div>
  );
}

interface SummaryProps {
  channel: Channel | null;
  language: Language;
  programme: string | null;
  favorite: boolean;
  onFavorite: () => void;
}

export function ClassicNowWatching({
  channel,
  language,
  programme,
  favorite,
  onFavorite,
}: SummaryProps) {
  const t = translator(language);
  return (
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
            {programme && <p className="watching-programme">{programme}</p>}
          </div>
          <button
            className={`icon-button favorite-large ${favorite ? 'is-favorite' : ''}`}
            onClick={onFavorite}
            aria-label={favorite ? t('removeFavorite') : t('addFavorite')}
          >
            <Heart size={21} fill={favorite ? 'currentColor' : 'none'} />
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
  );
}
