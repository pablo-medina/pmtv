import { describe, expect, it } from 'vitest';
import { nearest, type Box } from './spatial-navigation';

const box = (left: number, top: number, width = 100, height = 40): Box => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

describe('spatial navigation', () => {
  const list = [box(0, 0), box(0, 50), box(0, 100), box(300, 50)];

  it('moves down to the next aligned row', () => {
    expect(nearest(list[0], list.slice(1), 'down')).toBe(0);
  });

  it('prefers an aligned control over a closer diagonal one', () => {
    const from = box(0, 0);
    expect(nearest(from, [box(150, 45), box(0, 120)], 'down')).toBe(1);
  });

  it('moves sideways to a control in the same row', () => {
    expect(nearest(list[1], [list[0], list[2], list[3]], 'right')).toBe(2);
  });

  it('returns -1 when nothing lies in that direction', () => {
    expect(nearest(list[0], [list[1], list[2]], 'up')).toBe(-1);
  });
});
