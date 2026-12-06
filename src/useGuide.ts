import { useEffect, useState } from 'react';
import { lookupGuide } from './bridge';
import type { Channel, Listing, Programme } from './types';

/**
 * The programme guide of the selected channel. It refreshes when the current programme ends
 * and stays null, without any message, when no guide matches the channel.
 */
export function useGuide(channel: Channel | null): Listing | null {
  const [listing, setListing] = useState<Listing | null>(null);
  const url = channel?.url;
  const tvgId = channel?.tvgId;
  useEffect(() => {
    setListing(null);
    if (!channel) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const result = await lookupGuide(channel);
      if (!active) return;
      setListing(result);
      const now = Date.now();
      const end = result ? currentProgramme(result, now)?.stop : undefined;
      // Check again shortly after the current programme ends, at most every 15 minutes.
      const wait = end ? end - now + 5_000 : 15 * 60_000;
      timer = setTimeout(() => void load(), Math.min(Math.max(wait, 30_000), 15 * 60_000));
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // The channel object changes identity on directory refreshes; its stream does not.
  }, [url, tvgId]);
  return listing;
}

export function currentProgramme(listing: Listing | null, now: number): Programme | undefined {
  return listing?.programmes.find((programme) => programme.start <= now && programme.stop > now);
}

/** Re-renders every `interval` milliseconds, for progress bars and remaining time. */
export function useNow(interval = 30_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return now;
}
