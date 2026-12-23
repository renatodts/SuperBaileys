'use client';

import { useId } from 'react';
import { MODES, type Mode, modeIcon, modeText } from '../lib/mode';
import { useT } from './i18n';
import { Icon } from './visual';

/** The operation modes as cards of one choice (91-operation-mode criteria 7, 8). */
export function ModeCards({
  legend,
  hideLegend = false,
  value,
  onChange,
  blocked = () => null,
}: {
  legend: string;
  hideLegend?: boolean;
  value: Mode | null;
  onChange: (mode: Mode) => void;
  /** Why a mode cannot be picked; it takes the place of its line. */
  blocked?: (mode: Mode) => string | null;
}) {
  const tr = useT();
  const id = useId();
  return (
    <fieldset className="mode-cards">
      <legend className={hideLegend ? 'sr' : undefined}>{legend}</legend>
      <div>
        {MODES.map((m) => {
          const { name, line } = modeText(tr, m);
          const why = blocked(m);
          return (
            <label key={m} className="mode-card">
              <input
                type="radio"
                name="mode"
                value={m}
                required
                checked={value === m}
                disabled={why !== null}
                aria-describedby={`${id}-${m}`}
                aria-label={name}
                onChange={() => onChange(m)}
              />
              <span className="mode-icon">
                <Icon name={modeIcon[m]} size={26} />
              </span>
              <strong>{name}</strong>
              <span id={`${id}-${m}`} className="muted">
                {why ?? line}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
