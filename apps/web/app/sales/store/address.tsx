'use client';

import { useEffect, useState } from 'react';
import { useT } from '../../i18n';
import { Hint } from '../../ui';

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
  const [copied, setCopied] = useState<string | null>(null);
  const address = origin && `${origin}${path}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(tr('orders.copied'));
    } catch {
      setCopied(tr('orders.copyFailed'));
    }
  }

  return (
    <>
      <label className="sale-link">
        {label}
        <input readOnly value={address} aria-describedby={id} onFocus={(e) => e.target.select()} />
        <Hint id={id}>{hint}</Hint>
      </label>
      <div className="row-actions">
        <button type="button" onClick={() => void copy()}>
          {tr('orders.copy')}
        </button>
        {children}
        <span className="muted" role="status">
          {copied}
        </span>
      </div>
    </>
  );
}
