'use client';

import { useEffect, useState } from 'react';
import { useT } from '../../i18n';
import { CopyButton, Hint } from '../../ui';

/** An address of this panel to give the store, and what else goes beside "Copy". */
export function StoreAddress({
  id,
  path,
  label,
  hint,
  children,
}: {
  id: string;
  path: string;
  label: string;
  hint: string;
  children?: React.ReactNode;
}) {
  const tr = useT();
  // the address of the page, which only the browser knows
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const address = origin && `${origin}${path}`;

  return (
    <>
      <label className="sale-link">
        {label}
        <input readOnly value={address} aria-describedby={id} onFocus={(e) => e.target.select()} />
        <Hint id={id}>{hint}</Hint>
      </label>
      <div className="row-actions">
        <CopyButton value={address} label={tr('orders.copy')} failed={tr('orders.copyFailed')} />
        {children}
      </div>
    </>
  );
}
