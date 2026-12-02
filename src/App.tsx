import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  ChevronDown,
  Clock3,
  Globe2,
  Heart,
  ListVideo,
  LoaderCircle,
  Radio,
  RefreshCw,
  Search,
  Settings2,
  TvMinimalPlay,
  X,
} from 'lucide-react';
import { bootstrap, loadPlaylist, savePreferences } from './bridge';
import { filterChannels, isPlaylistUrl } from './catalog';
import { categoryName, countryName, resolveLanguage, translator } from './i18n';
import { ChannelLogo } from './ChannelLogo';
import { BroadcastClock } from './BroadcastClock';
import { Player } from './Player';
import { TitleBar } from './TitleBar';
import { exit, onBackButtonPress } from '@tauri-apps/api/app';
import type { PluginListener } from '@tauri-apps/api/core';
import { popupMenu, textMenu } from './native-menus';
import { android, desktop } from './bridge';
import {
  backEvent,
  listenMediaKeys,
  mapMediaKey,
  playerFullscreenEvent,
  sendPlayerCommand,
} from './media-controls';
import { DEFAULT_PLAYLIST, defaultPreferences } from './types';
import type {
  Channel,
  LanguagePreference,
  MediaAction,
  MediaKeyMappings,
  Preferences,
  View,
} from './types';

