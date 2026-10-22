import { desktop } from './bridge';
import { NativePlayer } from './NativePlayer';
import { WebPlayer } from './WebPlayer';
import type { PlayerProps } from './player-types';
export function Player(props: PlayerProps) {
  return desktop && props.channel ? <NativePlayer {...props} /> : <WebPlayer {...props} />;
}
