import { Check, LayoutPanelLeft, LayoutPanelTop } from 'lucide-react';
import { translator } from './i18n';
import type { Language, Layout } from './types';

// Controls for choosing between the classic and streaming layouts.

const layouts = [
  { id: 'classic', name: 'layoutClassic', hint: 'layoutClassicHint', Icon: LayoutPanelLeft },
  { id: 'streaming', name: 'layoutStreaming', hint: 'layoutStreamingHint', Icon: LayoutPanelTop },
] as const;

interface Props {
  layout: Layout;
  language: Language;
  onChange: (layout: Layout) => void;
}

/** Compact toggle for the toolbar. */
export function LayoutSwitch({ layout, language, onChange }: Props) {
  const t = translator(language);
  return (
    <div className="layout-switch" role="group" aria-label={t('layout')}>
      {layouts.map(({ id, name, hint, Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={layout === id}
          aria-label={`${t('layout')}: ${t(name)}`}
          title={`${t(name)}: ${t(hint)}`}
          onClick={() => onChange(id)}
        >
          <Icon size={16} />
        </button>
      ))}
    </div>
  );
}

/** Large options with a schematic preview, for the settings dialog. */
export function LayoutOptions({ layout, language, onChange }: Props) {
  const t = translator(language);
  return (
    <div className="layout-options" role="group" aria-labelledby="layout-label">
      {layouts.map(({ id, name, hint }) => (
        <button
          key={id}
          type="button"
          className="layout-option"
          aria-pressed={layout === id}
          onClick={() => onChange(id)}
        >
          <LayoutPreview layout={id} />
          <span className="layout-option-copy">
            <strong>{t(name)}</strong>
            <small>{t(hint)}</small>
          </span>
          {layout === id && (
            <span className="layout-option-check" aria-hidden="true">
              <Check size={14} strokeWidth={3} />
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function LayoutPreview({ layout }: { layout: Layout }) {
  return (
    <span className="layout-preview" aria-hidden="true">
      <i className="lp-toolbar" />
      {layout === 'classic' ? (
        <span className="lp-body">
          <span className="lp-list">
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
          <span className="lp-video" />
        </span>
      ) : (
        <>
          <span className="lp-hero">
            <span className="lp-video" />
            <span className="lp-copy">
              <i />
              <i />
              <i />
            </span>
          </span>
          <span className="lp-rail">
            <i />
            <i />
            <i />
            <i />
          </span>
        </>
      )}
    </span>
  );
}
