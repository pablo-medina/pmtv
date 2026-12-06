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

/** Loudness normalization brings every channel to this level (LUFS), like the desktop. */
export const LOUDNESS_TARGET = -20;
const MAX_BOOST = 15;
const MAX_CUT = 12;
/** Measurement windows quieter than this (pauses, silence) do not change the level. */
const SILENCE_GATE = -50;
/** Seconds of program that the loudness average follows once it has settled. */
const AVERAGE_SECONDS = 4;
const METER_INTERVAL_MS = 100;

/** Gain in dB that brings a measured loudness to the target, within safe limits. */
export function levelingGain(loudness: number): number {
  return Math.min(MAX_BOOST, Math.max(-MAX_CUT, LOUDNESS_TARGET - loudness));
}

/**
 * Running loudness of a program from mean-square power windows. The first seconds are a plain
 * average, so a new channel is leveled quickly; afterwards it is an exponential average.
 */
export class LoudnessMeter {
  private power = 0;
  private windows = 0;
  /** Adds one window's mean-square power; returns the loudness in LUFS, or null if unknown. */
  add(meanSquare: number, seconds: number): number | null {
    // The analyser downmixes stereo to mono; adding 3 dB approximates the sum of two channels.
    const loudness = (power: number) => -0.691 + 3 + 10 * Math.log10(power);
    if (meanSquare > 0 && loudness(meanSquare) > SILENCE_GATE) {
      this.windows += 1;
      const weight = Math.max(1 / this.windows, seconds / AVERAGE_SECONDS);
      this.power += (meanSquare - this.power) * weight;
    }
    return this.windows ? loudness(this.power) : null;
  }
  reset() {
    this.power = 0;
    this.windows = 0;
  }
}

interface Chain {
  context: AudioContext;
  preamp: GainNode;
  filters: BiquadFilterNode[];
  leveler: GainNode;
  compressor: DynamicsCompressorNode;
  analyser: AnalyserNode;
  meter: LoudnessMeter;
  timer?: ReturnType<typeof setInterval>;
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
  const leveler = context.createGain();
  // Catches sudden jumps (advertisements, explosions) before the leveler adapts.
  const compressor = context.createDynamicsCompressor();
  // A fast limiter keeps boosted bands and leveling gain from clipping.
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  [source, preamp, ...filters, leveler, compressor, limiter, context.destination].reduce(
    (from, to) => (from.connect(to), to),
  );
  // The meter listens before the leveler, through an approximation of the K-weighting that
  // loudness standards use (less low bass, slightly more presence).
  const highPass = context.createBiquadFilter();
  highPass.type = 'highpass';
  highPass.frequency.value = 60;
  highPass.Q.value = 0.5;
  const presence = context.createBiquadFilter();
  presence.type = 'highshelf';
  presence.frequency.value = 1500;
  presence.gain.value = 4;
  const analyser = context.createAnalyser();
  analyser.fftSize = 4096;
  filters[filters.length - 1].connect(highPass);
  highPass.connect(presence).connect(analyser);
  const meter = new LoudnessMeter();
  // A new stream is measured from scratch.
  media.addEventListener('emptied', () => meter.reset());
  return { context, preamp, filters, leveler, compressor, analyser, meter };
}

function startLeveling(chain: Chain) {
  if (chain.timer) return;
  const samples = new Float32Array(chain.analyser.fftSize);
  chain.timer = setInterval(() => {
    if (chain.context.state !== 'running') return;
    chain.analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const loudness = chain.meter.add(sum / samples.length, METER_INTERVAL_MS / 1000);
    if (loudness === null) return;
    const gain = decibels(levelingGain(loudness));
    chain.leveler.gain.setTargetAtTime(gain, chain.context.currentTime, 0.6);
  }, METER_INTERVAL_MS);
}

function stopLeveling(chain: Chain) {
  clearInterval(chain.timer);
  chain.timer = undefined;
  chain.meter.reset();
  chain.leveler.gain.setTargetAtTime(1, chain.context.currentTime, 0.05);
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
  const { context, preamp, filters, compressor } = chain;
  const at = context.currentTime;
  const set = (parameter: AudioParam, value: number) => parameter.setTargetAtTime(value, at, 0.05);
  set(preamp.gain, settings.equalizer ? decibels(settings.preamp) : 1);
  filters.forEach((filter, index) =>
    set(filter.gain, settings.equalizer ? (settings.bands[index] ?? 0) : 0),
  );
  set(compressor.threshold, settings.normalize ? -14 : 0);
  set(compressor.ratio, settings.normalize ? 4 : 1);
  set(compressor.knee, settings.normalize ? 6 : 0);
  set(compressor.attack, 0.005);
  set(compressor.release, 0.3);
  if (settings.normalize) startLeveling(chain);
  else stopLeveling(chain);
  resumeWebAudio(media);
}

/** Audio contexts start suspended without a user gesture; playback events resume them. */
export function resumeWebAudio(media: HTMLMediaElement) {
  const chain = chains.get(media);
  if (chain?.context.state === 'suspended') void chain.context.resume().catch(() => {});
}
