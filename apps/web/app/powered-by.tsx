'use client';

import { useToast } from '@superbaileys/ui';
import { useState } from 'react';
import { api } from '../lib/client';
import { showsStarInvite } from '../lib/onboarding';
import type { Me } from '../lib/types';
import { useBrand } from './brand';
import { useT } from './i18n';
import { Icon } from './visual';

// The branding of SuperBaileys itself (135-powered-by, AD-154). Plain links: nothing is read from GitHub.

const REPOSITORY = 'https://github.com/renatodts/SuperBaileys';

/** The signature, under the box of a page outside the panel and at the foot of the menu. */
export function PoweredBy() {
  const tr = useT();
  const { poweredBy } = useBrand();
  if (!poweredBy) return null;
  return (
    <a className="powered-by" href={REPOSITORY} target="_blank" rel="noreferrer">
      {tr('shell.poweredBy')}
    </a>
  );
}

/** Ended on this page load: a page read before the answer was saved does not bring it back. */
let ended = false;

/** The line under every page with the menu that invites to star the project, until the person answers. */
export function StarInvite({ me }: { me: Me }) {
  const tr = useT();
  const { poweredBy } = useBrand();
  const [gone, setGone] = useState(() => ended);
  const fail = useToast('error');
  if (gone || !showsStarInvite(me, poweredBy)) return null;

  const end = (value: boolean) => {
    ended = value;
    setGone(value);
  };
  function answer(refused: boolean) {
    end(true);
    api('/me/preferences', {
      method: 'PATCH',
      body: { onboarding: 'star' },
      keepalive: true,
    }).catch(() => {
      // who went to GitHub has nothing to do again; who refused must know that it was not saved
      if (!refused) return;
      end(false);
      fail(tr('common.couldntSaveTryAgain'));
    });
  }
  return (
    <aside className="star-invite" aria-label={tr('shell.starOnGitHub')}>
      <Icon name="star" size={18} />
      <p>{tr('shell.starInvite')}</p>
      <div>
        <a
          className="button"
          href={REPOSITORY}
          target="_blank"
          rel="noreferrer"
          onClick={() => answer(false)}
        >
          {tr('shell.starOnGitHub')}
        </a>
        <button type="button" onClick={() => answer(true)}>
          {tr('shell.noThanks')}
        </button>
      </div>
    </aside>
  );
}
