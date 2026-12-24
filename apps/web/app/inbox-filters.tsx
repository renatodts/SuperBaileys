'use client';

import { SidePanel } from '@superbaileys/ui';
import { type ReactNode, useId, useRef } from 'react';
import type { Translate } from '../lib/i18n';
import { useT } from './i18n';
import { usePhone } from './phone';
import { Icon } from './visual';

export interface ListFilter {
  id: string;
  label: string;
  /** '' is "all". */
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}

/** The filters that are applied now, with the name of what each one keeps. */
export const activeFilters = (filters: readonly ListFilter[]) =>
  filters
    .filter((f) => f.value !== '')
    .map((f) => ({
      id: f.id,
      label: f.options.find((o) => o.value === f.value)?.label ?? f.label,
      clear: () => f.onChange(''),
    }));

export const filtersLabel = (tr: Translate, n: number) =>
  n > 0 ? tr('sales.filtersN', { n }) : tr('sales.filters');

/**
 * The filters of the conversation list behind one button (95-ux-review criterion 1): open, each has
 * its label; closed, each one applied is a chip, so a short list never goes unexplained.
 */
export function InboxFilters({
  title,
  below,
  filters,
  open,
  onOpen,
}: {
  title: ReactNode;
  /** Right under the title, above the fields and the chips: the search. */
  below?: ReactNode;
  filters: readonly ListFilter[];
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const tr = useT();
  const phone = usePhone();
  const id = useId();
  const active = activeFilters(filters);
  const button = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLSelectElement>(null);
  const fields = (
    <>
      {filters.map((f, i) => (
        <label key={f.id}>
          {f.label}
          <select
            ref={i === 0 ? first : undefined}
            value={f.value}
            onChange={(e) => f.onChange(e.target.value)}
          >
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      {active.length > 0 && (
        <button
          type="button"
          className="link"
          onClick={() => {
            for (const f of active) f.clear();
            // this button goes away with the last filter
            first.current?.focus();
          }}
        >
          {tr('inbox.clearFilters')}
        </button>
      )}
    </>
  );
  return (
    <>
      <div className="list-title">
        {title}
        {filters.length > 0 && (
          <button
            type="button"
            ref={button}
            className={`filter-button${active.length > 0 ? ' pressed' : ''}`}
            data-tour="filters"
            aria-expanded={open}
            aria-controls={open && !phone ? id : undefined}
            onClick={() => onOpen(!open)}
          >
            <Icon name="filter" size={16} />
            {filtersLabel(tr, active.length)}
          </button>
        )}
      </div>
      {below}
      {filters.length > 0 &&
        (phone ? (
          <SidePanel open={open} onClose={() => onOpen(false)} title={tr('sales.filters')}>
            <div className="filter-fields">{fields}</div>
          </SidePanel>
        ) : (
          open && (
            <div className="filter-fields" id={id}>
              {fields}
            </div>
          )
        ))}
      {active.length > 0 && (phone || !open) && (
        <span className="chips">
          {active.map((f) => (
            <span key={f.id} className="chip">
              <span className="chip-text">{f.label}</span>
              <button
                type="button"
                aria-label={tr('inbox.removeFilter', { filter: f.label })}
                onClick={() => {
                  f.clear();
                  button.current?.focus();
                }}
              >
                ×
              </button>
            </span>
          ))}
        </span>
      )}
    </>
  );
}
