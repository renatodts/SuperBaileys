'use client';

import { Drawer } from '@superbaileys/ui';
import Link from 'next/link';
import { Fragment, useRef, useState } from 'react';
import type { SectionId, SettingsSection } from '../../lib/settings';
import { useT } from '../i18n';
import { Icon } from '../visual';

const PHONE = '(max-width: 820px)';
/** The first category that is not of one workspace: a line goes before it. */
const isWide = (s: SettingsSection) => s.id === 'platform';

/** The dot of a category with an update to see. */
function Mark() {
  const tr = useT();
  return (
    <span className="settings-mark">
      <span className="sr">{tr('version.updateAvailable')}</span>
    </span>
  );
}

function Links({
  sections,
  current,
  workspace,
  marked,
  onCurrent,
}: {
  sections: SettingsSection[];
  current: SectionId;
  /** The picked workspace goes along to the other categories of a workspace. */
  workspace: string | null;
  /** The category with an update to see, or null. */
  marked: SectionId | null;
  /** In the drawer, the category that is open only closes it. */
  onCurrent?: () => void;
}) {
  const first = sections.find(isWide);
  return sections.map((s) => (
    <Fragment key={s.id}>
      {s === first && <hr />}
      <Link
        prefetch={false}
        href={`/settings/${s.id}${s.workspace && workspace ? `?workspace=${workspace}` : ''}`}
        aria-current={s.id === current ? 'page' : undefined}
        onClick={(e) => {
          if (!onCurrent || s.id !== current) return;
          e.preventDefault();
          onCurrent();
        }}
      >
        <Icon name={s.icon} />
        {s.label}
        {s.id === marked && <Mark />}
      </Link>
    </Fragment>
  ));
}

/** The categories beside the content (criterion 5). */
export function SettingsMenu(props: {
  sections: SettingsSection[];
  current: SectionId;
  workspace: string | null;
  marked: SectionId | null;
}) {
  const tr = useT();
  return (
    <nav className="settings-menu" aria-label={tr('settings.settings')}>
      <h2>{tr('settings.settings')}</h2>
      <Links {...props} />
    </nav>
  );
}

/** On a phone: the button that names the open category, and the drawer it opens (criterion 5). */
export function SettingsDrawer({
  sections,
  current,
  workspace,
  marked,
}: {
  sections: SettingsSection[];
  current: SettingsSection;
  workspace: string | null;
  marked: SectionId | null;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        className="settings-trigger"
        ref={button}
        aria-expanded={open}
        aria-controls="settings-menu"
        onClick={() => setOpen(true)}
      >
        <Icon name="settings" />
        <span>
          <small>{tr('settings.settings')}</small>
          <strong>{current.label}</strong>
        </span>
        {/* on the category itself the notice is in sight */}
        {marked && marked !== current.id && <Mark />}
        <Icon name="down" />
      </button>
      <Drawer
        id="settings-menu"
        label={tr('settings.settings')}
        open={open}
        onOpenChange={setOpen}
        returnFocus={button}
        media={PHONE}
        // the edge of the screen belongs to the main menu
        canSwipe={() => false}
      >
        <div className="menu-head">
          <strong>{tr('settings.settings')}</strong>
          <button
            type="button"
            aria-label={tr('settings.closeSettingsMenu')}
            onClick={() => setOpen(false)}
          >
            <Icon name="close" />
          </button>
        </div>
        <nav className="menu-nav" aria-label={tr('settings.settings')}>
          <Links
            sections={sections}
            current={current.id}
            workspace={workspace}
            marked={marked}
            onCurrent={() => setOpen(false)}
          />
        </nav>
      </Drawer>
    </>
  );
}