export default function App() {
  const [preferences, setPreferences] = useState<Preferences>(defaultPreferences);
  const [systemLocale, setSystemLocale] = useState('en');
  const [hydrated, setHydrated] = useState(false);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [selected, setSelected] = useState<Channel | null>(null);
  const [view, setView] = useState<View>('all');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [country, setCountry] = useState('');
  const [category, setCategory] = useState('');
  const [limit, setLimit] = useState(80);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [menuError, setMenuError] = useState(false);
  const [sourceDraft, setSourceDraft] = useState(DEFAULT_PLAYLIST);
  const [sourceInvalid, setSourceInvalid] = useState(false);
  const [configPath, setConfigPath] = useState('');
  const [mediaControlsError, setMediaControlsError] = useState<string | null>(null);
  const requestId = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guideRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDialogElement>(null);
  const saveQueue = useRef(Promise.resolve());
  const language = resolveLanguage(preferences.language, systemLocale);
  const t = useMemo(() => translator(language), [language]);

  const fetchChannels = useCallback(async (url: string) => {
    const request = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const loaded = await loadPlaylist(url);
      if (request !== requestId.current) return false;
      setChannels(loaded);
      setPreferences((current) => ({ ...current, playlistUrl: url }));
      setLimit(80);
      return true;
    } catch (reason) {
      if (request === requestId.current) setError(String(reason));
      return false;
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void bootstrap()
      .then((data) => {
        if (!active) return;
        setPreferences(data.preferences);
        setSystemLocale(data.systemLocale);
        setConfigPath(data.configPath ?? '');
        setMediaControlsError(data.mediaControlsError ?? null);
        setSourceDraft(data.preferences.playlistUrl);
        setHydrated(true);
        void fetchChannels(data.preferences.playlistUrl);
      })
      .catch((reason) => {
        if (active) {
          setError(String(reason));
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [fetchChannels]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  useEffect(() => {
    if (!hydrated) return;
    const timer = setTimeout(() => {
      saveQueue.current = saveQueue.current
        .catch(() => {})
        .then(() => savePreferences(preferences))
        .then(() => setSaveError(false))
        .catch(() => setSaveError(true));
    }, 250);
    return () => clearTimeout(timer);
  }, [preferences, hydrated]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (
        event.key === '/' &&
        !(event.target instanceof HTMLInputElement) &&
        !(event.target instanceof HTMLTextAreaElement) &&
        !settingsRef.current?.open
      ) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  useEffect(() => {
    setLimit(80);
    guideRef.current?.scrollTo({ top: 0 });
  }, [view, country, category, deferredSearch]);

  const countries = useMemo(() => {
    const counts = new Map<string, number>();
    for (const channel of channels)
      counts.set(channel.country ?? 'other', (counts.get(channel.country ?? 'other') ?? 0) + 1);
    return [...counts.entries()].sort(([a], [b]) =>
      countryName(a === 'other' ? null : a, language).localeCompare(
        countryName(b === 'other' ? null : b, language),
        language,
      ),
    );
  }, [channels, language]);
  const categories = useMemo(
    () =>
      [...new Set(channels.flatMap((channel) => channel.group.split(';')))].sort((a, b) =>
        categoryName(a, language).localeCompare(categoryName(b, language), language),
      ),
    [channels, language],
  );
  const filtered = useMemo(
    () =>
      filterChannels(channels, {
        search: deferredSearch,
        country,
        category,
        view,
        favorites: preferences.favorites,
        recent: preferences.recent,
      }),
    [channels, deferredSearch, country, category, view, preferences.favorites, preferences.recent],
  );
  const favoriteIds = useMemo(() => new Set(preferences.favorites), [preferences.favorites]);
  const formatNumber = (number: number) => number.toLocaleString(language);
  const toggleFavorite = (id: string) =>
    setPreferences((current) => ({
      ...current,
      favorites: current.favorites.includes(id)
        ? current.favorites.filter((item) => item !== id)
        : [...current.favorites, id],
    }));
  const recordStarted = useCallback(
    (id: string) =>
      setPreferences((current) =>
        current.recent[0] === id
          ? current
          : {
              ...current,
              recent: [id, ...current.recent.filter((item) => item !== id)].slice(0, 50),
            },
      ),
    [],
  );
  const stepChannel = (direction: number) => {
    if (!filtered.length) return;
    const index = filtered.findIndex((channel) => channel.id === selected?.id);
    setSelected(filtered[(Math.max(0, index) + direction + filtered.length) % filtered.length]);
  };
  const mediaHandler = useRef<(key: string) => void>(() => {});
  mediaHandler.current = (key) => {
    const action = mapMediaKey(key, preferences.mediaKeys);
    if (action === 'next') stepChannel(1);
    else if (action === 'previous') stepChannel(-1);
    else if (action === 'mute')
      setPreferences((current) => ({ ...current, muted: !current.muted }));
    else if (action === 'stop') setSelected(null);
    else if (action !== 'none') {
      if (selected) sendPlayerCommand(action);
      else if (action !== 'pause') {
        const recent = channels.find((channel) => channel.id === preferences.recent[0]);
        if (recent ?? filtered[0]) setSelected(recent ?? filtered[0]);
      }
    }
  };
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenMediaKeys((key) => mediaHandler.current(key))
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch((reason) => setMediaControlsError(String(reason)));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    if (!android) return;
    let disposed = false;
    let listener: PluginListener | undefined;
    void onBackButtonPress(() => {
      if (settingsRef.current?.open) {
        settingsRef.current.close();
        return;
      }
      // Full-screen video handles the press itself; otherwise Back leaves the app.
      if (window.dispatchEvent(new CustomEvent(backEvent, { cancelable: true }))) void exit(0);
    }).then((registered) => {
      if (disposed) void registered.unregister();
      else listener = registered;
    });
    return () => {
      disposed = true;
      void listener?.unregister();
    };
  }, []);
  const resetFilters = () => {
    setSearch('');
    setCountry('');
    setCategory('');
  };
  const showSettings = () => {
    setSourceDraft(preferences.playlistUrl);
    setSourceInvalid(false);
    settingsRef.current?.showModal();
  };
  const applySource = async (value: string) => {
    const url = value.trim();
    if (!isPlaylistUrl(url)) {
      setSourceInvalid(true);
      return;
    }
    setSourceInvalid(false);
    if (await fetchChannels(url)) {
      resetFilters();
      setSourceDraft(url);
      settingsRef.current?.close();
    }
  };

  const navItems = [
    {
      id: 'all' as const,
      label: t('allChannels'),
      Icon: TvMinimalPlay,
      count: channels.length,
    },
    {
      id: 'favorites' as const,
      label: t('favorites'),
      Icon: Heart,
      count: preferences.favorites.length,
    },
    {
      id: 'recent' as const,
      label: t('recent'),
      Icon: Clock3,
      count: preferences.recent.length,
    },
  ];

  return (
    <div
      className="app-shell"
      onContextMenu={(event) => {
        if (!desktop) return;
        event.preventDefault();
        const target = event.target as Element;
        const text = textMenu(target, t);
        const channel = channels.find(
          (item) =>
            item.id === target.closest('[data-channel-id]')?.getAttribute('data-channel-id'),
        );
        const items =
          text ??
          (target.closest('dialog')
            ? [{ text: t('close'), action: () => settingsRef.current?.close() }]
            : channel
              ? [
                  { text: t('play'), action: () => setSelected(channel) },
                  {
                    text: t(favoriteIds.has(channel.id) ? 'removeFavorite' : 'addFavorite'),
                    action: () => toggleFavorite(channel.id),
                  },
                ]
              : target.closest('.watch-column') && selected
                ? [
                    {
                      text: t('mediaPlayPause'),
                      action: () => sendPlayerCommand('toggle'),
                    },
                    { text: t('previous'), action: () => stepChannel(-1) },
                    { text: t('next'), action: () => stepChannel(1) },
                    { text: t('mediaStop'), action: () => setSelected(null) },
                    { item: 'Separator' as const },
                    {
                      text: t(favoriteIds.has(selected.id) ? 'removeFavorite' : 'addFavorite'),
                      action: () => toggleFavorite(selected.id),
                    },
                  ]
                : [
                    {
                      text: t('refresh'),
                      enabled: !loading && hydrated,
                      action: () => {
                        void fetchChannels(preferences.playlistUrl);
                      },
                    },
                    {
                      text: t('resetFilters'),
                      enabled: !!(search || country || category),
                      action: resetFilters,
                    },
                    { item: 'Separator' as const },
                    { text: t('settings'), action: showSettings },
                  ]);
        void popupMenu(event, items)
          .then(() => setMenuError(false))
          .catch(() => setMenuError(true));
      }}
    >
      <TitleBar language={language} />
      <header className="app-toolbar">
        <a
          className="brand"
          href="#"
          onClick={(event) => {
            event.preventDefault();
            setView('all');
            resetFilters();
          }}
          aria-label="PMTV"
        >
          <span className="brand-mark">
            <TvMinimalPlay size={23} strokeWidth={1.8} />
          </span>
          <span>
            PM<span className="brand-light">TV</span>
            <i />
          </span>
        </a>
        <span className="toolbar-divider" />
        <nav className="library-nav" aria-label={t('library')}>
          {navItems.map(({ id, label, Icon, count }) => (
            <button
              key={id}
              className={`nav-item ${view === id ? 'active' : ''}`}
              onClick={() => {
                setView(id);
                resetFilters();
              }}
              aria-label={label}
              aria-current={view === id ? 'page' : undefined}
              title={label}
            >
              <Icon size={16} />
              <span>{label}</span>
              {!!count && <small>{formatNumber(count)}</small>}
            </button>
          ))}
        </nav>
        <div className="toolbar-actions">
          <BroadcastClock language={language} />
          <span className="toolbar-divider" />
          <button
            className="icon-button"
            onClick={showSettings}
            aria-label={t('settings')}
            title={t('settings')}
          >
            <Settings2 size={19} />
          </button>
        </div>
      </header>

      <main className="main-content">
        {menuError && (
          <div className="notice" role="alert">
            {t('menuError')}
          </div>
        )}
        {saveError && (
          <div className="notice" role="alert">
            {t('saveError')}
          </div>
        )}
        {error && channels.length > 0 && (
          <div className="notice" role="alert">
            {t('loadError')}
            <button
              className="text-button"
              onClick={() => void fetchChannels(preferences.playlistUrl)}
            >
              {t('retry')}
            </button>
          </div>
        )}
        <div className="content-grid">
          <section className="channel-guide" aria-label={t('directory')}>
            <header className="guide-header">
              <div>
                <span className="guide-icon">
                  <ListVideo size={17} />
                </span>
                <h2>{t('directory')}</h2>
              </div>
              <span className="guide-count">{formatNumber(filtered.length)}</span>
            </header>
            <div className="guide-tools">
              <div className="search-box">
                <Search size={17} />
                <input
                  ref={searchRef}
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t('search')}
                  aria-label={t('search')}
                />
                {search ? (
                  <button
                    className="clear-search"
                    onClick={() => setSearch('')}
                    aria-label={t('clearSearch')}
                  >
                    <X size={14} />
                  </button>
                ) : (
                  <kbd>/</kbd>
                )}
              </div>
              <div className="filter-bar">
                <div className="filter-select">
                  <Globe2 size={15} />
                  <select
                    value={country}
                    onChange={(event) => setCountry(event.target.value)}
                    aria-label={t('allCountries')}
                  >
                    <option value="">{t('allCountries')}</option>
                    {countries.map(([code, count]) => (
                      <option key={code} value={code}>
                        {countryName(code === 'other' ? null : code, language)} (
                        {formatNumber(count)})
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={13} />
                </div>
                <div className="filter-select">
                  <ListVideo size={15} />
                  <select
                    value={category}
                    onChange={(event) => setCategory(event.target.value)}
                    aria-label={t('allCategories')}
                  >
                    <option value="">{t('allCategories')}</option>
                    {categories.map((group) => (
                      <option key={group} value={group}>
                        {categoryName(group, language)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={13} />
                </div>
                {(country || category || search) && (
                  <button className="text-button reset-filters" onClick={resetFilters}>
                    <X size={12} />
                    {t('resetFilters')}
                  </button>
                )}
              </div>
            </div>
            <div className="guide-list" ref={guideRef} aria-busy={loading}>
              {loading && channels.length === 0 ? (
                <div className="guide-empty loading-state" role="status">
                  <LoaderCircle size={27} className="spin" />
                  <p>{t('loading')}</p>
                  {[0, 1, 2, 3].map((item) => (
                    <div className="skeleton" key={item}>
                      <span />
                      <i />
                    </div>
                  ))}
                </div>
              ) : error && channels.length === 0 ? (
                <div className="guide-empty" role="alert">
                  <Radio size={29} />
                  <h3>{t('loadError')}</h3>
                  <button
                    className="button secondary"
                    onClick={() =>
                      hydrated ? void fetchChannels(preferences.playlistUrl) : location.reload()
                    }
                  >
                    <RefreshCw size={14} />
                    {t('retry')}
                  </button>
                  <details>
                    <summary>{t('errorDetails')}</summary>
                    <p>{error}</p>
                  </details>
                </div>
              ) : filtered.length === 0 ? (
                <div className="guide-empty">
                  <Search size={29} />
                  <h3>{t('emptyTitle')}</h3>
                  <p>
                    {t(
                      view === 'favorites' && !search && !country && !category
                        ? 'emptyFavorites'
                        : view === 'recent' && !search && !country && !category
                          ? 'emptyRecent'
                          : 'emptySearch',
                    )}
                  </p>
                  {(search || country || category) && (
                    <button className="text-button" onClick={resetFilters}>
                      {t('resetFilters')}
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {filtered.slice(0, limit).map((channel, index) => (
                    <div
                      key={channel.id}
                      data-channel-id={channel.id}
                      className={`channel-row ${selected?.id === channel.id ? 'selected' : ''}`}
                    >
                      <button
                        className="channel-select"
                        onClick={() => {
                          // On Android (and TV remotes), choosing the playing channel again
                          // opens it in full screen.
                          if (android && selected?.id === channel.id)
                            window.dispatchEvent(new Event(playerFullscreenEvent));
                          else setSelected(channel);
                        }}
                        aria-label={`${t('play')} ${channel.name}`}
                        aria-pressed={selected?.id === channel.id}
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
                        {selected?.id === channel.id && (
                          <span className="channel-selected-icon" aria-hidden="true">
                            <Radio size={15} />
                          </span>
                        )}
                      </button>
                      <button
                        className={`favorite-button ${favoriteIds.has(channel.id) ? 'is-favorite' : ''}`}
                        data-nav-secondary
                        onClick={() => toggleFavorite(channel.id)}
                        aria-label={`${favoriteIds.has(channel.id) ? t('removeFavorite') : t('addFavorite')}: ${channel.name}`}
                      >
                        <Heart
                          size={15}
                          fill={favoriteIds.has(channel.id) ? 'currentColor' : 'none'}
                        />
                      </button>
                    </div>
                  ))}
                  {filtered.length > limit && (
                    <button
                      className="load-more"
                      onClick={() => setLimit((current) => current + 80)}
                    >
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
          <div className="watch-column">
            <header className="watch-heading">
              <span>
                <Radio size={14} />
                {t('explore')}
              </span>
              <span className="watch-heading-detail">{t('watchWorkspace')}</span>
            </header>
            <Player
              channel={selected}
              language={language}
              preferences={preferences}
              isFavorite={!!selected && favoriteIds.has(selected.id)}
              canExplore={filtered.length > 0}
              onFavorite={() => selected && toggleFavorite(selected.id)}
              onExplore={() => filtered[0] && setSelected(filtered[0])}
              onStep={stepChannel}
              onVolume={(volume, muted) =>
                setPreferences((current) => ({ ...current, volume, muted }))
              }
              onStarted={recordStarted}
            />
          </div>
        </div>
      </main>
      <footer className="app-statusbar">
        <span className="catalog-status">
          <span className={`status-dot ${error ? 'has-error' : loading ? 'is-loading' : ''}`} />
          {t(loading ? 'refreshing' : error ? 'directoryUnavailable' : 'directoryReady')}
        </span>
        <span className="status-count">
          {formatNumber(channels.length)} {t('channels')}
          <i />
          {formatNumber(countries.filter(([code]) => code !== 'other').length)} {t('countries')}
        </span>
        <button
          className="status-refresh"
          onClick={() => void fetchChannels(preferences.playlistUrl)}
          disabled={loading || !hydrated}
          aria-label={loading ? t('refreshing') : t('refresh')}
          title={t('refresh')}
        >
          <RefreshCw size={12} className={loading ? 'spin' : ''} />
        </button>
        <span className="status-attribution">{t('appAttribution')}</span>
      </footer>

      <dialog
        ref={settingsRef}
        className="settings-dialog"
        onClick={(event) => {
          if (event.target === event.currentTarget) settingsRef.current?.close();
        }}
      >
        {desktop && (
          <div className="dialog-window-chrome">
            <TitleBar language={language} />
          </div>
        )}
        <div className="dialog-inner">
          <header>
            <span className="dialog-title">
              <Settings2 size={19} />
              <h2>{t('settings')}</h2>
            </span>
            <button
              className="icon-button"
              onClick={() => settingsRef.current?.close()}
              aria-label={t('close')}
            >
              <X size={20} />
            </button>
          </header>
          <label className="settings-label" htmlFor="language">
            {t('language')}
          </label>
          <select
            id="language"
            className="settings-input"
            value={preferences.language}
            onChange={(event) =>
              setPreferences((current) => ({
                ...current,
                language: event.target.value as LanguagePreference,
              }))
            }
          >
            <option value="system">
              {t('system')} ({systemLocale})
            </option>
            <option value="en">English</option>
            <option value="es">Español</option>
          </select>
          <div className="dialog-divider" />
          <h3 className="settings-label">{t('mediaKeys')}</h3>
          <div className="media-key-mappings">
            {(['playPause', 'next', 'previous', 'stop'] as const).map((key) => (
              <label className="media-key-row" key={key}>
                <span>
                  {t(
                    (
                      {
                        playPause: 'mediaPlayPause',
                        next: 'mediaNext',
                        previous: 'mediaPrevious',
                        stop: 'mediaStop',
                      } as const
                    )[key],
                  )}
                </span>
                <select
                  className="settings-input"
                  value={preferences.mediaKeys[key]}
                  onChange={(event) =>
                    setPreferences((current) => ({
                      ...current,
                      mediaKeys: {
                        ...current.mediaKeys,
                        [key as keyof MediaKeyMappings]: event.target.value as MediaAction,
                      },
                    }))
                  }
                >
                  {(['toggle', 'next', 'previous', 'stop', 'mute', 'none'] as const).map(
                    (action) => (
                      <option value={action} key={action}>
                        {t(
                          (
                            {
                              toggle: 'mediaPlayPause',
                              next: 'next',
                              previous: 'previous',
                              stop: 'mediaStop',
                              mute: 'mediaMute',
                              none: 'mediaDisabled',
                            } as const
                          )[action],
                        )}
                      </option>
                    ),
                  )}
                </select>
              </label>
            ))}
          </div>
          {mediaControlsError && (
            <p className="input-error" role="status">
              {t('mediaControlsUnavailable')} <span>{mediaControlsError}</span>
            </p>
          )}
          {configPath && (
            <details className="config-location">
              <summary>{t('configurationFile')}</summary>
              <code>{configPath}</code>
            </details>
          )}
          <div className="dialog-divider" />
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void applySource(sourceDraft);
            }}
          >
            <label className="settings-label" htmlFor="playlist-source">
              {t('source')}
            </label>
            <p className="settings-hint">{t('sourceHint')}</p>
            <input
              id="playlist-source"
              className="settings-input"
              type="url"
              value={sourceDraft}
              onChange={(event) => {
                setSourceDraft(event.target.value);
                setSourceInvalid(false);
              }}
              required
              placeholder={t('sourcePlaceholder')}
              aria-invalid={sourceInvalid}
            />
            {sourceInvalid && (
              <p className="input-error" role="alert">
                {t('sourceInvalid')}
              </p>
            )}
            {error && (
              <p className="input-error" role="alert">
                {t('loadError')}
              </p>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setSourceDraft(DEFAULT_PLAYLIST);
                  void applySource(DEFAULT_PLAYLIST);
                }}
                disabled={loading}
              >
                {t('restoreSource')}
              </button>
              <button className="button primary" type="submit" disabled={loading}>
                {loading ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}
                {t('applySource')}
              </button>
            </div>
          </form>
          <div className="dialog-about">
            <span className="brand-mark">
              <TvMinimalPlay size={21} />
            </span>
            <div>
              <strong>
                PMTV <span>0.1.0</span>
              </strong>
              <p>{t('aboutDetail')}</p>
            </div>
          </div>
        </div>
      </dialog>
    </div>
  );
}
