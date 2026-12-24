'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  type ChoiceStore,
  type PickableWorkspace,
  pickWorkspace,
  readChoice,
  writeChoice,
} from '../lib/workspace-choice';

function store(): ChoiceStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The workspace of a page with a workspace picker (48-screen-layout criteria 11, 12): '' until the
 * page is in the browser (so the server render and the first browser render agree and no request
 * goes out for a workspace the person did not mean), then the link's workspace, the remembered one,
 * the default one or the first. Changing it remembers the choice for every page.
 */
export function useWorkspaceChoice(
  userId: string,
  list: readonly PickableWorkspace[],
  wanted?: string | null,
): [string, (id: string) => void] {
  const [workspaceId, setWorkspaceId] = useState('');
  const ids = list.map((c) => c.id).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `ids` stands for the list
  useEffect(() => {
    setWorkspaceId((current) =>
      current && list.some((c) => c.id === current)
        ? current
        : pickWorkspace(list, { wanted, remembered: readChoice(store(), userId) }),
    );
  }, [ids, wanted, userId]);
  const choose = useCallback(
    (id: string) => {
      setWorkspaceId(id);
      writeChoice(store(), userId, id);
    },
    [userId],
  );
  return [workspaceId, choose];
}
