'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  type ChoiceStore,
  type PickableCompany,
  pickCompany,
  readChoice,
  writeChoice,
} from '../lib/company-choice';

function store(): ChoiceStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The company of a page with a company picker (48-screen-layout criteria 11, 12): '' until the
 * page is in the browser (so the server render and the first browser render agree and no request
 * goes out for a company the person did not mean), then the link's company, the remembered one,
 * the default one or the first. Changing it remembers the choice for every page.
 */
export function useCompanyChoice(
  userId: string,
  list: readonly PickableCompany[],
  wanted?: string | null,
): [string, (id: string) => void] {
  const [companyId, setCompanyId] = useState('');
  const ids = list.map((c) => c.id).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `ids` stands for the list
  useEffect(() => {
    setCompanyId((current) =>
      current && list.some((c) => c.id === current)
        ? current
        : pickCompany(list, { wanted, remembered: readChoice(store(), userId) }),
    );
  }, [ids, wanted, userId]);
  const choose = useCallback(
    (id: string) => {
      setCompanyId(id);
      writeChoice(store(), userId, id);
    },
    [userId],
  );
  return [companyId, choose];
}
