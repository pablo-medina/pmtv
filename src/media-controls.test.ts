import { describe, expect, it } from 'vitest';
import { mapMediaKey } from './media-controls';
import { defaultPreferences } from './types';

describe('media key mappings', () => {
  it('preserves explicit play and pause without accidentally toggling twice', () => {
    expect(mapMediaKey('play', defaultPreferences.mediaKeys)).toBe('play');
    expect(mapMediaKey('pause', defaultPreferences.mediaKeys)).toBe('pause');
    expect(mapMediaKey('toggle', defaultPreferences.mediaKeys)).toBe('toggle');
  });
  it('supports remapping, disabling and ignoring unsupported OS commands', () => {
    const mapping = { ...defaultPreferences.mediaKeys, next: 'mute', stop: 'none' } as const;
    expect(mapMediaKey('next', mapping)).toBe('mute');
    expect(mapMediaKey('stop', mapping)).toBe('none');
    expect(mapMediaKey('quit', mapping)).toBe('none');
    expect(mapMediaKey('previous', mapping)).toBe('previous');
  });
});
