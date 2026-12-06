import type { Ref } from 'react';
import { ChevronDown, Globe2, ListVideo, Radio, RefreshCw, Search, X } from 'lucide-react';
import { categoryName, countryName, translator } from './i18n';
import type { Language, View } from './types';

// Directory controls shared by the classic and streaming layouts.

interface SearchProps {
  value: string;
  language: Language;
  onChange: (value: string) => void;
  inputRef: Ref<HTMLInputElement>;
}

export function SearchBox({ value, language, onChange, inputRef }: SearchProps) {
  const t = translator(language);
  return (
    <div className="search-box">
      <Search size={16} />
      <input
        ref={inputRef}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t('search')}
        aria-label={t('search')}
      />
      {value ? (
        <button className="clear-search" onClick={() => onChange('')} aria-label={t('clearSearch')}>
          <X size={14} />
        </button>
      ) : (
        <kbd>/</kbd>
      )}
    </div>
  );
}

interface FilterProps {
  language: Language;
  country: string;
  category: string;
  countries: [string, number][];
  categories: string[];
  filtered: boolean;
  onCountry: (country: string) => void;
  onCategory: (category: string) => void;
  onReset: () => void;
}

export function FilterBar(props: FilterProps) {
  const { language } = props;
  const t = translator(language);
  return (
    <div className="filter-bar">
      <div className="filter-select">
        <Globe2 size={15} />
        <select
          value={props.country}
          onChange={(event) => props.onCountry(event.target.value)}
          aria-label={t('allCountries')}
        >
          <option value="">{t('allCountries')}</option>
          {props.countries.map(([code, count]) => (
            <option key={code} value={code}>
              {countryName(code === 'other' ? null : code, language)} (
              {count.toLocaleString(language)})
            </option>
          ))}
        </select>
        <ChevronDown size={13} />
      </div>
      <div className="filter-select">
        <ListVideo size={15} />
        <select
          value={props.category}
          onChange={(event) => props.onCategory(event.target.value)}
          aria-label={t('allCategories')}
        >
          <option value="">{t('allCategories')}</option>
          {props.categories.map((group) => (
            <option key={group} value={group}>
              {categoryName(group, language)}
            </option>
          ))}
        </select>
        <ChevronDown size={13} />
      </div>
      {props.filtered && (
        <button className="text-button reset-filters" onClick={props.onReset}>
          <X size={12} />
          {t('resetFilters')}
        </button>
      )}
    </div>
  );
}

export function DirectoryError({
  language,
  error,
  onRetry,
}: {
  language: Language;
  error: string;
  onRetry: () => void;
}) {
  const t = translator(language);
  return (
    <div className="guide-empty" role="alert">
      <Radio size={29} />
      <h3>{t('loadError')}</h3>
      <button className="button secondary" onClick={onRetry}>
        <RefreshCw size={14} />
        {t('retry')}
      </button>
      <details>
        <summary>{t('errorDetails')}</summary>
        <p>{error}</p>
      </details>
    </div>
  );
}

export function DirectoryEmpty({
  language,
  view,
  filtered,
  onReset,
}: {
  language: Language;
  view: View;
  filtered: boolean;
  onReset: () => void;
}) {
  const t = translator(language);
  return (
    <div className="guide-empty">
      <Search size={29} />
      <h3>{t('emptyTitle')}</h3>
      <p>
        {t(
          view === 'favorites' && !filtered
            ? 'emptyFavorites'
            : view === 'recent' && !filtered
              ? 'emptyRecent'
              : 'emptySearch',
        )}
      </p>
      {filtered && (
        <button className="text-button" onClick={onReset}>
          {t('resetFilters')}
        </button>
      )}
    </div>
  );
}
