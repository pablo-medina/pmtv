import type { AudioSettings } from './types';

/** ISO octave bands shared by the libVLC equalizer and the Web Audio chain. */
export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_LIMIT = 12;

export const EQ_PRESETS = {
  flat: { preamp: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  voice: { preamp: -2, bands: [-5, -4, -2, 0, 2, 4, 4, 3, 1, 0] },
  bass: { preamp: -5, bands: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  treble: { preamp: -4, bands: [0, 0, 0, 0, 0, 1, 2, 4, 5, 5] },
  cinema: { preamp: -3, bands: [4, 3, 1, 0, -1, 1, 2, 3, 3, 2] },
  music: { preamp: -3, bands: [3, 2, 1, 0, -1, 0, 1, 2, 3, 3] },
  night: { preamp: 0, bands: [-6, -4, -2, 0, 1, 2, 1, 0, -2, -4] },
} satisfies Record<string, { preamp: number; bands: number[] }>;

export type PresetName = keyof typeof EQ_PRESETS;
export const presetNames = Object.keys(EQ_PRESETS) as PresetName[];

export function formatFrequency(hertz: number): string {
  return hertz >= 1000 ? `${hertz / 1000}k` : String(hertz);
}

const decibels = (value: number) => Math.pow(10, value / 20);

interface Chain {
  context: AudioContext;
  preamp: GainNode;
  filters: BiquadFilterNode[];
  compressor: DynamicsCompressorNode;
  makeup: GainNode;
}

const chains = new WeakMap<HTMLMediaElement, Chain>();

function createChain(media: HTMLMediaElement): Chain {
  const context = new AudioContext();
  const source = context.createMediaElementSource(media);
  const preamp = context.createGain();
  const filters = EQ_FREQUENCIES.map((frequency, index) => {
    const filter = context.createBiquadFilter();
    filter.type =
      index === 0 ? 'lowshelf' : index === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
    filter.frequency.value = frequency;
    filter.Q.value = 1.4;
    return filter;
  });
  const compressor = context.createDynamicsCompressor();
  const makeup = context.createGain();
  // A fast limiter keeps boosted bands and makeup gain from clipping.
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  [source, preamp, ...filters, compressor, makeup, limiter, context.destination].reduce(
    (from, to) => (from.connect(to), to),
  );
  return { context, preamp, filters, compressor, makeup };
}

/**
 * Applies the equalizer and loudness normalization to a media element through Web Audio.
 * The graph is created only once either effect is first enabled, because routing an element
 * through Web Audio is permanent; afterwards disabled effects are set to neutral values.
 */
export function applyWebAudio(media: HTMLMediaElement, settings: AudioSettings) {
  let chain = chains.get(media);
  if (!chain) {
    if (!settings.equalizer && !settings.normalize) return;
    try {
      chain = createChain(media);
    } catch {
      return;
    }
    chains.set(media, chain);
  }
  const { context, preamp, filters, compressor, makeup } = chain;
  const at = context.currentTime;
  const set = (parameter: AudioParam, value: number) => parameter.setTargetAtTime(value, at, 0.05);
  set(preamp.gain, settings.equalizer ? decibels(settings.preamp) : 1);
  filters.forEach((filter, index) =>
    set(filter.gain, settings.equalizer ? (settings.bands[index] ?? 0) : 0),
  );
  // Broadcast-style leveling: compress above -24 dBFS at 4:1, then restore loudness.
  set(compressor.threshold, settings.normalize ? -24 : 0);
  set(compressor.ratio, settings.normalize ? 4 : 1);
  set(compressor.knee, settings.normalize ? 8 : 0);
  set(compressor.attack, 0.02);
  set(compressor.release, 0.25);
  set(makeup.gain, settings.normalize ? decibels(7) : 1);
  resumeWebAudio(media);
}

/** Audio contexts start suspended without a user gesture; playback events resume them. */
export function resumeWebAudio(media: HTMLMediaElement) {
  const chain = chains.get(media);
  if (chain?.context.state === 'suspended') void chain.context.resume().catch(() => {});
}
