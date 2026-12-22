'use client';

import { useState } from 'react';
import { Avatar } from '../visual';

/** A contact's WhatsApp photo, or the initials when there is none or it does not load. */
export function ContactAvatar({ name, photo }: { name: string; photo: string | null }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!photo || photo === broken) return <Avatar name={name} />;
  // the name beside it says who it is
  return <img className="avatar photo" src={photo} alt="" onError={() => setBroken(photo)} />;
}
