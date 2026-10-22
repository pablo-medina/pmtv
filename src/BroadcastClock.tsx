import { useEffect, useState } from 'react';
import type { Language } from './types';

export function BroadcastClock({ language }: { language: Language }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 10_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <time className="broadcast-clock" dateTime={now.toISOString()}>
      <span>
        {now.toLocaleDateString(language, { weekday: 'short', day: 'numeric', month: 'short' })}
      </span>
      <strong>
        {now.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit', hour12: false })}
      </strong>
    </time>
  );
}
