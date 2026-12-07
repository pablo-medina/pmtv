import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDown,
  Check,
  Clock3,
  Heart,
  House,
  Keyboard,
  ListVideo,
  LoaderCircle,
  Palette,
  Radio,
  RefreshCw,
  Settings2,
  TvMinimalPlay,
  Volume2,
  X,
} from 'lucide-react';
import { bootstrap, loadPlaylist, savePreferences } from './bridge';
import { filterChannels, isPlaylistUrl } from './catalog';
import { categoryName, countryName, resolveLanguage, translator } from './i18n';
import { ChannelTile, Rail } from './ChannelTile';
import { ClassicGuide, ClassicLoading, ClassicNowWatching } from './ClassicLayout';
import { DirectoryEmpty, DirectoryError, FilterBar, SearchBox } from './DirectoryControls';
import { applyLayout } from './layout-styles';
import { LayoutOptions, LayoutSwitch } from './LayoutPicker';
import { NowPlaying } from './NowPlaying';
import { AudioPanel } from './AudioPanel';
import { currentProgramme, useGuide } from './useGuide';
import { BroadcastClock } from './BroadcastClock';
import { Player } from './Player';
import { WindowControls, WindowResizeFrame, windowDragHandlers } from './WindowChrome';
import { useDialogFrame } from './DialogFrame';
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
  AudioSettings,
  Channel,
  Layout,
  LanguagePreference,
  MediaAction,
  MediaKeyMappings,
  Preferences,
  View,
} from './types';

/** Tiles per row on the home screen; "See all" opens the complete list. */
const RAIL_SIZE = 24;
const PAGE_SIZE = 60;

