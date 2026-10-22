import { useState } from 'react';
import type { Channel } from './types';

export function ChannelLogo({ channel, large = false }: { channel: Channel; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      className={`channel-logo ${large ? 'large' : ''}`}
      style={{ '--logo-hue': parseInt(channel.id.slice(0, 4), 16) % 360 } as React.CSSProperties}
    >
      {channel.logo && !failed ? (
        <img
          src={channel.logo}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span>{channel.name.replace(/^\W+/, '').slice(0, 2).toUpperCase()}</span>
      )}
    </span>
  );
}
