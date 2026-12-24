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
  tried = null,
  inUse = null,
  onBlocked,
}: {
  legend: string;
  hideLegend?: boolean;
  value: Mode | null;
  onChange: (mode: Mode) => void;
  /** Why a mode cannot be picked. Its card still takes the press, which only tells `onBlocked`. */
  blocked?: (mode: Mode) => string | null;
  tried?: Mode | null;
  /** The one that is saved, which says so. */
  inUse?: Mode | null;
  onBlocked?: (mode: Mode) => void;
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
            <label
              key={m}
              className={`mode-card${why ? ' blocked' : ''}${tried === m ? ' tried' : ''}`}
            >
              <input
                type="radio"
                name="mode"
                value={m}
                required
                checked={value === m}
                aria-disabled={why !== null}
                aria-describedby={why ? `${id}-${m} ${id}-${m}-why` : `${id}-${m}`}
                aria-label={name}
                // the picked one fires no change: a press on it only takes the notice away
                onClick={() => value === m && onChange(m)}
                onChange={() => (why ? onBlocked?.(m) : onChange(m))}
              />
              <span className="mode-icon">
                <Icon name={modeIcon[m]} size={26} />
              </span>
              <strong>
                {name}
                {inUse === m && <span className="badge">{tr('mode.inUse')}</span>}
              </strong>
              <span id={`${id}-${m}`} className="muted">
                {line}
              </span>
              {why && (
                <span id={`${id}-${m}-why`} className="mode-why">
                  <Icon name="lock" size={15} />
                  {why}
                </span>
              )}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
