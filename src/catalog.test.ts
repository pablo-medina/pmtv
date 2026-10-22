import { describe, expect, it } from 'vitest';
import { filterChannels, isPlaylistUrl } from './catalog';
import { categoryName, countryName, resolveLanguage, translator } from './i18n';
import type { Channel } from './types';

const channels: Channel[] = [
  {
    id: 'one',
    name: 'Música del Sur',
    country: 'AR',
    group: 'Music;Culture',
    logo: null,
    url: 'https://example.com/1',
  },
  {
    id: 'two',
    name: 'World News',
    country: 'US',
    group: 'News',
    logo: null,
    url: 'https://example.com/2',
  },
  {
    id: 'three',
    name: 'Independent',
    country: null,
    group: 'Culture',
    logo: null,
    url: 'https://example.com/3',
  },
];
const options = {
  search: '',
  country: '',
  category: '',
  view: 'all' as const,
  favorites: [],
  recent: [],
};

describe('channel browsing', () => {
  it('searches without accent or case sensitivity', () => {
    expect(filterChannels(channels, { ...options, search: 'MUSICA' }).map((c) => c.id)).toEqual([
      'one',
    ]);
  });
  it('combines country, category and favorites', () => {
    expect(
      filterChannels(channels, {
        ...options,
        country: 'AR',
        category: 'Culture',
        view: 'favorites',
        favorites: ['one', 'two'],
      }).map((c) => c.id),
    ).toEqual(['one']);
  });
  it('preserves most recently watched order and ignores absent channels', () => {
    expect(
      filterChannels(channels, {
        ...options,
        view: 'recent',
        recent: ['missing', 'three', 'one'],
      }).map((c) => c.id),
    ).toEqual(['three', 'one']);
  });
  it('can filter channels with unknown countries', () => {
    expect(filterChannels(channels, { ...options, country: 'other' }).map((c) => c.id)).toEqual([
      'three',
    ]);
  });
  it('validates custom sources', () => {
    expect(isPlaylistUrl('https://example.com/list.m3u')).toBe(true);
    for (const source of [
      'not a URL',
      'file:///tmp/list.m3u',
      'javascript:alert(1)',
      'https://user:secret@example.com',
    ])
      expect(isPlaylistUrl(source)).toBe(false);
  });
});

describe('localization policy', () => {
  it('uses English for unsupported or missing system locales', () => {
    for (const locale of ['', 'fr-FR', 'pt-BR', 'en-US'])
      expect(resolveLanguage('system', locale)).toBe('en');
  });
  it('detects Spanish regional locales and honors explicit overrides', () => {
    expect(resolveLanguage('system', 'es-AR')).toBe('es');
    expect(resolveLanguage('system', 'ES_es')).toBe('es');
    expect(resolveLanguage('en', 'es-AR')).toBe('en');
    expect(resolveLanguage('es', 'en-US')).toBe('es');
  });
  it('localizes UI, country names and known categories', () => {
    expect(translator('en')('allChannels')).toBe('All channels');
    expect(translator('es')('allChannels')).toBe('Todos los canales');
    expect(countryName('US', 'es')).toBe('Estados Unidos');
    expect(categoryName('News', 'es')).toBe('Noticias');
    expect(categoryName('Community TV', 'en')).toBe('Community TV');
  });
});
