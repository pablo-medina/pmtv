import { describe, expect, it } from 'vitest';
import {
  EQ_FREQUENCIES,
  EQ_LIMIT,
  EQ_PRESETS,
  LOUDNESS_TARGET,
  LoudnessMeter,
  formatFrequency,
  levelingGain,
  presetNames,
} from './audio';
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

describe('loudness normalization', () => {
  const meanSquare = (loudness: number) => Math.pow(10, (loudness + 0.691 - 3) / 10);

  it('levels quiet and loud channels toward the target within limits', () => {
    expect(levelingGain(LOUDNESS_TARGET)).toBe(0);
    expect(levelingGain(-29)).toBe(9);
    expect(levelingGain(-14)).toBe(-6);
    expect(levelingGain(-60)).toBe(15);
    expect(levelingGain(10)).toBe(-12);
  });

  it('measures a new program quickly and ignores silence', () => {
    const meter = new LoudnessMeter();
    expect(meter.add(0, 0.1)).toBeNull();
    expect(meter.add(meanSquare(-70), 0.1)).toBeNull();
    expect(meter.add(meanSquare(-28), 0.1)).toBeCloseTo(-28, 5);
    expect(meter.add(meanSquare(-70), 0.1)).toBeCloseTo(-28, 5);
    meter.reset();
    expect(meter.add(meanSquare(-16), 0.1)).toBeCloseTo(-16, 5);
  });

  it('follows a lasting change gradually', () => {
    const meter = new LoudnessMeter();
    let loudness: number | null = null;
    for (let index = 0; index < 100; index++) loudness = meter.add(meanSquare(-30), 0.1);
    const step = meter.add(meanSquare(-15), 0.1)!;
    expect(step).toBeGreaterThan(-30);
    expect(step).toBeLessThan(-22);
    for (let index = 0; index < 200; index++) loudness = meter.add(meanSquare(-15), 0.1);
    expect(loudness).toBeCloseTo(-15, 0);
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
