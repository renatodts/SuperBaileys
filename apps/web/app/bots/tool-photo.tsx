'use client';

import { useState } from 'react';

/** The photo that the agent would send, under its tool line of "Test" (130-send-product-photo criterion 9). */
export function ToolPhoto({ url }: { url: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    // biome-ignore lint/performance/noImgElement: the store's own file, opened from its address (AD-141)
    <img
      className="tline-photo"
      src={url}
      alt=""
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  );
}
