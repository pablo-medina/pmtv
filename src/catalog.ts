import type { Channel, View } from './types';

export function filterChannels(
  channels: Channel[],
  options: {
    search: string;
    country: string;
    category: string;
    view: View;
    favorites: string[];
    recent: string[];
  },
): Channel[] {
  const query = options.search
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
  const favorites = new Set(options.favorites);
  const recent = new Map(options.recent.map((id, index) => [id, index]));
  const results = channels.filter((channel) => {
    if (options.view === 'favorites' && !favorites.has(channel.id)) return false;
    if (options.view === 'recent' && !recent.has(channel.id)) return false;
    if (options.country && (channel.country ?? 'other') !== options.country) return false;
    if (options.category && !channel.group.split(';').includes(options.category)) return false;
    return (
      !query ||
      `${channel.name} ${channel.group} ${channel.country ?? ''}`
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase()
        .includes(query)
    );
  });
  if (options.view === 'recent') results.sort((a, b) => recent.get(a.id)! - recent.get(b.id)!);
  return results;
}

export function isPlaylistUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}
