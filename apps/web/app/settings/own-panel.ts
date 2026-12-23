'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { hasOwnPanel, type OwnPanel } from '../../lib/mode';

/**
 * Whether a company has a brand or a domain of its own (91-operation-mode criterion 11); null while
 * it is read. What cannot be read counts as its own, so the picker stays.
 */
export function useOwnPanel(companyId: string | null): boolean | null {
  const [own, setOwn] = useState<{ of: string; is: boolean } | null>(null);
  useEffect(() => {
    if (!companyId) return;
    let gone = false;
    const base = `/account/companies/${companyId}`;
    Promise.all([
      api<OwnPanel['branding']>(`${base}/branding`),
      api<OwnPanel['domain']>(`${base}/domain`),
    ])
      .then(([branding, domain]) => hasOwnPanel({ branding, domain }))
      .catch(() => true)
      .then((is) => {
        if (!gone) setOwn({ of: companyId, is });
      });
    return () => {
      gone = true;
    };
  }, [companyId]);
  return own && own.of === companyId ? own.is : null;
}
