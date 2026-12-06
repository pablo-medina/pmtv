import { describe, expect, it } from 'vitest';
import { EQ_FREQUENCIES, EQ_LIMIT, EQ_PRESETS, formatFrequency, presetNames } from './audio';
import { currentProgramme } from './useGuide';
import type { Listing, Programme } from './types';

const programme = (title: string, start: number, stop: number): Programme => ({
  title,
  subtitle: null,
  description: null,
  category: null,
  start,
  stop,
});

describe('equalizer presets', () => {
  it('cover every band within the slider range', () => {
    for (const name of presetNames) {
      const preset = EQ_PRESETS[name];
      expect(preset.bands).toHaveLength(EQ_FREQUENCIES.length);
      for (const value of [preset.preamp, ...preset.bands]) {
        expect(Math.abs(value)).toBeLessThanOrEqual(EQ_LIMIT);
        expect(Number.isInteger(value)).toBe(true);
      }
    }
  });

  it('keep the flat preset neutral', () => {
    expect(EQ_PRESETS.flat.preamp).toBe(0);
    expect(EQ_PRESETS.flat.bands.every((value) => value === 0)).toBe(true);
  });

  it('label frequencies compactly', () => {
    expect(EQ_FREQUENCIES.map(formatFrequency)).toEqual([
      '31',
      '62',
      '125',
      '250',
      '500',
      '1k',
      '2k',
      '4k',
      '8k',
      '16k',
    ]);
  });
});

describe('currentProgramme', () => {
  const listing: Listing = {
    source: 'test',
    programmes: [programme('News', 1_000, 2_000), programme('Film', 2_000, 5_000)],
  };

  it('finds the programme on air, treating the stop time as exclusive', () => {
    expect(currentProgramme(listing, 1_000)?.title).toBe('News');
    expect(currentProgramme(listing, 1_999)?.title).toBe('News');
    expect(currentProgramme(listing, 2_000)?.title).toBe('Film');
  });

  it('returns nothing outside the guide or without one', () => {
    expect(currentProgramme(listing, 500)).toBeUndefined();
    expect(currentProgramme(listing, 5_000)).toBeUndefined();
    expect(currentProgramme(null, 1_500)).toBeUndefined();
  });
});
