import { RotateCcw } from 'lucide-react';
import { EQ_FREQUENCIES, EQ_LIMIT, EQ_PRESETS, formatFrequency, presetNames } from './audio';
import type { PresetName } from './audio';
import { translator } from './i18n';
import type { TranslationKey } from './i18n';
import type { AudioSettings, Language } from './types';

const presetKeys: Record<PresetName | 'custom', TranslationKey> = {
  flat: 'presetFlat',
  voice: 'presetVoice',
  bass: 'presetBass',
  treble: 'presetTreble',
  cinema: 'presetCinema',
  music: 'presetMusic',
  night: 'presetNight',
  custom: 'presetCustom',
};

function decibels(value: number) {
  return `${value > 0 ? '+' : ''}${value} dB`;
}

interface Props {
  settings: AudioSettings;
  language: Language;
  onChange: (settings: AudioSettings) => void;
}

/** Loudness normalization and a ten-band equalizer, shared by every playback engine. */
export function AudioPanel({ settings, language, onChange }: Props) {
  const t = translator(language);
  const update = (patch: Partial<AudioSettings>) => onChange({ ...settings, ...patch });
  const applyPreset = (name: string) => {
    const preset = EQ_PRESETS[name as PresetName];
    if (preset) update({ preset: name, bands: [...preset.bands], preamp: preset.preamp });
    else update({ preset: 'custom' });
  };
  return (
    <section className="audio-panel" id="audio-settings" aria-labelledby="audio-title">
      <h3 className="settings-label" id="audio-title">
        {t('audio')}
      </h3>
      <label className="switch-row">
        <span>
          <strong>{t('normalize')}</strong>
          <small>{t('normalizeHint')}</small>
        </span>
        <input
          type="checkbox"
          className="switch"
          checked={settings.normalize}
          onChange={(event) => update({ normalize: event.target.checked })}
        />
      </label>
      <label className="switch-row">
        <span>
          <strong>{t('equalizer')}</strong>
          <small>{t('equalizerHint')}</small>
        </span>
        <input
          type="checkbox"
          className="switch"
          checked={settings.equalizer}
          onChange={(event) => update({ equalizer: event.target.checked })}
        />
      </label>
      <fieldset className="equalizer" disabled={!settings.equalizer}>
        <div className="equalizer-toolbar">
          <label htmlFor="eq-preset">{t('preset')}</label>
          <select
            id="eq-preset"
            className="settings-input"
            value={settings.preset in EQ_PRESETS ? settings.preset : 'custom'}
            onChange={(event) => applyPreset(event.target.value)}
          >
            {[...presetNames, 'custom' as const].map((name) => (
              <option key={name} value={name}>
                {t(presetKeys[name])}
              </option>
            ))}
          </select>
          <button type="button" className="text-button" onClick={() => applyPreset('flat')}>
            <RotateCcw size={13} />
            {t('resetEqualizer')}
          </button>
        </div>
        <div className="equalizer-bands">
          {[
            { label: t('preamp'), value: settings.preamp, preamp: true },
            ...EQ_FREQUENCIES.map((frequency, index) => ({
              label: `${formatFrequency(frequency)}Hz`,
              value: settings.bands[index] ?? 0,
              preamp: false,
              index,
            })),
          ].map((band) => (
            <label className={`eq-band ${band.preamp ? 'is-preamp' : ''}`} key={band.label}>
              <span>{band.label}</span>
              <input
                type="range"
                min={-EQ_LIMIT}
                max={EQ_LIMIT}
                step={1}
                value={band.value}
                aria-label={band.label}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (band.preamp) update({ preamp: value, preset: 'custom' });
                  else
                    update({
                      preset: 'custom',
                      bands: settings.bands.map((current, index) =>
                        index === (band as { index: number }).index ? value : current,
                      ),
                    });
                }}
              />
              <output>{decibels(band.value)}</output>
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  );
}