type SettingsSection = 'appearance' | 'audio' | 'mediaKeys' | 'playlist';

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
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [menuError, setMenuError] = useState(false);
  const [sourceDraft, setSourceDraft] = useState(DEFAULT_PLAYLIST);
  const [sourceInvalid, setSourceInvalid] = useState(false);
  const [configPath, setConfigPath] = useState('');
  const [mediaControlsError, setMediaControlsError] = useState<string | null>(null);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance');
  const requestId = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const guideRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDialogElement>(null);
  const settingsFrame = useDialogFrame(settingsRef, () => settingsRef.current?.close());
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
      setLimit(PAGE_SIZE);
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

  const classic = preferences.layout === 'classic';
  // Applied before paint; nothing is drawn until preferences load (see below).
  useLayoutEffect(() => {
    if (hydrated) applyLayout(preferences.layout);
  }, [hydrated, preferences.layout]);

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
    setLimit(PAGE_SIZE);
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
  const toggleFavorite = useCallback(
    (id: string) =>
      setPreferences((current) => ({
        ...current,
        favorites: current.favorites.includes(id)
          ? current.favorites.filter((item) => item !== id)
          : [...current.favorites, id],
      })),
    [],
  );
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const playChannel = useCallback((channel: Channel) => {
    // On Android (and TV remotes), choosing the playing channel again opens it in full screen.
    if (android && selectedRef.current?.id === channel.id)
      window.dispatchEvent(new Event(playerFullscreenEvent));
    else setSelected(channel);
  }, []);
  const listing = useGuide(selected);
  const programme = currentProgramme(listing, Date.now())?.title ?? null;
  const setAudio = useCallback(
    (audio: AudioSettings) => setPreferences((current) => ({ ...current, audio })),
    [],
  );
  const localCountry = useMemo(() => {
    const region = systemLocale.split(/[-_]/)[1];
    return region && /^[a-z]{2}$/i.test(region) ? region.toUpperCase() : null;
  }, [systemLocale]);
  const browsing = !classic && view === 'all' && !deferredSearch.trim() && !category;
  const rails = useMemo(() => {
    if (!browsing) return [];
    const byId = new Map(channels.map((channel) => [channel.id, channel]));
    const pool = country
      ? channels.filter((channel) => (channel.country ?? 'other') === country)
      : channels;
    // Logos make the rows legible; channels without one follow.
    const artFirst = (list: Channel[]) =>
      [...list].sort((a, b) => Number(!a.logo) - Number(!b.logo)).slice(0, RAIL_SIZE);
    const count = (size: number) =>
      t('channelCount').replace('{count}', size.toLocaleString(language));
    const result: {
      key: string;
      title: string;
      items: Channel[];
      count?: string;
      action?: () => void;
    }[] = [];
    const saved = (ids: string[]) =>
      ids.map((id) => byId.get(id)).filter((channel): channel is Channel => !!channel);
    const recent = saved(preferences.recent);
    if (recent.length)
      result.push({
        key: 'recent',
        title: t('continueWatching'),
        items: recent.slice(0, RAIL_SIZE),
        action: () => setView('recent'),
      });
    const favorites = saved(preferences.favorites);
    if (favorites.length)
      result.push({
        key: 'favorites',
        title: t('yourFavorites'),
        items: favorites.slice(0, RAIL_SIZE),
        action: () => setView('favorites'),
      });
    if (!country && localCountry) {
      const local = channels.filter((channel) => channel.country === localCountry);
      if (local.length)
        result.push({
          key: 'local',
          title: t('fromCountry').replace('{country}', countryName(localCountry, language)),
          items: artFirst(local),
          count: count(local.length),
          action: () => setCountry(localCountry),
        });
    }
    const groups = new Map<string, Channel[]>();
    for (const channel of pool)
      for (const group of channel.group.split(';'))
        groups.set(group, [...(groups.get(group) ?? []), channel]);
    for (const [group, list] of [...groups].sort((a, b) => b[1].length - a[1].length))
      result.push({
        key: `group-${group}`,
        title: categoryName(group, language),
        items: artFirst(list),
        count: count(list.length),
        action: () => setCategory(group),
      });
    return result;
  }, [
    browsing,
    channels,
    country,
    localCountry,
    preferences.recent,
    preferences.favorites,
    language,
    t,
  ]);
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
  const openSettings = (section: SettingsSection) => {
    setSettingsSection(section);
    setSourceDraft(preferences.playlistUrl);
    setSourceInvalid(false);
    if (settingsRef.current?.open) return;
    settingsRef.current?.showModal();
    settingsFrame.place();
  };
  const showSettings = () => openSettings('appearance');
  const showAudioSettings = () => openSettings('audio');
  const setLayout = (layout: Layout) => setPreferences((current) => ({ ...current, layout }));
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
    classic
      ? { id: 'all' as const, label: t('allChannels'), Icon: TvMinimalPlay, count: channels.length }
      : { id: 'all' as const, label: t('home'), Icon: House, count: 0 },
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
  const browseTitle = deferredSearch.trim()
    ? t('results').replace('{query}', deferredSearch.trim())
    : category
      ? categoryName(category, language)
      : view === 'favorites'
        ? t('favorites')
        : view === 'recent'
          ? t('recent')
          : country
            ? countryName(country === 'other' ? null : country, language)
            : t('directory');
  const heroHue = selected ? parseInt(selected.id.slice(0, 4), 16) % 360 : 210;
  const filtering = !!(search || country || category);
  const searchBox = (
    <SearchBox value={search} language={language} onChange={setSearch} inputRef={searchRef} />
  );
  const filterBar = (
    <FilterBar
      language={language}
      country={country}
      category={category}
      countries={countries}
      categories={categories}
      filtered={filtering}
      onCountry={setCountry}
      onCategory={setCategory}
      onReset={resetFilters}
    />
  );
  const directoryMessage =
    error && channels.length === 0 ? (
      <DirectoryError
        language={language}
        error={error}
        onRetry={() => (hydrated ? void fetchChannels(preferences.playlistUrl) : location.reload())}
      />
    ) : !loading && filtered.length === 0 ? (
      <DirectoryEmpty language={language} view={view} filtered={filtering} onReset={resetFilters} />
    ) : null;
  const player = (
    <Player
      channel={selected}
      language={language}
      preferences={preferences}
      programme={programme}
      canExplore={filtered.length > 0}
      onExplore={() => filtered[0] && setSelected(filtered[0])}
      onStep={stepChannel}
      onVolume={(volume, muted) => setPreferences((current) => ({ ...current, volume, muted }))}
      onStarted={recordStarted}
      footer={
        classic && (
          <ClassicNowWatching
            channel={selected}
            language={language}
            programme={programme}
            favorite={!!selected && favoriteIds.has(selected.id)}
            onFavorite={() => selected && toggleFavorite(selected.id)}
          />
        )
      }
    />
  );

  const settingsSections = [
    { id: 'appearance' as const, label: t('appearance'), hint: t('appearanceHint'), Icon: Palette },
    { id: 'audio' as const, label: t('audio'), hint: t('audioHint'), Icon: Volume2 },
    { id: 'mediaKeys' as const, label: t('mediaKeys'), hint: t('mediaKeysHint'), Icon: Keyboard },
    { id: 'playlist' as const, label: t('playlist'), hint: t('playlistHint'), Icon: ListVideo },
  ];
  const currentSection =
    settingsSections.find(({ id }) => id === settingsSection) ?? settingsSections[0];

  // The window opens directly in the preferred layout: nothing is drawn until it is known.
  if (!hydrated && !error) return <div className="app-shell" aria-busy="true" />;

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
              : target.closest('.hero, .watch-column') && selected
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
                    { text: t('audio'), action: showAudioSettings },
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
      <WindowResizeFrame />
      <header className="app-toolbar" {...windowDragHandlers(language)}>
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
            <TvMinimalPlay size={classic ? 23 : 21} strokeWidth={classic ? 1.8 : 1.9} />
          </span>
          <span>
            PM<span className="brand-light">TV</span>
            {classic && <i />}
          </span>
        </a>
        {classic && <span className="toolbar-divider" />}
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
          {!classic && searchBox}
          <BroadcastClock language={language} />
          {classic && <span className="toolbar-divider" />}
          <LayoutSwitch layout={preferences.layout} language={language} onChange={setLayout} />
          <button
            className="icon-button"
            onClick={showSettings}
            aria-label={t('settings')}
            title={t('settings')}
          >
            <Settings2 size={19} />
          </button>
        </div>
        <WindowControls language={language} />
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
        {classic ? (
          <div className="content-grid">
            <ClassicGuide
              language={language}
              channels={filtered}
              limit={limit}
              selectedId={selected?.id ?? null}
              favoriteIds={favoriteIds}
              loading={loading}
              tools={
                <>
                  {searchBox}
                  {filterBar}
                </>
              }
              message={
                loading && channels.length === 0 ? (
                  <ClassicLoading language={language} />
                ) : (
                  directoryMessage
                )
              }
              listRef={guideRef}
              onPlay={playChannel}
              onFavorite={toggleFavorite}
              onShowMore={() => setLimit((current) => current + PAGE_SIZE)}
            />
            <div className="watch-column">
              <header className="watch-heading">
                <span>
                  <Radio size={14} />
                  {t('explore')}
                </span>
                <span className="watch-heading-detail">{t('watchWorkspace')}</span>
              </header>
              {player}
            </div>
          </div>
        ) : (
          <>
            <section
              className={`hero ${selected ? 'has-channel' : 'is-idle'}`}
              style={{ '--hero-hue': heroHue } as React.CSSProperties}
            >
              <div className="hero-backdrop" aria-hidden="true">
                {selected?.logo && <img key={selected.id} src={selected.logo} alt="" />}
              </div>
              <div className="hero-player">{player}</div>
              <NowPlaying
                channel={selected}
                listing={listing}
                language={language}
                favorite={!!selected && favoriteIds.has(selected.id)}
                stats={{
                  channels: formatNumber(channels.length),
                  countries: formatNumber(countries.filter(([code]) => code !== 'other').length),
                }}
                canStart={filtered.length > 0}
                onFavorite={() => selected && toggleFavorite(selected.id)}
                onAudio={showAudioSettings}
                onStart={() => {
                  const recent = channels.find((channel) => channel.id === preferences.recent[0]);
                  const first = recent ?? rails[0]?.items[0] ?? filtered[0];
                  if (first) setSelected(first);
                }}
              />
            </section>

            <section className="browse" aria-label={t('directory')}>
              <header className="browse-header">
                <h2>{browseTitle}</h2>
                {!browsing && <span className="guide-count">{formatNumber(filtered.length)}</span>}
                {filterBar}
              </header>
              <div className="browse-scroll" ref={guideRef} aria-busy={loading}>
                {loading && channels.length === 0 ? (
                  <div className="loading-rails" role="status">
                    <p>
                      <LoaderCircle size={18} className="spin" />
                      {t('loading')}
                    </p>
                    {[0, 1].map((row) => (
                      <div className="skeleton-rail" key={row}>
                        {[0, 1, 2, 3, 4, 5].map((item) => (
                          <span key={item} />
                        ))}
                      </div>
                    ))}
                  </div>
                ) : directoryMessage ? (
                  directoryMessage
                ) : browsing ? (
                  rails.map((rail) => (
                    <Rail
                      key={rail.key}
                      title={rail.title}
                      count={rail.count}
                      action={rail.action && { label: t('seeAll'), onClick: rail.action }}
                    >
                      {rail.items.map((channel) => (
                        <ChannelTile
                          key={channel.id}
                          channel={channel}
                          language={language}
                          playing={selected?.id === channel.id}
                          favorite={favoriteIds.has(channel.id)}
                          onPlay={playChannel}
                          onFavorite={toggleFavorite}
                        />
                      ))}
                    </Rail>
                  ))
                ) : (
                  <>
                    <div className="tile-grid">
                      {filtered.slice(0, limit).map((channel) => (
                        <ChannelTile
                          key={channel.id}
                          channel={channel}
                          language={language}
                          playing={selected?.id === channel.id}
                          favorite={favoriteIds.has(channel.id)}
                          onPlay={playChannel}
                          onFavorite={toggleFavorite}
                        />
                      ))}
                    </div>
                    {filtered.length > limit && (
                      <button
                        className="load-more"
                        onClick={() => setLimit((current) => current + PAGE_SIZE)}
                      >
                        {t('showMore')}
                        <ArrowDown size={14} />
                      </button>
                    )}
                  </>
                )}
                <footer className="guide-footer">{t('availability')}</footer>
              </div>
            </section>
          </>
        )}
      </main>
      <footer className="app-statusbar">
        <span className="catalog-status">
          <span className={`status-dot ${error ? 'has-error' : loading ? 'is-loading' : ''}`} />
          {t(loading ? 'refreshing' : error ? 'directoryUnavailable' : 'directoryReady')}
        </span>
        <span className="status-count">
          {formatNumber(channels.length)} {t('channels')}
          <i />
          <span>
            {formatNumber(countries.filter(([code]) => code !== 'other').length)} {t('countries')}
          </span>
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
      <dialog ref={settingsRef} className="settings-dialog" {...settingsFrame.dialogProps}>
        {settingsFrame.resizeHandles}
        {desktop && (
          <div className="dialog-window-chrome" {...windowDragHandlers(language)}>
            <WindowControls language={language} />
          </div>
        )}
        <div className="settings-layout">
          <nav className="settings-nav" aria-label={t('settings')} {...settingsFrame.moveProps}>
            <span className="dialog-title">
              <Settings2 size={19} />
              <h2>{t('settings')}</h2>
            </span>
            {settingsSections.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                className="settings-tab"
                aria-current={settingsSection === id ? 'page' : undefined}
                onClick={() => setSettingsSection(id)}
              >
                <Icon size={17} />
                {label}
              </button>
            ))}
            <div className="dialog-about">
              <span className="brand-mark">
                <TvMinimalPlay size={19} />
              </span>
              <div>
                <strong>
                  PMTV <span>0.1.0</span>
                </strong>
                <p>{t('aboutDetail')}</p>
              </div>
            </div>
          </nav>
          <div className="settings-content">
            <header className="settings-content-header" {...settingsFrame.moveProps}>
              <div>
                <h3>{currentSection.label}</h3>
                <p>{currentSection.hint}</p>
              </div>
              <button
                className="icon-button"
                onClick={() => settingsRef.current?.close()}
                aria-label={t('close')}
              >
                <X size={20} />
              </button>
            </header>
            <div className="settings-panel">
              {settingsSection === 'appearance' && (
                <>
                  <div className="settings-field">
                    <span className="settings-label" id="layout-label">
                      {t('layout')}
                    </span>
                    <LayoutOptions
                      layout={preferences.layout}
                      language={language}
                      onChange={setLayout}
                    />
                    <p className="settings-hint">{t('layoutHint')}</p>
                  </div>
                  <div className="settings-field">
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
                  </div>
                </>
              )}
              {settingsSection === 'audio' && (
                <AudioPanel settings={preferences.audio} language={language} onChange={setAudio} />
              )}
              {settingsSection === 'mediaKeys' && (
                <>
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
                </>
              )}
              {settingsSection === 'playlist' && (
                <>
                  <form
                    className="settings-field"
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
                        {loading ? (
                          <LoaderCircle size={15} className="spin" />
                        ) : (
                          <Check size={15} />
                        )}
                        {t('applySource')}
                      </button>
                    </div>
                  </form>
                  {configPath && (
                    <details className="settings-field config-location">
                      <summary>{t('configurationFile')}</summary>
                      <code>{configPath}</code>
                    </details>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </dialog>
    </div>
  );
}
