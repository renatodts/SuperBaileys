'use client';

import { SIDE_PANEL_SHEET_MEDIA } from '@superbaileys/ui';
import { useEffect, useState } from 'react';

/**
 * Whether the window is a phone's (820 px or less, the width where a `SidePanel` becomes a
 * sheet), following resizes. False on the server and the first render.
 */
export function usePhone() {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(SIDE_PANEL_SHEET_MEDIA);
    const sync = () => setPhone(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  return phone;
}
