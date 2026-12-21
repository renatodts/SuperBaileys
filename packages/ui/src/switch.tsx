'use client';

import { type ReactNode, useId } from 'react';

export interface SwitchProps {
  /** The option, shown beside the switch; also its accessible name. */
  label: ReactNode;
  checked: boolean;
  /** Called with the new value. Not called while `busy` (one change at a time). */
  onChange: (next: boolean) => void;
  /** One short line under the label that says what the option does. */
  description?: ReactNode;
  disabled?: boolean;
  /** A save on toggle is running: the switch keeps its value and ignores a second toggle. */
  busy?: boolean;
  name?: string;
  id?: string;
  className?: string;
  /** `aria-describedby` for a help line rendered elsewhere. */
  describedBy?: string;
}

/**
 * An on/off option (48-screen-layout, AD-062): a native checkbox with `role="switch"`, drawn as a
 * track and knob, its label beside it and an optional description under the label. Controlled:
 * a switch that saves on toggle passes the server's value in `checked`, so a refused change shows
 * the old value again. Styles: `@superbaileys/ui/switch.css`.
 */
export function Switch({
  label,
  checked,
  onChange,
  description,
  disabled,
  busy,
  name,
  id,
  className,
  describedBy,
}: SwitchProps) {
  const labelId = useId();
  const descId = useId();
  const described = [description !== undefined ? descId : undefined, describedBy]
    .filter(Boolean)
    .join(' ');
  return (
    <label className={`ui-switch${className ? ` ${className}` : ''}`}>
      <input
        type="checkbox"
        role="switch"
        id={id}
        name={name}
        checked={checked}
        aria-checked={checked}
        aria-busy={busy || undefined}
        aria-labelledby={labelId}
        aria-describedby={described || undefined}
        disabled={disabled}
        onChange={(e) => {
          if (busy) return;
          onChange(e.target.checked);
        }}
      />
      <span className="ui-switch-text">
        <span className="ui-switch-label" id={labelId}>
          {label}
        </span>
        {description !== undefined && (
          <span className="ui-switch-desc" id={descId}>
            {description}
          </span>
        )}
      </span>
    </label>
  );
}
