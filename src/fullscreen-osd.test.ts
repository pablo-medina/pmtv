import { describe, expect, it } from 'vitest';
import { OSD_IDLE_MS, shouldHideOsd } from './useFullscreenOsd';

const idle = { idleFor: OSD_IDLE_MS, pinned: false, pressed: false, keyboardFocus: false };

describe('full-screen OSD visibility', () => {
  it('hides after the idle delay even when the pointer rests over the controls', () => {
    expect(shouldHideOsd(idle)).toBe(true);
    expect(shouldHideOsd({ ...idle, idleFor: OSD_IDLE_MS - 1 })).toBe(false);
  });

  it('stays visible while paused, pressed or navigated with the keyboard', () => {
    expect(shouldHideOsd({ ...idle, pinned: true })).toBe(false);
    expect(shouldHideOsd({ ...idle, pressed: true })).toBe(false);
    expect(shouldHideOsd({ ...idle, keyboardFocus: true })).toBe(false);
  });
});
